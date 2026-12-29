import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { TaskHub } from '../../tasks/hub.mjs';
import { createModelRegistry, gpuBudget } from '../../core/model-registry.mjs';
import { createResourceManager } from '../../core/resource-manager.mjs';
import { createEngineResourceHandlers } from '../resource-probes.mjs';

const GiB = 1024 ** 3;
const image = { engine: 'comfyui', ...gpuBudget('comfyui', 'anima-turbo') };

test('new model profiles inherit their workflow budget and can override the preferred target', () => {
  const registry = createModelRegistry();
  const variant = { profileId: 'custom-test', modelId: 'custom-dit', baseEngine: 'mossyume', requiredAssets: [] };
  const { rollback } = registry.registerProfile(variant);
  assert.deepEqual(gpuBudget('comfyui', variant.profileId, registry), gpuBudget('comfyui', variant.baseEngine));
  rollback();
  registry.registerProfile({ ...variant, preferredFreeBytes: 4 * GiB });
  assert.deepEqual(gpuBudget('comfyui', variant.profileId, registry), { requiredFreeBytes: 2.5 * GiB, preferredFreeBytes: 4 * GiB });
});

test('switch only preserves execution cache with enough host RAM and never frees shared engines', async () => {
  let ram = 10 * GiB;
  const requests = [], env = {};
  const handlers = createEngineResourceHandlers({
    endpoints: { comfyUrl: 'http://localhost' }, env, availableRam: () => ram,
    fetcher: async (url, opts) => {
      if (url.endsWith('/free')) requests.push(JSON.parse(opts.body));
      return Response.json({ queue_running: [], queue_pending: [] });
    },
  });
  for (const reason of ['switch', 'manual', 'idle']) await handlers.unloadComfy(reason);
  ram = 4 * GiB;
  await handlers.unloadComfy('switch');
  env.TAVERN_SHARED_COMFY = '1';
  assert.equal((await handlers.unloadComfy('switch')).status, 'skipped_external');
  assert.deepEqual(requests, [false, true, true, true].map(free_memory => ({ unload_models: true, free_memory })));
});

test('voice cannot use the drawing allocator cache, Comfy can reuse it once', async () => {
  const h = createEngineResourceHandlers({
    endpoints: { comfyUrl: 'http://localhost' },
    fetcher: async () => Response.json({ devices: [{ type: 'cuda', vram_free: 5 * GiB, torch_vram_free: 2 * GiB }] }),
  });
  assert.equal((await h.probeComfyVram(undefined, 'comfyui')).freeBytes, 5 * GiB);
  assert.equal((await h.probeComfyVram(undefined, 'voice')).freeBytes, 3 * GiB);
});

test('cold draw waits for preferred free memory, same engine reuses without a probe', async t => {
  let probes = 0;
  const rm = createResourceManager({
    taskHub: new TaskHub(), unloadOppositeOnColdStart: true, handoffPollMs: 1,
    probeComfyVram: async () => ({ freeBytes: (++probes === 1 ? 3 : 6) * GiB }),
  });
  t.after(() => rm.close());
  await rm.withGpuLease(image, async ({ task }) => {
    assert.equal(task.handoff.constrained, false);
    assert.equal(task.handoff.freeBytes, 6 * GiB);
  });
  await rm.withGpuLease(image, async ({ task }) => assert.equal(task.handoff, undefined));
  assert.equal(probes, 2);
});

test('below target proceeds after grace, below minimum blocks before sampling', async t => {
  let freeBytes = 3 * GiB;
  const rm = createResourceManager({
    taskHub: new TaskHub(), handoffPollMs: 2, settleMs: 8, handoffTimeoutMs: 35,
    unloadOppositeOnColdStart: true, probeComfyVram: async () => ({ freeBytes }),
  });
  t.after(() => rm.close());
  await rm.withGpuLease(image, async ({ task }) => {
    assert.equal(task.handoff.constrained, true);
    assert.ok(task.handoff.waitMs >= 8);
  });
  await rm.unloadAll();
  freeBytes = GiB;
  await assert.rejects(rm.withGpuLease(image, () => assert.fail('must not run')), e => e.statusCode === 409);
});

test('HTTP lease release schedules idle eviction, and voice stages are numeric only', async t => {
  let unloads = 0;
  const hub = new TaskHub();
  const rm = createResourceManager({ taskHub: hub, idleMs: 10, unloadComfy: async () => { unloads++; return true; } });
  t.after(() => rm.close());
  const task = hub.create({ kind: 'audio' });
  const lease = await hub.acquire(task.id, { engine: 'voice' });
  await rm.prepareForEngineSwitch('voice', { task, leaseGeneration: lease.leaseGeneration, commitActive: true });
  hub.update(task.id, { voiceTiming: 'not valid' });
  assert.equal(task.speechMs, undefined);
  hub.update(task.id, { voiceTiming: '0,32,583,1' });
  assert.deepEqual(task.speechMs, { prepare: 0, load: 32, render: 583, encode: 1 });
  hub.release(task.id, lease.leaseGeneration);
  rm.clientReleased(lease.leaseGeneration);
  await sleep(40);
  assert.equal(unloads, 1);
});
