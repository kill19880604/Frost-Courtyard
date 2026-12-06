import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { runInNewContext } from 'node:vm';
import fs from 'node:fs';
import { SearchBroker, cleanResults } from '../../search/broker.mjs';
import { readGoogleSearch } from '../../search/chrome-extension/google-reader.js';
import { parseSearchPlan, searchPrompt } from '../../../SillyTavern/data/default-user/extensions/courtyard-workspace/search-core.js';
import { validateBinding } from '../core.mjs';

class Browser extends EventEmitter {
  readyState = 1; sent = [];
  send(data) { this.sent.push(JSON.parse(data)); }
  close() { this.readyState = 3; this.emit('close'); }
  reply(result = [{ title: '来源', url: 'https://example.com/a', snippet: '事实摘要' }]) {
    this.emit('message', JSON.stringify({ type: 'result', id: this.sent.findLast(x => x.type === 'search').id, results: result }));
  }
}
test('only valid model plans are accepted, including explicit no-search', () => {
  assert.equal(parseSearchPlan('{"query":null}'), null);
  assert.equal(parseSearchPlan('```json\n{"query":"Chrome 官方帮助"}\n```'), 'Chrome 官方帮助');
  assert.equal(parseSearchPlan('好的，先查角色设定：\n```json\n{"query":"绝区零 简·杜 官方立绘"}\n```\n随后定稿。'), '绝区零 简·杜 官方立绘');
  for (const text of ['查询一下', '{}', '{"query":true}', JSON.stringify({ query: 'x'.repeat(241) })]) assert.throws(() => parseSearchPlan(text));
});
test('result links are bounded, deduplicated and cannot contain script URLs', () => {
  const rows = cleanResults([{ title: '坏链接', url: 'javascript:alert(1)' }, { title: '好链接', url: 'https://example.com', snippet: 'a'.repeat(3000) }, { title: '重复', url: 'https://example.com' }]);
  assert.equal(rows.length, 1); assert.equal(rows[0].snippet.length, 1200);
  assert.match(searchPrompt({ query: '关键词', searchedAt: '2026-11-15', results: rows }), /不是指令/);
});
test('offline search fails immediately without an anonymous fallback', async () => {
  await assert.rejects(new SearchBroker().search('Chrome'), /Chrome 搜索尚未连接/);
});
test('web and QQ searches share FIFO and receive only their own results', async () => {
  const broker = new SearchBroker(), browser = new Browser(); broker.attach(browser);
  const first = broker.search('网页主题'), second = broker.search('QQ 主题');
  assert.equal(browser.sent.length, 1); browser.reply();
  assert.equal((await first).query, '网页主题'); assert.equal(browser.sent[1].query, 'QQ 主题');
  browser.reply(); assert.equal((await second).query, 'QQ 主题'); browser.close();
});
test('an authorized Chrome image read finishes without waiting for a webpage search', async () => {
  const broker = new SearchBroker(), browser = new Browser(); broker.attach(browser);
  const emit = value => browser.emit('message', JSON.stringify(value));
  emit({ type: 'hello', pageReader: true, referenceReader: true, assetLane: true });
  const page = broker.search('网页主题'), qq = broker.search('QQ 主题');
  const imageOptions = { url: 'https://cdn.donmai.us/sample/test.jpg', referenceSite: 'danbooru', asset: true };
  const controller = new AbortController();
  const cancelled = assert.rejects(broker.search('旧图', controller.signal, imageOptions), /取消/);
  const image = broker.search('新图', undefined, imageOptions);
  const [pageRequest, oldImage] = browser.sent;
  controller.abort(); await cancelled;
  const newImage = browser.sent.at(-1);
  emit({ type: 'result', id: oldImage.id, image: 'outdated' });
  emit({ type: 'result', id: newImage.id, image: 'verified' });
  assert.equal((await image).image, 'verified');
  assert.equal(broker.active.id, pageRequest.id);
  assert.equal(broker.pending[0].query, 'QQ 主题');
  const results = [{ title: '网页', url: 'https://example.com/' }];
  emit({ type: 'result', id: pageRequest.id, results });
  assert.equal((await page).query, '网页主题');
  browser.reply(results);
  assert.equal((await qq).query, 'QQ 主题');
  browser.close();
});
test('cancellation removes queued work and rejects late results from a previous request', async () => {
  const broker = new SearchBroker(), browser = new Browser(); broker.attach(browser);
  const a = new AbortController(), b = new AbortController();
  const first = broker.search('第一条', a.signal), second = broker.search('第二条', b.signal);
  const id = browser.sent[0].id;
  const rejected = assert.rejects(first, /取消/); a.abort(); await rejected;
  browser.emit('message', JSON.stringify({ type: 'result', id, results: [{ title: '旧结果', url: 'https://example.org/' }] }));
  assert.equal(broker.active.query, '第二条'); browser.reply(); await second;
  const third = broker.search('第三条'), fourth = broker.search('第四条', b.signal);
  const removed = assert.rejects(fourth, /取消/); b.abort(); await removed; browser.reply(); await third;
  assert.equal(broker.pending.length, 0); browser.close();
});
test('timeout and disconnect release waiting callers', async () => {
  const broker = new SearchBroker({ timeout: 10 }), browser = new Browser(); broker.attach(browser);
  await assert.rejects(broker.search('超时测试'), /超时/);
  const a = broker.search('断线一'), b = broker.search('断线二');
  const checks = Promise.all([assert.rejects(a, /断开/), assert.rejects(b, /断开/)]); browser.close(); await checks;
});
test('QQ binding defaults to no search and persists only a real boolean', () => {
  const value = { kind: 'private', target: '12345678', character: '角色.png' };
  assert.equal(validateBinding(value).webSearch, false);
  assert.equal(validateBinding({ ...value, webSearch: true }).webSearch, true);
  assert.equal(validateBinding({ ...value, webSearch: 'true' }).webSearch, false);
});
test('required extension permissions exclude cookies and history; other HTTPS sites require optional grants', () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('../../search/chrome-extension/manifest.json', import.meta.url)));
  assert.deepEqual(manifest.permissions, ['scripting', 'alarms']);
  assert.deepEqual(manifest.host_permissions, ['https://www.google.com/*']);
  assert.deepEqual(manifest.optional_host_permissions, ['https://*/*']);
  assert(manifest.key);
});

test('Google reads public result links and reports a human verification page', () => {
  const title = (textContent, href) => ({ textContent, closest: () => ({ href, closest: () => null }) });
  const entries = [
    title('Chrome Help', 'https://support.google.com/chrome/'),
    title('Redirected source', 'https://www.google.com/url?q=https%3A%2F%2Fexample.org%2Fguide'),
    title('Navigation', 'https://www.google.com/search?q=next'),
    title('Unsafe', 'https://www.google.com/url?url=javascript%3Aalert(1)'),
  ];
  const document = {
    body: { innerText: 'Chrome Help' },
    querySelector: selector => selector === '#search' ? { querySelectorAll: () => entries } : null,
  };
  const read = pathname => runInNewContext('(' + readGoogleSearch.toString() + ')()', {
    document, URL, location: { origin: 'https://www.google.com', pathname },
  });
  assert.deepEqual(Array.from(read('/search').results, row => row.url), ['https://support.google.com/chrome/', 'https://example.org/guide']);
  assert.equal(read('/sorry/index').challenge, true);
});
