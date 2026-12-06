import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import WebSocket from 'ws';
import { loadBackend, AccountControl } from '../backend.mjs';
import { OneBot } from '../onebot.mjs';
import { acceptMessage, parseShareCard, validateBinding } from '../core.mjs';
import { OWNER_MEMORY_SCOPE, recallFacts, tokenizeBM25 } from '../../workspace/bm25.mjs';
import { WorkspaceStore } from '../../workspace/store.mjs';
import { createAgyQuotaGuard, parseAgyUsagePayload } from '../../agy/quota.mjs';
import { AgyAcpClient } from '../../agy/acp-client.mjs';
import { resolveEndpoints } from '../../config/endpoints.mjs';
import { resolveTavernPaths } from '../../config/paths.mjs';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('NapCatQQ backend config supports reverse WS, tokenFile, and Scheme-B launcher metadata', t => {
  const dir = makeTempDir('tavern-napcat-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'qq.token'), 'napcat-secret-token-123\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'backend.json'), JSON.stringify({
    mode: 'napcat',
    transport: 'reverse',
    onebotUrl: 'ws://127.0.0.1:19192/onebot/v11/ws',
    tokenFile: 'qq.token',
    napcat: {
      autoStart: true,
      exe: 'NapCatWinBootMain.exe',
      webuiUrl: 'http://127.0.0.1:6099/webui',
    },
  }));

  const backend = loadBackend(dir, {});
  assert.equal(backend.mode, 'napcat');
  assert.equal(backend.provider, 'napcat');
  assert.equal(backend.transport, 'reverse');
  assert.equal(backend.token, 'napcat-secret-token-123');
  assert.equal(backend.napcat.autoStart, true);
  assert.equal(backend.napcat.webuiUrl, 'http://127.0.0.1:6099/webui');

  const control = new AccountControl(backend, backend.token, { online: false }, () => false);
  return control.request('/api/status').then(status => {
    assert.equal(status.backend, 'napcat-onebot');
    assert.equal(status.transport, 'reverse');
    assert.equal(status.managedLogin, false);
    assert.equal(status.tokenConfigured, true);
  });
});

test('OneBot Reverse WebSocket enforces token auth, logs in via get_login_info, and forwards notices', async t => {
  const port = 29192 + Math.floor(Math.random() * 1000);
  const url = `ws://127.0.0.1:${port}/onebot/v11/ws`;
  const received = [];
  const notices = [];
  const bot = new OneBot('secret-xyz', evt => received.push(evt), {
    url,
    transport: 'reverse',
    onNotice: evt => notices.push(evt),
    timeoutMs: 2000,
  });
  t.after(() => bot.stop());
  bot.connect();

  // Unauthorized client must be rejected with 1008
  const bad = new WebSocket(url, { headers: { Authorization: 'Bearer wrong-token' } });
  const badClose = await new Promise(resolve => bad.once('close', code => resolve(code)));
  assert.equal(badClose, 1008);

  // Authorized NapCat client connects and answers get_login_info
  const good = new WebSocket(url, { headers: { Authorization: 'Bearer secret-xyz' } });
  t.after(() => { try { good.close(); } catch {} });
  await new Promise((resolve, reject) => {
    good.once('error', reject);
    good.on('message', raw => {
      const req = JSON.parse(raw.toString('utf8'));
      if (req.action === 'get_login_info') {
        good.send(JSON.stringify({ echo: req.echo, status: 'ok', retcode: 0, data: { user_id: 987654321 } }));
        resolve();
      }
    });
  });

  for (let i = 0; i < 40 && !bot.online; i++) await new Promise(r => setTimeout(r, 25));
  assert.equal(bot.online, true);
  assert.equal(bot.account, '987654321');

  good.send(JSON.stringify({ post_type: 'notice', notice_type: 'group_ban', sub_type: 'ban', group_id: 55555, user_id: 987654321, duration: 300 }));
  good.send(JSON.stringify({ post_type: 'message', message_type: 'private', user_id: 11111, self_id: 987654321, message_id: 'm1', message: [{ type: 'text', data: { text: '你好' } }] }));
  await new Promise(r => setTimeout(r, 50));
  assert.equal(notices.length, 1);
  assert.equal(notices[0].notice_type, 'group_ban');
  assert.equal(received.length, 1);
});

test('QQ core ignores @all announcements, parses JSON/XML share cards, and defaults group contextK to 64', () => {
  const groupBinding = validateBinding({ kind: 'group', target: '123456', character: 'role.png', source: 'agy', model: 'gemini-4-neon-high', enabled: true });
  assert.equal(groupBinding.source, 'agy');
  assert.equal(groupBinding.contextK, 64);

  const privateBinding = validateBinding({ kind: 'private', target: '123456', character: 'role.png', source: 'agy', enabled: true });
  assert.equal(privateBinding.contextK, 256);

  // @all must NOT trigger reply even if self is mentioned
  const atAllEvent = {
    post_type: 'message', message_type: 'group', group_id: 123456, user_id: 999999, self_id: 888888, message_id: '101',
    message: [
      { type: 'at', data: { qq: 'all' } },
      { type: 'at', data: { qq: '888888' } },
      { type: 'text', data: { text: '全体通知' } },
    ],
  };
  assert.equal(acceptMessage(atAllEvent, { enabled: true, bindings: [groupBinding] }), null);

  // JSON share card is extracted as readable text
  const cardText = parseShareCard({
    type: 'json',
    data: {
      data: JSON.stringify({
        prompt: '[QQ小程序]哔哩哔哩',
        meta: { detail_1: { title: '不用羡慕DSH养鱼', desc: 'AGY 也能养猫了', qqdocurl: 'https://b23.tv/demo' } },
      }),
    },
  });
  assert.match(cardText, /分享卡片/);
  assert.match(cardText, /不用羡慕DSH养鱼/);
  assert.match(cardText, /b23\.tv\/demo/);

  const cardMsg = acceptMessage({
    post_type: 'message', message_type: 'group', group_id: 123456, user_id: 999999, self_id: 888888, message_id: '102',
    message: [
      { type: 'at', data: { qq: '888888' } },
      { type: 'json', data: { data: JSON.stringify({ meta: { news: { title: '霜庭更新日志', desc: '反向 WS 上线', jumpUrl: 'https://example.com' } } }) } },
    ],
  }, { enabled: true, bindings: [groupBinding] });
  assert.ok(cardMsg);
  assert.match(cardMsg.text, /霜庭更新日志/);
});

test('AGY dual quota fuse trips independently on 5h limit OR weekly limit OR manual switch', async t => {
  const dir = makeTempDir('tavern-agy-quota-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let mockPayload = {
    status: 'SUCCESS',
    command: {
      name: 'usage',
      data: {
        groups: [
          {
            name: 'Gemini Models',
            buckets: [
              { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.85, reset_time: '2026-12-13T09:00:00Z' },
              { id: 'gemini-5h', window: '5h', remaining_fraction: 0.50, reset_time: '2026-12-06T14:00:00Z' },
            ],
          },
          {
            name: 'Claude and GPT models',
            buckets: [
              { id: '3p-weekly', window: 'weekly', remaining_fraction: 1.0, reset_time: '1970-01-01T00:00:00Z' },
              { id: '3p-5h', window: '5h', remaining_fraction: 1.0, reset_time: '1970-01-01T00:00:00Z' },
            ],
          },
        ],
      },
    },
  };

  const guard = createAgyQuotaGuard({
    configFile: path.join(dir, 'agy-config.json'),
    execUsage: async () => parseAgyUsagePayload(mockPayload),
    cacheTtlMs: 0,
  });

  await guard.refresh({ force: true });
  assert.equal(guard.evaluate('gemini-4-neon-high').allowed, true);

  // Trigger ONLY 5h limit (weekly still 85%) -> MUST fuse
  mockPayload.command.data.groups[0].buckets[1].remaining_fraction = 0.08;
  await guard.refresh({ force: true });
  const trip5h = guard.evaluate('gemini-4-neon-high');
  assert.equal(trip5h.allowed, false);
  assert.equal(trip5h.tripped, true);
  assert.deepEqual(trip5h.reasons, ['5h']);
  // Third-party group (Claude) unaffected
  assert.equal(guard.evaluate('claude-opus-5-5-medium').allowed, true);

  // Trigger ONLY weekly limit (5h recovered to 80%) -> MUST fuse
  mockPayload.command.data.groups[0].buckets[1].remaining_fraction = 0.80;
  mockPayload.command.data.groups[0].buckets[0].remaining_fraction = 0.12;
  await guard.refresh({ force: true });
  const tripWeekly = guard.evaluate('gemini-4-neon-high');
  assert.equal(tripWeekly.allowed, false);
  assert.deepEqual(tripWeekly.reasons, ['weekly']);

  // Both recover -> automatically allowed again
  mockPayload.command.data.groups[0].buckets[0].remaining_fraction = 0.60;
  await guard.refresh({ force: true });
  assert.equal(guard.evaluate('gemini-4-neon-high').allowed, true);

  // Manual fuse switch overrides even healthy quota
  guard.updateConfig({ manualFuse: true });
  assert.equal(guard.evaluate('gemini-4-neon-high').allowed, false);
  assert.equal(guard.evaluate('claude-opus-5-5-medium').allowed, false);
  guard.updateConfig({ manualFuse: false });
  assert.equal(guard.evaluate('gemini-4-neon-high').allowed, true);
});

test('AgyAcpClient streams ACP session/prompt and enforces tavern_only permission policy', async t => {
  const permissionChoices = [];
  const fakeSpawn = () => {
    const proc = new EventEmitter();
    proc.stdin = new PassThrough();
    proc.stdout = new PassThrough();
    proc.stderr = new PassThrough();
    proc.exitCode = null;
    proc.killed = false;
    proc.kill = () => { proc.killed = true; proc.exitCode = 0; proc.emit('exit', 0, null); };

    let buf = '';
    proc.stdin.setEncoding('utf8');
    proc.stdin.on('data', chunk => {
      buf += chunk;
      const lines = buf.split('\n');
      buf = lines.pop() || '';
      for (const line of lines) {
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        if (msg.method === 'initialize') {
          proc.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentInfo: { name: 'Mock ACP', version: '1.0' } } }) + '\n');
        } else if (msg.method === 'session/new') {
          proc.stdout.write(JSON.stringify({
            jsonrpc: '2.0', id: msg.id,
            result: { sessionId: 'sess-1', models: { availableModels: [{ modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon' }] } },
          }) + '\n');
        } else if (msg.method === 'session/set_model') {
          proc.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\n');
        } else if (msg.method === 'session/prompt') {
          // Ask permission for a dangerous shell tool (must be denied) and a tavern MCP tool (must be allowed)
          proc.stdout.write(JSON.stringify({
            jsonrpc: '2.0', id: 901, method: 'session/request_permission',
            params: { sessionId: 'sess-1', toolCall: { title: 'run_shell_command' }, options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }] },
          }) + '\n');
          proc.stdout.write(JSON.stringify({
            jsonrpc: '2.0', id: 902, method: 'session/request_permission',
            params: { sessionId: 'sess-1', toolCall: { title: 'tavern_memory_recall' }, options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }] },
          }) + '\n');
          proc.stdout.write(JSON.stringify({
            jsonrpc: '2.0', method: 'session/update',
            params: { sessionId: 'sess-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '星辉' } } },
          }) + '\n');
          proc.stdout.write(JSON.stringify({
            jsonrpc: '2.0', method: 'session/update',
            params: { sessionId: 'sess-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '猫娘就位' } } },
          }) + '\n');
          proc.stdout.write(JSON.stringify({
            jsonrpc: '2.0', method: 'session/update',
            params: { sessionId: 'sess-1', update: { sessionUpdate: 'usage_update', used: 2048, size: 1048576 } },
          }) + '\n');
          setTimeout(() => {
            proc.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn', usage: { totalTokens: 2048 } } }) + '\n');
          }, 20);
        } else if (msg.id === 901 || msg.id === 902) {
          permissionChoices.push({ id: msg.id, optionId: msg.result?.outcome?.optionId });
        }
      }
    });
    return proc;
  };

  const client = new AgyAcpClient({ spawnFn: fakeSpawn });
  t.after(() => client.close());
  const session = await client.createSession({ modelId: 'gemini-4-neon-high', permissionPolicy: 'tavern_only' });
  const chunks = [];
  const res = await client.prompt(session.sessionId, [{ type: 'text', text: '你好' }], { onChunk: c => chunks.push(c) });

  assert.equal(res.text, '星辉猫娘就位');
  assert.deepEqual(chunks, ['星辉', '猫娘就位']);
  assert.equal(res.usage.used, 2048);
  assert.deepEqual(permissionChoices, [
    { id: 901, optionId: 'deny' },
    { id: 902, optionId: 'allow' },
  ]);
});

test('CJK bigram BM25 recalls relevant memories and keeps owner scope isolated from QQ groups', async t => {
  const dir = makeTempDir('tavern-bm25-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.ok(tokenizeBM25('霜庭酒馆蓝紫星芒').includes('霜庭'));

  const facts = [
    { id: '1', text: '主人最喜欢的异瞳猫娘皮肤是粉金双色，常驻反重力右下角。' },
    { id: '2', text: '周三晚上要提交分布式系统课程作业。' },
    { id: '3', text: 'MossYume 5B 推荐参数是 30 步 CFG 4.0 er_sde beta。' },
  ];
  const hits = recallFacts(facts, '粉金异瞳猫娘图标', { limit: 2 });
  assert.equal(hits[0].id, '1');

  const store = new WorkspaceStore(path.join(dir, 'workspace.json'));
  await store.setMemory(OWNER_MEMORY_SCOPE, { revision: 0, facts: [{ text: '主人私密偏好' }] });
  assert.equal(store.memory(OWNER_MEMORY_SCOPE).facts.length, 1);
  assert.equal(store.memory('["qq","111111","group-x"]').facts.length, 0);
});

test('Centralized endpoints and TAVERN_DATA_DIR path separation support custom overrides cleanly', () => {
  const defaults = resolveEndpoints({});
  assert.equal(defaults.bridgePort, 9190);
  assert.equal(defaults.comfyUrl, 'http://127.0.0.1:8188');
  assert.equal(defaults.onebotReverseUrl, 'ws://127.0.0.1:9192/onebot/v11/ws');

  const custom = resolveEndpoints({ TAVERN_BRIDGE_PORT: '19190', TAVERN_COMFY_URL: 'http://127.0.0.1:18188' });
  assert.equal(custom.bridgeUrl, 'http://127.0.0.1:19190');
  assert.equal(custom.comfyUrl, 'http://127.0.0.1:18188');

  const root = path.resolve('/fake/tavern');
  const legacyPaths = resolveTavernPaths({ root, env: {} });
  assert.equal(legacyPaths.customDataDir, null);
  assert.equal(legacyPaths.workspaceFile, path.join(root, 'tavern-kit', 'data', 'workspace.json'));

  const separated = resolveTavernPaths({ root, env: { TAVERN_DATA_DIR: '/fake/userdata' } });
  assert.equal(separated.customDataDir, path.resolve('/fake/userdata'));
  assert.equal(separated.workspaceFile, path.join(path.resolve('/fake/userdata'), 'data', 'workspace.json'));
  assert.equal(separated.qqStoreDir, path.join(path.resolve('/fake/userdata'), 'qq-store'));
});
