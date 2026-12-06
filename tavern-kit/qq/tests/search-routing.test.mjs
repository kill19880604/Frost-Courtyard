import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SearchRouter, pageUrl } from '../../search/router.mjs';
import { decodeMcp, parseExaResults, isLoginWall, ExaClient } from '../../search/exa.mjs';
import { parseSearchRequest } from '../../../SillyTavern/data/default-user/extensions/courtyard-workspace/search-core.js';

const row = { title: '公开文章', url: 'https://example.com/article', snippet: '公开资料，顶部有登录按钮。' };
const response = { query: '主题', searchedAt: '2026-11-15', provider: 'exa', results: [row] };
function setup() {
  const calls = [];
  const chrome = { connected: true, pageReader: true, async search(query, signal, options) { calls.push(['chrome', query, options]); return { ...response, provider: 'chrome' }; } };
  const exa = { async search(query, options) { calls.push(['exa', query, options]); return response; } };
  return { router: new SearchRouter(chrome, exa), chrome, exa, calls };
}
test('public search prefers Exa and works while Chrome is offline', async () => {
  const h = setup(); h.chrome.connected = false;
  const result = await h.router.search({ query: '主题' });
  assert.equal(result.provider, 'exa'); assert.deepEqual(h.calls.map(c => c[0]), ['exa']);
});
test('explicit login content bypasses Exa and uses exactly the user-provided URL', async () => {
  const h = setup(); await h.router.search({ query: '收藏内容', requiresLogin: true, url: 'https://example.com/account' });
  assert.deepEqual(h.calls.map(c => c[0]), ['chrome']); assert.equal(h.calls[0][2].url, 'https://example.com/account');
  await assert.rejects(h.router.search({ query: '我的收藏', requiresLogin: true }), /HTTPS 链接/);
});
test('a confirmed login wall transfers the same URL to Chrome', async () => {
  const h = setup(); h.exa.search = async () => { h.calls.push(['exa']); return { ...response, results: [{ ...row, title: '请先登录：查看文章', snippet: '登录后才能查看' }] }; };
  const result = await h.router.search({ query: '文章', url: row.url });
  assert.deepEqual(h.calls.map(c => c[0]), ['exa', 'chrome']); assert.equal(h.calls[1][2].url, row.url); assert.match(result.reason, /登录限制/);
});
test('a login link on a public article does not force Chrome', async () => {
  assert.equal(isLoginWall(row), false);
  const h = setup(); await h.router.search({ query: '文章', url: row.url });
  assert.deepEqual(h.calls.map(c => c[0]), ['exa']);
});
test('rate limits, transport errors and cancellation do not trigger browser navigation', async () => {
  const h = setup(); h.exa.search = async () => { throw Error('Exa 免费搜索已限流'); };
  await assert.rejects(h.router.search({ query: '主题' }), /限流/); assert.equal(h.calls.length, 0);
  const cancelled = AbortSignal.abort(); await assert.rejects(h.router.search({ query: '主题' }, cancelled));
});

test('the agent can explicitly fall back to connected Chrome for public Exa failures, while cancellation never navigates', async () => {
  const h = setup(); h.exa.search = async () => { throw Error('Exa 免费搜索已限流'); };
  const result = await h.router.search({ query: '公开主题', fallbackToChrome: true });
  assert.equal(result.provider, 'chrome'); assert.match(result.reason, /暂不可用/); assert.equal(h.calls.length, 1);
  await assert.rejects(h.router.search({ query: '公开主题', fallbackToChrome: true }, AbortSignal.abort())); assert.equal(h.calls.length, 1);
  h.chrome.connected = false; await assert.rejects(h.router.search({ query: '公开主题', fallbackToChrome: true }), /限流/);
});
test('unsafe URLs cannot reach a browser or Exa', async () => {
  for (const url of ['http://example.com', 'https://localhost', 'https://127.0.0.1/', 'https://[::1]/', 'https://user:password@example.com', 'file:///C:/file']) assert.throws(() => pageUrl(url));
  assert.equal(pageUrl('https://example.com/page#position'), 'https://example.com/page');
});
test('both JSON and SSE MCP responses match their own request IDs', () => {
  assert.deepEqual(decodeMcp('{"id":2,"result":{"ok":true}}', 2), { ok: true });
  assert.deepEqual(decodeMcp('event: message\r\ndata: {"id":2,"result":{"ok":true}}\r\n\r\n', 2), { ok: true });
  assert.throws(() => decodeMcp('{"id":1,"result":{}}', 2));
  assert.throws(() => decodeMcp('{"id":2,"error":{"message":"不可用"}}', 2), /不可用/);
});
test('official search records and fetched Markdown yield real bounded sources', () => {
  assert.deepEqual(parseExaResults({ content: [{ type: 'text', text: 'Title: 第一页\nURL: https://example.com/a\nPublished: N/A\nHighlights:\n第一份事实\n\n---\n\nTitle: 第二页\nURL: https://example.com/b\nHighlights:\n第二份事实' }] }).map(r => r.title), ['第一页', '第二页']);
  const fetched = parseExaResults({ content: [{ type: 'text', text: '# 正文标题\nURL: https://example.com/a\n\n正文内容' }] });
  assert.equal(fetched[0].title, '正文标题'); assert.equal(fetched[0].snippet, '正文内容');
});
test('Exa client initializes once, obeys tool discovery and uses the fetch tool for a known URL', async () => {
  const calls = [];
  const client = new ExaClient({ fetcher: async (url, options) => {
    const request = JSON.parse(options.body); calls.push(request);
    if (!request.id) return new Response(null, { status: 202 });
    const result = request.method === 'tools/list' ? { tools: [{ name: 'web_search_exa' }, { name: 'web_fetch_exa' }] }
      : request.method === 'initialize' ? { protocolVersion: '2025-03-26' }
      : { content: [{ type: 'text', text: 'Title: 来源\nURL: https://example.com/\nHighlights:\n资料' }] };
    return new Response(JSON.stringify({ id: request.id, result }));
  } });
  await client.search('主题'); await client.search('文章', { url: row.url });
  assert.equal(calls.filter(c => c.method === 'initialize').length, 1);
  const searches = calls.filter(c => c.method === 'tools/call');
  assert.equal(searches[0].params.name, 'web_search_exa'); assert(searches[0].params.arguments.objective);
  assert.equal(searches[1].params.name, 'web_fetch_exa'); assert.deepEqual(searches[1].params.arguments.urls, [row.url]);
});
test('planner attaches only the user-provided URL and recognizes explicit login requests', () => {
  assert.equal(parseSearchRequest('{"query":null}', '你好'), null);
  const plan = parseSearchRequest('{"query":"文章","requiresLogin":false}', '用我已登录的账号读取 https://example.com/a');
  assert.equal(plan.requiresLogin, true); assert.equal(plan.url, row.url.replace('/article', '/a'));
  const generic = parseSearchRequest('{"query":"公开主题"}', '查询公开主题'); assert.equal(generic.requiresLogin, false); assert.equal(generic.provider, 'auto');
});
test('a URL fetch reporting authentication required is routed to Chrome rather than treated as an article', async () => {
  const client = new ExaClient({ fetcher: async (url, options) => {
    const r = JSON.parse(options.body);
    if (!r.id) return new Response(null, { status: 202 });
    const result = r.method === 'initialize' ? {} : r.method === 'tools/list' ? { tools: [{ name: 'web_search_exa' }, { name: 'web_fetch_exa' }] }
      : { isError: true, content: [{ type: 'text', text: 'URL fetch failed: authentication required (401)' }] };
    return new Response(JSON.stringify({ id: r.id, result }));
  } });
  const h = setup(); h.router.exa = client;
  const result = await h.router.search({ query: '文章', url: row.url });
  assert.equal(result.provider, 'chrome'); assert.deepEqual(h.calls.map(c => c[0]), ['chrome']);
});
test('MCP rate-limit errors remain clear and do not become login-wall results', async () => {
  const client = new ExaClient({ fetcher: async () => new Response('', { status: 429 }) });
  await assert.rejects(client.search('主题'), /免费搜索已限流/); assert.match(client.lastError, /限流/);
});
test('Exa client recovers from expired sessions and retries complex zero-hit queries with simplified terms', async () => {
  let inits = 0, calls = [];
  const client = new ExaClient({ fetcher: async (url, options) => {
    const req = JSON.parse(options.body);
    if (!req.id) return new Response(null, { status: 202 });
    if (req.method === 'initialize') {
      inits++;
      return new Response(JSON.stringify({ id: req.id, result: { protocolVersion: '2025-03-26' } }), { headers: { 'mcp-session-id': 'sess-' + inits } });
    }
    if (req.method === 'tools/list') return new Response(JSON.stringify({ id: req.id, result: { tools: [{ name: 'web_search_exa' }] } }));
    const query = req.params.arguments.query;
    calls.push({ session: options.headers['Mcp-Session-Id'], query });
    if (calls.length === 1) return new Response('', { status: 404 });
    if (calls.length === 2) return new Response(JSON.stringify({ id: req.id, result: { content: [{ type: 'text', text: '' }] } }));
    return new Response(JSON.stringify({ id: req.id, result: { content: [{ type: 'text', text: 'Title: 简·杜档案\nURL: https://example.com/jane\nHighlights:\n绝区零代理人' }] } }));
  } });
  const result = await client.search('请帮我查询 绝区零 简·杜 官方英文名 发型 服饰 配色 卧室 氛围 跪姿 俯视视角');
  assert.equal(inits, 2);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].session, 'sess-1');
  assert.equal(calls[1].session, 'sess-2');
  assert(calls[2].query.length < calls[1].query.length);
  assert.equal(result.results[0].title, '简·杜档案');
});
