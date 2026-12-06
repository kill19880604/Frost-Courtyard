import { getContext } from '/scripts/extensions.js';
import { addOneMessage, sendMessageAsUser } from '/script.js';
import { bridge, subscribe } from './bridge-client.js';
import { memoryScope } from './memory.js';
import { BRIDGE_URL } from './endpoints.js';

const API = BRIDGE_URL;
const SETTINGS_KEY = 'courtyardWorkspace';

let cachedModels = [];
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
  const ctx = getContext();
  const saved = ctx?.extensionSettings?.[SETTINGS_KEY]?.agyModel;
  const select = document.querySelector('#cw-chat-model');
  const current = select?.value || (saved ? `agy|${saved}` : '');
  return current.startsWith('agy|');
}

export function activeAgyModel() {
  const select = document.querySelector('#cw-chat-model');
  if (select?.value?.startsWith('agy|')) return select.value.slice(4);
  return getContext()?.extensionSettings?.[SETTINGS_KEY]?.agyModel || 'gemini-4-neon-high';
}

export function isAgyGenerating() {
  return agyGenerating;
}

export async function fetchAgyModels(force = false) {
  try {
    const res = await bridge(`/api/agy/models${force ? '?refresh=1' : ''}`);
    if (Array.isArray(res?.models) && res.models.length) cachedModels = res.models;
  } catch {}
  return cachedModels;
}

export async function fetchAgyQuota(force = false) {
  try {
    const res = await bridge(`/api/agy/quota${force ? '?refresh=1' : ''}`);
    notifyQuota(res);
    return res;
  } catch {
    return cachedQuota;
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
      <button type="button" class="cw-button cw-agy-refresh">刷新</button>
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

  function render(snap) {
    if (!snap) return;
    const g = snap.gemini || {};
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
    statusEl.textContent = g.tripped
      ? g.summary
      : snap.lastError
        ? `额度读取提示：${snap.lastError}`
        : `Gemini 组正常（5h ${Math.round(p5)}% / 周 ${Math.round(pW)}%）`;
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
    try { await fetchAgyQuota(true); } finally { refreshBtn.disabled = false; }
  });

  onAgyQuotaChange(render);
  void fetchAgyQuota(false);
  return card;
}

async function sendViaAgy(text) {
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

  agyGenerating = true;
  document.body.classList.add('cw-agy-streaming');
  activeAbort = new AbortController();
  const stopBtn = document.querySelector('#mes_stop');
  if (stopBtn) stopBtn.style.display = '';

  try {
    await sendMessageAsUser(text, '');
    await ctx.saveChat();

    const assistantMsg = {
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
    const bubble = document.querySelector(`#chat .mes[mesid="${msgIndex}"] .mes_text`);

    const response = await fetch(`${API}/api/agy/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionKey,
        text,
        modelId,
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
    let assembled = '';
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
          if (bubble) bubble.textContent = assembled;
        } else if (eventName === 'done' && payload.text && !assembled) {
          assembled = payload.text;
          assistantMsg.mes = assembled;
          if (bubble) bubble.textContent = assembled;
        } else if (eventName === 'error') {
          streamError = payload.error || 'AGY 执行中断。';
        }
      }
    }

    if (streamError) {
      assistantMsg.mes = assembled ? `${assembled}\n\n（${streamError}）` : `⚠️ ${streamError}`;
      if (bubble) bubble.textContent = assistantMsg.mes;
      window.toastr?.error(streamError);
    } else if (!assembled) {
      assistantMsg.mes = '（AGY 未返回文本内容）';
      if (bubble) bubble.textContent = assistantMsg.mes;
    }
    await ctx.saveChat();
    void fetchAgyQuota(false);
  } catch (error) {
    if (error.name !== 'AbortError') {
      window.toastr?.error(error.message || 'AGY 交互失败。');
    }
  } finally {
    agyGenerating = false;
    activeAbort = null;
    document.body.classList.remove('cw-agy-streaming');
    if (stopBtn) stopBtn.style.display = 'none';
  }
}

export function setupAgyWebChat() {
  subscribe('agy-quota', snap => notifyQuota(snap));
  void fetchAgyModels(false);
  void fetchAgyQuota(false);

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
    if (!isAgyActive()) return;
    const text = textarea?.value?.trim() || '';
    if (!text) return;
    if (agyGenerating) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    textarea.value = '';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    void sendViaAgy(text);
  };

  sendBtn?.addEventListener('click', interceptSend, true);
  textarea?.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && isAgyActive()) {
      interceptSend(event);
    }
  }, true);
}
