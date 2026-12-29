import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadBackend, AccountControl } from '../backend.mjs';

function fixture(t, config) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tavern-backend-'));
  const file = path.join(base, 'backend.json'); if (config) fs.writeFileSync(file, JSON.stringify(config));
  t.after(() => { if (fs.existsSync(file)) fs.unlinkSync(file); fs.rmdirSync(base); }); return base;
}
test('default backend preserves the local endpoint and a separate media-tools directory', t => {
  const base = fixture(t), backend = loadBackend(base, {});
  assert.equal(backend.mode, 'local'); assert.equal(backend.onebotUrl, 'ws://127.0.0.1:9192/');
  assert.equal(backend.mediaDir, path.join(base, 'media-tools'));
});
test('external LLBot uses an explicit OneBot boundary without inheriting local login endpoints', async t => {
  const backend = loadBackend(fixture(t, { mode: 'external', onebotUrl: 'ws://127.0.0.1:6700/onebot' }), {});
  const bot = { online: true }, control = new AccountControl(backend, 'test', bot, () => false, () => assert.fail('must not call local gateway'));
  assert.equal((await control.request('/api/status')).managedLogin, false);
  await assert.rejects(control.request('/api/login', { method: 'qr' }), /LLBot 自身管理/);
});
test('local control parameters can be configured without changing frontend API requests', async t => {
  const backend = loadBackend(fixture(t, { controlUrl: 'http://127.0.0.1:19191' }), {});
  const control = new AccountControl(backend, 'secret-test', {}, () => true, async (url, options) => {
    assert.equal(url, 'http://127.0.0.1:19191/api/status'); assert.equal(options.headers.Origin, 'http://127.0.0.1:19191');
    assert.equal(options.headers.Authorization, 'Bearer secret-test'); return Response.json({ connected: true });
  });
  assert.equal((await control.request('/api/status')).connected, true);
});
test('old upstream selector explicitly maps to external mode, and invalid transport is rejected', t => {
  const base = fixture(t); assert.equal(loadBackend(base, { TAVERN_QQ_BACKEND: 'upstream' }).mode, 'external');
  for (const value of ['http://127.0.0.1:6700/', 'ws://127.0.0.1:6700/api', 'ws://127.0.0.1:6700/event']) {
    assert.throws(() => loadBackend(base, { TAVERN_QQ_BACKEND: 'external', TAVERN_QQ_ONEBOT_URL: value }));
  }
});

test('third-party adapters do not inherit LLBot control links or disclose the access token', async t => {
  const backend = loadBackend(fixture(t, { mode: 'external', provider: 'custom', transport: 'reverse' }), {});
  const control = new AccountControl(backend, 'local-fixture', { online: false }, () => false);
  const info = await control.request('/api/status');
  assert.equal(info.webuiUrl, '');
  assert.equal(info.tokenConfigured, true);
  assert.equal(info.managedLogin, false);
  assert.doesNotMatch(JSON.stringify(info), /LLBot|local-fixture|local-…/);
  await assert.rejects(control.request('/api/login'), /外部 OneBot/);
});
