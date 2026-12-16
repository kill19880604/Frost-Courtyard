import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { AgyAcpClient } from '../../agy/acp-client.mjs';
import { createAgyService } from '../../agy/service.mjs';

function processStub() {
  return Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    exitCode: null, killed: false, kill() { this.killed = true; },
  });
}

test('a late exit cannot cancel the replacement ACP handshake or reuse its model list', async t => {
  const children = [];
  const client = new AgyAcpClient({ spawnFn: () => {
    const child = processStub();
    children.push(child);
    return child;
  }, initTimeoutMs: 500 });
  t.after(() => client.close());
  const first = client.ensureReady();
  children[0].stdin.emit('error', Error('broken pipe'));
  await assert.rejects(first, /broken pipe/);
  const next = [client.ensureReady(), client.ensureReady()];
  assert.equal(children.length, 2);
  const request = JSON.parse(children[1].stdin.read());
  children[0].emit('exit', 1);
  children[0].stdout.write('invalid fragment');
  children[1].stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { agentInfo: { name: 'second' } } }) + '\n');
  for (const info of await Promise.all(next)) assert.equal(info.name, 'second');
  assert.ok(client.alive);
});

test('an unresponsive ACP child is stopped on initialization timeout', async () => {
  const child = processStub();
  const client = new AgyAcpClient({ spawnFn: () => child, initTimeoutMs: 15 });
  await assert.rejects(client.ensureReady(), /超时/);
  assert.equal(child.killed, true);
  assert.equal(client.pending.size, 0);
});

test('recheck failure invalidates verified cache and restart rebuilds the conversation', async t => {
  const turns = [];
  let count = 0;
  const client = {
    generation: 1, alive: true, close() {}, async closeSession() {},
    async createSession() {
      if (!this.alive) throw Error('offline');
      return { sessionId: ++count, availableModels: [{ modelId: 'test' }] };
    },
    async prompt(id) { turns.push(id); return { text: 'ok' }; },
  };
  const service = createAgyService({
    root: process.cwd(), client, json: (res, code, data) => { res.body = data; },
    workspaceStore: { memory: () => ({ facts: [] }) },
    quota: { config: { defaultModel: 'test' }, refresh: async () => {}, evaluate: () => ({ allowed: true }), snapshot: () => ({}) },
  });
  t.after(() => service.close());
  const probe = async () => {
    const res = {};
    await service.handleHttp({ method: 'GET' }, res, new URL('http://localhost/api/agy/models?refresh=1'));
    return res.body.verified;
  };
  const turn = () => service.runTurn({ sessionKey: 'web:a', text: 'test' });
  assert.equal(await probe(), true);
  await turn();
  client.alive = false;
  assert.equal(await probe(), false);
  client.alive = true;
  client.generation++;
  assert.equal(await probe(), true);
  await turn();
  assert.deepEqual(turns, [2, 4]);
});