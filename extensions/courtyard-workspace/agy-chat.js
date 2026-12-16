import { CHAT_IMAGE_PICKER_ID, CHAT_IMAGE_QUESTION } from '/scripts/vision-input.js';
import { searchEnabled } from './search.js';
import { captureOrigin, sameOrigin } from './media-results.js';
import { getContext } from '/scripts/extensions.js';
import { addOneMessage, sendMessageAsUser } from '/script.js';
import { bridge, subscribe } from './bridge-client.js';
import { memoryScope } from './memory.js';
import { BRIDGE_URL } from './endpoints.js';

import { agyEffort } from './model-catalog.js';

const API = BRIDGE_URL;
const SETTINGS_KEY = 'courtyardWorkspace';

let cachedQuota = null;
let activeAbort = null;
let agyGenerating = false;
const quotaListeners = new Set();

function notifyQuota(snap) {
  cachedQuota = snap;
  for (const fn of quotaListeners) {
    try { fn(snap); } catch {}
  }
}

export function onAgyQuotaChange(fn) {
  quotaListeners.add(fn);
  if (cachedQuota) fn(cachedQuota);
  return () => quotaListeners.delete(fn);
}

export function isAgyActive() {
  return Boolean(getContext()?.extensionSettings?.[SETTINGS_KEY]?.agyModel);
}

export function activeAgyModel() {
  return getContext()?.extensionSettings?.[SETTINGS_KEY]?.agyModel || 'gemini-4-neon-high';
}

export function isAgyGenerating() {
  return agyGenerating;
}

export async function fetchAgyModels(force = false) {
  try {
    const res = await bridge(`/api/agy/models${force ? '?refresh=1' : ''}`, undefined, AbortSignal.timeout(65000));
    return Array.isArray(res?.models) ? res : {};
  } catch { return {}; }
}

let quotaRequest, forcedQuota;
export function fetchAgyQuota(force = false) {
  if (force) return forcedQuota ??= Promise.resolve(quotaRequest).then(() => readQuota(true)).finally(() => { forcedQuota = null; });
  return forcedQuota || (quotaRequest ??= readQuota(false).finally(() => { quotaRequest = null; }));
}
async function readQuota(force) {
  try {
    const res = await bridge(`/api/agy/quota${force ? '?refresh=1' : ''}`, undefined, AbortSignal.timeout(25000));
    notifyQuota(res);
    return res;
  } catch {
    return force ? null : cachedQuota;
  }
}

export async function updateAgyFuseConfig(patch) {
  const res = await bridge('/api/agy/fuse', patch);
  notifyQuota(res);
  return res;
}

function formatReset(iso) {
  if (!iso) return '未消耗 / 待刷新';
  const diffMs = Date.parse(iso) - Date.now();
  if (!Number.isFinite(diffMs) || diffMs <= 0) return '即将刷新';
  const mins = Math.round(diffMs / 60000);
  if (mins < 60) return `${mins} 分钟后刷新`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小时 ${mins % 60} 分钟后刷新`;
  const days = Math.floor(hours / 24);
  return `${days} 天 ${hours % 24} 小时后刷新`;
}

export function mountAgyQuotaCard(container) {
  const card = document.createElement('section');
  card.className = 'cw-agy-quota-card';
  card.innerHTML = `
    <div class="cw-agy-quota-head">
      <strong>反重力（AGY）额度与双重熔断</strong>
      <button type="button" class="cw-button cw-agy-refresh">刷新额度</button>
    </div>
    <p class="cw-agy-quota-status" role="status">正在读取官方 5h / 周额度…</p>
    <div class="cw-agy-quota-bars">
      <div class="cw-agy-bar-row"><span>5h 剩余</span><progress class="cw-agy-5h-bar" max="100" value="0"></progress><small class="cw-agy-5h-val">--</small></div>
      <div class="cw-agy-bar-row"><span>周剩余</span><progress class="cw-agy-wk-bar" max="100" value="0"></progress><small class="cw-agy-wk-val">--</small></div>
    </div>
    <div class="cw-agy-fuse-controls">
      <label class="cw-check"><input type="checkbox" class="cw-agy-fuse-auto" checked><span class="cw-check-mark" aria-hidden="true"></span>启用 5h + 周双重熔断</label>
      <label class="cw-check"><input type="checkbox" class="cw-agy-fuse-manual"><span class="cw-check-mark" aria-hidden="true"></span>手动熔断（立即停用）</label>
      <label class="cw-check"><input type="checkbox" class="cw-agy-group-open" checked><span class="cw-check-mark" aria-hidden="true"></span>QQ 群聊允许使用 AGY 额度</label>
      <div class="cw-agy-thresholds">
        <label>5h 熔断线(%)<input type="number" class="cw-agy-5h-min" min="0" max="95" value="10"></label>
        <label>周熔断线(%)<input type="number" class="cw-agy-wk-min" min="0" max="95" value="15"></label>
      </div>
    </div>
  `;
  container.append(card);

  const statusEl = card.querySelector('.cw-agy-quota-status');
  const bar5h = card.querySelector('.cw-agy-5h-bar');
  const val5h = card.querySelector('.cw-agy-5h-val');
  const barWk = card.querySelector('.cw-agy-wk-bar');
  const valWk = card.querySelector('.cw-agy-wk-val');
  const autoBox = card.querySelector('.cw-agy-fuse-auto');
  const manualBox = card.querySelector('.cw-agy-fuse-manual');
  const groupBox = card.querySelector('.cw-agy-group-open');
  const min5hInput = card.querySelector('.cw-agy-5h-min');
  const minWkInput = card.querySelector('.cw-agy-wk-min');
  const refreshBtn = card.querySelector('.cw-agy-refresh');

  let group = 'gemini';
  card.setModel = id => {
    const next = /claude|gpt|^3p-/i.test(id) ? 'thirdParty' : 'gemini';
    if (next === group) return;
    group = next;
    render(cachedQuota);
  };
  function render(snap) {
    if (!snap) return;
    const g = snap[group] || {};
    const label = group === 'gemini' ? 'Gemini' : 'Claude / GPT';
    const cfg = snap.config || {};
    const p5 = g.fiveHourPct ?? 0;
    const pW = g.weeklyPct ?? 0;
    bar5h.value = p5;
    val5h.textContent = g.fiveHourPct === null || g.fiveHourPct === undefined ? '未知' : `${Math.round(p5)}% · ${formatReset(g.fiveHourReset)}`;
    barWk.value = pW;
    valWk.textContent = g.weeklyPct === null || g.weeklyPct === undefined ? '未知' : `${Math.round(pW)}% · ${formatReset(g.weeklyReset)}`;
    autoBox.checked = cfg.fuseEnabled !== false;
    manualBox.checked = cfg.manualFuse === true;
    groupBox.checked = cfg.groupEnabled !== false;
    if (document.activeElement !== min5hInput) min5hInput.value = String(cfg.fiveHourMinRemainingPct ?? 10);
    if (document.activeElement !== minWkInput) minWkInput.value = String(cfg.weeklyMinRemainingPct ?? 15);
    card.dataset.tripped = String(Boolean(g.tripped));
    const message = g.tripped ? g.summary : snap.lastError ||
      (g.fiveHourPct == null || g.weeklyPct == null ? '额度数据暂缺' : '额度正常');
    statusEl.textContent = label + ' · ' + message;
  }

  const commit = async patch => {
    try { await updateAgyFuseConfig(patch); }
    catch (error) { statusEl.textContent = error.message; }
  };

  autoBox.addEventListener('change', () => void commit({ fuseEnabled: autoBox.checked }));
  manualBox.addEventListener('change', () => void commit({ manualFuse: manualBox.checked }));
  groupBox.addEventListener('change', () => void commit({ groupEnabled: groupBox.checked }));
  min5hInput.addEventListener('change', () => void commit({ fiveHourMinRemainingPct: Number(min5hInput.value) }));
  minWkInput.addEventListener('change', () => void commit({ weeklyMinRemainingPct: Number(minWkInput.value) }));
  refreshBtn.addEventListener('click', async () => {
    refreshBtn.disabled = true;
    statusEl.textContent = '正在刷新额度…';
    try {
      if (!await fetchAgyQuota(true)) statusEl.textContent = '刷新失败，当前显示上次记录';
    } finally { refreshBtn.disabled = false; }
  });

  onAgyQuotaChange(render);
  const visible = new IntersectionObserver(entries => {
    if (!entries.some(entry => entry.isIntersecting)) return;
    visible.disconnect();
    if (!cachedQuota) void fetchAgyQuota().then(s => { if (!s) statusEl.textContent = '读取失败，请点击刷新。'; });
  });
  visible.observe(card);
  return card;
}

function imageBlock(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve({ mimeType: file.type, data: reader.result.split(',')[1] });
    reader.readAsDataURL(file);
  });
}

async function sendViaAgy(text, files, textarea) {
  const ctx = getContext();
  if (ctx.characterId === undefined && !ctx.groupId) {
    window.toastr?.warning('请先选择一个角色再发送消息。');
    return;
  }
  const character = !ctx.groupId ? ctx.characters[ctx.characterId] : null;
  const chatId = ctx.getCurrentChatId?.() || 'default';
  const sessionKey = `web:${character?.avatar || ctx.groupId || 'chat'}:${chatId}`;
  const modelId = activeAgyModel();
  const scope = memoryScope();
  const origin = captureOrigin(ctx);
  const draft = textarea.value;
  const history = ctx.chat.slice(-32).filter(m => !m.is_system).map(m => (m.is_user ? 'user' : 'assistant') + ' ' + m.mes).join('\n').slice(-12000);
  let assistantMsg, bubble, frameId, assembled = '', completed = false, saved = false;
  const paint = () => {
    frameId = 0;
    if (bubble?.isConnected && sameOrigin(origin)) bubble.textContent = assistantMsg.mes;
  };

  agyGenerating = true;
  document.dispatchEvent(new CustomEvent('cw:agy-state', { detail: { busy: true } }));
  document.body.classList.add('cw-agy-streaming');
  activeAbort = new AbortController();
  const stopBtn = document.querySelector('#mes_stop');
  if (stopBtn) stopBtn.style.display = '';

  try {
    const images = await Promise.all(files.map(imageBlock));
    if (!sameOrigin(origin) || activeAbort.signal.aborted) return;
    await sendMessageAsUser(text, '');
    if (!sameOrigin(origin)) return;
    await ctx.saveChat();
    if (!sameOrigin(origin)) return;
    if (textarea.value === draft) {
      textarea.value = '';
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    }
    assistantMsg = {
      name: ctx.name2 || character?.name || '霜庭角色',
      is_user: false,
      is_system: false,
      send_date: new Date().toISOString(),
      mes: '…',
      extra: { api: 'agy-acp', model: modelId },
    };
    ctx.chat.push(assistantMsg);
    const msgIndex = ctx.chat.length - 1;
    addOneMessage(assistantMsg, { scroll: true });
    bubble = document.querySelector(`#chat .mes[mesid="${msgIndex}"] .mes_text`);

    const response = await fetch(`${API}/api/agy/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionKey, chatId, history, images, webSearch: searchEnabled(),
        contextK: ctx.extensionSettings[SETTINGS_KEY]?.compactionK || 256,
        text,
        modelId,
        effort: agyEffort(modelId),
        characterFile: character?.avatar || '',
        scope,
        allowOwner: true,
        stream: true,
      }),
      signal: activeAbort.signal,
    });

    if (!response.ok || !response.body) {
      const errData = await response.json().catch(() => ({}));
      throw Error(errData.error || `AGY 请求失败（HTTP ${response.status}）`);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let sseBuf = '';
    let streamError = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      sseBuf += decoder.decode(value, { stream: true });
      const frames = sseBuf.split('\n\n');
      sseBuf = frames.pop() || '';
      for (const frame of frames) {
        let eventName = 'message';
        let dataLine = '';
        for (const line of frame.split('\n')) {
          if (line.startsWith('event:')) eventName = line.slice(6).trim();
          else if (line.startsWith('data:')) dataLine += line.slice(5).trim();
        }
        if (!dataLine) continue;
        let payload;
        try { payload = JSON.parse(dataLine); } catch { continue; }
        if (eventName === 'chunk' && payload.delta) {
          assembled += payload.delta;
          assistantMsg.mes = assembled;
          if (!frameId) frameId = requestAnimationFrame(paint);
        } else if (eventName === 'done') {
          completed = true;
          assembled = payload.text || assembled;
          const media = (payload.artifacts || []).filter(m => ['image', 'audio'].includes(m.type) && m.url);
          if (media.length) {
            Object.assign(assistantMsg.extra, { media, inline_image: true, media_display: 'list' });
          }
        } else if (eventName === 'error') {
          streamError = payload.error || 'AGY 执行中断。';
        }
      }
    }

    if (streamError || !completed) throw Error(streamError || '回复连接中断。');
    if (!sameOrigin(origin)) return;
    assistantMsg.mes = assembled || (assistantMsg.extra.media ? '' : '（模型未返回内容）');
    paint();
    if (assistantMsg.extra.media) await ctx.updateMessageBlock(msgIndex, assistantMsg);
    await ctx.saveChat();
    saved = true;
  } catch (error) {
    if (!sameOrigin(origin)) return;
    const reason = activeAbort.signal.aborted ? '已停止生成' : error.message || 'AGY 交互失败。';
    if (assistantMsg && !completed) {
      assistantMsg.mes = (assembled ? assembled + '\n\n' : '') + '（' + reason + '）';
      assistantMsg.extra.cw_interrupted = true;
      paint();
      await ctx.saveChat().catch(e => window.toastr?.error(e.message));
    }
    if (!completed && !textarea.value && sameOrigin(origin)) {
      textarea.value = draft;
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
      const picker = document.getElementById(CHAT_IMAGE_PICKER_ID);
      if (picker && !picker.files.length && files.length) {
        const transfer = new DataTransfer();
        files.forEach(file => transfer.items.add(file));
        picker.files = transfer.files;
        picker.dispatchEvent(new Event('change'));
      }
    }
    if (!activeAbort.signal.aborted) window.toastr?.error(reason);
  } finally {
    cancelAnimationFrame(frameId);
    agyGenerating = false;
    document.dispatchEvent(new CustomEvent('cw:agy-state', { detail: { busy: false, saved } }));
    activeAbort = null;
    document.body.classList.remove('cw-agy-streaming');
    if (stopBtn) stopBtn.style.display = 'none';
  }
}

export function setupAgyWebChat() {
  subscribe('agy-quota', snap => notifyQuota(snap));
  const { eventSource, eventTypes } = getContext();
  eventSource.on(eventTypes.CHAT_CHANGED, () => activeAbort?.abort());
  for (const type of ['MESSAGE_EDITED', 'MESSAGE_DELETED', 'MESSAGE_SWIPED']) {
    if (!eventTypes[type]) continue;
    eventSource.on(eventTypes[type], () => {
      const origin = captureOrigin();
      if (!origin.chatId) return;
      activeAbort?.abort();
      const sessionKey = ['web', origin.groupId || origin.avatar || 'chat', origin.chatId].join(':');
      void bridge('/api/agy/session/reset', { sessionKey }).catch(error => console.warn('[AGY]', error.message));
    });
  }
  document.addEventListener('change', event => {
    if (event.target.id === 'cw-search-enabled' && !event.target.checked) {
      if (activeAbort) activeAbort.abort();
      void bridge('/api/agy/revoke-search', {}).catch(error => window.toastr?.warning(error.message));
    }
  });

  const sendBtn = document.querySelector('#send_but');
  const textarea = document.querySelector('#send_textarea');
  const stopBtn = document.querySelector('#mes_stop');

  stopBtn?.addEventListener('click', event => {
    if (!agyGenerating || !activeAbort) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    activeAbort.abort();
  }, true);

  const interceptSend = event => {
    if (document.querySelector('#cw-chat-model')?.dataset.switching) { event.preventDefault(); event.stopImmediatePropagation(); return; }
    if (!isAgyActive()) return;
    const text = textarea?.value?.trim() || '';
    const files = Array.from(document.getElementById(CHAT_IMAGE_PICKER_ID)?.files || []);
    if (!text && !files.length) return;
    if (agyGenerating) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    void sendViaAgy(text || CHAT_IMAGE_QUESTION, files, textarea);
  };

  sendBtn?.addEventListener('click', interceptSend, true);
  textarea?.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      interceptSend(event);
    }
  }, true);
}
