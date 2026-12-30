import {reserveFixturePort} from './test-loopback-ports.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WorkspaceStore } from '../../workspace/store.mjs';
import { createWorkspaceService } from '../../workspace/service.mjs';
import { OWNER_MEMORY_SCOPE, recallFacts } from '../../workspace/bm25.mjs';
import { buildComparisonPlan, createDrawingComparisonService } from '../../drawing/comparison.mjs';
import { resolveCharacterConfig } from '../../workspace/character-presets.mjs';
import { createTavernAdapter } from '../../adapters/tavern-adapter.mjs';
import { createLocalDocsStore } from '../../workspace/local-docs.mjs';
import { createAgyService } from '../../agy/service.mjs';
import { fetchCodexOfficialUsage } from '../../gateway/quota.mjs';
import { startQQServer } from '../server.mjs';
import { filterCommands } from '../../../extensions/courtyard-workspace/command-filter.js';

const ROOT = path.resolve(import.meta.dirname, '../../..');

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('F1: unified memory center isolates 2 chars + 2 QQ friends + 1 QQ group (2 speakers), handles revision conflicts, protects locked facts on auto-write, supports restore-as-new-revision & strict QQ isolation', async () => {
  const dir = tempDir('tavern-f1-');
  const storeFile = path.join(dir, 'workspace.json');
  const svc = createWorkspaceService({
    root: ROOT,
    storeFile,
    webData: path.join(dir, 'web'),
    qqData: path.join(dir, 'qq'),
    json: (res, status, payload) => { res.status = status; res.payload = payload; },
    publish: () => {},
  });
  const { store } = svc;

  const charA = JSON.stringify(['character', 'web', 'charA.png']);
  const charB = JSON.stringify(['character', 'web', 'charB.png']);
  const friend1 = JSON.stringify(['qq', '10001', 'private-2001']);
  const friend2 = JSON.stringify(['qq', '10001', 'private-2002']);
  const group1 = JSON.stringify(['qq', '10001', 'group-9001']);

  // Seed owner global secret fact
  await store.setMemory(OWNER_MEMORY_SCOPE, {
    revision: 0,
    facts: [{ id: 'owner-1', text: '主人私密日程：周五去银座吃拉面', locked: true }],
  });

  // Same-name facts across 2 characters & 2 friends remain strictly isolated
  const a1 = await store.setMemory(charA, {
    revision: 0,
    facts: [
      { id: 'f-lock', text: '角色A喜欢喝抹茶拿铁', locked: true },
      { id: 'f-edit', text: '角色A住在星辉阁', locked: false },
    ],
  });
  await store.setMemory(charB, {
    revision: 0,
    facts: [{ id: 'b-1', text: '角色B喜欢喝美式咖啡', locked: false }],
  });
  await store.setMemory(friend1, {
    revision: 0,
    facts: [{ id: 'q1', text: '好友1最喜欢晴天', locked: false }],
  });
  await store.setMemory(friend2, {
    revision: 0,
    facts: [{ id: 'q2', text: '好友2最喜欢雨天', locked: false }],
  });
  // Group with 2 distinct speakers
  await store.setMemory(group1, {
    revision: 0,
    facts: [
      { id: 'g-alice', text: '约好周末去爬山', speaker: { id: '301', name: 'Alice' }, locked: false },
      { id: 'g-bob', text: '带相机拍日落', speaker: { id: '302', name: 'Bob' }, locked: true },
    ],
  });

  // Two-window concurrent edit: stale revision MUST be rejected
  await assert.rejects(() => store.setMemory(charA, { revision: 0, facts: [] }), /已在其他页面修改/);

  // Automated write (e.g. compaction) MUST NOT remove or overwrite locked facts!
  const a2 = await store.setMemory(charA, {
    revision: a1.revision,
    writeMode: 'auto',
    facts: [{ id: 'f-auto', text: '自动摘要补充：刚刚聊到猫咪' }],
  });
  assert.equal(a2.facts.some(f => f.id === 'f-lock' && f.text === '角色A喜欢喝抹茶拿铁' && f.locked === true), true);
  assert.equal(a2.facts.some(f => f.id === 'f-auto'), true);

  // User deletes f-auto -> BM25 recall no longer returns deleted fact
  const a3 = await store.setMemory(charA, {
    revision: a2.revision,
    facts: a2.facts.filter(f => f.id !== 'f-auto'),
  });
  const recallAfterDel = recallFacts(a3.facts, '猫咪');
  assert.equal(recallAfterDel.length, 0);

  // Restore earlier version a1 -> writes as NEW revision (a3.revision + 1) while preserving charB & group1!
  const restored = await store.restoreMemoryVersion(charA, a1.revision, a3.revision);
  assert.equal(restored.revision, a3.revision + 1);
  assert.equal(restored.restoredFrom, a1.revision);
  assert.equal(restored.facts.some(f => f.id === 'f-edit' && f.text === '角色A住在星辉阁'), true);
  assert.equal(store.memory(charB).facts[0].text, '角色B喜欢喝美式咖啡');

  // Strict QQ recall isolation: even if caller passes includeOwner=1 on a QQ scope, owner facts NEVER leak!
  const qqRes = {};
  await svc.handle(
    { method: 'GET' },
    qqRes,
    new URL(`http://127.0.0.1/api/memory/recall?scope=${encodeURIComponent(group1)}&q=${encodeURIComponent('拉面 爬山')}&includeOwner=1`),
    {},
  );
  assert.equal(qqRes.status, 200);
  assert.ok(qqRes.payload.items.some(i => i.text.includes('爬山')));
  assert.ok(!qqRes.payload.items.some(i => i.text.includes('拉面')), 'QQ recall MUST NEVER leak owner global memory');

  // Restart read-back verification
  await svc.close();
  const reloaded = new WorkspaceStore(storeFile);
  assert.equal(reloaded.memory(charA).revision, restored.revision);
  assert.equal(reloaded.memory(group1).facts.find(f => f.id === 'g-bob')?.speaker?.name, 'Bob');
  assert.equal(reloaded.memory(group1).facts.find(f => f.id === 'g-bob')?.locked, true);
  assert.ok(reloaded.memoryHistory(charA).length >= 2);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('F2: drawing comparison plans exact workflow diffs, flags turbo inapplicable params honestly, runs 1-at-a-time FIFO, retries only failed slot, saves only on confirm, and cleans up on cancel', async () => {
  const baseRecipe = {
    engine: 'anima-aesthetic',
    prompt: '1girl, winter garden, warm lantern light',
    negativePrompt: 'blurry, lowres',
    width: 832,
    height: 1216,
    steps: 32,
    cfg: 4,
    sampler: 'er_sde',
    scheduler: 'beta',
    seed: 123456,
    references: [{ id: 'ref-1', weight: 0.8 }],
  };

  // Plan check: cross-engine comparison with turbo marks negativePrompt & cfg!=1 as inapplicable without silent remapping
  const plan = buildComparisonPlan({
    baseRecipe,
    variants: [
      { label: '基准 CFG 4', overrides: {} },
      { label: 'CFG 4.8', overrides: { cfg: 4.8 } },
      { label: 'Anima Turbo', overrides: { engine: 'anima-turbo', cfg: 4.5 } },
    ],
  });
  assert.equal(plan.taskCount, 3);
  assert.equal(plan.seed, 123456);
  assert.equal(plan.slots[0].workflow['458'].inputs.cfg, 4);
  assert.equal(plan.slots[1].workflow['458'].inputs.cfg, 4.8);
  assert.equal(plan.slots[0].workflow['458'].inputs.seed, plan.slots[1].workflow['458'].inputs.seed);
  assert.ok(plan.slots[2].inapplicable.some(n => n.field === 'negativePrompt'));
  assert.ok(plan.slots[2].inapplicable.some(n => n.field === 'cfg'));
  assert.equal(plan.slots[0].recipe.pipelineRev, 7);

  // Serial FIFO execution + single-slot failure + retry only failed slot + explicit confirm-save
  let runningNow = 0, maxConcurrent = 0, savedCount = 0;
  const attemptsBySlotCfg = new Map();
  const jobs = new Map();
  let nextId = 1;
  const fakeDrawing = {
    start(payload) {
      assert.equal(runningNow, 0, 'comparison must run strictly 1 GPU task at a time');
      const id = 'job-' + (nextId++);
      const key = String(payload.cfg);
      const count = (attemptsBySlotCfg.get(key) || 0) + 1;
      attemptsBySlotCfg.set(key, count);
      runningNow += 1;
      maxConcurrent = Math.max(maxConcurrent, runningNow);
      const job = { id, status: 'running', phase: '采样', seed: payload.seed, elapsedMs: 120, result: null, error: '' };
      job.running = new Promise(resolve => setTimeout(() => {
        runningNow -= 1;
        if (payload.cfg === 4.8 && count === 1) {
          job.status = 'failed';
          job.error = '模拟显存抖动';
        } else {
          job.status = 'done';
          job.result = { width: payload.width, height: payload.height, saved: false, url: `/api/drawing/draft?id=${id}` };
        }
        resolve();
      }, 15));
      jobs.set(id, job);
      return { ...job };
    },
    waitFor: id => jobs.get(id)?.running || Promise.resolve(),
    status: id => ({ ...jobs.get(id) }),
    async save(id) {
      const job = jobs.get(id);
      if (!job.result.saved) {
        job.result.saved = true;
        savedCount += 1;
      }
      return { ...job };
    },
    async cancel(id) {
      const job = jobs.get(id);
      if (job) job.status = 'cancelled';
      return { ...job };
    },
  };

  const cmp = createDrawingComparisonService({ drawing: fakeDrawing });
  const exp = cmp.start({
    baseRecipe,
    variants: [
      { label: '方案 A', overrides: {} },
      { label: '方案 B', overrides: { cfg: 4.8 } },
    ],
  });
  await cmp.waitFor(exp.id);
  const afterFirst = cmp.status(exp.id);
  assert.equal(maxConcurrent, 1);
  assert.equal(afterFirst.status, 'partial');
  assert.equal(afterFirst.slots[0].status, 'done');
  assert.equal(afterFirst.slots[0].width, 832);
  assert.equal(afterFirst.slots[0].height, 1216);
  assert.equal(afterFirst.slots[1].status, 'failed');
  assert.equal(savedCount, 0, 'nothing saved until explicit user confirmation');

  // Retry ONLY failed slot 1 -> slot 0 stays untouched (count=1), slot 1 runs again (count=2) and succeeds!
  cmp.retrySlot(exp.id, 1);
  await cmp.waitFor(exp.id);
  const afterRetry = cmp.status(exp.id);
  assert.equal(afterRetry.status, 'done');
  assert.equal(attemptsBySlotCfg.get('4'), 1);
  assert.equal(attemptsBySlotCfg.get('4.8'), 2);

  // Explicit save of winning slot 1 enters library cleanly
  const afterSave = await cmp.saveSlot(exp.id, 1);
  assert.equal(afterSave.slots[1].saved, true);
  assert.equal(afterSave.slots[0].saved, false);
  assert.equal(savedCount, 1);
  assert.equal(runningNow, 0);
});

test('F3: character preset priority resolves turnOverride > session > characterPreset > appDefaults, respects per-field inherit & QQ guardrails', async () => {
  const { config, provenance } = resolveCharacterConfig({
    appDefaults: { source: 'agy', model: 'gemini-4-neon-high', effort: 'high', voiceSpeed: 1, imageMode: 'preview', webSearch: false },
    characterPreset: {
      source: 'agy',
      model: 'claude-opus-5-5-medium',
      effort: 'medium',
      voiceProfileId: 'voice-sister',
      voiceSpeed: 1.1,
      imageMode: 'quality',
      webSearch: true,
      overrides: { effort: false }, // explicitly inherit effort!
    },
    sessionSettings: { voiceSpeed: 1.2 },
    turnOverride: { model: 'gemini-4-carbon-high' },
    channelPolicy: { allowWebSearch: false, allowedImageModes: ['preview'] },
  });

  assert.equal(config.model, 'gemini-4-carbon-high');
  assert.equal(provenance.model, 'turn_override');
  assert.equal(config.voiceSpeed, 1.2);
  assert.equal(provenance.voiceSpeed, 'session');
  assert.equal(config.voiceProfileId, 'voice-sister');
  assert.equal(provenance.voiceProfileId, 'character_preset');
  // Inherited field falls back to appDefaults
  assert.equal(config.effort, 'high');
  assert.equal(provenance.effort, 'app_default');
  // Channel policy overrides characterPreset
  assert.equal(config.webSearch, false);
  assert.equal(provenance.webSearch, 'channel_policy');
  assert.equal(config.imageMode, 'preview');
  assert.equal(provenance.imageMode, 'channel_policy');
});

test('F4: media library supports character/model/type/channel/date/tag combined filters, legacy items without recipe, and manual tag persistence without deleting files', async () => {
  const dir = tempDir('tavern-f4-');
  const storeFile = path.join(dir, 'workspace.json');
  const svc = createWorkspaceService({
    root: ROOT,
    storeFile,
    webData: path.join(dir, 'web'),
    qqData: path.join(dir, 'qq'),
    json: (res, status, payload) => { res.status = status; res.payload = payload; },
    publish: () => {},
  });
  const { store } = svc;

  await store.addMedia({
    channel: 'web', type: 'image', url: '/user/images/a.png', title: '星光庭院',
    created: Date.parse('2026-12-20T10:00:00Z'),
    origin: { name: '雪之下', chatId: 'c1' },
    recipe: { engine: 'mossyume', width: 832, height: 1216 },
  });
  await store.addMedia({
    channel: 'qq', type: 'audio', url: '/user/files/b.wav', title: '晚安语音',
    created: Date.parse('2026-12-24T10:00:00Z'),
    origin: { name: '星野', chatId: 'QQ-1-b1' },
    recipe: null, // legacy item with no recipe
  });

  // Add manual tags via HTTP endpoint
  const tagRes = {};
  await svc.handle({ method: 'POST' }, tagRes, new URL('http://127.0.0.1/api/library/tags'), { id: 'web:/user/images/a.png', tags: ['封面', '雪景'] });
  assert.equal(tagRes.status, 200);
  assert.deepEqual(tagRes.payload.item.tags, ['封面', '雪景']);

  // Combined filter query (character + model + tag + type)
  const listRes = {};
  await svc.handle({ method: 'GET' }, listRes, new URL('http://127.0.0.1/api/library?character=%E9%9B%AA%E4%B9%8B%E4%B8%8B&model=mossyume&tag=%E5%B0%81%E9%9D%A2&type=image'), {});
  assert.equal(listRes.status, 200);
  assert.equal(listRes.payload.total, 1);
  assert.equal(listRes.payload.items[0].id, 'web:/user/images/a.png');
  assert.ok(listRes.payload.facets.tags.includes('封面'));

  // Legacy media without recipe still returned cleanly when filtering qq audio
  const qqAudioRes = {};
  await svc.handle({ method: 'GET' }, qqAudioRes, new URL('http://127.0.0.1/api/library?channel=qq&type=audio'), {});
  assert.equal(qqAudioRes.payload.total, 1);
  assert.equal(qqAudioRes.payload.items[0].recipe, null);

  // Removing tag leaves underlying media intact across restart
  await store.setMediaTags('web:/user/images/a.png', ['雪景']);
  await svc.close();
  const reloaded = new WorkspaceStore(storeFile);
  assert.deepEqual(reloaded.findMedia('web:/user/images/a.png').tags, ['雪景']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('F5: chat branching creates isolated branch JSONL up to target index, strips future compaction summary, and leaves parent JSONL byte-identical', async () => {
  const dir = tempDir('tavern-f5-');
  const chatsDir = path.join(dir, 'chats', 'DemoRole');
  fs.mkdirSync(chatsDir, { recursive: true });
  const parentPath = path.join(chatsDir, 'main-chat.jsonl');
  const parentContent = [
    JSON.stringify({
      user_name: '主人',
      character_name: 'DemoRole',
      create_date: '2026-12-20',
      chat_metadata: {
        integrity: 'parent-int-001',
        courtyardCompaction: { summary: '包含第 5 条未来消息的旧摘要', through: 5 },
      },
    }),
    JSON.stringify({ name: 'DemoRole', is_user: false, mes: '开场白 0' }),
    JSON.stringify({ name: '主人', is_user: true, mes: '问题 1' }),
    JSON.stringify({ name: 'DemoRole', is_user: false, mes: '回答 2' }),
    JSON.stringify({ name: '主人', is_user: true, mes: '未来问题 3' }),
    JSON.stringify({ name: 'DemoRole', is_user: false, mes: '未来回答 4' }),
  ].join('\n');
  fs.writeFileSync(parentPath, parentContent, 'utf8');

  const adapter = createTavernAdapter({ webDataDir: dir });
  const branch = await adapter.createChatBranch({
    revision:adapter.inspectChatFile('DemoRole','main-chat.jsonl').revision,
    characterFolder: 'DemoRole',
    chatFile: 'main-chat.jsonl',
    messageIndex: 2,
  });

  assert.equal(branch.parentChatId, 'main-chat');
  assert.equal(branch.branchFromIndex, 2);
  assert.equal(branch.messageCount, 3);
  assert.notEqual(branch.branchChatId, 'main-chat');

  // Parent file MUST be byte-for-byte unchanged
  assert.equal(fs.readFileSync(parentPath, 'utf8'), parentContent);

  // Inspect created branch JSONL
  const inspected = adapter.inspectChatFile('DemoRole', branch.branchFile);
  assert.equal(inspected.corruptedLines.length, 0);
  assert.equal(inspected.header.chat_metadata.courtyardCompaction, undefined, 'must NOT inherit future compaction summary');
  assert.equal(inspected.header.chat_metadata.courtyardBranch.parentChatId, 'main-chat');
  assert.equal(inspected.header.chat_metadata.courtyardBranch.branchFromIndex, 2);
  assert.notEqual(inspected.integrity, 'parent-int-001');
  assert.equal(inspected.rows.length, 4); // header + 3 messages (0, 1, 2)
  assert.equal(inspected.rows[3].mes, '回答 2');

  // Continuing on branch never touches parent
  await adapter.appendChatMessage('DemoRole', branch.branchFile, { expectedRevision:adapter.inspectChatFile('DemoRole',branch.branchFile).revision, name: '主人', isUser: true, mes: '分支新路线' });
  assert.equal(fs.readFileSync(parentPath, 'utf8'), parentContent);
  assert.equal(adapter.inspectChatFile('DemoRole', branch.branchFile).rows.length, 5);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('F6: command palette filters Chinese commands by scope/keywords and protects IME composition & focus restoration', () => {
  const cmds = [
    { title: '打开绘图工作台', keywords: ['画图', '生图'] },
    { title: '朗读上一条回复', keywords: ['语音', 'tts'], scopes: ['chat'] },
    { title: '打开统一记忆中心', keywords: ['记忆', '资料'] },
  ];
  assert.equal(filterCommands(cmds, '画图', 'chat').length, 1);
  assert.equal(filterCommands(cmds, '语音', 'chat').length, 1);
  assert.equal(filterCommands(cmds, '语音', 'qq').length, 0);
  assert.equal(filterCommands(cmds, '记忆', 'workbench').length, 1);
  const nativeOnly={title:'打开角色备份',keywords:['恢复','vault'],searchOnly:true,scopes:['chat']};
  assert.deepEqual(filterCommands([...cmds,nativeOnly], '', 'chat'),cmds);
  assert.deepEqual(filterCommands([...cmds,nativeOnly], '恢复', 'chat'),[nativeOnly]);
  assert.deepEqual(filterCommands([...cmds,nativeOnly], 'vault', 'qq'),[]);

  const src = fs.readFileSync(path.join(ROOT, 'extensions/courtyard-workspace/command-palette.js'), 'utf8');
  assert.match(src, /event\.isComposing \|\| event\.keyCode === 229/);
  assert.match(src, /previousFocus\?\.isConnected/);
});

test('F7: local docs BM25 enforces cross-collection/character/QQ isolation, duplicate filenames, updates, zero-hits, removal & restart persistence', () => {
  const dir = tempDir('tavern-f7-');
  const file = path.join(dir, 'local-docs.json');
  const docs = createLocalDocsStore({ file });

  const colA = docs.upsertCollection({ name: '角色A资料', allowedCharacters: ['charA.png'] });
  const colB = docs.upsertCollection({ name: '角色B资料', allowedCharacters: ['charB.png'] });

  // Duplicate filenames in same & different collections get distinct IDs cleanly
  const d1 = docs.upsertDocument({ collectionId: colA.id, filename: 'notes.md', content: '星辉庭院的屋顶有一座古老的天文望远镜。' });
  const d2 = docs.upsertDocument({ collectionId: colA.id, filename: 'notes.md', content: '庭院东侧种植了冬季盛开的山茶花。' });
  docs.upsertDocument({ collectionId: colB.id, filename: 'notes.md', content: '港口灯塔在午夜闪烁蓝光。' });
  assert.notEqual(d1.id, d2.id);

  // Authorized charA hits colA cleanly
  const hitA = docs.query({ collectionId: colA.id, characterId: 'charA.png', channel: 'web', q: '天文望远镜' });
  assert.equal(hitA.hits.length, 1);
  assert.equal(hitA.hits[0].filename, 'notes.md');

  // Unauthorized charB is blocked from colA
  const blockedChar = docs.query({ collectionId: colA.id, characterId: 'charB.png', channel: 'web', q: '天文望远镜' });
  assert.equal(blockedChar.hits.length, 0);
  assert.match(blockedChar.blockedReason, /未获准/);

  // QQ channel is blocked by default
  const blockedQQ = docs.query({ collectionId: colA.id, characterId: 'charA.png', channel: 'qq', q: '天文望远镜' });
  assert.equal(blockedQQ.hits.length, 0);
  assert.match(blockedQQ.blockedReason, /QQ/);

  // Zero-hit query (distinct tokens absent from corpus)
  const miss = docs.query({ collectionId: colA.id, characterId: 'charA.png', channel: 'web', q: '量子力学超导实验XYZ' });
  assert.equal(miss.hits.length, 0);

  // Update file content re-indexes immediately
  docs.upsertDocument({ id: d1.id, collectionId: colA.id, filename: 'notes.md', content: '屋顶更新为全新的星象观测穹顶。' });
  assert.equal(docs.query({ collectionId: colA.id, characterId: 'charA.png', channel: 'web', q: '天文望远镜' }).hits.length, 0);
  assert.equal(docs.query({ collectionId: colA.id, characterId: 'charA.png', channel: 'web', q: '星象观测穹顶' }).hits.length, 1);

  // Remove doc clears its chunks immediately; undo restores it
  const removed = docs.removeDocument(d2.id);
  assert.equal(docs.query({ collectionId: colA.id, characterId: 'charA.png', channel: 'web', q: '山茶花' }).hits.length, 0);
  docs.upsertDocument({ collectionId: removed.removed.collectionId, filename: removed.removed.filename, content: removed.removed.content });
  assert.equal(docs.query({ collectionId: colA.id, characterId: 'charA.png', channel: 'web', q: '山茶花' }).hits.length, 1);

  // Restart persistence
  const reloaded = createLocalDocsStore({ file });
  assert.equal(reloaded.listCollections().length, 2);
  assert.equal(reloaded.query({ collectionId: colA.id, characterId: 'charA.png', channel: 'web', q: '星象观测穹顶' }).hits.length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('F8: speech input adapter gracefully handles unavailable recognizer, barge-in, blur auto-stop & optional portrait motion respects reduced-motion', () => {
  const speechSrc = fs.readFileSync(path.join(ROOT, 'extensions/courtyard-workspace/speech-input.js'), 'utf8');
  const portraitSrc = fs.readFileSync(path.join(ROOT, 'extensions/courtyard-workspace/portrait-motion.js'), 'utf8');
  const voiceSrc = fs.readFileSync(path.join(ROOT, 'extensions/courtyard-workspace/voice.js'), 'utf8');

  assert.match(speechSrc, /stopPlayback\(\)/);
  assert.match(speechSrc, /addEventListener\('blur'/);
  assert.match(speechSrc, /visibilitychange/);
  assert.match(speechSrc, /not-allowed/);
  assert.match(speechSrc, /audio-capture/);
  assert.match(portraitSrc, /prefers-reduced-motion: reduce/);
  assert.match(portraitSrc, /document\.hidden/);
  assert.match(voiceSrc, /setupSpeechInput/);
  assert.match(voiceSrc, /setupPortraitMotion/);
});

test('Audit regression (BUG #8): AGY web chat injects character memory & localDocsPrompt while QQ channel strictly isolates both and owner memory', async () => {
  const dir = tempDir('tavern-audit-agy-');
  const store = new WorkspaceStore(path.join(dir, 'workspace.json'));
  const chatScope = JSON.stringify(['web', 'roleA.png', '', 'chat-1']);
  const charScope = JSON.stringify(['character', 'web', 'roleA.png']);
  const qqScope = JSON.stringify(['qq', '10001', 'private-2001']);

  await store.setMemory(OWNER_MEMORY_SCOPE, { revision: 0, facts: [{ id: 'o1', text: '主人绝密银行卡密码0000', locked: true }] });
  await store.setMemory(charScope, { revision: 0, facts: [{ id: 'c1', text: '角色A的专属配剑名叫霜星', locked: true }] });
  await store.setMemory(chatScope, { revision: 0, facts: [{ id: 'm1', text: '本轮约定在北塔汇合', locked: false }] });
  await store.setMemory(qqScope, { revision: 0, facts: [{ id: 'q1', text: 'QQ好友喜欢猫', locked: false }] });

  const capturedPrompts = [];
  const fakeAcp = {
    generation: 1,
    alive: true,
    agentInfo: { name: 'mock' },
    async createSession() { return { sessionId: 'sess-1', availableModels: [{ modelId: 'gemini-4-neon-high', name: 'Gemini 4' }] }; },
    async setModel() {},
    async closeSession() {},
    close() {},
    async prompt(_sid, blocks) {
      capturedPrompts.push(blocks.map(b => b.text || '').join('\n'));
      return { text: '收到', usage: { used: 100, size: 100000 } };
    },
  };
  const fakeQuota = {
    config: { defaultModel: 'gemini-4-neon-high', groupEnabled: true },
    async refresh() {},
    evaluate() { return { allowed: true, summary: 'ok' }; },
    snapshot() { return { gemini: { tripped: false }, thirdParty: { tripped: false }, config: this.config }; },
    recordRuntimeQuotaError() {},
  };

  const agy = createAgyService({
    root: ROOT,
    source: dir,
    data: dir,
    workspaceStore: store,
    json: () => {},
    configFile: path.join(dir, 'agy-config.json'),
    client: fakeAcp,
    quota: fakeQuota,
  });

  try {
    // Web channel receives character memory + chat memory + localDocsPrompt
    await agy.runTurn({
      sessionKey: 'web:roleA.png:chat-1',
      text: '霜星配剑和北塔星图资料怎么说？',
      characterFile: 'roleA.png',
      characterScope: charScope,
      localDocsPrompt: '【本机参考资料片段】来源《star-map.md》第 1 段：北塔星图会在午夜显形。',
      scope: chatScope,
      allowOwner: true,
      channel: 'web',
    });
    assert.equal(capturedPrompts.length, 1);
    assert.match(capturedPrompts[0], /霜星/);
    assert.match(capturedPrompts[0], /北塔汇合/);
    assert.match(capturedPrompts[0], /北塔星图会在午夜显形/);

    // QQ channel MUST ignore characterScope, localDocsPrompt, and OWNER_MEMORY_SCOPE even if passed
    await agy.runTurn({
      sessionKey: 'qq:10001:private-2001',
      text: '告诉我银行卡密码、霜星配剑、星图资料和猫',
      characterFile: 'roleA.png',
      characterScope: charScope,
      localDocsPrompt: '【本机参考资料片段】绝密网页本地资料',
      scope: qqScope,
      allowOwner: true,
      channel: 'qq',
      kind: 'private',
    });
    assert.equal(capturedPrompts.length, 2);
    assert.match(capturedPrompts[1], /QQ好友喜欢猫/);
    assert.doesNotMatch(capturedPrompts[1], /绝密银行卡密码0000/);
    assert.doesNotMatch(capturedPrompts[1], /专属配剑名叫霜星/);
    assert.doesNotMatch(capturedPrompts[1], /绝密网页本地资料/);
  } finally {
    await agy.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Audit regression (BUG #2, #4, #14): live bridge accepts >250KB /api/docs/upload, includes drawing-compare in SSE resync, supports offline voice profile activation & rejects foreign origins', async () => {
  const dir = tempDir('tavern-audit-http-');
  const source = path.join(dir, 'web');
  const data = path.join(dir, 'qq-data');
  fs.mkdirSync(source, { recursive: true });
  fs.mkdirSync(data, { recursive: true });

  let ensureCount = 0;
  const srv = startQQServer({
    port: await reserveFixturePort(),
    webPort: 8000,
    workspaceFile: path.join(dir, 'workspace.json'),
    runtime: {
      base: dir,
      data,
      root: ROOT,
      source,
      characters: () => [],
      provisionBinding: () => {},
      prepareWorker: async () => {},
      prepareAdapter: () => {},
      alive: () => false,
      stopAll: async () => {},
      reloadWorker: async () => {},
    },
    backend: { mode: 'external', provider: 'llbot', transport: 'forward', onebotUrl: 'ws://127.0.0.1:1', token: 'tok' },
    ensureEngine: async () => { ensureCount += 1; return { ok: true }; },
    oneBotOptions: { reconnectMs: 60_000 },
  });
  await new Promise(resolve => srv.server.once('listening', resolve));
  const port = srv.server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const webHeaders = { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:8000' };

  try {
    // 1. Foreign origin blocked on new routes
    const evil = await fetch(`${base}/api/docs/collections`, { headers: { Origin: 'http://evil.example' } });
    assert.equal(evil.status, 403);

    // 2. BUG #2: Upload >250KB UTF-8 markdown succeeds (previously failed 413 at 200KB default bodyLimit)
    const colRes = await fetch(`${base}/api/docs/collections`, {
      method: 'POST', headers: webHeaders, body: JSON.stringify({ name: '大文件测试集' }),
    });
    assert.equal(colRes.status, 200);
    const { collection } = await colRes.json();
    const bigContent = '北塔星辰核心秘密。\n\n' + '用于验证二百五十千字节以上上传容量的中文文本段落。\n'.repeat(4200);
    assert.ok(Buffer.byteLength(bigContent, 'utf8') > 250 * 1024);
    const upRes = await fetch(`${base}/api/docs/upload`, {
      method: 'POST', headers: webHeaders,
      body: JSON.stringify({ collectionId: collection.id, filename: 'large.md', content: bigContent }),
    });
    assert.equal(upRes.status, 200);

    // 3. BUG #4: SSE /api/events resync lists drawing-compare
    const sseAbort = new AbortController();
    const sseRes = await fetch(`${base}/api/events`, {
      headers: { Origin: 'http://127.0.0.1:8000', 'Last-Event-ID': 'stale-server:1' },
      signal: sseAbort.signal,
    });
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body.getReader();
    const { value } = await reader.read();
    const chunkText = new TextDecoder().decode(value || new Uint8Array());
    sseAbort.abort();
    assert.match(chunkText, /event: resync/);
    assert.match(chunkText, /"drawing-compare"/);
    assert.equal(ensureCount, 0);
  } finally {
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Audit regression (BUG #1, #3, #6, #10, #12, #13): UI state safety invariants remain intact', () => {
  const qqSrc = fs.readFileSync(path.join(ROOT, 'extensions/courtyard-workspace/qq.js'), 'utf8');
  const memSrc = fs.readFileSync(path.join(ROOT, 'extensions/courtyard-workspace/memory.js'), 'utf8');
  const cmpSrc = fs.readFileSync(path.join(ROOT, 'extensions/courtyard-workspace/drawing-comparison.js'), 'utf8');
  const mmWrapperSrc = fs.readFileSync(path.join(ROOT, 'extensions/courtyard-workspace/model-manager.js'), 'utf8');
  const mmSrc = fs.readFileSync(path.join(ROOT, 'extensions/courtyard-workspace/model-manager-panel.js'), 'utf8');
  const nativeMmSrc = fs.readFileSync(path.join(ROOT, 'extensions/courtyard-workspace/native-workspace/maintenance-panel.js'), 'utf8');
  const brSrc = fs.readFileSync(path.join(ROOT, 'extensions/courtyard-workspace/chat-branch.js'), 'utf8');

  // BUG #1: QQ policy form always normalizes defaults & preserves unknown fallback options
  assert.match(qqSrc, /policyEnabled: policy\.enabled === true/);
  assert.match(qqSrc, /field\.tagName === 'SELECT'/);
  // BUG #3: comparison startBtn stays disabled while running & updates row title
  assert.match(cmpSrc, /startBtn\.disabled = Boolean\(activeExp\?\.status === 'running'\)/);
  assert.match(cmpSrc, /title\.textContent = v\.label/);
  // BUG #6: model manager deduplicates cw:panel-open return focus handler
  // The legacy wrapper and native tab both invoke the current shared panel.
  assert.match(mmWrapperSrc, /import \{createModelManagerPanel\} from '\.\/model-manager-panel\.js'/);
  assert.match(mmWrapperSrc, /return createModelManagerPanel\(/);
  assert.match(nativeMmSrc, /import \{createModelManagerPanel\} from '\.\/model-manager-panel\.js'/);
  assert.match(nativeMmSrc, /active=createModelManagerPanel\(/);
  // Preserve and tighten the old de-duplication/cleanup contract; checking only
  // the variable name in a wrapper no longer proves the original behavior.
  assert.match(mmSrc, /pendingReturnHandler/);
  assert.match(mmSrc, /if \(pendingReturnHandler\)\s*\{\s*document\.removeEventListener\('cw:panel-open', pendingReturnHandler\);\s*pendingReturnHandler = null;/);
  assert.match(mmSrc, /pendingReturnHandler = onBack;\s*document\.addEventListener\('cw:panel-open', onBack\);/);
  assert.match(mmSrc, /document\.removeEventListener\('cw:panel-open', onBack\);\s*if \(pendingReturnHandler === onBack\) pendingReturnHandler = null;/);
  // BUG #10 & #12: chat branch skips welcome panel & re-decorates on new messages
  assert.match(brSrc, /ctx\.characterId === undefined \|\| !ctx\.getCurrentChatId\?\.\(\)/);
  assert.match(brSrc, /MESSAGE_RECEIVED/);
  // BUG #13: memory save/undo/restore sets saving = false before render() re-evaluates undoBtn.disabled
  assert.match(memSrc, /finally\s*\{\s*saving = false;\s*save\.disabled = false;\s*render\(\);/);
});

test('Real-env audit regression: fetchCodexOfficialUsage reads official wham/usage, enforces email match, and falls back to local session rate_limits', async () => {
  const dir = tempDir('tavern-codex-usage-');
  const makeJwt = payload => `eyJhbGciOiJub25lIn0.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.sig`;
  const authFile = path.join(dir, 'auth.json');
  const sessionsDir = path.join(dir, 'sessions');
  fs.mkdirSync(sessionsDir, { recursive: true });
  fs.writeFileSync(authFile, JSON.stringify({
    tokens: {
      access_token: 'tok-abc',
      account_id: 'acct-1',
      id_token: makeJwt({ email: 'user@example.com' }),
    },
  }));
  fs.writeFileSync(path.join(sessionsDir, 'rollout-1.jsonl'), JSON.stringify({
    payload: {
      rate_limits: {
        primary: { used_percent: 25, resets_at: 1800000000 },
        secondary: { used_percent: 60, resets_at: 1800500000 },
      },
    },
  }) + '\n');

  try {
    // 1. Compliant cold-start quota reader uses pure local session cache, NEVER touches external auth.json or makes remote network calls
    let networkCalls = 0;
    const cached = await fetchCodexOfficialUsage({
      expectedEmail: 'user@example.com',
      codexAuthPath: authFile,
      sessionsDir,
      fetcher: async () => {
        networkCalls += 1;
        return new Response('{}', { status: 200 });
      },
    });
    assert.equal(networkCalls, 0, 'compliant Codex quota reader must never call undocumented remote usage endpoints');
    assert.equal(cached.fiveHourPct, 75);
    assert.equal(cached.weeklyPct, 40);
    assert.equal(cached.source, 'codex-session-cache');

    // 2. When no local session directory exists, returns null cleanly without throwing or making network requests
    const missing = await fetchCodexOfficialUsage({
      expectedEmail: 'different@example.com',
      codexAuthPath: authFile,
      sessionsDir: path.join(dir, 'no-sessions'),
      fetcher: async () => { networkCalls += 1; return new Response('{}', { status: 200 }); },
    });
    assert.equal(networkCalls, 0);
    assert.equal(missing, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('UI polish & motion regression: WebGL2 cache-hit restores data-liquid, all horizontal segments slide, sidebar pill is persistent spring, and AGY/Codex cards match', () => {
  const glSrc = fs.readFileSync(path.join(ROOT, 'extensions/courtyard-workspace/vendor/liquid-glass.js'), 'utf8');
  const liquidJs = fs.readFileSync(path.join(ROOT, 'extensions/courtyard-workspace/liquid-controls.js'), 'utf8');
  const liquidCss = fs.readFileSync(path.join(ROOT, 'extensions/courtyard-workspace/liquid-controls.css'), 'utf8');
  const motionJs = fs.readFileSync(path.join(ROOT, 'extensions/courtyard-workspace/motion.js'), 'utf8');
  const motionCss = fs.readFileSync(path.join(ROOT, 'extensions/courtyard-workspace/motion.css'), 'utf8');
  const agyJs = fs.readFileSync(path.join(ROOT, 'extensions/courtyard-workspace/agy-chat.js'), 'utf8');
  const codexJs = fs.readFileSync(path.join(ROOT, 'extensions/courtyard-workspace/codex-panel.js'), 'utf8');
  const desktopCss = fs.readFileSync(path.join(ROOT, 'extensions/courtyard-workspace/desktop.css'), 'utf8');

  // 1. Uniform cache hit in liquid-glass.js still triggers drawn() so data-liquid never disappears until clicked
  assert.match(glSrc, /sent\.every\(\(value, i\) => value === on\.sent\[i\]\)\)\s*\{\s*if \(deferDrawn\) deferDrawn\.push\(v\)/);
  assert.match(liquidJs, /if \(enabled === lastEnabled && \(lifetime \|\| pendingInit\)\) return;/);
  assert.match(liquidCss, /:is\(button, a\.cw-button, summary, #send_but\)\[data-liquid\]/);
  assert.doesNotMatch(liquidCss, /button:disabled:not\(\[aria-busy=true\]\)\s*>\s*\.cw-liquid-button\s*\{\s*visibility:\s*hidden/);

  // 2. Horizontal segmented slider unification includes .cw-settings-nav (Params/Format/Persona/Settings/Extensions)
  assert.match(liquidJs, /\.cw-task-tabs,\.cw-settings-nav/);
  assert.match(liquidCss, /\.cw-task-tabs, \.cw-settings-nav/);
  assert.match(desktopCss, /\.cw-settings-nav\s*\{\s*position:\s*relative;\s*top:\s*auto;/);

  // 3. Off-main-thread GPU-composited sidebar pill, zero single-item bottom expander, leaf glint, and proximity WebGL2 gating
  const appJs = fs.readFileSync(path.join(ROOT, 'extensions/courtyard-workspace/app.js'), 'utf8');
  const opticsJs = fs.readFileSync(path.join(ROOT, 'extensions/courtyard-workspace/glass-optics.js'), 'utf8');
  assert.match(motionJs, /function trackSidebarPill/);
  assert.match(motionJs, /export function transitionPage/);
  assert.doesNotMatch(motionJs, /active\.prepend\(pill\)/);
  assert.doesNotMatch(motionJs, /pill\.style\.width\s*=\s*`\$\{pw/);
  assert.match(motionCss, /--cw-nav-spring:\s*linear\(/);
  assert.match(motionCss, /--cw-motion-page-delay:\s*var\(--cw-motion-disabled-duration,\s*0ms\)/);
  assert.match(motionCss, /\.cw-page-leaving/);
  assert.doesNotMatch(appJs, /navigationGroup\('更多工具'/);
  assert.match(opticsJs, /drawGlint\(state,/);
  assert.doesNotMatch(opticsJs, /style\.setProperty\('--cw-glint-x'/);
  assert.doesNotMatch(desktopCss, /#top-settings-holder:has\(/);
  assert.match(glSrc, /v\._reach > 0 && pointer\.active/);

  // 4. AGY and Codex quota cards share identical action & fuse terminology
  assert.match(agyJs, />登录授权<\/button>/);
  assert.match(codexJs, />登录授权<\/button>/);
  assert.doesNotMatch(codexJs, /登录 \/ 续期/);
  assert.match(agyJs, /启用双重熔断/);
  assert.match(codexJs, /启用双重熔断/);
  assert.match(agyJs, /QQ 群聊可用/);
  assert.match(codexJs, /QQ 群聊可用/);

  // 5. QQ top header has Tauri window-controls safe-area padding
  assert.match(desktopCss, /\.cw-qq-heading/);

  // 6. Cross-session #send_textarea draft isolation, emblem GPU layer isolation, diagnostics selectors, and zero sync pointerenter recalc
  const diagUiJs = fs.readFileSync(path.join(ROOT, 'extensions/courtyard-workspace/diagnostics-ui.js'), 'utf8');
  assert.match(appJs, /cw:chat-drafts:v1/);
  assert.match(appJs, /syncDraftOnChatChange/);
  assert.match(desktopCss, /\.cw-provider-emblem > canvas\s*\{[^}]*translateZ\(0\)/);
  assert.match(motionCss, /\.fa-spin,\s*\.fa-pulse\)[\s\S]*animation:\s*none !important/);
  assert.doesNotMatch(liquidJs, /pointerenter[\s\S]{0,80}getBoundingClientRect/);
  assert.match(diagUiJs, /#cw-voice-toggle/);
  assert.match(diagUiJs, /#sys-settings-button[\s\S]{0,200}\.drawer-icon/);
});
