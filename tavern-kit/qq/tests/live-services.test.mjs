import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCodexRateHeaders, parseCodexUsagePayload, createCodexQuotaGuard } from '../../gateway/quota.mjs';
import { parseAgyUsagePayload, createAgyQuotaGuard } from '../../agy/quota.mjs';
import { createAgentRoutes } from '../../agent/routes.mjs';

test('QQ tool checks resolve inheritance, reject unavailable providers before enqueue and never edit bindings', async () => {
  const binding = Object.freeze({ id: 'local', source: 'inherit', model: '' });
  let keyed = false;
  const jobs = [];
  const { handle } = createAgentRoutes({
    state: { bindings: [binding] }, getAgent: () => null, json() {},
    resolveEffectiveBinding: b => ({ ...b, source: 'agy' }), hasDeepSeekKey: () => keyed,
    getDiagnostics: () => ({ start: b => jobs.push(b) }),
  });
  const run = testModel => handle({ method: 'POST' }, {}, { pathname: '/api/agent/test' }, { id: binding.id, testModel });
  await assert.rejects(run(''), /选择 DeepSeek/);
  await assert.rejects(run('deepseek-flash'), /配置 DeepSeek/);
  assert.equal(jobs.length, 0);
  keyed = true;
  await run('deepseek-flash');
  assert.equal(jobs[0].source, 'deepseek');
  assert.equal(binding.source, 'inherit');
});

test('Request counts are not subscription quota, and a weekly-only plan has no 5h reading', () => {
  assert.equal(parseCodexRateHeaders({ 'x-ratelimit-remaining-requests': '12', 'x-ratelimit-limit-requests': '100' }), null);
  const snap = parseCodexRateHeaders({ 'x-codex-primary-used-percent': '8', 'x-codex-primary-window-minutes': '10080' });
  assert.equal(snap.weeklyPct, 92);
  assert.equal(snap.fiveHourPct, null);
  assert.equal(parseCodexUsagePayload({ primary_window: { limit_window_seconds: 86400, used_percent: 20 } }), null);
});

test('Missing subscription observation retains the old reading with an explicit warning', async () => {
  let value = { fiveHourPct: 45, source: 'codex-headers' };
  const guard = createCodexQuotaGuard({ account: () => 'test', fetchUsage: async () => value });
  await guard.refresh();
  value = null;
  await guard.refresh({ force: true });
  assert.equal(guard.snapshot().codex.fiveHourPct, 45);
  assert.match(guard.snapshot().lastError, /上次/);
});

test('AGY never duplicates a lone provider or converts missing buckets to zero', () => {
  const usage = parseAgyUsagePayload({ groups: [{ name: 'Claude', buckets: [
    { window: 'weekly', remaining_fraction: null }, { window: '5h', remaining_fraction: 0.8 },
  ] }] });
  assert.equal(usage.gemini.fiveHourPct, null);
  assert.equal(usage.thirdParty.fiveHourPct, 80);
  assert.equal(usage.thirdParty.weeklyPct, null);
  assert.throws(() => parseAgyUsagePayload({ groups: [] }), /分组/);
});

test('AGY refreshes across reset and retains the previous snapshot on CLI failure', async () => {
  let clock = Date.now(), count = 0;
  const guard = createAgyQuotaGuard({ now: () => clock, execUsage: async () => {
    count++;
    if (count === 2) throw Error('unavailable');
    return { gemini: { fiveHourPct: 50, fiveHourReset: new Date(clock + 200).toISOString() } };
  } });
  await guard.refresh();
  clock += 400;
  await guard.refresh();
  assert.equal(guard.snapshot().gemini.fiveHourPct, null);
  assert.equal(guard.snapshot().gemini.lastKnown.fiveHourPct, 50);
  assert.equal(guard.snapshot().gemini.fiveHourFreshness, 'expired');
  assert.equal(guard.snapshot().lastError, 'unavailable');
});
