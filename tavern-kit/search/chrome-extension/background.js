import { readReferenceAsset, readReferencePage } from './reference-reader.js';
import { readGoogleSearch } from './google-reader.js';
import { referenceAccess } from './site-grants.js';

let socket, heartbeat, permissionUrl = '';
const jobs = new Map();
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const badge = (text, color) => { chrome.action.setBadgeText({ text }); chrome.action.setBadgeBackgroundColor({ color }); };

function readPage() {
  const body = document.body.innerText;
  if (document.querySelector('#b_captcha, #captcha, iframe[src*="captcha"]') || /验证您是真人|Verify you are human|One last step|请完成.*验证/i.test(body.slice(0, 1600))) return { challenge: true };
  const password = [...document.querySelectorAll('input[type="password"]')].some(el => el.getBoundingClientRect().width > 0);
  if (password || body.length < 1000 && /登录后(?:才)?(?:可|能)(?:查看|阅读)|请先登录(?:以|后)?(?:查看|阅读)|sign in to (?:view|continue)|log in to (?:view|continue)/i.test(body)) return { login: true };
  const main = document.querySelector('article, [role="main"], main') || document.body;
  return { results: [{ title: document.title || location.hostname, url: location.href, snippet: main.innerText.trim().slice(0, 4500) }] };
}

async function openSearchTab(url, signal) {
  const windows = await chrome.windows.getAll({ windowTypes: ['normal'] });
  signal.throwIfAborted();
  const window = windows.find(item => item.focused) || windows[0];
  if (window) return chrome.tabs.create({ windowId: window.id, url, active: false });
  const opened = await chrome.windows.create({ url, focused: false, state: 'minimized' });
  const [tab] = opened.tabs || await chrome.tabs.query({ windowId: opened.id });
  return tab;
}

async function search(task, lane, ws) {
  const job = { id: task.id, tabId: null, keep: false, controller: new AbortController() };
  jobs.set(lane, job);
  const signal = job.controller.signal;
  const reply = fields => {
    if (!signal.aborted && ws.readyState === 1) ws.send(JSON.stringify({ type: 'result', id: task.id, ...fields }));
  };
  badge('…', '#79538e');
  try {
    if (typeof task.query !== 'string' || task.query.length > 240) throw Error('搜索关键词无效。');
    if (task.url) {
      const target = new URL(task.url);
      if (target.protocol !== 'https:') throw Error('网页读取仅支持 HTTPS。');
      if (!await chrome.permissions.contains({ origins: [`${target.origin}/*`] })) {
        permissionUrl = task.url;
        job.permissionHost = target.hostname;
        throw Error(`需要允许 Chrome 读取 ${target.hostname}。点击「霜庭联网搜索」扩展图标，允许此网站后重试。`);
      }
    }
    if (task.asset) {
      const image = await readReferenceAsset(task.url, AbortSignal.any([signal, AbortSignal.timeout(20000)]));
      reply({ image });
      return;
    }
    const tab = await openSearchTab(task.url || `https://www.google.com/search?q=${encodeURIComponent(task.query)}`, signal);
    job.tabId = tab.id;
    const deadline = Date.now() + (task.referenceSite ? 20000 : 35000);
    let referencePageReady = false;
    while (Date.now() < deadline && !signal.aborted) {
      const state = await chrome.tabs.get(tab.id);
      if (task.referenceSite && state.url && (state.url.startsWith('https://accounts.pixiv.net/') || /\/(?:log-?in|sign-?in|sign_in)(?:[/?]|$)/i.test(state.url))) {
        job.keep = true;
        throw Error('目标网站尚未登录。请在保留的 Chrome 页面登录，再重试。');
      }
      if (state.status === 'complete' || task.referenceSite && state.url?.startsWith('https://')) {
        let result;
        try {
          [{ result }] = await chrome.scripting.executeScript({ target: { tabId: tab.id },
            func: task.referenceSite ? readReferencePage : task.url ? readPage : readGoogleSearch,
            ...(task.referenceSite && { args: [task.referenceSite], injectImmediately: true }) });
        } catch (error) {
          if (state.status !== 'complete') { await delay(600); continue; }
          job.keep = true;
          throw Error(task.url ? '请在保留的 Chrome 标签页确认网站登录或网络访问，再重试。' : '请在保留的 Chrome 标签页检查 Google 搜索，再重试。');
        }
        referencePageReady ||= result.ready === true;
        if (result.challenge) { job.keep = true; throw Error('网站要求人工验证。请在 Chrome 中完成保留页面的验证，再重试。'); }
        if (result.login) { job.keep = true; throw Error('目标网站尚未登录。请在保留的 Chrome 页面登录，再重试。'); }
        if (result.results.length) { reply({ results: result.results }); return; }
        if (result.empty) throw Error('站点未找到结果，请换一组关键词。');
      }
      await delay(600);
    }
    signal.throwIfAborted();
    throw Error(referencePageReady ? '站点页面已打开，尚未找到可读取的图片。' : '搜索页面未在 35 秒内加载完成，请检查 Chrome 网络连接。');
  } catch (error) {
    reply({ error: error.message, permissionHost: job.permissionHost });
  } finally {
    if (jobs.get(lane) === job) jobs.delete(lane);
    if (job.tabId && !job.keep) await chrome.tabs.remove(job.tabId).catch(() => {});
    if (!jobs.size) badge(socket?.readyState === 1 ? 'ON' : '', '#79538e');
  }
}

async function announce() {
  const ws = socket;
  if (ws?.readyState !== 1) return;
  const access = await referenceAccess();
  if (socket === ws && ws.readyState === 1) ws.send(JSON.stringify({
    type: 'hello', version: chrome.runtime.getManifest().version, pageReader: true, referenceReader: true, assetLane: true, access,
  }));
}

async function connect() {
  if (socket && socket.readyState < 3) return;
  const cfg = await fetch(chrome.runtime.getURL('runtime.json'), { cache: 'no-store' }).then(r => r.json()).catch(() => ({}));
  if (socket && socket.readyState < 3) return;
  const port = Number.isInteger(cfg.bridge) ? cfg.bridge : 9190;
  const ws = socket = new WebSocket('ws://127.0.0.1:' + port + '/search-chrome');
  ws.onopen = () => {
    void announce();
    badge('ON', '#79538e');
    heartbeat = setInterval(() => { if (ws.readyState === 1) ws.send('{"type":"ping"}'); }, 20000);
  };
  ws.onmessage = event => {
    let task; try { task = JSON.parse(event.data); } catch { return; }
    if (task.type === 'cancel') {
      for (const job of jobs.values()) if (job.id === task.id) job.controller.abort();
      return;
    }
    if (task.type === 'search') {
      const lane = task.asset === true ? 'asset' : 'page';
      const current = jobs.get(lane);
      // A cancelled tab may still be closing; its finally block only owns that tab.
      if (current && !current.controller.signal.aborted) { ws.send(JSON.stringify({ type: 'result', id: task.id, error: '浏览器正在完成上一次搜索，请稍后重试。' })); return; }
      void search(task, lane, ws);
    }
  };
  ws.onclose = () => {
    clearInterval(heartbeat);
    for (const job of jobs.values()) job.controller.abort();
    badge('', '#79538e');
    setTimeout(connect, 5000);
  };
  ws.onerror = () => ws.close();
}
chrome.alarms.create('reconnect', { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener(connect);
chrome.runtime.onStartup.addListener(connect);
chrome.permissions.onAdded.addListener(announce);
chrome.permissions.onRemoved.addListener(announce);
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'permission-target') sendResponse({ url: permissionUrl, connected: socket?.readyState === 1 });
});
connect();
