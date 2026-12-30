import {bindFixtureLoopback,reserveFixturePort} from './test-loopback-ports.mjs';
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
    now: () => Date.parse('2026-12-06T09:00:00Z'),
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

test('R4 + R2: unified QQ dispatch applies latest effective binding config and handles AGY/ST compaction & commands without leakage', async t => {
  const { once } = await import('node:events');
  const http = await import('node:http');
  const { buffer } = await import('node:stream/consumers');
  const { WebSocketServer } = await import('ws');
  const { fileURLToPath } = await import('node:url');
  const { setTimeout: wait } = await import('node:timers/promises');
  const { bindingId } = await import('../core.mjs');
  const { startQQServer } = await import('../server.mjs');

  const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
  const base = makeTempDir('tavern-r2-r4-');
  const storeDir = path.join(base, 'store');
  fs.mkdirSync(storeDir, { recursive: true });
  fs.writeFileSync(path.join(base, 'settings.json'), JSON.stringify({
    oai_settings: { chat_completion_source: 'custom', custom_model: 'gpt-inherited', deepseek_model: 'deepseek-v4-pro' },
    extension_settings: { courtyardWorkspace: {} },
  }));

  const mock = http.createServer();
  const sockets = new WebSocketServer({ server: mock });
  const outgoing = [];
  let messageId = 0;
  sockets.on('connection', socket => socket.on('message', raw => {
    const { action, params, echo } = JSON.parse(raw);
    if (action.startsWith('send_')) outgoing.push({ action, params });
    const data = action === 'get_login_info' ? { user_id: '10001' } : { message_id: String(outgoing.length) };
    socket.send(JSON.stringify({ echo, status: 'ok', data }));
  }));
  await bindFixtureLoopback(mock);

  const acpCalls = [];
  let failNextAcpCompact = false;
  let sessionSeq = 0;
  const fakeAcp = {
    generation: 1,
    alive: true,
    agentInfo: { name: 'MockACP' },
    async createSession(opts) {
      const id = `acp-${++sessionSeq}`;
      acpCalls.push({ op: 'createSession', id, modelId: opts.modelId, effort: opts.thoughtLevel, mcpCount: opts.mcpServers?.length || 0, systemPromptAppend: opts.systemPromptAppend || '' });
      return { sessionId: id, availableModels: [{ modelId: opts.modelId || 'gemini-4-neon-high', name: 'Mock Model' }] };
    },
    async setModel(id, modelId, effort) {
      acpCalls.push({ op: 'setModel', id, modelId, effort });
    },
    async prompt(id, blocks) {
      const text = blocks.filter(b => b.type === 'text').map(b => b.text).join('\n');
      const isSummary = /精炼为不超过|中文摘要|摘要正文/.test(text) && !/解释压缩/.test(text);
      acpCalls.push({ op: 'prompt', id, text, isSummary });
      if (isSummary && failNextAcpCompact) {
        failNextAcpCompact = false;
        throw Error('simulated compaction model failure');
      }
      if (isSummary) {
        return { stopReason:'end_turn', text: '浓缩摘要：保留了群成员甲与乙的共同约定。', usage: { used: 320 } };
      }
      return { stopReason:'end_turn', text: `AGY回复(${id}): ${text.slice(-24).replace(/\s+/g, ' ')}`, usage: { used: 1200 } };
    },
    async closeSession(id) { acpCalls.push({ op: 'closeSession', id }); },
    close() { this.alive = false; },
  };
  const fakeQuota = {
    config: { defaultModel: 'gemini-4-neon-high', groupEnabled: true },
    async refresh() {},
    evaluate: () => ({ allowed: true, tripped: false, reasons: [], summary: 'ok' }),
    snapshot: () => ({ checkedAt: Date.now(), config: { defaultModel: 'gemini-4-neon-high', groupEnabled: true }, gemini: { fiveHourPct: 90, weeklyPct: 90 } }),
    recordRuntimeQuotaError() {},
    updateConfig(p) { Object.assign(this.config, p); return this.snapshot(); },
  };

  let workerAlive = false;
  const authorizedProviders = [];
  const runtime = {
    root: repoRoot, base, data: base, source: base,
    characters: () => [{ file: 'role.png', name: '测试角色' }],
    provisionBinding() {},
    prepareAdapter() {},
    async prepareWorker() { workerAlive = true; },
    authorizeWorker(binding) {
      authorizedProviders.push(binding.source);
      if (!['custom', 'deepseek', 'inherit'].includes(binding.source)) throw Error('worker only supports custom/deepseek');
    },
    releaseWorker() {},
    alive: name => name === 'worker-browser' ? workerAlive : true,
    async stopAll() { workerAlive = false; },
  };

  let coordinator, url;
  const start = async () => {
    coordinator = startQQServer({
      runtime, port: await reserveFixturePort(),
      backend: { mode: 'local', onebotUrl: `ws://127.0.0.1:${mock.address().port}/` },
      workspaceFile: path.join(base, 'workspace.json'),
      oneBotOptions: { retryMs: 20, timeoutMs: 700 },
      monitorMs: 20, sendPacing: false,
      agyOptions: { client: fakeAcp, quota: fakeQuota },
    });
    await once(coordinator.server, 'listening');
    url = `http://127.0.0.1:${coordinator.server.address().port}`;
  };
  t.after(async () => {
    await coordinator?.close();
    sockets.close();
    await new Promise(resolve => mock.close(resolve));
    fs.rmSync(base, { recursive: true, force: true });
  });

  async function req(route, body, origin = 'http://127.0.0.1:8000') {
    const r = http.request(url + route, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
    });
    const reply = once(r, 'response');
    if (body !== undefined) r.end(JSON.stringify(body)); else r.end();
    const [res] = await reply;
    return { code: res.statusCode, body: JSON.parse((await buffer(res)).toString('utf8')) };
  }
  const call = async (route, body, origin) => {
    const r = await req(route, body, origin);
    assert.equal(r.code, 200, `${route} -> ${r.code} ${JSON.stringify(r.body)}`);
    return r.body;
  };
  const getState = () => call('/api/state');
  const set = async (route, values) => {
    const s = await getState();
    return call(route, { ...values, account: s.preferenceAccount, revision: s.revision });
  };
  const until = async (fn, pred) => {
    for (let i = 0; i < 120; i++) {
      const v = await fn();
      if (pred(v)) return v;
      await wait(20);
    }
    assert.fail('R2/R4 test wait timeout');
  };
  const inject = ({ type = 'private', target, sender = target, nickname = '用户', text, at = false }) => {
    const event = {
      self_id: 10001, message_id: ++messageId, post_type: 'message', message_type: type,
      user_id: Number(sender), group_id: Number(target),
      sender: { nickname },
      message: [...(at ? [{ type: 'at', data: { qq: '10001' } }] : []), { type: 'text', data: { text } }],
    };
    for (const sock of sockets.clients) if (sock.readyState === 1) sock.send(JSON.stringify(event));
  };

  await start();
  await call('/api/prepare', {});
  await until(getState, s => s.online);

  // Configure: Friend A (AGY, worker offline!), Group G1 (AGY, 64K default), Group G2 (AGY, isolated), Friend B (Work custom)
  const friendA = { kind: 'private', target: '20001', character: 'role.png', label: '好友A', enabled: true, source: 'agy', model: 'gemini-4-neon-high', effort: 'high', webSearch: true };
  const group1 = { kind: 'group', target: '30001', character: 'role.png', label: '测试群1', enabled: true, source: 'agy', model: 'gemini-4-neon-high', effort: 'medium' };
  const group2 = { kind: 'group', target: '30002', character: 'role.png', label: '测试群2', enabled: true, source: 'agy', model: 'gemini-4-neon-high', effort: 'medium' };
  const friendB = { kind: 'private', target: '20002', character: 'role.png', label: '好友B', enabled: true, source: 'custom', model: 'gpt-old', effort: 'low', voiceSpeed: 1, webSearch: true };
  await set('/api/binding', friendA);
  await set('/api/binding', group1);
  await set('/api/binding', group2);
  await set('/api/binding', friendB);
  await set('/api/enabled', { enabled: true });

  const idA = bindingId('private', '20001', '10001');
  const idG1 = bindingId('group', '30001', '10001');
  const idG2 = bindingId('group', '30002', '10001');
  const idB = bindingId('private', '20002', '10001');

  // --- R2 Part 1: AGY-only online (worker offline) -> group members share summary, button compact does NOT send to QQ ---
  workerAlive = false; // Simulate worker offline!
  const ctxBefore = await call(`/api/context?id=${idG1}`);
  assert.equal(ctxBefore.provider, 'agy');
  assert.equal(ctxBefore.canCompact, true, 'AGY context must be compactable even when ST worker is offline');
  assert.equal(ctxBefore.thresholdK, 64, 'group binding must keep 64K default threshold');

  const waitReplySettled = async expectedOutgoing => {
    await until(() => outgoing.length, n => n === expectedOutgoing);
    await until(getState, s => !s.queue.active && !s.jobs.some(j => ['working', 'sending'].includes(j.status)));
  };

  // Two different members talk in Group 1
  inject({ type: 'group', target: '30001', sender: '50001', nickname: '成员甲', text: '我们约定周五去露营', at: true });
  await waitReplySettled(1);
  inject({ type: 'group', target: '30001', sender: '50002', nickname: '成员乙', text: '我来带帐篷和咖啡', at: true });
  await waitReplySettled(2);

  // Trigger local management-page compact button for Group 1 (worker offline!)
  const outBeforeButtonCompact = outgoing.length;
  const compactRes = await call('/api/compact', { id: idG1 });
  assert.equal(compactRes.ok, true);
  await until(getState, s => !s.queue.active && s.jobs.find(j => j.id === compactRes.id)?.status === 'done');
  assert.equal(outgoing.length, outBeforeButtonCompact, 'management button /api/compact must NEVER send summary to QQ');

  // Group 1 reads the summary; Group 2 MUST NOT read Group 1's summary!
  const ctxG1 = await call(`/api/context?id=${idG1}`);
  const ctxG2 = await call(`/api/context?id=${idG2}`);
  assert.match(ctxG1.summary, /浓缩摘要/);
  assert.equal(ctxG2.summary, '');

  // Question "解释压缩上下文是什么" is NOT a compaction command -> goes to normal AGY reply
  const outBeforeQuestion = outgoing.length;
  inject({ type: 'private', target: '20001', text: '请解释压缩上下文是什么？' });
  await waitReplySettled(outBeforeQuestion + 1);
  assert.match(outgoing.at(-1).params.message[0].data.text, /AGY回复/);

  // Explicit "/compact" command from QQ user triggers unified AGY compaction and replies with summary result (no tools!)
  const acpCallsBeforeCmd = acpCalls.length;
  inject({ type: 'private', target: '20001', text: '/compact' });
  await waitReplySettled(outBeforeQuestion + 2);
  assert.match(outgoing.at(-1).params.message[0].data.text, /压缩/);
  const cmdCreateCalls = acpCalls.slice(acpCallsBeforeCmd).filter(c => c.op === 'createSession');
  assert.ok(cmdCreateCalls.every(c => c.mcpCount === 0), 'compaction must not attach image/voice/search MCP tools');

  // Compaction failure preserves previous summary and releases queue so next normal message succeeds!
  failNextAcpCompact = true;
  const failCompact = await call('/api/compact', { id: idG1 });
  await until(getState, s => !s.queue.active && s.jobs.find(j => j.id === failCompact.id)?.status === 'failed');
  assert.match((await call(`/api/context?id=${idG1}`)).summary, /浓缩摘要/, 'failed compaction must preserve prior summary');
  const outAfterFail = outgoing.length;
  inject({ type: 'group', target: '30001', sender: '50001', nickname: '成员甲', text: '压缩失败后还能正常聊吗', at: true });
  await waitReplySettled(outAfterFail + 1);

  // Restart preserves AGY summary on disk
  await call('/api/shutdown', {});
  await coordinator.close();
  coordinator = null;
  await start();
  await until(getState, s => s.online);
  assert.match((await call(`/api/context?id=${idG1}`)).summary, /浓缩摘要/, 'AGY summary must survive restart');

  // Web AGY context + compact endpoint shares the same AGY compaction service
  const webCompact = await call('/api/agy/compact', {
    sessionKey: 'web:role.png:chat-1',
    scope: '["web","role.png","chat-1"]',
    characterFile: 'role.png',
    modelId: 'gemini-4-neon-high',
    history: 'user 昨晚去看了极光\nassistant 极光很美',
    historyTotal: 2,
    historyIncluded: 2,
    force: true,
  });
  assert.equal(webCompact.changed, true);
  assert.equal(webCompact.through, 2);
  const webCtx = await call('/api/agy/context?sessionKey=' + encodeURIComponent('web:role.png:chat-1') + '&scope=' + encodeURIComponent('["web","role.png","chat-1"]') + '&characterFile=role.png');
  assert.match(webCtx.summary, /浓缩摘要/);
  assert.equal(webCtx.through, 2);

  // --- R4: Queued jobs pick up latest effective binding config (same-source, Work->AGY, AGY->DeepSeek, inherit, voiceSpeed, webSearch) ---
  workerAlive = true;
  await call('/worker/heartbeat', {}, 'http://127.0.0.1:8001');

  // 1) Queue 2 messages for Friend B (currently custom / gpt-old)
  inject({ type: 'private', target: '20002', text: '消息一：锁定旧模型' });
  inject({ type: 'private', target: '20002', text: '消息二：待切到新模型' });
  await until(getState, s => s.queue.waiting === 2);
  // Claim job 1 (worker takes custom / gpt-old)
  const job1 = (await call('/worker/next', {}, 'http://127.0.0.1:8001')).job;
  assert.equal(job1.binding.model, 'gpt-old');
  // Complete job 1 while paused so job 2 stays queued while we edit binding B!
  await call('/worker/complete', { id: job1.id, output: [{ type: 'text', text: '旧模型回复' }] }, 'http://127.0.0.1:8001');
  await until(getState, s => !s.queue.active && !s.jobs.some(j => ['working', 'sending'].includes(j.status)));
  // Update Friend B: same-source model change + voiceSpeed + disable webSearch
  await set('/api/binding', { ...friendB, model: 'gpt-5.4', voiceSpeed: 1.3, webSearch: false });
  const job2 = (await call('/worker/next', {}, 'http://127.0.0.1:8001')).job;
  assert.equal(job2.binding.model, 'gpt-5.4', 'queued job must pick up updated model on claim');
  assert.equal(job2.binding.voiceSpeed, 1.3);
  assert.equal(job2.binding.webSearch, false);
  await call('/worker/complete', { id: job2.id, output: [{ type: 'text', text: '新模型回复' }] }, 'http://127.0.0.1:8001');
  await until(getState, s => !s.queue.active && s.queue.waiting === 0 && !s.jobs.some(j => ['working', 'sending'].includes(j.status)));

  // 2) Cross-source Work (custom) -> AGY while queued!
  // Hold queue by pausing briefly or queuing behind a working job
  inject({ type: 'private', target: '20002', text: '占位消息' });
  inject({ type: 'private', target: '20002', text: '切换AGY后的消息' });
  await until(getState, s => s.queue.waiting === 2);
  const blocker = (await call('/worker/next', {}, 'http://127.0.0.1:8001')).job;
  // Finish blocker cleanly and wait for receipt + persist + run.current release before switching binding
  await call('/worker/complete', { id: blocker.id, output: [{ type: 'text', text: '占位完' }] }, 'http://127.0.0.1:8001');
  await until(getState, s => !s.queue.active && !s.jobs.some(j => ['working', 'sending'].includes(j.status)));
  // Switch Friend B from custom -> AGY BEFORE worker claims the second queued message!
  const outBeforeSwitchAgy = outgoing.length;
  await set('/api/binding', { ...friendB, source: 'agy', model: 'claude-opus-5-5-medium', effort: 'medium' });
  // Even if worker polls /worker/next, AGY must claim it and reply via AGY!
  assert.equal((await call('/worker/next', {}, 'http://127.0.0.1:8001')).job, null);
  await waitReplySettled(outBeforeSwitchAgy + 1);
  assert.match(outgoing.at(-1).params.message[0].data.text, /AGY回复/);

  // 3) Cross-source AGY -> DeepSeek while queued (and verify AGY compact never leaks to worker, DeepSeek goes to worker)
  await set('/api/binding', { ...friendB, source: 'custom', model: 'gpt-5.4' });
  inject({ type: 'private', target: '20002', text: '占位2' });
  inject({ type: 'private', target: '20001', text: 'A将在排队期间切到DeepSeek' });
  await until(getState, s => s.queue.waiting === 2);
  const blocker2 = (await call('/worker/next', {}, 'http://127.0.0.1:8001')).job;
  await call('/worker/complete', { id: blocker2.id, output: [{ type: 'text', text: '占位2完' }] }, 'http://127.0.0.1:8001');
  await until(getState, s => !s.queue.active && s.queue.waiting === 0 && !s.jobs.some(j => ['working', 'sending'].includes(j.status)));
  await set('/api/binding', { ...friendA, source: 'agy', model: 'gemini-4-neon-high' });
  await until(getState, s => s.queue.waiting === 0 && !s.queue.active);
  // Queue a custom job on B, claim it (blocks head!), then receive a message on A (AGY), then complete B with error so head is held? Even better:
  // Wait while B is active -> complete B fails -> B is held -> switch A from AGY to DeepSeek -> skip B -> worker claims A with DeepSeek!
  inject({ type: 'private', target: '20002', text: '阻挡队首' });
  await until(getState, s => s.queue.waiting === 1);
  const heldHead = (await call('/worker/next', {}, 'http://127.0.0.1:8001')).job;
  inject({ type: 'private', target: '20001', text: '原AGY现DeepSeek消息' });
  await until(getState, s => s.queue.waiting === 1);
  // Complete heldHead with partial output + error -> becomes 'held' (blocking queue, run.current=null so /api/binding is allowed!)
  await call('/worker/complete', { id: heldHead.id, output: [{ type: 'text', text: '原产物不重算' }], error: '模拟保留' }, 'http://127.0.0.1:8001');
  // Now switch Friend A from AGY -> DeepSeek AND switch Friend B from custom -> AGY (heldHead already has output, must NOT regenerate!)
  await set('/api/binding', { ...friendA, source: 'deepseek', model: 'deepseek-v4-pro', effort: 'high' });
  await set('/api/binding', { ...friendB, source: 'agy', model: 'gemini-4-neon-high' });
  // Resend heldHead -> must send its original '原产物不重算' output without regenerating!
  const outBeforeResend = outgoing.length;
  await call('/api/resend', { id: heldHead.id });
  assert.equal(outgoing.length, outBeforeResend + 1);
  assert.equal(outgoing.at(-1).params.message[0].data.text, '原产物不重算');
  // Now Friend A's queued message (received when A was AGY) is at the head -> worker claims it with DeepSeek!
  const claimedDS = (await call('/worker/next', {}, 'http://127.0.0.1:8001')).job;
  assert.ok(claimedDS, 'AGY -> DeepSeek queued job must be claimed by worker');
  assert.equal(claimedDS.binding.id, idA);
  assert.equal(claimedDS.binding.source, 'deepseek');
  assert.equal(claimedDS.binding.model, 'deepseek-v4-pro');
  await call('/worker/complete', { id: claimedDS.id, output: [{ type: 'text', text: 'DeepSeek回复' }] }, 'http://127.0.0.1:8001');
});
