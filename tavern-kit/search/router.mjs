import { isIP } from 'node:net';
import { ExaClient, isLoginWall } from './exa.mjs';

export function pageUrl(value) {
  if (!value) return null;
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || !url.hostname.includes('.') || isIP(url.hostname.replace(/^\[|\]$/g, '')) || /\.(?:local|localhost|internal|test)$/.test(url.hostname)) throw Error('网页读取只支持公开域名的 HTTPS 地址。');
  url.hash = '';
  return url.href;
}

export class SearchRouter {
  constructor(chrome, exa = new ExaClient()) { this.chrome = chrome; this.exa = exa; }
  close() { this.chrome.socket?.close(1001, '服务已停止'); }
  get status() {
    const { connected, pageReader, referenceReader, assetLane, version, access, permissionHost } = this.chrome;
    return {
      connected, provider: 'Exa 优先 · Chrome 搜索与登录态',
      exa: { mode: 'keyless', lastSuccess: this.exa.lastSuccess, error: this.exa.lastError },
      chrome: { connected, pageReader, referenceReader, assetLane, version, access, permissionHost },
    };
  }
  async search({ query, requiresLogin = false, url, provider = 'auto', fallbackToChrome = false, allowChrome = true, purpose }, signal) {
    query = typeof query === 'string' ? query.trim() : '';
    if (!query || query.length > 240) throw Error('搜索关键词需为 1–240 个字符。');
    if (!['auto', 'chrome', 'exa'].includes(provider) || typeof requiresLogin !== 'boolean') throw Error('搜索通道参数无效。');
    url = pageUrl(url);
    signal?.throwIfAborted();
    if (!allowChrome && (requiresLogin || provider === 'chrome')) {
      throw Error('当前会话仅允许公开资料搜索，不可读取本机浏览器登录态。');
    }
    if (requiresLogin && !url) throw Error('读取登录后的内容时，请在消息中提供目标网页的 HTTPS 链接。');
    // Private/account queries never reach Exa. The browser receives only this request's URL/query.
    if (requiresLogin || provider === 'chrome') {
      const result = await this.chrome.search(query, signal, { url });
      return { ...result, provider: 'chrome', reason: requiresLogin ? '需要当前网站登录态' : '指定 Chrome 通道' };
    }
    let result;
    try { result = await this.exa.search(query, { url, signal, ...(purpose === 'character-appearance' && { purpose }) }); }
    catch (error) {
      signal?.throwIfAborted();
      if (!allowChrome || !fallbackToChrome || provider !== 'auto' || !this.chrome.connected) throw error;
      return { ...await this.chrome.search(query, signal, { url }), provider: 'chrome', reason: 'Exa 暂不可用，已使用本机 Chrome' };
    }
    signal?.throwIfAborted();
    const publicRows = result.results.filter(row => !isLoginWall(row));
    if (publicRows.length) return { ...result, results: publicRows };
    if (!allowChrome) throw Error('该页面需要登录态才能读取，当前会话仅允许公开资料搜索。');
    if (provider === 'exa') throw Error('Exa 返回的是登录页面，需要改用 Chrome 登录态读取。');
    const target = url || pageUrl(result.results[0]?.url);
    return { ...await this.chrome.search(query, signal, { url: target }), provider: 'chrome', reason: 'Exa 返回登录限制，已切换 Chrome' };
  }
}
