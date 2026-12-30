import { CHAT_IMAGE_PICKER_ID, CHAT_IMAGE_QUESTION } from '/scripts/vision-input.js';
import { searchEnabled } from './search.js';
import { captureOrigin, sameOrigin } from './media-results.js';
import { getContext } from '/scripts/extensions.js';
import { addOneMessage, sendMessageAsUser } from '/script.js';
import { bridge, bridgeHeaders, friendlyNetworkError, subscribe } from './bridge-client.js';
import { memoryScope } from './memory.js';
import { BRIDGE_URL } from './endpoints.js';

import { agyEffort } from './model-catalog.js';
import { isConnectionSwitching } from './connections.js';
import { DEFAULT_CONTEXT_K, formatCompactionResult, isCompactionCommand } from './compaction-core.js';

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

export function webAgySessionMeta() {
  const ctx = getContext();
  if (ctx.characterId === undefined && !ctx.groupId) return null;
  const character = !ctx.groupId ? ctx.characters[ctx.characterId] : null;
  const chatId = ctx.getCurrentChatId?.() || 'default';
  const sessionKey = `web:${character?.avatar || ctx.groupId || 'chat'}:${chatId}`;
  const modelId = activeAgyModel();
  const nonSystem = (ctx.chat || []).filter(m => !m.is_system && !(m.is_user && isCompactionCommand(m.mes)));
  const historyTotal = nonSystem.length;
  const lines = [];
  let chars = 0;
  for (let i = nonSystem.length - 1; i >= 0; i--) {
    const m = nonSystem[i];
    const line = `${m.is_user ? 'user' : 'assistant'} ${m.name ? `${m.name}: ` : ''}${m.mes || ''}`.trim();
    if (!line) continue;
    if (lines.length && chars + line.length + 1 > 36000) break;
    lines.push(line);
    chars += line.length + 1;
  }
  lines.reverse();
  return {
    sessionKey,
    chatId,
    scope: memoryScope(),
    characterFile: character?.avatar || '',
    modelId,
    effort: agyEffort(modelId),
    contextK: ctx.extensionSettings?.[SETTINGS_KEY]?.compactionK || DEFAULT_CONTEXT_K,
    history: lines.join('\n'),
    historyTotal,
    historyIncluded: lines.length,
  };
}

export async function fetchWebAgyContext() {
  const meta = webAgySessionMeta();
  if (!meta) return null;
  const params = new URLSearchParams({
    sessionKey: meta.sessionKey,
    scope: meta.scope,
    characterFile: meta.characterFile,
    contextK: String(meta.contextK),
  });
  return bridge('/api/agy/context?' + params.toString());
}

export async function compactWebViaAgy({ force = true } = {}) {
  const meta = webAgySessionMeta();
  if (!meta) throw Error('请先选择一个聊天。');
  const result = await bridge('/api/agy/compact', {
    sessionKey: meta.sessionKey,
    scope: meta.scope,
    characterFile: meta.characterFile,
    modelId: meta.modelId,
    effort: meta.effort,
    contextK: meta.contextK,
    history: meta.history,
    historyTotal: meta.historyTotal,
    historyIncluded: meta.historyIncluded,
    force,
  });
  document.dispatchEvent(new CustomEvent('cw:context-status'));
  return result;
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
  if (!iso) return '重置时间未知';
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
      <strong>Antigravity（AGY）额度</strong>
      <div class="cw-quota-head-actions">
        <button type="button" class="cw-button cw-agy-login">登录授权</button>
        <button type="button" class="cw-button cw-agy-refresh">刷新额度</button>
      </div>
    </div>
    <p class="cw-agy-quota-status" role="status">正在读取额度…</p>
    <div class="cw-agy-quota-bars">
      <div class="cw-agy-bar-row"><span>5h 剩余</span><progress class="cw-agy-5h-bar" max="100" value="0"></progress><small class="cw-agy-5h-val">--</small></div>
      <div class="cw-agy-bar-row"><span>周剩余</span><progress class="cw-agy-wk-bar" max="100" value="0"></progress><small class="cw-agy-wk-val">--</small></div>
    </div>
    <div class="cw-agy-fuse-controls">
      <label class="cw-check"><input type="checkbox" class="cw-agy-fuse-auto" checked><span class="cw-check-mark" aria-hidden="true"></span>启用双重熔断</label>
      <label class="cw-check"><input type="checkbox" class="cw-agy-fuse-manual"><span class="cw-check-mark" aria-hidden="true"></span>手动熔断</label>
      <label class="cw-check"><input type="checkbox" class="cw-agy-group-open" checked><span class="cw-check-mark" aria-hidden="true"></span>QQ 群聊可用</label>
      <div class="cw-agy-thresholds">
        <label>5h 熔断阈值 (%)<input type="number" class="cw-agy-5h-min" min="0" max="95" value="10"></label>
        <label>周熔断阈值 (%)<input type="number" class="cw-agy-wk-min" min="0" max="95" value="15"></label>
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
  const loginBtn = card.querySelector('.cw-agy-login');
  const refreshBtn = card.querySelector('.cw-agy-refresh');

  const hasQuotaData = snap => Boolean(snap && (Number(snap.checkedAt) > 0 || snap.gemini?.fiveHourPct != null || snap.thirdParty?.fiveHourPct != null));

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
    val5h.textContent = g.fiveHourPct === null || g.fiveHourPct === undefined ? (g.fiveHourExpired ? '上周期已过期 · 待同步' : '待同步') : `${Math.round(p5)}% · ${formatReset(g.fiveHourReset)}`;
    barWk.value = pW;
    valWk.textContent = g.weeklyPct === null || g.weeklyPct === undefined ? (g.weeklyExpired ? '上周期已过期 · 待同步' : '待同步') : `${Math.round(pW)}% · ${formatReset(g.weeklyReset)}`;
    autoBox.checked = cfg.fuseEnabled !== false;
    manualBox.checked = cfg.manualFuse === true;
    groupBox.checked = cfg.groupEnabled === true;
    if (document.activeElement !== min5hInput) min5hInput.value = String(cfg.fiveHourMinRemainingPct ?? 10);
    if (document.activeElement !== minWkInput) minWkInput.value = String(cfg.weeklyMinRemainingPct ?? 15);
    card.dataset.tripped = String(Boolean(g.tripped));
    const altKey = group === 'gemini' ? 'thirdParty' : 'gemini';
    const alt = snap[altKey] || {};
    const altLabel = altKey === 'gemini' ? 'Gemini' : 'Claude / GPT';
    const altNote = alt.fiveHourPct != null
      ? `（${altLabel} 5h ${Math.round(alt.fiveHourPct)}% / 周 ${alt.weeklyPct != null ? Math.round(alt.weeklyPct) + '%' : '--'}）`
      : '';
    const updatedClock = snap.checkedAt ? new Date(snap.checkedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }) : '';
    const message = snap.lastError ? ['刷新失败', updatedClock && '上次 ' + updatedClock, snap.lastError].filter(Boolean).join(' · ') : g.tripped ? g.summary :
      (g.fiveHourPct == null || g.weeklyPct == null ? (snap.checkedAt ? '待同步' : '正在读取额度…') : `额度正常${updatedClock ? ` · ${updatedClock}` : ''}${altNote}`);
    statusEl.textContent = label + ' · ' + message;
  }

  const commit = async patch => {
    try { await updateAgyFuseConfig(patch); }
    catch (error) { statusEl.textContent = error.message; }
  };

  autoBox.addEventListener('change', () => void commit({ fuseEnabled: autoBox.checked }));
  manualBox.addEventListener('change', () => void commit({ manualFuse: manualBox.checked }));
  groupBox.addEventListener('change', () => {
    if (groupBox.checked) {
      window.toastr?.info?.('已开启 QQ 群聊共享 AGY 个人订阅额度，建议仅在受信任的个人群中使用。');
    }
    void commit({ groupEnabled: groupBox.checked });
  });
  min5hInput.addEventListener('change', () => void commit({ fiveHourMinRemainingPct: Number(min5hInput.value) }));
  minWkInput.addEventListener('change', () => void commit({ weeklyMinRemainingPct: Number(minWkInput.value) }));
  loginBtn?.addEventListener('click', async () => {
    loginBtn.disabled = true;
    statusEl.textContent = '正在唤起 Antigravity 登录授权…';
    try {
      const res = await bridge('/api/agy/login', {});
      statusEl.textContent = res?.message || '已唤起 Antigravity 登录授权，完成后请点击刷新额度。';
      window.toastr?.info(statusEl.textContent);
    } catch (error) {
      statusEl.textContent = error.message;
      window.toastr?.error(error.message);
    } finally { loginBtn.disabled = false; }
  });
  refreshBtn.addEventListener('click', async () => {
    refreshBtn.disabled = true;
    statusEl.textContent = '正在刷新额度…';
    try {
      const snap = await fetchAgyQuota(true);
      if (!snap) statusEl.textContent = '刷新失败，请确认本机工作台服务在线';
      else render(snap);
    } finally { refreshBtn.disabled = false; }
  });

  onAgyQuotaChange(render);
  let loading = false, everVisible = false;
  const fresh = () => hasQuotaData(cachedQuota) && !cachedQuota.lastError && Date.now() - cachedQuota.checkedAt < 45000;
  async function ensureLoaded(force = false) {
    if (loading) return;
    if (!force && fresh()) return;
    loading = true;
    try {
      const snap = await fetchAgyQuota(force);
      if (snap) {
        render(snap);
      } else {
        statusEl.textContent = '读取失败，正在等待服务就绪或请点击刷新。';
      }
    } finally { loading = false; }
  }
  const visible = new IntersectionObserver(entries => {
    if (!entries.some(entry => entry.isIntersecting)) return;
    everVisible = true;
    void ensureLoaded(false);
  });
  visible.observe(card);
  document.addEventListener('cw:bridge-connected', () => {
    if (everVisible && !fresh()) void ensureLoaded(false);
  });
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

const retryAttachments = new WeakMap();

function renderRetry(index, follow = false) {
  const { chat } = getContext();
  const msg = chat[index];
  if (!msg?.extra?.cw_interrupted || msg.extra.api !== 'agy-acp' || !chat[index - 1]?.is_user) return;
  const block = document.querySelector('#chat .mes[mesid="' + index + '"] .mes_block');
  if (!block || block.querySelector('.cw-agy-retry-bar')) return;
  const bar = document.createElement('div');
  bar.className = 'cw-agy-retry-bar';
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.className = 'cw-button cw-agy-retry-btn';
  const needsImages = msg.extra.cw_retry_images && !retryAttachments.has(msg);
  retry.textContent = needsImages ? '重新选图并重试' : '重新生成这条回复';
  const resend = files => {
    const current = getContext().chat;
    const at = current.indexOf(msg);
    if (agyGenerating || !isAgyActive() || at < 1 || !current[at - 1].is_user || !msg.extra.cw_interrupted) return;
    void sendViaAgy(current[at - 1].mes, files, null, { reuseCommittedUser: true, replaceIndex: at });
  };
  retry.onclick = () => {
    if (agyGenerating || isConnectionSwitching()) return;
    if (!isAgyActive()) return window.toastr?.info('请先切换到 Antigravity 模型。');
    if (!needsImages) return resend(retryAttachments.get(msg) || []);
    const picker = document.getElementById(CHAT_IMAGE_PICKER_ID).cloneNode();
    picker.removeAttribute('id');
    picker.onchange = async () => {
      if (!picker.files.length) return;
      try {
        const { validateChatImages } = await import('./chat-images.js');
        resend(Array.from(await validateChatImages(Array.from(picker.files))));
      } catch (err) { window.toastr?.warning(err.message); }
    };
    picker.click();
  };
  bar.append(retry);
  block.append(bar);
  if (follow === true) {
    requestAnimationFrame(() => {
      if (bar.isConnected) bar.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    });
  }
}

function restoreRetries() {
  for (const node of document.querySelectorAll('#chat .mes[mesid]')) renderRetry(Number(node.getAttribute('mesid')));
}

async function sendViaAgy(text, files, textarea, { reuseCommittedUser = false, replaceIndex = -1 } = {}) {
  if (isConnectionSwitching() || document.querySelector('#cw-chat-model')?.dataset.switching) {
    window.toastr?.info?.('正在确认模型连接，请稍候发送。');
    return;
  }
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
  const draft = textarea?.value ?? '';
  const historySlice = reuseCommittedUser && replaceIndex >= 0 ? ctx.chat.slice(0, replaceIndex - 1) : ctx.chat;
  const history = historySlice.slice(-32).filter(m => !m.is_system).map(m => (m.is_user ? 'user' : 'assistant') + ' ' + m.mes).join('\n').slice(-12000);
  let assistantMsg, msgIndex = -1, bubble, frameId, assembled = '', completed = false, saved = false, userCommitted = reuseCommittedUser;
  const paint = () => {
    frameId = 0;
    if (bubble?.isConnected && sameOrigin(origin)) bubble.textContent = assistantMsg.mes;
  };

  async function renderAndSave() {
    const timeline = document.querySelector('#chat');
    const follow = timeline && timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight < 96;
    try {
      await ctx.updateMessageBlock?.(msgIndex, assistantMsg);
    } catch (err) {
      console.warn('[AGY] 消息渲染失败', err);
    }
    if (!sameOrigin(origin)) return;
    if (assistantMsg.extra.cw_interrupted) renderRetry(msgIndex, follow);
    try {
      await ctx.saveChat();
      saved = true;
    } catch (err) {
      window.toastr?.error(err.message || '聊天保存失败');
    }
  }

  agyGenerating = true;
  document.dispatchEvent(new CustomEvent('cw:agy-state', { detail: { busy: true } }));
  if (!document.body.classList.contains('cw-agy-streaming')) document.body.classList.add('cw-agy-streaming');
  activeAbort = new AbortController();
  const stopBtn = document.querySelector('#mes_stop');
  if (stopBtn) stopBtn.style.display = '';

  try {
    const images = await Promise.all((files || []).map(imageBlock));
    if (!sameOrigin(origin) || activeAbort.signal.aborted) return;
    if (!reuseCommittedUser) {
      await sendMessageAsUser(text, '');
      if (!sameOrigin(origin)) return;
      await ctx.saveChat();
      userCommitted = true;
      if (!sameOrigin(origin)) return;
      const staged = document.getElementById(CHAT_IMAGE_PICKER_ID);
      if (files.length && staged?.files.length === files.length && files.every((f, i) => staged.files[i] === f)) {
        staged.value = '';
        staged.dispatchEvent(new Event('change'));
      }
      if (textarea && textarea.value === draft) {
        textarea.value = '';
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }
    const startedAt = new Date().toISOString();
    if (reuseCommittedUser && replaceIndex >= 0 && ctx.chat[replaceIndex] && !ctx.chat[replaceIndex].is_user) {
      msgIndex = replaceIndex;
      assistantMsg = ctx.chat[replaceIndex];
      assistantMsg.send_date = startedAt;
      assistantMsg.gen_started = startedAt;
      assistantMsg.mes = '…';
      assistantMsg.extra = { ...(assistantMsg.extra || {}), api: 'agy-acp', model: modelId };
      delete assistantMsg.extra.cw_interrupted;
      delete assistantMsg.extra.cw_retry_images;
      retryAttachments.delete(assistantMsg);
      document.querySelector(`#chat .mes[mesid="${msgIndex}"] .cw-agy-retry-bar`)?.remove();
      bubble = document.querySelector(`#chat .mes[mesid="${msgIndex}"] .mes_text`);
      paint();
    } else {
      assistantMsg = {
        name: ctx.name2 || character?.name || '霜庭角色',
        is_user: false,
        is_system: false,
        send_date: startedAt,
        gen_started: startedAt,
        mes: '…',
        extra: { api: 'agy-acp', model: modelId },
      };
      ctx.chat.push(assistantMsg);
      msgIndex = ctx.chat.length - 1;
      addOneMessage(assistantMsg, { scroll: true });
      bubble = document.querySelector(`#chat .mes[mesid="${msgIndex}"] .mes_text`);
    }

    const localDocsPrompt = String(ctx.extensionPrompts?.courtyard_local_docs?.value || '').trim();
    let response;
    try {
      response = await fetch(`${API}/api/agy/chat`, {
        method: 'POST',
        headers: bridgeHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          sessionKey, chatId, history, images, webSearch: searchEnabled(),
          contextK: ctx.extensionSettings[SETTINGS_KEY]?.compactionK || 256,
          text,
          modelId,
          effort: agyEffort(modelId),
          characterFile: character?.avatar || '',
          scope,
          allowOwner: true,
          localDocsPrompt,
          stream: true,
        }),
        signal: activeAbort.signal,
      });
    } catch (fetchErr) {
      if (fetchErr?.name === 'AbortError') throw fetchErr;
      throw Error(friendlyNetworkError(fetchErr, '本机 AGY 服务暂未就绪，请稍候重试。'));
    }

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
          assistantMsg.gen_finished = new Date().toISOString();
          const media = (payload.artifacts || []).filter(m => ['image', 'audio'].includes(m.type) && m.url);
          if (media.length) {
            Object.assign(assistantMsg.extra, { media, inline_image: true, media_display: 'list' });
          }
        } else if (eventName === 'error') {
          streamError = payload.error || 'AGY 执行中断。';
        }
      }
    }

    if (streamError || !completed) {
      completed = false;
      throw Error(streamError || '回复连接中断。');
    }
    if (!sameOrigin(origin)) return;
    assistantMsg.mes = assembled || (assistantMsg.extra.media ? '' : '（模型未返回内容）');
    paint();
    await renderAndSave();
    if (sameOrigin(origin) && ctx.eventTypes?.CHARACTER_MESSAGE_RENDERED) {
      await ctx.eventSource?.emit?.(ctx.eventTypes.CHARACTER_MESSAGE_RENDERED, msgIndex);
    }
  } catch (error) {
    if (!sameOrigin(origin)) return;
    const reason = activeAbort.signal.aborted ? '已停止生成' : error.message || 'AGY 交互失败。';
    if (assistantMsg && !completed) {
      assistantMsg.mes = (assembled ? assembled + '\n\n' : '') + '（' + reason + '）';
      assistantMsg.extra.cw_interrupted = true;
      paint();
      if (files?.length) {
        retryAttachments.set(assistantMsg, files);
        assistantMsg.extra.cw_retry_images = true;
      }
      await renderAndSave();
    }
    // Only restore draft to composer if the user message was NOT already committed to chat (avoids duplicate user messages).
    if (!completed && !userCommitted && textarea && !textarea.value && sameOrigin(origin)) {
      textarea.value = draft;
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
      const picker = document.getElementById(CHAT_IMAGE_PICKER_ID);
      if (picker && !picker.files.length && files?.length) {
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
    if (document.body.classList.contains('cw-agy-streaming')) document.body.classList.remove('cw-agy-streaming');
    if (stopBtn) stopBtn.style.display = 'none';
  }
}

export function setupAgyWebChat() {
  subscribe('agy-quota', snap => notifyQuota(snap));
  const { eventSource, eventTypes } = getContext();
  eventSource.on(eventTypes.CHAT_CHANGED, () => {
    activeAbort?.abort();
    restoreRetries();
  });
  eventSource.on(eventTypes.CHARACTER_MESSAGE_RENDERED, index => renderRetry(index));
  if (eventTypes.MORE_MESSAGES_LOADED) eventSource.on(eventTypes.MORE_MESSAGES_LOADED, restoreRetries);
  restoreRetries();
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
    if (isConnectionSwitching() || document.querySelector('#cw-chat-model')?.dataset.switching) {
      event.preventDefault();
      event.stopImmediatePropagation();
      window.toastr?.info?.('正在确认模型连接，请稍候发送。');
      return;
    }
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
    if (!files.length && isCompactionCommand(text)) {
      const ctx = getContext();
      const origin = captureOrigin(ctx);
      if (textarea) {
        textarea.value = '';
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
      }
      void (async () => {
        agyGenerating = true;
        document.dispatchEvent(new CustomEvent('cw:agy-state', { detail: { busy: true } }));
        try {
          const result = await compactWebViaAgy({ force: true });
          if (!sameOrigin(origin)) return;
          const notice = {
            name: '系统',
            is_user: false,
            is_system: true,
            send_date: new Date().toISOString(),
            mes: formatCompactionResult(result),
            extra: { cw_compaction_notice: true },
          };
          ctx.chat.push(notice);
          addOneMessage(notice, { scroll: true });
          await ctx.saveChat();
        } catch (error) {
          window.toastr?.error(error.message || '上下文压缩未完成');
        } finally {
          agyGenerating = false;
          document.dispatchEvent(new CustomEvent('cw:agy-state', { detail: { busy: false } }));
        }
      })();
      return;
    }
    void sendViaAgy(text || CHAT_IMAGE_QUESTION, files, textarea);
  };

  sendBtn?.addEventListener('click', interceptSend, true);
  textarea?.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      interceptSend(event);
    }
  }, true);
}
