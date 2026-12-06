import { cleanResults } from './results.mjs';

export function decodeMcp(text, id) {
  const safeParse = chunk => {
    try { return JSON.parse(chunk); }
    catch { throw Error('Exa 返回了无法解析的响应，请稍后重试。'); }
  };
  const trimmed = String(text || '').trim();
  const messages = trimmed.startsWith('{') ? [safeParse(trimmed)] : trimmed.split(/\r?\n\r?\n/).flatMap(event => {
    const data = event.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
    return data ? [safeParse(data)] : [];
  });
  const packet = messages.find(message => message.id === id);
  if (!packet) throw Error('Exa 没有返回本次请求的结果。');
  if (packet.error) throw Error(`Exa 请求失败：${packet.error.message}`);
  return packet.result;
}

export function parseExaResults(result, snippetLength) {
  const raw = result.structuredContent?.results;
  if (Array.isArray(raw)) return cleanResults(raw.map(row => ({ ...row, snippet: row.highlights?.join('\n') || row.text || row.summary || '' })), snippetLength);
  const text = (result.content || []).filter(item => item.type === 'text').map(item => item.text).join('\n');
  if (result.isError) throw Error(`Exa 查询失败：${text.slice(0, 300)}`);
  if (text.startsWith('# ')) {
    const url = /^URL: (https?:\/\/\S+)/m.exec(text)?.[1];
    const content = text.replace(/^# [^\n]+\nURL: [^\n]+\n+/, '');
    return cleanResults(url ? [{ title: text.split('\n')[0].slice(2), url, snippet: content }] : [], snippetLength);
  }
  // The official MCP currently returns one text block containing Title/URL/Highlights records.
  return cleanResults(text.split(/(?:^|\n)(?=Title: )/).flatMap(block => {
    const title = /^Title: ([^\n]+)/.exec(block)?.[1], url = /^URL: (https?:\/\/\S+)/m.exec(block)?.[1];
    const snippet = /^(?:Highlights|Text|Content):\s*\n?([\s\S]*)/m.exec(block)?.[1] || '';
    return title && url ? [{ title, url, snippet }] : [];
  }), snippetLength);
}

export function isLoginWall(row) {
  const text = `${row.title}\n${row.snippet}`.trim();
  // A navigation link labelled "登录" on a public article is not a login wall.
  return /^(?:sign in(?: to continue)?|log in(?: to continue)?|登录(?:后|以|即可)|请先登录|需要登录|访问需要登录|authentication required)[\s\n:：!！。-]/i.test(text)
    || text.length < 700 && /(?:you must (?:be logged|log) in to (?:view|access)|you (?:need|have) to (?:sign|log) in to (?:view|access)|登录后(?:才)?(?:可|能)(?:查看|阅读)|请先登录(?:以|后)?(?:查看|阅读))/i.test(text);
}

export function simplifyExaQuery(query) {
  const cleaned = String(query || '').trim()
    .replace(/[，。；;！!？?、（）()【】《》“”"']/g, ' ')
    .replace(/(?:请帮我|帮我|请问|能否|可以|一下|搜索|查询|查找|绘制|生成|图片|参考图|环境是在|氛围|视角)/g, ' ')
    .replace(/\s+/g, ' ').trim();
  const tokens = cleaned.split(' ').filter(Boolean);
  if (tokens.length <= 5 && cleaned.length <= 48) return cleaned;
  return tokens.slice(0, 5).join(' ').slice(0, 80).trim();
}

export class ExaClient {
  ready = null; session = ''; sequence = 0; lastError = ''; lastSuccess = null;
  constructor({ fetcher = fetch, timeout = 45000 } = {}) { this.fetcher = fetcher; this.timeout = timeout; }
  async rpc(method, params, signal) {
    const id = ++this.sequence;
    const response = await this.fetcher('https://mcp.exa.ai/mcp', {
      method: 'POST', signal, headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
        ...(this.session ? { 'Mcp-Session-Id': this.session } : {}), 'MCP-Protocol-Version': '2025-03-26' },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    });
    if (!response.ok) {
      const error = Error(response.status === 429 ? 'Exa 免费搜索已限流，请稍后重试。' : `Exa 服务暂不可用（HTTP ${response.status}）。`);
      error.httpStatus = response.status;
      throw error;
    }
    this.session = response.headers.get('mcp-session-id') || this.session;
    return decodeMcp(await response.text(), id);
  }
  async initialize() {
    const signal = AbortSignal.timeout(this.timeout);
    await this.rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'courtyard-search', version: '1.2.0' } }, signal);
    const response = await this.fetcher('https://mcp.exa.ai/mcp', { method: 'POST', signal,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(this.session ? { 'Mcp-Session-Id': this.session } : {}) },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    });
    await response.body?.cancel();
    const listed = await this.rpc('tools/list', {}, signal);
    const tools = new Set(listed.tools.map(tool => tool.name));
    if (!tools.has('web_search_exa')) throw Error('Exa 当前未提供搜索工具。');
    return tools;
  }
  async callTool(name, args, signal) {
    const hadSession = Boolean(this.session);
    try {
      return await this.rpc('tools/call', { name, arguments: args }, signal);
    } catch (error) {
      const expiredSession = hadSession && (error.httpStatus === 400 || error.httpStatus === 404 || /session/i.test(error.message));
      if (!expiredSession || signal.aborted) throw error;
      this.ready = null; this.session = '';
      this.ready = this.initialize().catch(initError => { this.ready = null; this.session = ''; throw initError; });
      await this.ready;
      signal.throwIfAborted();
      return await this.rpc('tools/call', { name, arguments: args }, signal);
    }
  }
  async search(query, { url, signal, purpose } = {}) {
    const timed = AbortSignal.timeout(this.timeout);
    signal = signal ? AbortSignal.any([signal, timed]) : timed;
    try {
      this.ready ||= this.initialize().catch(error => { this.ready = null; this.session = ''; throw error; });
      const tools = await this.ready;
      signal.throwIfAborted();
      if (url && !tools.has('web_fetch_exa')) throw Error('Exa 当前未提供网页读取工具。');
      const appearance = purpose === 'character-appearance';
      const objective = appearance
        ? 'Find the named character’s official localized name and concrete visible design in the canon outfit. Prioritize official character profiles and descriptions of official images, then reliable visual references. Extract exact hair color and shape, clothing colors and layers, legwear, footwear and distinctive accessories. Skip gameplay, lore-only excerpts, alternate outfits and fan art.'
        : purpose === 'drawing-reference'
          ? 'Return individual artwork pages on the requested website, preferably from the original creator or studio, with clear full-body design, orthographic turnarounds, costume, prop or process plates. Prioritize an exact character match when a character is named. Exclude tag pages, search pages, broken links and unrelated fan galleries.'
          : '优先相关的原始来源与官方网站，给出支持当前问题的标题、链接和事实摘录，不用登录页或广告充当结果。';
      const makeArgs = q => url ? { urls: [url], maxCharacters: 4500 } : { query: q, numResults: 6, objective };
      let result = await this.callTool(url ? 'web_fetch_exa' : 'web_search_exa', makeArgs(query), signal);
      if (url && result.isError && /\b(?:401|authentication required|login required|AUTH_REQUIRED)\b/i.test(JSON.stringify(result.content))) {
        return { query, searchedAt: new Date().toISOString(), provider: 'exa', results: [{ title: '登录后查看：网页需要身份验证', url, snippet: '请先登录以查看' }] };
      }
      let rows = parseExaResults(result, appearance ? 2800 : undefined);
      if (!rows.length && !url && !signal.aborted) {
        const simpler = simplifyExaQuery(query);
        if (simpler && simpler !== query) {
          result = await this.callTool('web_search_exa', makeArgs(simpler), signal);
          rows = parseExaResults(result, appearance ? 2800 : undefined);
        }
      }
      if (!rows.length) throw Error('Exa 未返回可读取的来源，请调整查询重试。');
      this.lastSuccess = new Date().toISOString(); this.lastError = '';
      return { query, searchedAt: this.lastSuccess, provider: 'exa', results: rows };
    } catch (error) {
      this.lastError = timed.aborted ? 'Exa 查询超时，请稍后重试。' : signal.aborted ? 'Exa 查询已取消。' : error.message;
      throw Error(this.lastError);
    }
  }
}
