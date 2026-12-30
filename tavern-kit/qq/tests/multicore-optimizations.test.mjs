import {bindFixtureLoopback} from './test-loopback-ports.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

import { parseWorkspaceWorkers } from '../../workspace/media-scan-core.mjs';
import { createWorkspaceService } from '../../workspace/service.mjs';
import { WorkspaceStore } from '../../workspace/store.mjs';
import { parseThumbnailWorkers } from '../../../SillyTavern/src/endpoints/thumbnail-core.js';
import { claimNext, queueHead, sendSegments } from '../queue.mjs';
import { TaskHub } from '../../tasks/hub.mjs';
import { createResourceManager } from '../../core/resource-manager.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const ST_ROOT = path.join(REPO_ROOT, 'SillyTavern');

function makeTempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function buildSyntheticWorkspace(dir, { large = false, uniqueCount = 0 } = {}) {
  const webData = path.join(dir, 'web-data', 'default-user');
  const qqData = path.join(dir, 'qq-data', 'default-user');
  fs.mkdirSync(path.join(webData, 'groups'), { recursive: true });
  fs.mkdirSync(path.join(webData, 'group chats'), { recursive: true });
  fs.mkdirSync(path.join(webData, 'chats', 'HeroA'), { recursive: true });
  fs.mkdirSync(path.join(webData, 'chats', 'HeroB'), { recursive: true });
  fs.mkdirSync(path.join(webData, 'chats', 'Edge'), { recursive: true });
  fs.mkdirSync(path.join(qqData, 'chats', 'qq'), { recursive: true });

  fs.writeFileSync(path.join(webData, 'groups', 'g1.json'), JSON.stringify({
    id: 'grp-1', name: '合成群', chat_id: 'group_1', chats: ['group_1'],
  }), 'utf8');

  const writeChat = (file, rows, { crlf = false, noTrailingLf = true } = {}) => {
    const eol = crlf ? '\r\n' : '\n';
    fs.writeFileSync(file, rows.join(eol) + (noTrailingLf ? '' : eol), 'utf8');
    return file;
  };

  if (uniqueCount > 0) {
    const perFile = Math.ceil(uniqueCount / 4);
    for (let f = 0; f < 4; f++) {
      const rows = [JSON.stringify({ user_name: 'U', character_name: `Uniq${f}`, chat_metadata: {} })];
      const start = f * perFile;
      const end = Math.min(uniqueCount, start + perFile);
      for (let i = start; i < end; i++) {
        rows.push(JSON.stringify({
          name: `Uniq${f}`, is_user: false, send_date: new Date(1797600000000 + i * 1000).toISOString(),
          mes: `唯一素材记录-${i}-${'填充文本'.repeat(12)}`,
          extra: { media: [{ type: 'image', url: `/user/images/uniq_${i}.png`, title: `u-${i}`, source: 'generated' }] },
        }));
      }
      const chatDir = path.join(webData, 'chats', `Uniq${f}`);
      fs.mkdirSync(chatDir, { recursive: true });
      writeChat(path.join(chatDir, `chat_${f}.jsonl`), rows, { noTrailingLf: true });
    }
    return { webData, qqData };
  }

  const count = large ? 2400 : 12;
  const heroARows = [JSON.stringify({ user_name: 'U', character_name: 'HeroA', chat_metadata: {} })];
  const heroBRows = [JSON.stringify({ user_name: 'U', character_name: 'HeroB', chat_metadata: {} })];
  for (let i = 0; i < count; i++) {
    const pad = large ? '合成记录'.repeat(30) : '短';
    heroARows.push(JSON.stringify({
      name: i % 2 === 0 ? 'U' : 'HeroA',
      is_user: i % 2 === 0,
      send_date: new Date(1797600000000 + i * 1000).toISOString(),
      mes: `A-${i}-${pad}`,
      extra: i % 3 === 0 ? {
        media: [
          { type: 'image', url: `/user/images/a_${i % 40}.png`, title: `t-${i}` },
          { type: 'image', url: `/user/images/vis_${i}.png`, vision_input: true },
        ],
        ...(i === 0 ? { cw_recipe: { model: 'anima-2b', seed: 42 } } : {}),
        ...(i === 6 ? { image: '/user/images/legacy_a.png', image_swipes: ['/user/images/swipe_a.png', '/user/images/a_0.png'] } : {}),
      } : {},
    }));
    heroBRows.push(JSON.stringify({
      name: 'HeroB',
      is_user: false,
      send_date: new Date(1797605000000 + i * 1000).toISOString(),
      mes: `B-${i}-${pad}`,
      extra: i % 4 === 0 ? {
        media: [{ type: 'audio', url: `/user/files/b_${i % 20}.wav`, title: `v-${i}` }],
      } : {},
    }));
  }
  const fA = writeChat(path.join(webData, 'chats', 'HeroA', 'chat1.jsonl'), heroARows, { noTrailingLf: true });
  const fB = writeChat(path.join(webData, 'chats', 'HeroB', 'chat2.jsonl'), heroBRows, { crlf: true, noTrailingLf: false });
  writeChat(path.join(webData, 'group chats', 'group_1.jsonl'), [
    JSON.stringify({ user_name: 'U', character_name: 'GroupMem', chat_metadata: {} }),
    '{bad-json-line',
    '',
    JSON.stringify({
      name: 'GroupMem', is_user: false, send_date: '2026-12-19T02:00:00.000Z', mes: '群聊图',
      extra: { media: [{ type: 'image', url: '/user/images/grp_1.png', source: 'generated' }] },
    }),
  ]);
  writeChat(path.join(qqData, 'chats', 'qq', 'QQ-10001-abcdef12.jsonl'), [
    JSON.stringify({ user_name: 'U', character_name: 'QQBot', chat_metadata: {} }),
    JSON.stringify({
      name: 'QQBot', is_user: false, send_date: '2026-12-19T03:00:00.000Z', mes: 'QQ图',
      extra: { media: [{ type: 'image', url: '/user/images/qq_1.png', source: 'generated' }] },
    }),
  ]);
  fs.writeFileSync(path.join(webData, 'chats', 'Edge', 'empty.jsonl'), '', 'utf8');
  fs.writeFileSync(path.join(webData, 'chats', 'Edge', 'header_only.jsonl'), JSON.stringify({ chat_metadata: {} }), 'utf8');
  return { webData, qqData, fA, fB };
}

test('P2 worker env parsers enforce production 0/1/2 cap and require isolated benchmark mode for 4', () => {
  assert.equal(parseWorkspaceWorkers(undefined, { env: {} }), 2);
  assert.equal(parseWorkspaceWorkers('', { env: {} }), 2);
  assert.equal(parseWorkspaceWorkers('0', { env: {} }), 0);
  assert.equal(parseWorkspaceWorkers('off', { env: {} }), 0);
  assert.equal(parseWorkspaceWorkers('1', { env: {} }), 1);
  assert.equal(parseWorkspaceWorkers('2', { env: {} }), 2);
  assert.equal(parseWorkspaceWorkers('4', { env: {} }), 2);
  assert.equal(parseWorkspaceWorkers('4', { env: { TAVERN_BENCHMARK_ALLOW_4: '1', TAVERN_THUMBNAIL_WORKERS: '2' } }), 2);
  assert.equal(parseWorkspaceWorkers('4', { env: { TAVERN_BENCHMARK_ALLOW_4: '1', TAVERN_THUMBNAIL_WORKERS: '0' } }), 4);
  assert.equal(parseWorkspaceWorkers('32', { env: {} }), 0);

  assert.equal(parseThumbnailWorkers(undefined, { env: {} }), 2);
  assert.equal(parseThumbnailWorkers('0', { env: {} }), 0);
  assert.equal(parseThumbnailWorkers('off', { env: {} }), 0);
  assert.equal(parseThumbnailWorkers('1', { env: {} }), 1);
  assert.equal(parseThumbnailWorkers('2', { env: {} }), 2);
  assert.equal(parseThumbnailWorkers('4', { env: {} }), 2);
  assert.equal(parseThumbnailWorkers('4', { env: { TAVERN_BENCHMARK_ALLOW_4: '1', TAVERN_WORKSPACE_INDEX_WORKERS: '2' } }), 2);
  assert.equal(parseThumbnailWorkers('4', { env: { TAVERN_BENCHMARK_ALLOW_4: '1', TAVERN_WORKSPACE_INDEX_WORKERS: '0' } }), 4);
  assert.equal(parseThumbnailWorkers('32', { env: {} }), 0);
});

test('P0 WorkspaceStore transactional commits never lose concurrent memory, media, presets, or scan writes on reopen', async t => {
  const dir = makeTempDir(t, 'mc-p0-tx-');
  const ws = buildSyntheticWorkspace(path.join(dir, 'ws'), { large: true });
  const storeFile = path.join(dir, 'workspace.json');

  const svc = createWorkspaceService({
    root: REPO_ROOT,
    json: (res, code, data) => { res._code = code; res._data = data; },
    publish: () => {},
    storeFile,
    webData: ws.webData,
    qqData: ws.qqData,
    indexWorkers: 2,
    workerIdleMs: 60000,
  });
  await svc.ready;

  // 1. Reproduce Codex exact P0 pattern: 4 pairs of concurrent memory + library writes, check very last write on disk reopen!
  const scopes = [];
  for (let i = 0; i < 4; i++) {
    const id = `pair-${i}-${crypto.randomUUID()}`;
    const scope = JSON.stringify(['web', 'fixture', 'session', id]);
    scopes.push({ scope, url: `/user/images/test-${id}.png` });
    const rMem = {};
    const rLib = {};
    await Promise.all([
      svc.handle({ method: 'POST' }, rMem, new URL('http://127.0.0.1/api/memory'), { scope, revision: 0, facts: [{ text: `synthetic-${i}` }] }),
      svc.handle({ method: 'POST' }, rLib, new URL('http://127.0.0.1/api/library'), { type: 'image', url: `/user/images/test-${id}.png` }),
    ]);
    assert.equal(rMem._code, 200);
    assert.equal(rLib._code, 200);
  }
  const reopened1 = new WorkspaceStore(storeFile);
  assert.deepEqual(scopes.map(s => reopened1.memory(s.scope).facts.length), [1, 1, 1, 1]);
  for (const s of scopes) {
    assert.ok(reopened1.findMedia('web:' + s.url), `media ${s.url} must survive on disk`);
  }

  // 2. Concurrent same-revision conflict: exactly 1 succeeds, 1 fails with conflict error.
  const conflictScope = JSON.stringify(['web', 'fixture', 'session', 'conflict']);
  const settledConflict = await Promise.allSettled([
    svc.store.setMemory(conflictScope, { revision: 0, facts: [{ text: 'first' }] }),
    svc.store.setMemory(conflictScope, { revision: 0, facts: [{ text: 'second' }] }),
  ]);
  assert.equal(settledConflict.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(settledConflict.filter(r => r.status === 'rejected').length, 1);
  assert.match(settledConflict.find(r => r.status === 'rejected').reason.message, /其他页面修改/);
  assert.equal(new WorkspaceStore(storeFile).memory(conflictScope).revision, 1);

  // 3. High-contention mix: memory + media + presets + concurrent indexMedia scan.
  const burstScopes = [];
  const ops = [svc.indexMedia()];
  for (let i = 0; i < 15; i++) {
    const scope = JSON.stringify(['web', 'fixture', 'burst', `b-${i}`]);
    burstScopes.push(scope);
    ops.push(svc.store.setMemory(scope, { revision: 0, facts: [{ text: `burst-${i}` }] }));
    ops.push(svc.store.addMedia({ type: 'image', url: `/user/images/burst-${i}.png` }));
  }
  ops.push(svc.store.preset({ name: '并发预设', character: 'role.png', source: 'custom', model: 'm' }));
  await Promise.all(ops);

  const reopened2 = new WorkspaceStore(storeFile);
  assert.equal(burstScopes.filter(s => reopened2.memory(s).facts.length === 1).length, 15);
  assert.equal(reopened2.data.presets.length, 1);
  for (let i = 0; i < 15; i++) {
    assert.ok(reopened2.findMedia(`web:/user/images/burst-${i}.png`));
  }

  // 4. Write failure preserves previous valid state and lets subsequent commit proceed.
  const origWrite = svc.store._writeAtomic.bind(svc.store);
  let failOnce = true;
  svc.store._writeAtomic = async snapshot => {
    if (failOnce) {
      failOnce = false;
      throw Object.assign(new Error('Simulated disk full'), { code: 'ENOSPC' });
    }
    return origWrite(snapshot);
  };
  const failScope = JSON.stringify(['web', 'fixture', 'session', 'disk-fail']);
  await assert.rejects(svc.store.setMemory(failScope, { revision: 0, facts: [{ text: 'should-rollback' }] }), /ENOSPC|disk full/i);
  assert.equal(svc.store.memory(failScope).facts.length, 0);
  await svc.store.setMemory(failScope, { revision: 0, facts: [{ text: 'retry-ok' }] });
  assert.equal(new WorkspaceStore(storeFile).memory(failScope).facts.length, 1);

  await svc.close();
});

test('P0 regression: duplicate delete retry & external save() during memory write never bypass commit queue or lose memory', async t => {
  const dir = makeTempDir(t, 'mc-p0-dupdel-');
  const makePost = svc => async (pathname, body) => {
    const res = {};
    await svc.handle({ method: 'POST' }, res, new URL('http://127.0.0.1' + pathname), body);
    return res;
  };
  const makeSvc = (storeFile, webData, qqData) => {
    const svc = createWorkspaceService({
      root: REPO_ROOT,
      json: (res, code, data) => { res._code = code; res._data = data; },
      publish: () => {},
      storeFile,
      webData,
      qqData,
      indexWorkers: 0,
    });
    return svc;
  };

  // 1. Codex exact next-tick sequence across 12 independent store files (previously failed 7/12).
  for (let round = 0; round < 12; round++) {
    const rDir = path.join(dir, `round-${round}`);
    const webData = path.join(rDir, 'web');
    const qqData = path.join(rDir, 'qq');
    const imgPath = path.join(webData, 'user', 'images', 'fixture.png');
    fs.mkdirSync(path.dirname(imgPath), { recursive: true });
    fs.mkdirSync(qqData, { recursive: true });
    fs.writeFileSync(imgPath, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    const storeFile = path.join(rDir, 'workspace.json');

    const svc = makeSvc(storeFile, webData, qqData);
    await svc.ready;
    const post = makePost(svc);
    const id = 'web:/user/images/fixture.png';
    assert.equal((await post('/api/library', { type: 'image', url: '/user/images/fixture.png' }))._code, 200);
    assert.equal((await post('/api/library/delete', { id }))._code, 200);

    const scope = JSON.stringify(['web', 'test', 'chat', `r-${round}`]);
    const saving = post('/api/memory', { scope, revision: 0, facts: [{ text: `test-fact-${round}` }] });
    await new Promise(resolve => setImmediate(resolve));
    const [rMem, rDel] = await Promise.all([saving, post('/api/library/delete', { id })]);
    assert.equal(rMem._code, 200);
    assert.equal(rDel._code, 200);
    await svc.close();

    const reopened = makeSvc(storeFile, webData, qqData);
    await reopened.ready;
    const mem = reopened.store.memory(scope);
    assert.equal(mem.revision, 1, `round ${round}: memory revision must persist as 1`);
    assert.equal(mem.facts.length, 1, `round ${round}: memory fact must survive reopen`);
    assert.equal(mem.facts[0].text, `test-fact-${round}`);
    assert.equal(reopened.store.findMedia(id), undefined);
    assert.equal(reopened.store.isMediaRemoved('web', '/user/images/fixture.png'), true);
    await reopened.close();
  }

  // 2. Deterministic paused first disk write: proves duplicate delete retry & external save() strictly wait behind commit queue.
  const dDir = path.join(dir, 'deterministic');
  const webData = path.join(dDir, 'web');
  const qqData = path.join(dDir, 'qq');
  const imgPath = path.join(webData, 'user', 'images', 'fixture.png');
  fs.mkdirSync(path.dirname(imgPath), { recursive: true });
  fs.mkdirSync(qqData, { recursive: true });
  fs.writeFileSync(imgPath, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const storeFile = path.join(dDir, 'workspace.json');

  const svc = makeSvc(storeFile, webData, qqData);
  await svc.ready;
  const post = makePost(svc);
  const id = 'web:/user/images/fixture.png';
  assert.equal((await post('/api/library', { type: 'image', url: '/user/images/fixture.png' }))._code, 200);
  assert.equal((await post('/api/library/delete', { id }))._code, 200);

  let releaseFirstWrite;
  let firstWriteEntered;
  const enteredPromise = new Promise(resolve => { firstWriteEntered = resolve; });
  const gatePromise = new Promise(resolve => { releaseFirstWrite = resolve; });
  let writeCount = 0;
  let activeWrites = 0;
  let maxActiveWrites = 0;
  const origWrite = svc.store._writeAtomic.bind(svc.store);
  svc.store._writeAtomic = async snapshot => {
    writeCount += 1;
    activeWrites += 1;
    if (activeWrites > maxActiveWrites) maxActiveWrites = activeWrites;
    try {
      if (writeCount === 1) {
        firstWriteEntered();
        await gatePromise;
      }
      return await origWrite(snapshot);
    } finally {
      activeWrites -= 1;
    }
  };

  const scope = JSON.stringify(['web', 'test', 'chat', 'det']);
  const saving = post('/api/memory', { scope, revision: 0, facts: [{ text: 'deterministic-fact' }] });
  await enteredPromise;

  // Dispatch BOTH duplicate delete retry AND direct external store.save() while memory write is paused in-flight.
  const retryDelete = post('/api/library/delete', { id });
  const externalSave = svc.store.save();
  await new Promise(resolve => setTimeout(resolve, 35));

  // Neither duplicate delete nor external save() may enter _writeAtomic while the first commit is in-flight!
  assert.equal(writeCount, 1, 'no second _writeAtomic may bypass the commit queue during in-flight write');
  assert.equal(maxActiveWrites, 1, 'concurrent _writeAtomic count must never exceed 1');

  releaseFirstWrite();
  const [rMem, rDel] = await Promise.all([saving, retryDelete, externalSave]);
  assert.equal(rMem._code, 200);
  assert.equal(rDel._code, 200);
  assert.equal(maxActiveWrites, 1);
  // 1 write from setMemory + 0 writes from idempotent duplicate delete + 1 write from explicit external store.save() = 2.
  assert.equal(writeCount, 2);
  await svc.close();

  const reopened = makeSvc(storeFile, webData, qqData);
  await reopened.ready;
  const mem = reopened.store.memory(scope);
  assert.equal(mem.revision, 1);
  assert.equal(mem.facts.length, 1);
  assert.equal(mem.facts[0].text, 'deterministic-fact');
  assert.equal(reopened.store.findMedia(id), undefined);
  assert.equal(reopened.store.isMediaRemoved('web', '/user/images/fixture.png'), true);
  await reopened.close();
});

test('P1 workspace scan: cancel + immediate reopen succeeds, close during enum leaves 0 workers, unique media O(1) commit', async t => {
  const dir = makeTempDir(t, 'mc-p1-ws-');
  const large = buildSyntheticWorkspace(path.join(dir, 'large'), { large: true });
  const uniqueWs = buildSyntheticWorkspace(path.join(dir, 'unique'), { uniqueCount: 4000 });

  const makeSvc = (ws, name, opts = {}) => {
    const svc = createWorkspaceService({
      root: REPO_ROOT,
      json: (res, code, data) => { res._code = code; res._data = data; },
      publish: () => {},
      storeFile: path.join(dir, name),
      webData: ws.webData,
      qqData: ws.qqData,
      indexWorkers: 2,
      workerIdleMs: 60000,
      ...opts,
    });
    t.after(() => svc.close());
    return svc;
  };

  // 1. Close immediately during directory enumeration -> 0 active workers after close()!
  const closeSvc = makeSvc(large, 'close-enum.json');
  await closeSvc.ready;
  const inflight = closeSvc.indexMedia();
  await closeSvc.close();
  await inflight.catch(() => {});
  assert.equal(closeSvc.workerStats().activeWorkers, 0);
  await closeSvc.indexMedia();
  assert.equal(closeSvc.workerStats().activeWorkers, 0);

  // 2. Baseline serial reference first.
  const serialSvc = makeSvc(large, 'serial.json', { indexWorkers: 0 });
  await serialSvc.ready;
  await serialSvc.indexMedia();
  assert.equal(serialSvc.workerStats().spawnedTotal, 0);
  assert.equal(serialSvc.store.data.media.length, 49);

  // 3. Cancel mid-flight (after tasks reach workers) + immediate reopen -> first rejects with AbortError, second succeeds with exact equal records!
  const cancelSvc = makeSvc(large, 'cancel-reopen.json');
  await cancelSvc.ready;
  const firstRun = cancelSvc.indexMedia();
  for (let i = 0; i < 50 && cancelSvc.workerStats().pendingJobs === 0; i++) {
    await new Promise(r => setImmediate(r));
  }
  cancelSvc.cancelIndex();
  const secondRun = cancelSvc.indexMedia();
  await assert.rejects(firstRun, err => err?.name === 'AbortError' || err?.code === 'CANCELLED');
  await secondRun;
  assert.deepEqual(cancelSvc.store.data.media, serialSvc.store.data.media);
  await cancelSvc.close();
  assert.equal(cancelSvc.workerStats().activeWorkers, 0);

  // 4. Timeout fallback recovers exact equal result and leaves 0 active workers.
  const timeoutSvc = makeSvc(large, 'timeout.json', { workerTimeoutMs: 1 });
  await timeoutSvc.ready;
  await timeoutSvc.indexMedia();
  assert.deepEqual(timeoutSvc.store.data.media, serialSvc.store.data.media);
  assert.ok(timeoutSvc.workerStats().fallbackCount > 0);
  await Promise.all([serialSvc.close(), timeoutSvc.close()]);
  assert.equal(timeoutSvc.workerStats().activeWorkers, 0);

  // 5. Unique media (4,000 distinct URLs, >1 MiB) streams chunks and commits cleanly with O(1) lookup.
  const uniqSvc = makeSvc(uniqueWs, 'uniq.json');
  await uniqSvc.ready;
  await uniqSvc.indexMedia();
  assert.equal(uniqSvc.store.data.media.length, 4000);
  assert.ok(uniqSvc.workerStats().chunksReceived >= 1);
  assert.equal(uniqSvc.store.findMedia('web:/user/images/uniq_3999.png')?.url, '/user/images/uniq_3999.png');
  assert.equal(uniqSvc.store.findMedia('web:/user/images/nonexistent.png'), undefined);
  await uniqSvc.close();
  assert.equal(uniqSvc.workerStats().activeWorkers, 0);
});

test('P1/P2 thumbnail pool: permanent close, epoch dedup/publish race, queue & decode budget, idle reclaim', async t => {
  const origCwd = process.cwd();
  process.chdir(ST_ROOT);
  t.after(() => process.chdir(origCwd));

  await import('../../../SillyTavern/src/fetch-patch.js');
  const { setConfigFilePath } = await import('../../../SillyTavern/src/util.js');
  try { setConfigFilePath(path.join(ST_ROOT, 'default', 'config.yaml')); } catch {}
  const { Jimp, JimpMime } = await import('../../../SillyTavern/src/jimp.js');
  const thumbs = await import('../../../SillyTavern/src/endpoints/thumbnails.js');
  const chats = await import('../../../SillyTavern/src/endpoints/chats.js');

  const dir = makeTempDir(t, 'mc-thumb-p12-');
  const makeDirs = sub => {
    const base = path.join(dir, sub);
    const d = {
      characters: path.join(dir, 'src'),
      backgrounds: path.join(dir, 'bg'),
      avatars: path.join(dir, 'av'),
      thumbnailsAvatar: path.join(base, 't-av'),
      thumbnailsBg: path.join(base, 't-bg'),
      thumbnailsPersona: path.join(base, 't-p'),
    };
    for (const p of Object.values(d)) fs.mkdirSync(p, { recursive: true });
    return d;
  };
  const d0 = makeDirs('w0');
  const d2 = makeDirs('w2');

  const img = new Jimp({ width: 256, height: 256, color: 0x336699ff });
  const pngBuf = await img.getBuffer(JimpMime.png);
  const jpgBuf = await img.getBuffer(JimpMime.jpeg, { quality: 90, jpegColorSpace: 'ycbcr' });
  for (let i = 0; i < 16; i++) {
    fs.writeFileSync(path.join(d0.characters, `img_${i}.png`), pngBuf);
  }
  fs.writeFileSync(path.join(d0.characters, 'hero.jpg'), jpgBuf);
  fs.writeFileSync(path.join(d0.characters, 'corrupt.png'), Buffer.from('corrupt'));
  const animWebp = Buffer.alloc(64);
  animWebp.write('RIFF', 0); animWebp.write('WEBP', 8); animWebp.write('VP8X', 12); animWebp.write('ANIM', 30);
  fs.writeFileSync(path.join(d0.characters, 'anim.webp'), animWebp);
  fs.writeFileSync(path.join(d0.characters, 'skip.gif'), Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;', 'binary'));

  const hashFile = p => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

  try {
    // 1. Off mode spawns 0 workers & dedups 8 concurrent same-file requests.
    await thumbs.closeThumbnailWorkers();
    thumbs.resetThumbnailStatsForTest();
    const spawnedStart = thumbs.thumbnailWorkerStats().spawnedTotal;
    thumbs.setThumbnailWorkersForTest(0);
    const dupRes = await Promise.all(Array.from({ length: 8 }, () => thumbs.generateThumbnail(d0, 'avatar', 'img_0.png', false)));
    assert.ok(dupRes.every(r => Boolean(r.path)));
    assert.ok(thumbs.thumbnailWorkerStats().dedupHits >= 7);
    assert.equal(thumbs.thumbnailWorkerStats().spawnedTotal, spawnedStart);
    await thumbs.generateThumbnail(d0, 'avatar', 'hero.jpg', false);

    // 2. Worker=2: solitary first image uses fast path (no cold worker stall), batch of 16 uses bounded queue <= 4!
    thumbs.setThumbnailWorkersForTest(2, { secondaryIdle: 15000, primaryIdle: 90000, decodeBudgetBytes: 128 * 1024 * 1024, beforeCommit: null });
    thumbs.resetThumbnailStatsForTest();
    const solo = await thumbs.generateThumbnail(d2, 'avatar', 'img_0.png', false);
    assert.ok(solo.path);
    assert.equal(hashFile(path.join(d2.thumbnailsAvatar, 'img_0.png')), hashFile(path.join(d0.thumbnailsAvatar, 'img_0.png')));

    const batch16 = await Promise.all(Array.from({ length: 16 }, (_, i) => thumbs.generateThumbnail(d2, 'avatar', `img_${i}.png`, true)));
    assert.ok(batch16.every(r => Boolean(r.path)));
    const st16 = thumbs.thumbnailWorkerStats();
    assert.ok(st16.queuePeak <= st16.maxQueueSize, `queuePeak (${st16.queuePeak}) must stay <= maxQueueSize (${st16.maxQueueSize})`);
    await thumbs.generateThumbnail(d2, 'avatar', 'hero.jpg', false);
    assert.equal(hashFile(path.join(d2.thumbnailsAvatar, 'hero.jpg')), hashFile(path.join(d0.thumbnailsAvatar, 'hero.jpg')));

    // 3. Edge files return null.
    assert.equal((await thumbs.generateThumbnail(d2, 'avatar', 'corrupt.png', false)).path, null);
    assert.equal((await thumbs.generateThumbnail(d2, 'avatar', 'anim.webp', false)).path, null);
    assert.equal((await thumbs.generateThumbnail(d2, 'avatar', 'skip.gif', false)).path, null);

    // 4. P1 #4 sameVersion: start -> invalidate -> immediate same-version re-request => old null, fresh succeeds!
    const oldReq = thumbs.generateThumbnail(d2, 'avatar', 'img_1.png', true);
    thumbs.invalidateThumbnail(d2, 'avatar', 'img_1.png');
    const freshReq = thumbs.generateThumbnail(d2, 'avatar', 'img_1.png', false);
    const [oldRes, freshRes] = await Promise.all([oldReq, freshReq]);
    assert.equal(oldRes.path, null, 'invalidated old request must drop');
    assert.ok(freshRes.path, 'fresh request after invalidation must succeed with new epoch');
    assert.equal(fs.existsSync(path.join(d2.thumbnailsAvatar, 'img_1.png')), true);

    // 5. P1 #4 publishRace: invalidate fires right between temp write and final commit -> old cache MUST NOT publish!
    let hookedOnce = false;
    thumbs.setThumbnailWorkersForTest(2, {
      beforeCommit: ({ file }) => {
        if (!hookedOnce && file === 'img_2.png') {
          hookedOnce = true;
          thumbs.invalidateThumbnail(d2, 'avatar', 'img_2.png');
        }
      },
    });
    const raceRes = await thumbs.generateThumbnail(d2, 'avatar', 'img_2.png', true);
    thumbs.setThumbnailWorkersForTest(2, { beforeCommit: null });
    assert.equal(hookedOnce, true);
    assert.equal(raceRes.path, null);
    assert.equal(fs.existsSync(path.join(d2.thumbnailsAvatar, 'img_2.png')), false);

    // 6. Idle reclaim contracts 2 -> 1 -> 0 while keeping pool open for subsequent work.
    await thumbs.reclaimIdleThumbnailWorkers({ keepOne: true });
    assert.ok(thumbs.thumbnailWorkerStats().activeWorkers <= 1);
    assert.equal(thumbs.thumbnailWorkerStats().poolClosed, false);
    await thumbs.reclaimIdleThumbnailWorkers({ keepOne: false });
    assert.equal(thumbs.thumbnailWorkerStats().activeWorkers, 0);
    assert.equal(thumbs.thumbnailWorkerStats().poolClosed, false);
    const afterReclaim = await thumbs.generateThumbnail(d2, 'avatar', 'img_3.png', true);
    assert.ok(afterReclaim.path);

    // 7. P1 #3 Permanent close race: start generateThumbnail -> immediately close -> 0 workers & NO late spawn or publish!
    const closeDir = makeDirs('close-race');
    const pendingBeforeClose = thumbs.generateThumbnail(closeDir, 'avatar', 'img_4.png', true);
    await thumbs.closeThumbnailWorkers();
    const afterCloseRes = await pendingBeforeClose;
    assert.equal(afterCloseRes.path, null);
    assert.equal(fs.existsSync(path.join(closeDir.thumbnailsAvatar, 'img_4.png')), false);
    assert.equal(thumbs.thumbnailWorkerStats().activeWorkers, 0);
    assert.equal(thumbs.thumbnailWorkerStats().poolClosed, true);
    // Late request after close must NOT spawn workers or publish.
    const lateRes = await thumbs.generateThumbnail(closeDir, 'avatar', 'img_5.png', true);
    assert.equal(lateRes.path, null);
    assert.equal(thumbs.thumbnailWorkerStats().activeWorkers, 0);

    // 8. Chat search linear matching remains exact.
    const chatFile = path.join(dir, 'search.jsonl');
    fs.writeFileSync(chatFile, [
      JSON.stringify({ user_name: 'U', character_name: 'C', chat_metadata: {} }),
      JSON.stringify({ name: 'U', is_user: true, mes: '第一段关键词Alpha' }),
      JSON.stringify({ name: 'C', is_user: false, mes: '第二段关键词Beta' }),
    ].join('\n'), 'utf8');
    const legacyHit = await chats.getChatInfo(chatFile, {}, false, ts => ['alpha', 'beta'].every(q => ts.some(t => String(t).toLowerCase().includes(q))));
    const fastHit = await chats.getChatInfo(chatFile, {}, false, null, ['alpha', 'beta']);
    const fastMiss = await chats.getChatInfo(chatFile, {}, false, null, ['alpha', 'gamma']);
    assert.equal(legacyHit.match, true);
    assert.equal(fastHit.match, true);
    assert.equal(fastMiss.match, false);
  } finally {
    thumbs.setThumbnailWorkersForTest(2, { beforeCommit: null, secondaryIdle: 15000, primaryIdle: 90000, decodeBudgetBytes: 128 * 1024 * 1024, maxWaitSize: null });
    await thumbs.closeThumbnailWorkers();
  }
});

test('P1 #4/#7/#8 thumbnails: HTTP missing-original & abort, shared subscriber lifecycle, JPEG/static decode budget, waitQueue cap & pixel ceiling', async t => {
  const origCwd = process.cwd();
  process.chdir(ST_ROOT);
  t.after(() => process.chdir(origCwd));

  await import('../../../SillyTavern/src/fetch-patch.js');
  const { setConfigFilePath } = await import('../../../SillyTavern/src/util.js');
  try { setConfigFilePath(path.join(ST_ROOT, 'default', 'config.yaml')); } catch {}
  const http = await import('node:http');
  const expressMod = await import('../../../SillyTavern/node_modules/express/index.js');
  const express = expressMod.default || expressMod;
  const { Jimp, JimpMime } = await import('../../../SillyTavern/src/jimp.js');
  const { readImageDimensions, estimateDecodeBytes } = await import('../../../SillyTavern/src/endpoints/thumbnail-core.js');
  const thumbs = await import('../../../SillyTavern/src/endpoints/thumbnails.js');

  const dir = makeTempDir(t, 'mc-thumb-r2-');
  const dirs = {
    characters: path.join(dir, 'src'),
    backgrounds: path.join(dir, 'bg'),
    avatars: path.join(dir, 'av'),
    thumbnailsAvatar: path.join(dir, 't-av'),
    thumbnailsBg: path.join(dir, 't-bg'),
    thumbnailsPersona: path.join(dir, 't-p'),
  };
  for (const p of Object.values(dirs)) fs.mkdirSync(p, { recursive: true });

  const imgBlue = new Jimp({ width: 512, height: 512, color: 0x224488ff });
  const imgRed = new Jimp({ width: 512, height: 512, color: 0xaa3322ff });
  const imgGreen = new Jimp({ width: 512, height: 512, color: 0x228844ff });
  const pngBlue = await imgBlue.getBuffer(JimpMime.png);
  const pngRed = await imgRed.getBuffer(JimpMime.png);
  const pngGreen = await imgGreen.getBuffer(JimpMime.png);

  // Large 2880x2160 PNG and JPEG (plus a JPEG with >8 KiB EXIF APP1 block before SOF0).
  const bigImg = new Jimp({ width: 2880, height: 2160, color: 0x445566ff });
  const bigPng = await bigImg.getBuffer(JimpMime.png);
  const bigJpgRaw = await bigImg.getBuffer(JimpMime.jpeg, { quality: 85, jpegColorSpace: 'ycbcr' });
  const exifPayload = Buffer.alloc(10000, 0x41);
  const app1Header = Buffer.alloc(4);
  app1Header[0] = 0xFF; app1Header[1] = 0xE1;
  app1Header.writeUInt16BE(exifPayload.length + 2, 2);
  const bigJpgWithExif = Buffer.concat([bigJpgRaw.subarray(0, 2), app1Header, exifPayload, bigJpgRaw.subarray(2)]);

  fs.writeFileSync(path.join(dirs.characters, 'big_a.jpg'), bigJpgWithExif);
  fs.writeFileSync(path.join(dirs.characters, 'big_b.jpg'), bigJpgRaw);
  fs.writeFileSync(path.join(dirs.characters, 'big_a.png'), bigPng);
  fs.writeFileSync(path.join(dirs.characters, 'big_b.png'), bigPng);
  fs.writeFileSync(path.join(dirs.characters, 'cold_large.png'), bigPng);

  // 1. readImageDimensions accurately probes 2880x2160 on JPEG (with >8 KiB EXIF) and PNG.
  const jpgProbe = await readImageDimensions(path.join(dirs.characters, 'big_a.jpg'));
  assert.equal(jpgProbe.dims?.width, 2880);
  assert.equal(jpgProbe.dims?.height, 2160);
  assert.equal(estimateDecodeBytes(jpgProbe.dims.width, jpgProbe.dims.height), 74649600);

  const app = express();
  app.use((req, _res, next) => { req.user = { directories: dirs }; next(); });
  app.use('/thumb', thumbs.publicRouter);
  const server = http.createServer(app);
  await bindFixtureLoopback(server);
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}/thumb`;
  const sha = buf => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 12);

  try {
    // 2. P1 #7 pixel ceiling: single 2880x2160 image on cold pool MUST offload to worker, never main-thread fast path.
    await thumbs.closeThumbnailWorkers();
    thumbs.setThumbnailWorkersForTest(2, { secondaryIdle: 15000, primaryIdle: 90000, decodeBudgetBytes: 128 * 1024 * 1024, maxWaitSize: null, beforeCommit: null });
    thumbs.resetThumbnailStatsForTest();
    const spawnedBeforeBig = thumbs.thumbnailWorkerStats().spawnedTotal;
    const coldBigRes = await thumbs.generateThumbnail(dirs, 'avatar', 'cold_large.png', true);
    assert.ok(coldBigRes.path);
    const afterBigStats = thumbs.thumbnailWorkerStats();
    assert.ok(afterBigStats.spawnedTotal > spawnedBeforeBig, 'single 2880x2160 must offload to worker');
    assert.equal(afterBigStats.peakDecodeBytes, 74649600);
    assert.equal(afterBigStats.readyWorkers >= 1, true);

    // 3. P1 #8 decode budget: two 2880x2160 JPEGs, PNGs(null), and PNGs(false) ALL respect 128 MiB ceiling (peak = 71.19 MiB).
    for (const [label, f1, f2, anim] of [
      ['jpg-null', 'big_a.jpg', 'big_b.jpg', null],
      ['png-null', 'big_a.png', 'big_b.png', null],
      ['png-false', 'big_a.png', 'big_b.png', false],
    ]) {
      thumbs.resetThumbnailStatsForTest();
      const [r1, r2] = await Promise.all([
        thumbs.generateThumbnail(dirs, 'avatar', f1, true, anim),
        thumbs.generateThumbnail(dirs, 'avatar', f2, true, anim),
      ]);
      assert.ok(r1.path && r2.path, `${label} must both succeed`);
      const st = thumbs.thumbnailWorkerStats();
      assert.equal(st.peakDecodeBytes, 74649600, `${label} peakDecodeBytes must be 74649600 (1 at a time), got ${st.peakDecodeBytes}`);
      assert.ok(st.peakDecodeBytes <= st.maxDecodeBytes, `${label} must stay <= 128 MiB budget`);
    }

    // 4. P1 #4 HTTP missing original, transient access error preservation, same-name recreate, and late old task drop.
    const targetName = 'http_lifecycle.png';
    const origPath = path.join(dirs.characters, targetName);
    const cachePath = path.join(dirs.thumbnailsAvatar, targetName);
    fs.writeFileSync(origPath, pngBlue);

    const res1 = await fetch(`${baseUrl}?type=avatar&file=${targetName}`);
    assert.equal(res1.status, 200);
    const hash1 = sha(Buffer.from(await res1.arrayBuffer()));
    assert.equal(fs.existsSync(cachePath), true);

    // Replace original with newer mtime -> hash changes.
    fs.writeFileSync(origPath, pngRed);
    const futureTime = new Date(Date.now() + 2000);
    fs.utimesSync(origPath, futureTime, futureTime);
    const res2 = await fetch(`${baseUrl}?type=avatar&file=${targetName}`);
    assert.equal(res2.status, 200);
    const hash2 = sha(Buffer.from(await res2.arrayBuffer()));
    assert.notEqual(hash2, hash1);

    // Same-name replacement from a backup can preserve or roll back the source timestamp.
    const readHttp = async () => {
      const response = await fetch(`${baseUrl}?type=avatar&file=${targetName}`);
      assert.equal(response.status, 200);
      return sha(Buffer.from(await response.arrayBuffer()));
    };
    const readDirect = async () => {
      const { path: cached } = await thumbs.generateThumbnail(dirs, 'avatar', targetName);
      return sha(fs.readFileSync(cached));
    };
    let previousTime = futureTime;
    for (const [first, second] of [[readHttp, readDirect], [readDirect, readHttp]]) {
      for (const [bytes, expected, mtime] of [[pngBlue, hash1, previousTime], [pngRed, hash2, new Date(previousTime.getTime() - 600000)]]) {
        const replacement = origPath + '.incoming';
        fs.writeFileSync(replacement, bytes);
        fs.utimesSync(replacement, mtime, mtime);
        fs.renameSync(replacement, origPath);
        previousTime = mtime;
        assert.equal(await first(), expected);
        const published = fs.statSync(cachePath);
        assert.equal(await second(), expected);
        assert.equal(await first(), expected);
        assert.equal(fs.statSync(cachePath).ino, published.ino, 'stable hit must reuse the published thumbnail');
      }
    }

    // Reopen the cache in a new Node process with no in-memory version state.
    const reopen = () => execFileSync(process.execPath, ['--input-type=module', '--eval', `
      import './src/fetch-patch.js';
      import { setConfigFilePath } from './src/util.js';
      setConfigFilePath('default/config.yaml');
      const api = await import('./src/endpoints/thumbnails.js');
      const result = await api.generateThumbnail(JSON.parse(process.argv[1]), 'avatar', process.argv[2]);
      await api.closeThumbnailWorkers();
      if (!result.path) process.exitCode = 1;
    `, JSON.stringify(dirs), targetName], { cwd: ST_ROOT, timeout: 15000, windowsHide: true });

    const stableInode = fs.statSync(cachePath).ino;
    reopen();
    assert.equal(fs.statSync(cachePath).ino, stableInode);
    fs.writeFileSync(origPath, pngBlue);
    fs.utimesSync(origPath, previousTime, previousTime);
    reopen();
    assert.equal(sha(fs.readFileSync(cachePath)), hash1);
    assert.equal(await readHttp(), hash1);
    fs.writeFileSync(origPath, pngRed);
    fs.utimesSync(origPath, previousTime, previousTime);
    assert.equal(await readDirect(), hash2);

    // A new bitmap without its matching version record must never be served.
    const versionPath = path.join(dirs.thumbnailsAvatar, '.versions', targetName);
    const stray = cachePath + '.incoming';
    fs.writeFileSync(stray, pngBlue);
    fs.renameSync(stray, cachePath);
    assert.equal(await readDirect(), hash2);
    fs.unlinkSync(versionPath);
    fs.writeFileSync(cachePath, pngBlue);
    assert.equal(await readHttp(), hash2);

    // Transient access error (EBUSY) -> returns 503 AND preserves existing cached file.
    const origStatFn = fs.promises.stat;
    fs.promises.stat = async (p, ...rest) => {
      if (path.resolve(String(p)) === path.resolve(origPath)) {
        throw Object.assign(new Error('EBUSY: resource busy'), { code: 'EBUSY' });
      }
      return origStatFn.call(fs.promises, p, ...rest);
    };
    try {
      const resBusy = await fetch(`${baseUrl}?type=avatar&file=${targetName}`);
      assert.equal(resBusy.status, 503);
      assert.equal(fs.existsSync(cachePath), true, 'transient FS error must preserve cached thumbnail');
    } finally {
      fs.promises.stat = origStatFn;
    }

    // Remove original WITHOUT explicit invalidateThumbnail -> HTTP 404 & stale cache removed.
    fs.unlinkSync(origPath);
    const resMissing = await fetch(`${baseUrl}?type=avatar&file=${targetName}`);
    assert.equal(resMissing.status, 404);
    assert.equal(fs.existsSync(cachePath), false, 'missing original must remove stale cache');
    assert.equal(fs.existsSync(versionPath), false, 'remove the cached version with the thumbnail');

    // Late old task vs delete + same-name recreate:
    // Start task on blue original, pause right before commit, delete & recreate green original, verify fresh wins and late old drops!
    fs.writeFileSync(origPath, pngBlue);
    let releaseLate;
    let latePaused;
    const latePausedP = new Promise(resolve => { latePaused = resolve; });
    const lateGateP = new Promise(resolve => { releaseLate = resolve; });
    let pausedFirst = false;
    thumbs.setThumbnailWorkersForTest(2, {
      beforeCommit: async ({ file }) => {
        if (!pausedFirst && file === targetName) {
          pausedFirst = true;
          latePaused();
          await lateGateP;
        }
      },
    });
    const oldTask = thumbs.generateThumbnail(dirs, 'avatar', targetName, true);
    await latePausedP;
    fs.unlinkSync(origPath);
    const resMidDelete = await fetch(`${baseUrl}?type=avatar&file=${targetName}`);
    assert.equal(resMidDelete.status, 404);
    fs.writeFileSync(origPath, pngGreen);
    const resRecreated = await fetch(`${baseUrl}?type=avatar&file=${targetName}`);
    assert.equal(resRecreated.status, 200);
    const hashGreen = sha(Buffer.from(await resRecreated.arrayBuffer()));
    assert.notEqual(hashGreen, hash1);
    releaseLate();
    const oldResult = await oldTask;
    thumbs.setThumbnailWorkersForTest(2, { beforeCommit: null });
    assert.equal(oldResult.path, null, 'late old task must drop after delete/recreate');
    assert.equal(sha(fs.readFileSync(cachePath)), hashGreen, 'recreated thumbnail must not be overwritten by late task');

    // 5. P1 #8 Shared flight subscriber lifecycle: 1 of 2 aborts -> survivor still succeeds; both abort -> cancelled without publish.
    const sharedFile = 'shared_sub.png';
    fs.writeFileSync(path.join(dirs.characters, sharedFile), pngRed);
    const acKeep1 = new AbortController();
    const acDrop1 = new AbortController();
    const pDrop1 = thumbs.generateThumbnail(dirs, 'avatar', sharedFile, true, false, { signal: acDrop1.signal });
    const pKeep1 = thumbs.generateThumbnail(dirs, 'avatar', sharedFile, true, false, { signal: acKeep1.signal });
    acDrop1.abort();
    const [rDrop1, rKeep1] = await Promise.all([pDrop1, pKeep1]);
    assert.equal(rDrop1.path, null);
    assert.equal(rDrop1.cancelled, true);
    assert.ok(rKeep1.path, 'remaining subscriber on shared flight must still receive thumbnail');

    // 6. P1 #8 Bounded waitQueue + prefetch eviction + zero main-thread fallback on 32-item burst.
    for (let i = 0; i < 32; i++) {
      fs.writeFileSync(path.join(dirs.characters, `burst_${i}.png`), pngBlue);
    }
    thumbs.resetThumbnailStatsForTest();
    const burstCalls = Array.from({ length: 32 }, (_, i) =>
      thumbs.generateThumbnail(dirs, 'avatar', `burst_${i}.png`, true, false, { prefetch: i >= 2 && i < 6 }),
    );
    const burstResults = await Promise.all(burstCalls);
    const burstStats = thumbs.thumbnailWorkerStats();
    assert.ok(burstStats.queuePeak <= burstStats.maxQueueSize, `queuePeak ${burstStats.queuePeak} <= ${burstStats.maxQueueSize}`);
    assert.ok(burstStats.waitQueuePeak <= burstStats.maxWaitSize, `waitQueuePeak ${burstStats.waitQueuePeak} <= ${burstStats.maxWaitSize}`);
    assert.ok(burstStats.prefetchEvictions > 0, 'prefetch entries must be evicted first when queue fills');
    assert.ok(burstStats.queueRejections > 0, '32-item burst must trigger waitQueue cap instead of unbounded waiting');
    assert.equal(burstStats.fallbackCount, 0, 'queue overload must never spill onto main-thread fallback');
    assert.ok(burstResults.some(r => r.overload === true));

    // 7. P1 #8 Real HTTP disconnect cancellation: 12 concurrent requests, abort 8 -> kept 4 return 200, 0 aborted files published.
    const httpFiles = Array.from({ length: 12 }, (_, i) => `abort_http_${i}.png`);
    for (const f of httpFiles) {
      fs.writeFileSync(path.join(dirs.characters, f), bigPng);
      try { fs.unlinkSync(path.join(dirs.thumbnailsAvatar, f)); } catch {}
    }
    const controllers = httpFiles.map(() => new AbortController());
    const reqPromises = httpFiles.map((f, i) =>
      fetch(`${baseUrl}?type=avatar&file=${f}`, { signal: controllers[i].signal })
        .then(r => r.status)
        .catch(e => e.name),
    );
    // Give requests a brief moment to reach the Express handler and enqueue, then abort the last 8.
    await new Promise(resolve => setTimeout(resolve, 40));
    for (let i = 4; i < 12; i++) controllers[i].abort();
    const httpStatuses = await Promise.all(reqPromises);
    // Allow any already-running worker job to settle so we verify zero post-abort cache publishes.
    await new Promise(resolve => setTimeout(resolve, 250));
    assert.deepEqual(httpStatuses.slice(0, 4), [200, 200, 200, 200]);
    assert.ok(httpStatuses.slice(4).every(s => s === 'AbortError'));
    const publishedAfterDisconnect = httpFiles.slice(4).filter(f => fs.existsSync(path.join(dirs.thumbnailsAvatar, f))).length;
    assert.equal(publishedAfterDisconnect, 0, `aborted HTTP requests must not publish cache files, got ${publishedAfterDisconnect}`);

    // 8. P1 #7 Fresh-process child check (zero Jimp preload): distinguishes starting vs ready worker so 3rd image never stalls on warmup.
    const childSrc = path.join(dir, 'cold-child-src');
    const childOut = path.join(dir, 'cold-child-out');
    fs.mkdirSync(childSrc, { recursive: true });
    fs.mkdirSync(childOut, { recursive: true });
    const img1k = new Jimp({ width: 1024, height: 1024, color: 0x335577ff });
    const png1k = await img1k.getBuffer(JimpMime.png);
    for (let i = 0; i < 4; i++) fs.writeFileSync(path.join(childSrc, `c_${i}.png`), png1k);
    const childFile = path.join(dir, 'cold-child.mjs');
    fs.writeFileSync(childFile, `
      import path from 'node:path';
      import { performance } from 'node:perf_hooks';
      const stRoot = process.argv[2];
      const src = process.argv[3];
      const out = process.argv[4];
      process.chdir(stRoot);
      await import('file:///' + path.join(stRoot, 'src', 'fetch-patch.js').replace(/\\\\/g, '/'));
      const { setConfigFilePath } = await import('file:///' + path.join(stRoot, 'src', 'util.js').replace(/\\\\/g, '/'));
      try { setConfigFilePath(path.join(stRoot, 'default', 'config.yaml')); } catch {}
      const thumbs = await import('file:///' + path.join(stRoot, 'src', 'endpoints', 'thumbnails.js').replace(/\\\\/g, '/'));
      thumbs.setThumbnailWorkersForTest(2);
      const dirs = { characters: src, backgrounds: src, avatars: src, thumbnailsAvatar: out, thumbnailsBg: out, thumbnailsPersona: out };
      const rows = [];
      for (let i = 0; i < 4; i++) {
        const t0 = performance.now();
        const r = await thumbs.generateThumbnail(dirs, 'avatar', 'c_' + i + '.png', true);
        const ms = performance.now() - t0;
        const st = thumbs.thumbnailWorkerStats();
        rows.push({ ok: Boolean(r.path), ms, active: st.activeWorkers, starting: st.startingWorkers, ready: st.readyWorkers });
      }
      const wait0 = performance.now();
      while (thumbs.thumbnailWorkerStats().readyWorkers < 1 && performance.now() - wait0 < 5000) {
        await new Promise(r => setTimeout(r, 15));
      }
      const afterWait = thumbs.thumbnailWorkerStats();
      await thumbs.closeThumbnailWorkers();
      process.stdout.write(JSON.stringify({ rows, readyAfterWait: afterWait.readyWorkers }));
    `, 'utf8');
    const childOutJson = execFileSync(process.execPath, [childFile, ST_ROOT, childSrc, childOut], { encoding: 'utf8' });
    const childData = JSON.parse(childOutJson);
    assert.equal(childData.rows.length, 4);
    assert.ok(childData.rows.every(r => r.ok));
    assert.equal(childData.rows[0].active, 0, 'first isolated thumbnail must not eagerly spawn worker');
    assert.ok(childData.rows[2].ms < 220, `3rd image must not stall waiting on starting worker warmup, got ${childData.rows[2].ms.toFixed(1)} ms`);
    assert.ok(childData.readyAfterWait >= 1, 'background worker must transition to ready state');
  } finally {
    await new Promise(resolve => server.close(resolve));
    thumbs.setThumbnailWorkersForTest(2, { beforeCommit: null, secondaryIdle: 15000, primaryIdle: 90000, decodeBudgetBytes: 128 * 1024 * 1024, maxWaitSize: null });
    await thumbs.closeThumbnailWorkers();
  }
});

test('QQ FIFO order and GPU lease mutual exclusion hold during concurrent workspace scan', async t => {
  const dir = makeTempDir(t, 'mc-mixed-');
  const large = buildSyntheticWorkspace(path.join(dir, 'large'), { large: true });
  const ws = createWorkspaceService({
    root: REPO_ROOT,
    json: (res, code, data) => { res._code = code; res._data = data; },
    publish: () => {},
    storeFile: path.join(dir, 'ws.json'),
    webData: large.webData,
    qqData: large.qqData,
    indexWorkers: 2,
    workerIdleMs: 60000,
  });
  await ws.ready;

  const scanPromise = ws.indexMedia();
  const bindings = [{ id: 'b1', enabled: true }];
  const jobs = [
    { id: 'job-A', status: 'queued', account: '100', binding: { id: 'b1' }, output: [{ type: 'text', text: 'A-1' }, { type: 'text', text: 'A-2' }], sent: [] },
    { id: 'job-B', status: 'queued', account: '100', binding: { id: 'b1' }, output: [{ type: 'text', text: 'B-1' }], sent: [] },
  ];
  const run = { current: null, manual: false };

  jobs[1].prepReady = true;
  const claimedA = claimNext(jobs, run, { enabled: true, online: true, account: '100', bindings });
  assert.equal(claimedA?.id, 'job-A');
  assert.equal(claimNext(jobs, run, { enabled: true, online: true, account: '100', bindings }), null);

  const delivered = [];
  await sendSegments(claimedA, {
    ready: () => true,
    transmit: async seg => { delivered.push(seg.text); return { message_id: String(delivered.length) }; },
    persist: () => {},
    wait: async () => {},
    segmentWait: () => 0,
  });
  run.current = null;
  assert.deepEqual(delivered, ['A-1', 'A-2']);
  assert.equal(queueHead(jobs)?.id, 'job-B');

  const claimedB = claimNext(jobs, run, { enabled: true, online: true, account: '100', bindings });
  assert.equal(claimedB?.id, 'job-B');

  const hub = new TaskHub();
  const rm = createResourceManager({ taskHub: hub, ensureEngine: async () => ({ ok: true, status: 'ready' }) });
  const order = [];
  const p1 = rm.withGpuLease({ engine: 'comfyui', owner: 'test', label: 't1' }, async () => { order.push('start-1'); await new Promise(r => setTimeout(r, 25)); order.push('end-1'); return 1; });
  const p2 = rm.withGpuLease({ engine: 'voice', owner: 'test', label: 't2' }, async () => { order.push('start-2'); order.push('end-2'); return 2; });
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.deepEqual([r1, r2], [1, 2]);
  assert.deepEqual(order, ['start-1', 'end-1', 'start-2', 'end-2']);

  await scanPromise;
  rm.close();
  await ws.close();
});
