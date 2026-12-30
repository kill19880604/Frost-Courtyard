import {reserveFixturePort} from './test-loopback-ports.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCodexQuotaGuard, readLocalCodexQuota } from '../../gateway/quota.mjs';
import { createGateway } from '../../gateway/server.mjs';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-quota-check-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('unbound local quota is informational, disabling it purges persisted fallback even across restart', async t => {
  const directory = fixture(t);
  const opts = { configFile: path.join(directory, 'codex-config.json'), account: () => 'A',
    fetchUsage: async () => ({ source: 'codex-session-cache', fiveHourPct: 1, weeklyPct: 3 }) };
  const quota = createCodexQuotaGuard(opts);
  await quota.refresh();
  assert.equal(quota.evaluate().referenceOnly, true);
  assert.equal(quota.assertAllowed().fiveHourPct, 1);
  quota.updateConfig({ readLocalCodexCache: false });
  assert.equal(quota.evaluate().fiveHourPct, null);
  const reloaded = createCodexQuotaGuard(opts);
  await reloaded.refresh({ force: true });
  assert.equal(reloaded.assertAllowed().source, '');
  assert.equal(reloaded.config.readLocalCodexCache, false);
});

test('per-account cold restore, manual policy and runtime cooldown stay independent of stale local data', async t => {
  let id = 'A', clock = Date.now();
  const opts = { configFile: path.join(fixture(t), 'codex-config.json'), account: () => id, now: () => clock,
    fetchUsage: async () => ({ source: 'codex-session-cache', fiveHourPct: 98 }) };
  const quota = createCodexQuotaGuard(opts);
  quota.observeHeaders({ 'x-codex-primary-used-percent': '99', 'x-codex-primary-reset-after-seconds': '60' });
  await quota.refresh({ force: true });
  assert.throws(() => quota.assertAllowed(), /1%/);
  id = 'B';
  assert.equal(quota.assertAllowed().fiveHourPct, null);
  quota.recordRuntimeQuotaError();
  id = 'A';
  assert.deepEqual(quota.evaluate().reasons, ['5h']);
  clock += 61000;
  assert.equal(quota.assertAllowed().fiveHourPct, null);
  id = 'B';
  assert.deepEqual(createCodexQuotaGuard(opts).evaluate().reasons, ['runtime_limit']);
  quota.updateConfig({ manualFuse: true });
  id = 'A';
  assert.deepEqual(quota.evaluate().reasons, ['manual']);
});

test('health and select work during stalled quota warmup, coalescing refresh and dropping late A response', { timeout: 5000 }, async t => {
  const directory = fixture(t);
  fs.writeFileSync(path.join(directory, 'codex-config.json'), JSON.stringify({readLocalCodexCache:false}));
  const a = Promise.withResolvers(), b = Promise.withResolvers();
  const requests = [];
  const profiles = Object.fromEntries(['A', 'B'].map(client_id => [client_id, { client_id, access_token: 'fixture' }]));
  const store = { data: { profiles, active: 'A' }, active() { return profiles[this.data.active]; },
    save: async () => {}, async logout() { this.data.active = ''; return true; },
    api(route, {signal}) {
      assert.equal(route, '/models');
      assert.ok(signal);
      requests.push(this.data.active);
      return this.data.active === 'A' ? a.promise : b.promise;
    } };
  const { server, quota, adminToken } = await createGateway({ store, directory, port: await reserveFixturePort() });
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  const admin = route => fetch(base + '/admin/' + route, { method: 'POST', headers: { 'x-admin-token': adminToken }, body: '{"clientId":"B"}' });
  assert.equal((await (await fetch(base + '/health')).json()).status, 'ok');
  const old = quota.refresh({ force: true });
  assert.equal((await admin('select')).status, 200);
  b.resolve(new Response('{}', {headers:{'x-codex-primary-used-percent':'20'}}));
  await quota.refresh({ force: true });
  a.resolve(new Response('{}', {headers:{'x-codex-primary-used-percent':'99'}}));
  await old;
  assert.deepEqual(requests, ['A','B']);
  assert.equal(quota.assertAllowed().fiveHourPct, 80);
  assert.equal((await admin('logout')).status, 200);
  assert.equal(quota.evaluate().fiveHourPct, null);
});

test('bounded recent log tail tolerates a truncated record and ignores an earlier stale reading', async t => {
  const sessionsDir = fixture(t);
  const line = used_percent => JSON.stringify({payload:{rate_limits:{primary:{used_percent}}}});
  const file = path.join(sessionsDir, 'sample.jsonl');
  fs.writeFileSync(file, line(95) + '\n' + 'x'.repeat(600000));
  assert.equal(await readLocalCodexQuota({ sessionsDir }), null);
  fs.appendFileSync(file, '\n' + line(32));
  assert.equal((await readLocalCodexQuota({ sessionsDir })).fiveHourPct, 68);
});
