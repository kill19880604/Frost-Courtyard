import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createTavernAdapter } from '../../adapters/tavern-adapter.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');

/**
 * Mirrors SillyTavern/src/endpoints/chats.js::getChatData() and trySaveChat() serialization
 * so tests verify strict bidirectional compatibility with SillyTavern's native JSONL parser/writer.
 */
function stReadChatData(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  return raw.split('\n').map(line => {
    try { return JSON.parse(line); } catch { return null; }
  }).filter(Boolean);
}

function stSaveChatNative(filePath, chatData) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  // Exact SillyTavern trySaveChat format: '\n'-joined with NO trailing newline.
  fs.writeFileSync(filePath, chatData.map(m => JSON.stringify(m)).join('\n'), 'utf8');
}

test('Fix A: JSONL matrix (empty, header-only, no-trailing-LF, LF, CRLF, ST interleave, backup, integrity & corrupt-line refusal)', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-fix-a-'));
  const adapter = createTavernAdapter({ webDataDir: tmp });
  const header = { user_name: 'You', character_name: 'Alice', create_date: '2026-12-17T00:00:00.000Z', chat_metadata: { integrity: 'integ-slug-001' } };
  const msgA = { name: 'Alice', is_user: false, is_system: false, send_date: '2026-12-17T00:01:00.000Z', mes: '历史消息 A', extra: {} };

  try {
    // 1. Empty 0-byte file
    const emptyFile = path.join(tmp, 'chats', 'Alice', 'empty.jsonl');
    fs.mkdirSync(path.dirname(emptyFile), { recursive: true });
    fs.writeFileSync(emptyFile, '', 'utf8');
    adapter.appendChatMessage('Alice', 'empty.jsonl', { expectedRevision:adapter.inspectChatFile('Alice','empty.jsonl').revision, name: 'You', isUser: true, mes: '首条消息' });
    assert.equal(fs.readFileSync(emptyFile, 'utf8').endsWith('\n'), false, 'native ST format has no trailing LF');
    assert.deepEqual(adapter.readChatHistory('Alice', 'empty.jsonl').map(m => m.content), ['首条消息']);
    assert.equal(stReadChatData(emptyFile).length, 2);

    // 2. Header-only file (no trailing LF)
    const headOnlyFile = path.join(tmp, 'chats', 'Alice', 'head-only.jsonl');
    fs.writeFileSync(headOnlyFile, JSON.stringify(header), 'utf8');
    adapter.appendChatMessage('Alice', 'head-only.jsonl', { expectedRevision:adapter.inspectChatFile('Alice','head-only.jsonl').revision, name: 'You', isUser: true, mes: '仅头追加' });
    assert.deepEqual(adapter.readChatHistory('Alice', 'head-only.jsonl').map(m => m.content), ['仅头追加']);
    assert.equal(stReadChatData(headOnlyFile).length, 2);

    // 3. Native ST file (no trailing LF), LF file, and CRLF file
    for (const [label, suffix] of [['no-lf', ''], ['lf', '\n'], ['crlf', '\r\n']]) {
      const fname = `case-${label}.jsonl`;
      const fpath = path.join(tmp, 'chats', 'Alice', fname);
      fs.writeFileSync(fpath, [JSON.stringify(header), JSON.stringify(msgA)].join('\n') + suffix, 'utf8');

      adapter.appendChatMessage('Alice', fname, { expectedRevision:adapter.inspectChatFile('Alice',fname).revision, name: 'You', isUser: true, mes: `追加消息-${label}` });
      const rawAfter = fs.readFileSync(fpath, 'utf8');
      assert.equal(rawAfter.endsWith('\n'), false, `${label}: output should preserve ST no-trailing-LF format`);
      const inspected = adapter.inspectChatFile('Alice', fname);
      assert.equal(inspected.corruptedLines.length, 0, `${label}: zero corrupted lines`);
      assert.deepEqual(
        adapter.readChatHistory('Alice', fname).map(m => m.content),
        ['历史消息 A', `追加消息-${label}`],
      );
      const stRows = stReadChatData(fpath);
      assert.equal(stRows.length, 3, `${label}: ST getChatData must read header + A + B`);
      assert.equal(stRows[1].mes, '历史消息 A');
      assert.equal(stRows[2].mes, `追加消息-${label}`);
    }

    // 4. Interleaved native ST trySaveChat overwrite <-> fast-start append
    const interFile = path.join(tmp, 'chats', 'Alice', 'interleave.jsonl');
    stSaveChatNative(interFile, [header, msgA]);
    adapter.appendChatMessage('Alice', 'interleave.jsonl', { expectedRevision:adapter.inspectChatFile('Alice','interleave.jsonl').revision, name: 'You', isUser: true, mes: '快启1' });
    const afterFast1 = stReadChatData(interFile);
    assert.equal(afterFast1.length, 3);
    // Simulate ST native save adding another message (again no trailing LF)
    stSaveChatNative(interFile, [...afterFast1, { name: 'Alice', is_user: false, mes: '原生2', send_date: '2026-12-17T00:02:00.000Z', extra: {} }]);
    adapter.appendChatMessage('Alice', 'interleave.jsonl', { expectedRevision:adapter.inspectChatFile('Alice','interleave.jsonl').revision, name: 'You', isUser: true, mes: '快启3' });
    assert.deepEqual(
      adapter.readChatHistory('Alice', 'interleave.jsonl').map(m => m.content),
      ['历史消息 A', '快启1', '原生2', '快启3'],
    );
    assert.deepEqual(
      stReadChatData(interFile).slice(1).map(m => m.mes),
      ['历史消息 A', '快启1', '原生2', '快启3'],
    );

    // Verify ST-compatible backup files were created under backups/
    const backups = fs.readdirSync(path.join(tmp, 'backups')).filter(f => f.startsWith('chat_alice_') && f.endsWith('.jsonl'));
    assert.ok(backups.length >= 1, 'backup copy must be written under <webDataDir>/backups');

    // 5. Integrity mismatch refusal (leaves original file untouched)
    const noLfPath = path.join(tmp, 'chats', 'Alice', 'case-no-lf.jsonl');
    const bytesBeforeMismatch = fs.readFileSync(noLfPath, 'utf8');
    assert.throws(
      () => adapter.appendChatMessage('Alice', 'case-no-lf.jsonl', { name: 'You', isUser: true, mes: '冲突', expectedIntegrity: 'wrong-slug' }),
      err => err.code === 'CHAT_INTEGRITY_MISMATCH' && err.statusCode === 409,
    );
    assert.equal(fs.readFileSync(noLfPath, 'utf8'), bytesBeforeMismatch);

    // 6. Existing corrupted/glued line refusal: MUST stop and NEVER overwrite original file!
    const corruptPath = path.join(tmp, 'chats', 'Alice', 'corrupt.jsonl');
    const gluedContent = `${JSON.stringify(header)}\n${JSON.stringify(msgA)}{"name":"You","is_user":true,"mes":"glued"}`;
    fs.writeFileSync(corruptPath, gluedContent, 'utf8');
    assert.throws(
      () => adapter.appendChatMessage('Alice', 'corrupt.jsonl', { name: 'You', isUser: true, mes: '新消息' }),
      err => err.code === 'CHAT_CORRUPTED' && err.statusCode === 409 && err.corruptedLines?.[0]?.lineNumber === 2,
    );
    assert.equal(fs.readFileSync(corruptPath, 'utf8'), gluedContent, 'corrupted file must remain byte-for-byte untouched');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('SillyTavern lazy Express routers and lazy heavy deps serve core & on-demand endpoints cleanly on first hit', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-st-lazy-'));
  // A clean build must never accidentally validate another developer's running instance.
  const { createServer } = await import('node:net');
  const probe=createServer(); await new Promise((resolve,reject)=>{probe.once('error',reject);probe.listen(0,'127.0.0.1',resolve);});
  const port=probe.address().port; await new Promise(resolve=>probe.close(resolve));
  const stDir = path.join(REPO_ROOT, 'SillyTavern');
  const child = spawn(process.execPath, [
    path.join(stDir, 'server.js'),
    '--port', String(port),
    '--browserLaunchEnabled', 'false',
    '--dataRoot', tmp,
  ], {
    cwd: stDir,
    env: { ...process.env, NODE_ENV: 'production' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  // Subscribe at spawn: if a missing clean-checkout dependency kills the child
  // before readiness, registering 'exit' only in finally would wait forever.
  const closed = new Promise(resolve => { child.once('exit',resolve); child.once('error',resolve); });
  let stderr = '';
  let stdout='';child.stdout.on('data',d=>{stdout=(stdout+d).slice(-2500)});
  child.stderr.on('data', d => { stderr += d; });

  try {
    const deadline = Date.now() + 15_000;
    let ready = false;
    while (Date.now() < deadline && child.exitCode === null && child.signalCode === null) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/`, { method: 'HEAD', signal: AbortSignal.timeout(250) });
        if (r.ok) { ready = true; break; }
      } catch {}
      await new Promise(r => setTimeout(r, 25));
    }
    assert.equal(ready, true, `SillyTavern failed to start cleanly: ${(stderr || stdout).slice(-700)}`);

    // Acquire CSRF token + session cookie
    const csrfRes = await fetch(`http://127.0.0.1:${port}/csrf-token`);
    assert.equal(csrfRes.status, 200);
    const cookie = csrfRes.headers.getSetCookie?.()?.map(c => c.split(';')[0]).join('; ') || '';
    const { token } = await csrfRes.json();
    const hdr = { 'Content-Type': 'application/json', 'X-CSRF-Token': token, Cookie: cookie };

    // Verify lazy-mounted routers across core + heavy optional paths respond identically on first hit
    const discover = await fetch(`http://127.0.0.1:${port}/api/extensions/discover`, { headers: hdr });
    assert.equal(discover.status, 200);
    assert.ok(Array.isArray(await discover.json()));

    const settings = await fetch(`http://127.0.0.1:${port}/api/settings/get`, { method: 'POST', headers: hdr, body: '{}' });
    assert.equal(settings.status, 200);

    const chars = await fetch(`http://127.0.0.1:${port}/api/characters/all`, { method: 'POST', headers: hdr, body: '{}' });
    assert.equal(chars.status, 200);
    assert.ok(Array.isArray(await chars.json()));

    const avatars = await fetch(`http://127.0.0.1:${port}/api/avatars/get`, { method: 'POST', headers: hdr, body: '{}' });
    assert.equal(avatars.status, 200);
    assert.ok(Array.isArray(await avatars.json()));

    const recent = await fetch(`http://127.0.0.1:${port}/api/chats/recent`, { method: 'POST', headers: hdr, body: JSON.stringify({ max: 5 }) });
    assert.equal(recent.status, 200);

    const tok = await fetch(`http://127.0.0.1:${port}/api/tokenizers/openai/count`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify([{ role: 'user', content: '你好霜庭酒馆' }]),
    });
    assert.equal(tok.status, 200);
    const tokBody = await tok.json();
    assert.ok(Number(tokBody.token_count) > 0);

    const vec = await fetch(`http://127.0.0.1:${port}/api/vector/list`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ collectionId: 'lazy-check', source: 'transformers', embeddings: {} }),
    });
    assert.equal(vec.status, 200);

    // Verify immutable vendor static caching on /lib and /webfonts
    const libRes = await fetch(`http://127.0.0.1:${port}/lib/polyfill.js`, { method: 'HEAD' });
    assert.equal(libRes.status, 200);
    assert.match(libRes.headers.get('cache-control') || '', /max-age=604800/);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
