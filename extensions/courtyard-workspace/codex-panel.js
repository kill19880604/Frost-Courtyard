import { getContext } from '/scripts/extensions.js';
import { SECRET_KEYS, readSecretState, writeSecret } from '/scripts/secrets.js';
import { bridge, subscribe } from './bridge-client.js';
import { openExternalUrl } from './desktop-shell.js';
import { cwConfirm } from './modal.js';
import {mountLocalQuotaReference} from './quota-reference-file.js';

let cachedCodexQuota = null;
let lastCodexQuotaSeq = 0;
const codexListeners = new Set();
let subscribed = false;

function notifyCodexQuota(snap) {
  if (!snap) return;
  const incomingSeq = Number(snap.seq);
  if (Number.isFinite(incomingSeq) && incomingSeq > 0) {
    if (incomingSeq < lastCodexQuotaSeq) return;
    lastCodexQuotaSeq = incomingSeq;
  }
  cachedCodexQuota = snap;
  for (const fn of codexListeners) {
    try { fn(snap); } catch {}
  }
}

function ensureCodexSubscription() {
  if (subscribed) return;
  subscribed = true;
  subscribe('codex-quota', snap => notifyCodexQuota(snap));
}

export function onCodexQuotaChange(fn) {
  ensureCodexSubscription();
  codexListeners.add(fn);
  if (cachedCodexQuota) fn(cachedCodexQuota);
  return () => codexListeners.delete(fn);
}

let codexQuotaReq, codexForcedReq;
export function fetchCodexQuota(force = false) {
  if (force) {
    return codexForcedReq ??= Promise.resolve(codexQuotaReq)
      .then(() => readCodexQuota(true))
      .finally(() => { codexForcedReq = null; });
  }
  return codexForcedReq || (codexQuotaReq ??= readCodexQuota(false).finally(() => { codexQuotaReq = null; }));
}

async function readCodexQuota(force) {
  try {
    const res = await bridge(`/api/codex/quota${force ? '?refresh=1' : ''}`, undefined, AbortSignal.timeout(25000));
    notifyCodexQuota(res);
    return cachedCodexQuota;
  } catch {
    return force ? null : cachedCodexQuota;
  }
}

export async function updateCodexFuseConfig(patch) {
  const res = await bridge('/api/codex/fuse', patch);
  notifyCodexQuota(res);
  return res;
}

const showInlineConfirm = cwConfirm;

function codexSourceLabel(source) {
  if (source === 'codex-session-cache') return '仅供参考';
  if (source === 'codex-headers' || source === 'ratelimit-headers') return '来源：网关实时响应头';
  if (source === 'gateway-cache') return '来源：网关本地缓存';
  return '';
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

export function mountCodexCard(container, { onSyncModels, compact = false } = {}) {
  ensureCodexSubscription();
  const card = document.createElement('section');
  card.className = 'cw-agy-quota-card cw-codex-quota-card';
  card.innerHTML = `
    <div class="cw-agy-quota-head">
      <strong>ChatGPT Work（Codex）额度</strong>
      <div class="cw-quota-head-actions">
        <button type="button" class="cw-button cw-codex-login">登录授权</button>
        <button type="button" class="cw-button cw-agy-refresh cw-codex-refresh">刷新额度</button>
      </div>
    </div>
    <div class="cw-codex-account-bar" ${compact ? 'hidden' : ''}>
      <span class="cw-codex-badge">正在检查网关…</span>
      <select class="cw-codex-profile" aria-label="选择 Codex 客户端配置" hidden></select>
      <div class="cw-codex-account-actions">
        <button type="button" class="cw-button cw-codex-sync" title="将本机订阅网关地址和令牌同步到酒馆自定义连接">同步连接</button>
        <button type="button" class="cw-button cw-codex-test" title="测试一次 Codex 模型连通性">测速连通</button>
        <button type="button" class="cw-button cw-codex-logout" hidden>退出授权</button>
        <a class="cw-button cw-codex-usage-link" href="https://chatgpt.com/codex/settings/usage" target="_blank" rel="noopener noreferrer">官方用量</a>
      </div>
    </div>
    <p class="cw-agy-quota-status cw-codex-quota-status" role="status">正在读取额度…</p>
    <div class="cw-agy-quota-bars">
      <div class="cw-agy-bar-row"><span>5h 剩余</span><progress class="cw-codex-5h-bar" max="100" value="0"></progress><small class="cw-codex-5h-val">--</small></div>
      <div class="cw-agy-bar-row"><span>周剩余</span><progress class="cw-codex-wk-bar" max="100" value="0"></progress><small class="cw-codex-wk-val">--</small></div>
    </div>
    <div class="cw-agy-fuse-controls">
      <label class="cw-check"><input type="checkbox" class="cw-codex-fuse-auto" checked><span class="cw-check-mark" aria-hidden="true"></span>启用双重熔断</label>
      <label class="cw-check"><input type="checkbox" class="cw-codex-fuse-manual"><span class="cw-check-mark" aria-hidden="true"></span>手动熔断</label>
      <label class="cw-check"><input type="checkbox" class="cw-codex-group-open"><span class="cw-check-mark" aria-hidden="true"></span>QQ 群聊可用</label>
      <label class="cw-check" title="网关缺少额度时显示本机最近记录，仅作参考"><input type="checkbox" class="cw-codex-local-cache" checked><span class="cw-check-mark" aria-hidden="true"></span><span class="cw-codex-local-label">读取本机 Codex 缓存（只读）</span></label>
      <div class="cw-agy-thresholds">
        <label>5h 熔断阈值 (%)<input type="number" class="cw-codex-5h-min" min="0" max="95" value="10"></label>
        <label>周熔断阈值 (%)<input type="number" class="cw-codex-wk-min" min="0" max="95" value="15"></label>
      </div>
    </div>
  `;
  container.append(card);

  const badgeEl = card.querySelector('.cw-codex-badge');
  const profileSelect = card.querySelector('.cw-codex-profile');
  const loginBtn = card.querySelector('.cw-codex-login');
  const refreshBtn = card.querySelector('.cw-codex-refresh');
  const syncBtn = card.querySelector('.cw-codex-sync');
  const testBtn = card.querySelector('.cw-codex-test');
  const logoutBtn = card.querySelector('.cw-codex-logout');
  const usageLink = card.querySelector('.cw-codex-usage-link');
  usageLink?.addEventListener('click', ev => {
    ev.preventDefault();
    void openExternalUrl('https://chatgpt.com/codex/settings/usage');
  });
  const statusEl = card.querySelector('.cw-codex-quota-status');
  const bar5h = card.querySelector('.cw-codex-5h-bar');
  const val5h = card.querySelector('.cw-codex-5h-val');
  const barWk = card.querySelector('.cw-codex-wk-bar');
  const valWk = card.querySelector('.cw-codex-wk-val');
  const autoBox = card.querySelector('.cw-codex-fuse-auto');
  const manualBox = card.querySelector('.cw-codex-fuse-manual');
  const groupBox = card.querySelector('.cw-codex-group-open');
  const localCacheBox = card.querySelector('.cw-codex-local-cache');
  const manualReference=mountLocalQuotaReference(card);
  const min5hInput = card.querySelector('.cw-codex-5h-min');
  const minWkInput = card.querySelector('.cw-codex-wk-min');

  const hasQuotaData = snap => Boolean(snap && (Number(snap.checkedAt) > 0 || snap.codex?.fiveHourPct != null || snap.codex?.weeklyPct != null));

  let gatewayState = null;
  let everVisible = false;
  let needsRetry = false;
  const fresh = snap => hasQuotaData(snap) && !snap.stale && !snap.lastError && Date.now() - snap.checkedAt < 45000;
  let loginPollTimer = 0;
  let refreshSeq = 0;

  function formatClockHHMM(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  }

  function renderQuota(snap) {
    if (!snap) return;
    manualReference.available(snap.manualLocalReferenceAvailable===true);
    const g = snap.codex || {};
    const cfg = snap.config || {};
    const lastSuccess = snap.lastSuccess || null;
    const p5 = g.fiveHourPct ?? 0;
    const pW = g.weeklyPct ?? 0;
    bar5h.value = p5;
    val5h.textContent = g.fiveHourPct === null || g.fiveHourPct === undefined
      ? (snap.stale && lastSuccess?.fiveHourPct != null ? `上次 ${Math.round(lastSuccess.fiveHourPct)}%` : '待同步')
      : `${Math.round(p5)}% · ${formatReset(g.fiveHourReset)}`;
    barWk.value = pW;
    valWk.textContent = g.weeklyPct === null || g.weeklyPct === undefined
      ? (snap.stale && lastSuccess?.weeklyPct != null ? `上次 ${Math.round(lastSuccess.weeklyPct)}%` : '待同步')
      : `${Math.round(pW)}% · ${formatReset(g.weeklyReset)}`;
    autoBox.checked = cfg.fuseEnabled !== false;
    manualBox.checked = cfg.manualFuse === true;
    groupBox.checked = cfg.groupEnabled === true;
    if (localCacheBox) {
      const allowed=snap.localReferenceAvailable!==false;
      localCacheBox.checked=allowed&&cfg.readLocalCodexCache!==false;localCacheBox.disabled=!allowed;
      const label=localCacheBox.closest('label');if(label){label.title=allowed?'网关缺少额度时显示本机最近记录，仅作参考':'独立安装不读取系统 Codex 会话。';const t=label.querySelector('.cw-codex-local-label');if(t)t.textContent=allowed?'读取本机 Codex 缓存（只读）':'仅显示当前酒馆账号额度（不读系统会话）';}
    }
    if (document.activeElement !== min5hInput) min5hInput.value = String(cfg.fiveHourMinRemainingPct ?? 10);
    if (document.activeElement !== minWkInput) minWkInput.value = String(cfg.weeklyMinRemainingPct ?? 15);
    card.dataset.tripped = String(Boolean(g.tripped));
    card.dataset.stale = String(Boolean(snap.stale));
    const lastTime = formatClockHHMM(g.observedAt || snap.lastSuccessAt || snap.checkedAt);
    const srcText = codexSourceLabel(g.source);
    const stalePrefix = snap.stale ? `更新失败${lastTime ? ` · 上次 ${lastTime}` : ''}` : '';
    const pendingPolicy = snap.effective === false && snap.desiredRevision != null;
    const message = pendingPolicy ? `策略 v${snap.desiredRevision} 已保存，尚未确认应用。` : g.tripped
      ? (stalePrefix ? `${stalePrefix} · ${g.summary}` : g.summary)
      : snap.stale
        ? [stalePrefix, snap.lastError].filter(Boolean).join(' · ')
        : snap.lastError || (g.fiveHourPct == null && g.weeklyPct == null
          ? '待同步额度，点击刷新获取'
          : [g.summary || '额度正常', srcText, lastTime].filter(Boolean).join(' · '));
    statusEl.textContent = /^Codex\b/.test(message) ? message : 'Codex · ' + message;
  }

  function renderStatus(st) {
    manualReference.account(st?.authenticated ? st.active || st.accountId || st.clientId || null : null);
    gatewayState = st;
    if (!st || !st.online) {
      badgeEl.textContent = '订阅网关未运行';
      badgeEl.dataset.state = 'offline';
      logoutBtn.hidden = true;
      profileSelect.hidden = true;
      if (st?.quota) renderQuota(st.quota);
      return;
    }
    badgeEl.textContent = st.authenticated
      ? `已登录 · ${st.email || st.accountId || 'ChatGPT Work'}`
      : '未登录 ChatGPT Work 账号';
    badgeEl.dataset.state = st.authenticated ? 'online' : 'warn';
    logoutBtn.hidden = !st.authenticated;
    const profiles = Array.isArray(st.profiles) ? st.profiles : [];
    const activeId = st.active || st.clientId || '';
    if (profiles.length > 1) {
      profileSelect.hidden = false;
      profileSelect.replaceChildren(...profiles.map(p => {
        const id = p.client_id || p.id || '';
        const label = p.email || p.label || id;
        const authed = Boolean(p.authorized ?? p.authenticated);
        const selected = Boolean(p.active || (id && id === activeId));
        return new Option(`${label}${authed ? ' (已登)' : ''}`, id, false, selected);
      }));
    } else {
      profileSelect.hidden = true;
    }
    if (st.quota) renderQuota(st.quota);
  }

  async function refreshAll(forceQuota = false) {
    const seq = ++refreshSeq;
    try {
      const st = await bridge('/api/codex/status', undefined, AbortSignal.timeout(15000));
      if (seq !== refreshSeq) return;
      renderStatus(st);
      needsRetry = !st?.online;
      if (st?.online && (forceQuota || (st.authenticated && !fresh(st.quota)))) {
        const snap = await fetchCodexQuota(forceQuota);
        if (seq !== refreshSeq) return;
        if (snap) renderQuota(snap);
      } else if (!st?.quota) {
        await fetchCodexQuota(false);
      }
    } catch (err) {
      if (seq !== refreshSeq) return;
      needsRetry = true;
      statusEl.textContent = 'Codex · ' + err.message;
    }
  }

  const commit = async patch => {
    try { await updateCodexFuseConfig(patch); }
    catch (error) { statusEl.textContent = 'Codex · ' + error.message; }
  };

  autoBox.addEventListener('change', () => void commit({ fuseEnabled: autoBox.checked }));
  manualBox.addEventListener('change', () => void commit({ manualFuse: manualBox.checked }));
  groupBox.addEventListener('change', async () => {
    if (groupBox.checked) {
      const ok = await showInlineConfirm({
        title: '开启 QQ 群聊共享 Codex 订阅？',
        message: '开启后，已绑定的 QQ 群聊消息将消耗你的个人 ChatGPT Work 套餐额度。请确认仅在受信任的个人群中使用。',
        confirmText: '确认开启',
      });
      if (!ok) { groupBox.checked = false; return; }
    }
    void commit({ groupEnabled: groupBox.checked });
  });
  localCacheBox?.addEventListener('change', async () => {
    await commit({ readLocalCodexCache: localCacheBox.checked });
    if (localCacheBox.checked) void fetchCodexQuota(true);
  });
  min5hInput.addEventListener('change', () => void commit({ fiveHourMinRemainingPct: Number(min5hInput.value) }));
  minWkInput.addEventListener('change', () => void commit({ weeklyMinRemainingPct: Number(minWkInput.value) }));

  refreshBtn.addEventListener('click', async () => {
    refreshBtn.disabled = true;
    statusEl.textContent = 'Codex · 正在刷新状态与额度…';
    try { await refreshAll(true); }
    finally { refreshBtn.disabled = false; }
  });

  loginBtn.addEventListener('click', async () => {
    loginBtn.disabled = true;
    clearInterval(loginPollTimer);
    statusEl.textContent = 'Codex · 正在打开 ChatGPT Work 登录授权页，请在浏览器完成登录…';
    try {
      const prevEmail = gatewayState?.email || '';
      const prevAuthed = Boolean(gatewayState?.authenticated);
      const clientId = profileSelect.hidden ? '' : profileSelect.value;
      const res = await bridge('/api/codex/login', { clientId }, AbortSignal.timeout(30000));
      if (res?.url) {
        await openExternalUrl(res.url);
        statusEl.textContent = 'Codex · 已打开浏览器授权页，完成登录后将自动同步状态…';
        let ticks = 0;
        loginPollTimer = setInterval(async () => {
          ticks += 1;
          if (ticks > 36) { clearInterval(loginPollTimer); loginPollTimer = 0; return; }
          try {
            const st = await bridge('/api/codex/status', undefined, AbortSignal.timeout(10000));
            if (st?.online && st.authenticated && (!prevAuthed || st.email !== prevEmail)) {
              clearInterval(loginPollTimer);
              loginPollTimer = 0;
              renderStatus(st);
              window.toastr?.success('ChatGPT Work 授权已更新');
              await fetchCodexQuota(true);
            }
          } catch {}
        }, 2500);
      } else {
        await refreshAll(true);
        window.toastr?.success('ChatGPT Work 授权已更新');
      }
    } catch (err) {
      statusEl.textContent = 'Codex · 登录未完成：' + err.message;
      window.toastr?.warning(err.message);
    } finally { loginBtn.disabled = false; }
  });

  profileSelect.addEventListener('change', async () => {
    clearInterval(loginPollTimer); loginPollTimer = 0;
    try {
      await bridge('/api/codex/select', { clientId: profileSelect.value });
      await refreshAll(true);
    } catch (err) {
      window.toastr?.error(err.message);
    }
  });

  logoutBtn.addEventListener('click', async () => {
    const ok = await showInlineConfirm({
      title: '退出 ChatGPT Work 授权',
      message: '确认撤销本机保存的 ChatGPT Work 授权令牌吗？退出后需重新登录才能继续通过订阅网关推理。',
      confirmText: '确认退出',
      danger: true,
    });
    if (!ok) return;
    clearInterval(loginPollTimer); loginPollTimer = 0;
    logoutBtn.disabled = true;
    try {
      const res = await bridge('/api/codex/logout', {});
      await refreshAll(false);
      window.toastr?.info(res?.revoked ? '已退出并确认撤销 ChatGPT Work 本地授权' : '已退出本地授权，请按需在 ChatGPT 设置中断开应用');
    } catch (err) {
      window.toastr?.error(err.message);
    } finally { logoutBtn.disabled = false; }
  });

  syncBtn.addEventListener('click', async () => {
    syncBtn.disabled = true;
    try {
      const synced = await bridge('/api/codex/sync-sillytavern', {});
      const baseUrl = synced?.baseUrl || gatewayState?.baseUrl || '';
      const ctx = getContext();
      const urlInput = document.querySelector('#custom_api_url_text');
      if (urlInput && baseUrl) {
        urlInput.value = baseUrl;
        urlInput.dispatchEvent(new Event('input', { bubbles: true }));
        urlInput.dispatchEvent(new Event('change', { bubbles: true }));
      }
      if (ctx?.chatCompletionSettings && baseUrl) {
        ctx.chatCompletionSettings.custom_url = baseUrl;
      }
      await readSecretState?.().catch?.(() => {});
      const loadedModels = Array.isArray(synced?.models) ? synced.models : [];
      ctx?.saveSettingsDebounced?.();
      onSyncModels?.(loadedModels);
      window.toastr?.success(`已安全同步订阅网关连接${loadedModels.length ? `（拉取 ${loadedModels.length} 个模型）` : ''}`);
      await fetchCodexQuota(true);
    } catch (err) {
      window.toastr?.error(err.message);
    } finally { syncBtn.disabled = false; }
  });

  testBtn.addEventListener('click', async () => {
    testBtn.disabled = true;
    statusEl.textContent = 'Codex · 正在测试对话连通并捕获实时额度头…';
    try {
      const ctx = getContext();
      const preferredModel = ctx?.chatCompletionSettings?.custom_model || '';
      const res = await bridge('/api/codex/test', { model: preferredModel }, AbortSignal.timeout(95000));
      const snap = res?.quota || await fetchCodexQuota(false);
      if (snap) renderQuota(snap);
      const replyText = String(res?.text || res?.reply || 'OK').trim().slice(0, 60);
      window.toastr?.success(`Codex 连通正常（${res.model || preferredModel || '默认模型'} · ${replyText}）`);
    } catch (err) {
      statusEl.textContent = 'Codex · 测速失败：' + err.message;
      window.toastr?.error(err.message);
    } finally { testBtn.disabled = false; }
  });

  onCodexQuotaChange(renderQuota);
  const visible = new IntersectionObserver(entries => {
    if (!entries.some(entry => entry.isIntersecting)) return;
    everVisible = true;
    if (gatewayState?.online && !needsRetry && fresh(cachedCodexQuota)) return;
    void refreshAll(false);
  });
  visible.observe(card);
  document.addEventListener('cw:bridge-connected', () => {
    if (everVisible && (needsRetry || !gatewayState?.online || !fresh(cachedCodexQuota))) void refreshAll(false);
  });
  window.addEventListener('pagehide', () => { clearInterval(loginPollTimer); loginPollTimer = 0; }, { once: true });

  card.refresh = () => refreshAll(true);
  return card;
}

export function mountDeepSeekCard(container, { onSelectModel } = {}) {
  const card = document.createElement('section');
  card.className = 'cw-agy-quota-card cw-deepseek-card';
  card.innerHTML = `
    <div class="cw-agy-quota-head">
      <strong>DeepSeek API 密钥</strong>
      <div class="cw-quota-head-actions">
        <button type="button" class="cw-button cw-agy-refresh cw-ds-balance-btn">查询余额</button>
      </div>
    </div>
    <p class="cw-agy-quota-status cw-ds-status" role="status">正在读取密钥状态…</p>
    <div class="cw-ds-key-row">
      <input type="password" class="cw-ds-key-input" autocomplete="off" spellcheck="false" placeholder="粘贴 DeepSeek API Key（sk-...）">
      <button type="button" class="cw-button cw-ds-toggle-vis" title="显示或隐藏密钥">显示</button>
      <button type="button" class="cw-button cw-primary cw-ds-save-btn">保存密钥</button>
    </div>
    <div class="cw-ds-presets" aria-label="快捷切换 DeepSeek 模型">
      <span class="cw-ds-preset-label">快捷模型</span>
      <button type="button" class="cw-button cw-ds-model-chip" data-model="deepseek-chat">deepseek-chat</button>
      <button type="button" class="cw-button cw-ds-model-chip" data-model="deepseek-reasoner">deepseek-reasoner</button>
      <button type="button" class="cw-button cw-ds-model-chip" data-model="deepseek-flash">deepseek-flash</button>
      <button type="button" class="cw-button cw-ds-model-chip" data-model="deepseek-v4-pro">deepseek-v4-pro</button>
    </div>
  `;
  container.append(card);

  const statusEl = card.querySelector('.cw-ds-status');
  const keyInput = card.querySelector('.cw-ds-key-input');
  const toggleBtn = card.querySelector('.cw-ds-toggle-vis');
  const saveBtn = card.querySelector('.cw-ds-save-btn');
  const balanceBtn = card.querySelector('.cw-ds-balance-btn');

  let dsLoaded = false, dsVisible = false;
  async function loadStatus() {
    try {
      const st = await bridge('/api/deepseek/status');
      dsLoaded = true;
      statusEl.textContent = st.configured
        ? `已配置密钥（${st.masked}）`
        : '未配置密钥';
    } catch (err) {
      dsLoaded = false;
      statusEl.textContent = '密钥状态读取失败：' + err.message;
    }
  }

  async function checkBalance(explicitKey = '') {
    balanceBtn.disabled = true;
    statusEl.textContent = '正在向 DeepSeek 官方接口查询余额与延迟…';
    try {
      const res = await bridge('/api/deepseek/balance', explicitKey ? { apiKey: explicitKey } : {});
      const parts = (res.balances || []).map(b => `${b.currency || 'CNY'} ${b.total_balance ?? b.granted_balance ?? '0'}`);
      statusEl.textContent = `${res.isAvailable ? '可用' : '余额不足'} · ${parts.length ? parts.join(' / ') : '已验证有效'} · 延迟 ${res.latencyMs} ms（${res.masked}）`;
    } catch (err) {
      statusEl.textContent = err.message;
    } finally { balanceBtn.disabled = false; }
  }

  toggleBtn.addEventListener('click', () => {
    const show = keyInput.type === 'password';
    keyInput.type = show ? 'text' : 'password';
    toggleBtn.textContent = show ? '隐藏' : '显示';
  });

  saveBtn.addEventListener('click', async () => {
    const key = keyInput.value.trim();
    if (!key) {
      window.toastr?.warning('请先输入 DeepSeek API Key');
      return;
    }
    saveBtn.disabled = true;
    try {
      const id = await writeSecret(SECRET_KEYS.DEEPSEEK, key, 'DeepSeek');
      if (!id) throw Error('保存密钥到酒馆失败，请检查酒馆连接。');
      keyInput.value = '';
      keyInput.type = 'password';
      toggleBtn.textContent = '显示';
      window.toastr?.success('DeepSeek 密钥已安全存入酒馆密钥库');
      await checkBalance();
    } catch (err) {
      statusEl.textContent = err.message;
      window.toastr?.error(err.message);
    } finally { saveBtn.disabled = false; }
  });

  balanceBtn.addEventListener('click', () => void checkBalance(keyInput.value.trim()));

  for (const chip of card.querySelectorAll('.cw-ds-model-chip')) {
    chip.addEventListener('click', async () => {
      const model = chip.dataset.model;
      try {
        const switched = await onSelectModel?.('deepseek', model);
        if (switched !== false && switched?.ok !== false && !switched?.superseded) {
          window.toastr?.success(`已切换到 DeepSeek · ${model}`);
        }
      } catch (err) {
        window.toastr?.error(err.message);
      }
    });
  }

  const visible = new IntersectionObserver(entries => {
    if (!entries.some(entry => entry.isIntersecting)) return;
    dsVisible = true;
    if (dsLoaded) { visible.disconnect(); return; }
    void loadStatus();
  });
  visible.observe(card);
  document.addEventListener('cw:panel-open', ev => {
    if (ev.detail === 'sys-settings-button' && !dsLoaded) void loadStatus();
  });
  document.addEventListener('cw:bridge-connected', () => {
    if (!dsLoaded) void loadStatus();
  });
  setTimeout(() => { if (!dsLoaded) void loadStatus(); }, 600);

  return card;
}
