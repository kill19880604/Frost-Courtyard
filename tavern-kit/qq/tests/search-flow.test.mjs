import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

let serial = 0;
const sourceUrl = new URL('../../../SillyTavern/data/default-user/extensions/courtyard-workspace/search.js', import.meta.url);
async function harness() {
  const events = new Map(), prompts = new Map();
  let calls = 0, requests = 0;
  const context = {
    extensionSettings: { courtyardWorkspace: { webSearch: false } }, chatId: '网页聊天', model: '测试模型',
    getChatCompletionModel() { return this.model; },
    eventTypes: { CHAT_CHANGED: 'chat', CHAT_LOADED: 'loaded', GENERATION_STOPPED: 'stop' },
    eventSource: { on(name, listener) { events.set(name, listener); } },
    setExtensionPrompt(key, value) { prompts.set(key, value); },
    generateRaw: async () => { calls++; return '{"query":"Chrome 官方帮助"}'; },
    getTokenCountAsync: async text => Math.ceil(text.length / 2),
  };
  const record = { query: 'Chrome 官方帮助', searchedAt: '2026-11-15', results: [{ title: 'Chrome 官方帮助', url: 'https://support.google.com/chrome/', snippet: 'Chrome 帮助中心' }] };
  globalThis.__searchContext = context;
  globalThis.document = new EventTarget(); globalThis.location = { port: '8001' };
  globalThis.fetch = async () => { requests++; return { ok: true, json: async () => record }; };
  const source = fs.readFileSync(sourceUrl, 'utf8')
    .replace("import { getContext } from '/scripts/extensions.js';", 'const getContext = () => globalThis.__searchContext;')
    .replace("import { saveSettings } from '/script.js';", 'const saveSettings = async () => {};')
    .replace("import { startTask } from './task-client.js';", 'const startTask = async () => ({ phase: async () => {}, finish: async () => {} });')
    .replace("import { captureOrigin, sameOrigin } from './media-results.js';", 'const captureOrigin = () => ({ chatId: getContext().chatId }); const sameOrigin = origin => origin.chatId === getContext().chatId;')
    .replace("'./search-core.js'", JSON.stringify(new URL('./search-core.js', sourceUrl).href))
    .replace("'./endpoints.js'", JSON.stringify(new URL('./endpoints.js', sourceUrl).href));
  const module = await import('data:text/javascript;base64,' + Buffer.from(source + `\n//${serial++}`).toString('base64'));
  module.initializeSearch();
  return { context, events, prompts, module, record, counts: () => ({ calls, requests }) };
}
const chat = [{ is_user: true, mes: '查一下 Chrome 官方帮助' }];
test('disabled and internal quiet requests never plan or search', async () => {
  const h = await harness(); let aborted = false;
  await h.module.interceptSearch(chat, 16384, () => { aborted = true; }, 'normal');
  h.context.extensionSettings.courtyardWorkspace.webSearch = true;
  await h.module.interceptSearch(chat, 16384, () => { aborted = true; }, 'quiet');
  assert.deepEqual(h.counts(), { calls: 0, requests: 0 }); assert.equal(aborted, false);
});
test('enabled search adds bounded source context and never changes chat records', async () => {
  const h = await harness(), before = structuredClone(chat); h.context.extensionSettings.courtyardWorkspace.webSearch = true;
  assert.equal(await h.module.interceptSearch(chat, 16384, () => assert.fail('unexpected abort'), 'normal'), false);
  assert.deepEqual(h.counts(), { calls: 1, requests: 1 }); assert.deepEqual(chat, before);
  assert.match(h.prompts.get('courtyard_web_search'), /support\.google\.com/);
  h.events.get('chat')(); assert.equal(h.prompts.get('courtyard_web_search'), '');
});
test('QQ binding resolver overrides webpage preference and isolates the next binding', async () => {
  const h = await harness(); let binding = { webSearch: true };
  h.module.initializeSearch(() => binding.webSearch);
  await h.module.interceptSearch(chat, 16384, () => assert.fail(), 'normal', { text: 'QQ 原始消息' });
  binding = { webSearch: false };
  await h.module.interceptSearch(chat, 16384, () => assert.fail(), 'normal');
  assert.deepEqual(h.counts(), { calls: 1, requests: 1 }); assert.equal(h.prompts.get('courtyard_web_search'), '');
});
test('search failure aborts the reply and exposes the QQ job error', async () => {
  const h = await harness(); h.context.extensionSettings.courtyardWorkspace.webSearch = true;
  globalThis.fetch = async () => ({ ok: false, json: async () => ({ error: 'Chrome 扩展未连接' }) });
  let aborted = false;
  assert.equal(await h.module.interceptSearch(chat, 16384, () => { aborted = true; }, 'normal'), true);
  assert(aborted); assert.match(h.module.searchFailure(), /Chrome 扩展未连接/); assert.equal(h.prompts.get('courtyard_web_search'), '');
});
test('chat/model switches and stop events cannot leak a late result', async () => {
  for (const change of [h => { h.context.chatId = '另一会话'; }, h => { h.context.model = '另一模型'; }, h => h.events.get('stop')()]) {
    const h = await harness(); h.context.extensionSettings.courtyardWorkspace.webSearch = true;
    globalThis.fetch = async () => { change(h); return { ok: true, json: async () => h.record }; };
    let aborted = false;
    await h.module.interceptSearch(chat, 16384, () => { aborted = true; }, 'normal');
    assert(aborted); assert.equal(h.prompts.get('courtyard_web_search'), '');
  }
});
