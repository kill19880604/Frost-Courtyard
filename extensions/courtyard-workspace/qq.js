import { getContext } from '/scripts/extensions.js';
import { model_list } from '/scripts/openai.js';
import { EFFORT_LABELS, getEffortOptions } from './reasoning.js';
import { subscribe } from './bridge-client.js';
import { createMemoryEditor } from './memory.js';
import { enterMotion } from './motion.js';
import { syncRows } from './list-rows.js';
import { onLayerEscape, pageHeading } from './layers.js';
import { isMediaRemoved, mediaDeleteButton, mediaKey } from './media-management.js';
import { mountAgyQuotaCard } from './agy-chat.js';
import { agySelection, agyEffort, modelChoice, bindingModelGroups, appendBindingModels } from './model-catalog.js';
import { onebotName, qqStatus } from './qq-provider.js';
import { BRIDGE_URL } from './endpoints.js';

const API = BRIDGE_URL;
const statusNames = { queued: '排队中', working: '正在生成', sending: '正在发送', done: '已发送', held: '结果已保留', review: '需要核对', failed: '未完成', skipped: '已跳过' };
async function api(route, body) {
  const response = await fetch(API + route, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const result = await response.json();
  if (!response.ok) throw Object.assign(Error(result.error || '请求未完成。'), { status: response.status });
  return result;
}

export function setupQQ({ button, closePanel }) {
  const page = document.createElement('section'); page.id = 'cw-qq-page'; page.hidden = true;
  page.setAttribute('aria-label', 'QQ 会话工作区');
  page.innerHTML = `<div class="cw-qq-heading"><div class="cw-qq-header-actions"><label class="cw-switch"><input type="checkbox" role="switch" id="cw-qq-enabled" aria-describedby="cw-qq-reply-status" disabled><span class="cw-switch-track" aria-hidden="true"></span>自动回复总开关</label><small id="cw-qq-reply-status" role="status">正在读取设置…</small></div></div>
    <details class="cw-qq-connection" id="cw-qq-account"><summary><span class="cw-qq-account-label">账号与连接</span></summary><div class="cw-qq-account-body cw-flyout"><div><h3>账号与连接</h3><p id="cw-qq-status" role="status">正在连接本机服务…</p><p id="cw-qq-login-status" role="status"></p><div class="cw-qq-login-actions"></div></div><div id="cw-qq-qr" class="cw-qq-qr" hidden></div></div></details>
    <p id="cw-qq-feedback" role="status"></p>
    <div class="cw-qq-layout"><aside class="cw-qq-sessions" aria-label="QQ 联系人"><div class="cw-qq-section-title"><h3>好友与群</h3><div id="cw-qq-directory-actions"></div></div><input id="cw-qq-search" type="search" aria-label="搜索好友或群聊" placeholder="搜索名称或号码"><div class="cw-qq-filters" aria-label="联系人类型"></div><p id="cw-qq-directory-note" class="cw-qq-note"></p><div id="cw-qq-list"></div></aside>
      <section class="cw-qq-conversation"><header><div><h3 id="cw-qq-chat-title">选择一个会话</h3><p id="cw-qq-chat-subtitle"></p></div><div id="cw-qq-chat-actions"></div></header><div id="cw-qq-history"></div><form id="cw-qq-compose" hidden><label for="cw-qq-message">人工消息</label><textarea id="cw-qq-message" rows="2" placeholder="发送后暂停此会话的自动回复" required></textarea><button type="submit" class="cw-button cw-primary">人工接管并发送</button></form><details class="cw-qq-jobs"><summary id="cw-qq-jobs-label">消息管理与队列</summary><section class="cw-qq-context"><div><strong>上下文压缩</strong><p id="cw-qq-context-status" class="cw-qq-note">请选择已配置的会话。</p></div><div id="cw-qq-context-actions"></div><details><summary>查看历史摘要</summary><textarea id="cw-qq-context-summary" readonly rows="4" aria-label="QQ 会话历史摘要"></textarea></details></section><p id="cw-qq-queue-status" role="status" class="cw-qq-note"></p><div id="cw-qq-jobs"></div></details></section>
      <aside id="cw-qq-settings" class="cw-qq-settings cw-inspector-shell" aria-label="会话设置" inert><header class="cw-inspector-heading"><div><h3>会话设置</h3><p class="cw-qq-note" id="cw-qq-settings-target"></p></div><div id="cw-qq-settings-close"></div></header><form id="cw-qq-binding">
        <label for="cw-qq-label">会话名称</label><textarea id="cw-qq-label" name="label" maxlength="80" rows="1"></textarea>
        <label for="cw-qq-character">角色人设</label><select id="cw-qq-character" name="character" required><option value="">选择酒馆角色</option></select><p class="cw-qq-note" id="cw-qq-character-note"></p>
        <label for="cw-qq-model">文字模型</label><select id="cw-qq-model" name="modelChoice"><option value="inherit">沿用酒馆启动时的连接</option></select>
        <label for="cw-qq-effort">思考强度</label><select id="cw-qq-effort" name="effort"><option value="auto">模型默认</option></select>
        <label class="cw-qq-check cw-check"><input type="checkbox" name="webSearch"><span class="cw-check-mark" aria-hidden="true"></span>允许此会话联网搜索</label><p class="cw-qq-note">共用 Exa 与 Chrome，可在网页聊天的「连接与来源」测试。</p>
        <label class="cw-qq-session-switch cw-switch"><input type="checkbox" role="switch" name="enabled" aria-describedby="cw-qq-reply-note"><span class="cw-switch-track" aria-hidden="true"></span>此会话自动回复</label><p class="cw-qq-note" id="cw-qq-reply-note"></p>
        <details><summary>分段发送</summary><label class="cw-qq-check cw-check"><input name="split" type="checkbox" checked><span class="cw-check-mark" aria-hidden="true"></span>按句子分段发送</label><label for="cw-qq-length">每段建议字数</label><input id="cw-qq-length" name="segmentLength" type="number" min="80" max="500" value="180"><p class="cw-qq-note">段间隔随字数变化，范围 1–3 秒。</p></details>
        <details><summary>上下文与记忆</summary><label for="cw-qq-context-limit">压缩阈值（K token）</label><input id="cw-qq-context-limit" name="contextK" type="number" min="8" max="2048" value="256"><p class="cw-qq-note">在「记忆与队列」手动压缩。</p></details>
        <details><summary>图片与语音</summary><label for="cw-qq-image">默认绘图</label><select id="cw-qq-image" name="imageMode"><option value="preview">快速出图</option><option value="quality">精画</option></select><label for="cw-qq-voice">默认语音</label><select id="cw-qq-voice" name="voiceMode"><option value="preview">快速 · 4 步 / CFG 0</option><option value="quality">高质量 · 16 步 / CFG 1.3</option></select></details>
        </form><div class="cw-qq-settings-footer"><button id="cw-qq-save" type="submit" form="cw-qq-binding" class="cw-button cw-primary cw-ripple-target">保存会话设置</button></div></aside></div>`;
  document.querySelector('#cw-main-stage').append(page);
  const q = s => page.querySelector(s), form = q('#cw-qq-binding'), drafts = new Map(), manualDrafts = new Map();
  const setText = (selector, text) => {
    const element = q(selector);
    if (element.textContent !== text) element.textContent = text;
  };
  const enabledRow = q('.cw-qq-session-switch');
  form.prepend(enabledRow, q('#cw-qq-reply-note'));
  const rhythm = form.querySelector('details');
  rhythm.querySelector('summary').textContent = '思考强度与回复节奏';
  rhythm.querySelector('summary').after(q('[for="cw-qq-effort"]'), q('#cw-qq-effort'));
  const media = [...form.querySelectorAll('details')].at(-1);
  media.querySelector('summary').textContent = '配图、语音与联网搜索';
  const searchLabel = form.elements.namedItem('webSearch').closest('label');
  media.append(searchLabel, searchLabel.nextElementSibling);
  let state, directory = { contacts: [], errors: [] }, selected = '', filter = 'all', refreshTask, syncing = false, loginBusy = false, sendingManual = false;
  let listKey = '', historyKey = '', jobsKey = '', contextKey = '', qrRevision, modelKey = '';
  let historyMessages = [], historyStart = 0, historyEnd = 0, historyIdentity = '', historyPending, historyDirty = false;
  let pendingSelection;
  let replySaving = false, formSaving = false, formDirty = false, formRevision, snapshots = 0;
  let retiredServer;
  const tell = (message, error = false) => {
    const notice = q('#cw-qq-feedback');
    if (notice.textContent !== message || notice.dataset.error !== String(error)) {
      notice.textContent = message; notice.dataset.error = String(error);
      if (message) enterMotion(notice, 'notice');
    }
  };
  const guarded = fn => async (...args) => {
    try { await fn(...args); }
    catch (error) {
      if (error.status === 409) { await refresh(true); formRevision = state?.revision; }
      tell(error.message, true);
    }
  };
  const writeVersion = () => ({ account: state?.preferenceAccount, revision: state?.revision });
  const entries = () => {
    const all = new Map(directory.contacts.map(c => [c.id, c]));
    for (const b of state?.bindings || []) {
      const contact = all.get(b.id);
      const label = contact?.label.slice(0, 80) === b.label ? contact.label : b.label;
      all.set(b.id, { ...contact, ...b, label });
    }
    return [...all.values()].sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'));
  };
  const binding = () => state?.bindings.find(b => b.id === selected);
  const current = () => entries().find(c => c.id === selected);
  function close() { page.hidden = page.inert = true; document.body.classList.remove('cw-qq-open'); nav.setAttribute('aria-current', 'false'); }
  const nav = button('QQ', 'contact-round', () => {
    if (document.body.classList.contains('courtyard-focus')) document.querySelector('#cw-focus').click();
    closePanel(undefined, false); document.dispatchEvent(new CustomEvent('cw:panel-open', { detail: 'qq' }));
    document.body.classList.add('cw-qq-open'); page.hidden = page.inert = false; nav.setAttribute('aria-current', 'page');
    back.focus({ preventScroll: true });
    document.querySelector('#cw-main-stage').removeAttribute('inert'); void refresh();
  }, 'cw-nav-entry');
  nav.id = 'cw-qq-nav'; nav.setAttribute('aria-label', 'QQ'); nav.setAttribute('aria-controls', page.id);
  document.querySelector('.cw-nav-group[aria-label="工作区"]').append(nav);
  const actions = q('.cw-qq-header-actions'), account = q('#cw-qq-account');
  const { root: heading, back, actions: headingActions } = pageHeading({
    button, label: 'QQ 会话', close: () => document.querySelector('#cw-chat-home').click(),
  });
  headingActions.append(account, actions);
  q('.cw-qq-heading').replaceWith(heading);
  const globalToggle = q('#cw-qq-enabled');
  const replyStatus = {
    paused: '已暂停', offline: '已开启 · 等待 QQ 登录', worker: '已开启 · 等待聊天执行端',
    review: '已开启 · 队首待核对', ready: '已开启 · 正在接收',
  };
  function renderReplySwitch() {
    globalToggle.parentElement.setAttribute('aria-busy', String(replySaving));
    globalToggle.setAttribute('aria-disabled', String(replySaving));
    if (!replySaving) globalToggle.checked = Boolean(state?.enabled);
    const hasSession = state?.bindings.some(binding => binding.enabled);
    globalToggle.disabled = !state || !state.enabled && (!state.online || !hasSession);
    const text = replySaving ? '正在保存…' : state?.enabled && !hasSession ? '已开启 · 尚未启用会话'
      : !state?.enabled && state?.online && !hasSession ? '先保存并启用一个会话' : replyStatus[state?.replyStatus] || '正在读取设置…';
    setText('#cw-qq-reply-status', text);
  }
  globalToggle.addEventListener('change', guarded(async () => {
    if (replySaving) { globalToggle.checked = !globalToggle.checked; return; }
    const enabled = globalToggle.checked;
    replySaving = true; renderReplySwitch();
    try { await refreshPage(await api('/api/enabled', { ...writeVersion(), enabled })); }
    finally { replySaving = false; renderReplySwitch(); }
  }));
  const login = button('获取 / 刷新二维码', 'contact-round', guarded(() => connect('qr')), 'cw-primary');
  const restore = button('恢复上次登录', 'rotate', guarded(() => connect('restore')));
  q('.cw-qq-login-actions').append(login, restore);
  const connectionBox = document.createElement('div');
  connectionBox.id = 'cw-qq-napcat-box';
  connectionBox.className = 'cw-qq-napcat-box';
  connectionBox.hidden = true;
  q('.cw-qq-account-body > div').append(connectionBox);
  const quotaCard = mountAgyQuotaCard(q('.cw-qq-account-body > div'));
  const contextPresets = document.createElement('div');
  contextPresets.className = 'cw-qq-context-presets';
  for (const [val, label] of [[32, '32K 极省'], [64, '64K 群推荐'], [128, '128K 标准'], [256, '256K 长文']]) {
    contextPresets.append(button(label, '', () => {
      q('#cw-qq-context-limit').value = String(val);
      formDirty = true;
      tell(`已设为 ${val}K 压缩阈值，保存会话设置后生效。`);
    }, 'cw-qq-preset-chip'));
  }
  q('#cw-qq-context-limit').after(contextPresets);
  const sync = button('同步联系人', 'rotate', guarded(() => syncContacts(true)), 'cw-qq-sync');
  q('#cw-qq-directory-actions').append(sync);
  const settings = button('会话设置', 'sliders', () => toggleSettings(!page.classList.contains('cw-qq-settings-open')));
  settings.disabled = true; settings.setAttribute('aria-controls', 'cw-qq-settings'); settings.setAttribute('aria-expanded', 'false'); q('#cw-qq-chat-actions').append(settings);
  const manage = button('记忆与队列', 'clock-rotate-left', () => { q('.cw-qq-jobs').open = !q('.cw-qq-jobs').open; });
  manage.setAttribute('aria-expanded', 'false'); manage.setAttribute('aria-controls', 'cw-qq-message-manager');
  q('.cw-qq-jobs').id = 'cw-qq-message-manager'; q('#cw-qq-chat-actions').prepend(manage);
  q('.cw-qq-jobs > summary').hidden = true;
  const closeManager = button('收起记忆与队列', 'x', () => { q('.cw-qq-jobs').open = false; manage.focus(); });
  q('.cw-qq-jobs').prepend(closeManager);
  const memoryEditor = createMemoryEditor({ button, scope: () => selected && state?.account && binding() ? JSON.stringify(['qq', state.account, selected]) : '', sources: () => historyMessages.map((message, index) => ({ index: index + historyStart, text: message.text || (message.output || []).filter(x => x.type === 'text').map(x => x.text).join('\n') })).filter(m => m.text), locate: async (index, quote) => {
    while (index < historyStart && historyStart > 0) await loadHistory(true);
    const message = historyMessages[index - historyStart], text = message?.text || (message?.output || []).filter(x => x.type === 'text').map(x => x.text).join('\n');
    if (quote && !text.startsWith(quote)) throw Error('引用的原消息已变化。');
    const row = q('#cw-qq-history [data-message-index="' + index + '"]'); if (!row) throw Error('这条出处当前不可用。'); row.scrollIntoView({ block: 'center' });
  } });
  q('.cw-qq-jobs').append(memoryEditor.root);
  const presetControl = document.createElement('select'); presetControl.setAttribute('aria-label', '选择 QQ 会话预设');
  presetControl.append(new Option('选择会话预设', ''));
  const presetRow = document.createElement('div'); presetRow.className = 'cw-qq-preset';
  presetRow.append(presetControl, button('应用预设', 'sliders', guarded(async () => {
    const presets = (await api('/api/presets')).presets, preset = presets.find(p => p.id === presetControl.value);
    if (!preset) throw Error('请先选择预设。');
    if (binding() && binding().character !== preset.character) throw Error('已有会话的角色保持固定，请选择相同角色的预设。');
    updateModels(preset.source + '|' + preset.model, preset.effort); applyForm(preset);
    formDirty = true;
    tell('预设已填入。保存会话设置以应用。');
  })));
  q('#cw-qq-reply-note').after(presetRow);
  const voiceSpeed = document.createElement('label'); voiceSpeed.textContent = '语音速度';
  const speedInput = document.createElement('input'); speedInput.type = 'number'; speedInput.name = 'voiceSpeed'; speedInput.min = '.5'; speedInput.max = '2'; speedInput.step = '.1'; speedInput.value = '1'; voiceSpeed.append(speedInput);
  form.querySelector('select[name="voiceMode"]').after(voiceSpeed);
  const newMessages = button('有新消息 · 回到底部', 'arrow-down', () => { const area = q('#cw-qq-history'); area.scrollTop = area.scrollHeight; newMessages.hidden = true; });
  newMessages.hidden = true; newMessages.classList.add('cw-qq-new-messages'); q('#cw-qq-history').after(newMessages);
  const compact = button('压缩此会话', 'sliders', guarded(async () => {
    if (!binding()) return;
    await api('/api/compact', { id: selected }); await refresh(true);
    tell('压缩已排队。');
  }));
  q('#cw-qq-context-actions').append(compact);
  const selfTest = button('本机工具测试', 'settings', guarded(async () => {
    if (!binding()) throw Error('请先保存并选择一个会话。');
    selfTest.disabled = true;
    try { await api('/api/agent/test', { id: selected }); await refresh(true); tell('测试已排队。在「记忆与队列」查看结果。'); }
    finally { selfTest.disabled = false; }
  }));
  selfTest.title = '测试搜索、绘图和语音';
  q('.cw-qq-settings-footer').append(selfTest);
  q('#cw-qq-settings-close').append(button('收起会话设置', 'x', () => { toggleSettings(false); settings.focus({ preventScroll: true }); }, 'cw-inspector-close'));
  for (const [value, label] of [['all', '全部'], ['private', '好友'], ['group', '群聊']]) {
    const tab = button(label, '', () => { filter = value; renderList(); }, 'cw-qq-filter');
    tab.dataset.filter = value; q('.cw-qq-filters').append(tab);
  }
  q('#cw-qq-search').addEventListener('input', renderList);
  const narrow = window.matchMedia('(max-width: 900px)');
  function toggleSettings(open) {
    const changed = open !== page.classList.contains('cw-qq-settings-open');
    page.classList.toggle('cw-qq-settings-open', open);
    settings.setAttribute('aria-expanded', String(open));
    q('#cw-qq-settings').inert = !open;
    q('.cw-qq-conversation').inert = open && narrow.matches;
    if (changed && open && narrow.matches) q('#cw-qq-settings-close button').focus({ preventScroll: true });
  }
  narrow.addEventListener('change', () => toggleSettings(page.classList.contains('cw-qq-settings-open')));
  function readForm() {
    const values = Object.fromEntries([...form.elements].filter(f => f.name).map(f => [f.name, f.type === 'checkbox' ? f.checked : f.value]));
    values.label = values.label.replace(/\n/g, '');
    return values;
  }
  function applyForm(values) {
    for (const [key, value] of Object.entries(values)) {
      if (key === 'effort' || key === 'modelChoice') continue;
      const field = form.elements.namedItem(key); if (!field) continue;
      if (field.type === 'checkbox') field.checked = value; else field.value = value;
    }
  }
  let savedAgyId = '';
  function updateEfforts(preferred = q('#cw-qq-effort').value || 'auto') {
    let [source, model] = q('#cw-qq-model').value.split('|');
    if (source === 'inherit') { const saved = getContext().chatCompletionSettings; source = saved.chat_completion_source; model = saved[source === 'deepseek' ? 'deepseek_model' : 'custom_model']; }
    const legacy = savedAgyId && modelChoice('agy', savedAgyId) === 'agy|' + model;
    const agy = source === 'agy' ? agySelection(legacy ? savedAgyId : model, preferred) : null;
    quotaCard.setModel(agy?.modelId || '');
    const supported = source === 'deepseek' ? ['none', 'low', 'high', 'max'] : getEffortOptions(model_list.find(m => m.id === model));
    const values = agy?.levels || ['auto', ...supported];
    if (agy) preferred = agy.effort;
    if (!values.includes(preferred)) preferred = 'auto';
    q('#cw-qq-effort').replaceChildren(...values.map(v => new Option(EFFORT_LABELS[v] || v, v)));
    q('#cw-qq-effort').value = preferred;
    q('#cw-qq-effort').disabled = values.length === 1;
  }
  function updateModels(saved, preferred) {
    const source = document.querySelector('#cw-chat-model');
    const values = bindingModelGroups(source?.options || []);
    const signature = JSON.stringify([values, source?.value, model_list.map(m => [m.id, getEffortOptions(m)])]);
    if (saved) savedAgyId = saved.startsWith('agy|') ? saved.slice(4) : '';
    const raw = saved || q('#cw-qq-model').value || 'inherit';
    const choice = raw.startsWith('agy|') ? modelChoice('agy', raw.slice(4)) : raw;
    if (raw !== choice && (!preferred || preferred === 'auto')) preferred = agyEffort(raw.slice(4));
    if (signature !== modelKey || saved) {
      modelKey = signature; const control = q('#cw-qq-model'); control.replaceChildren(new Option('沿用酒馆启动时的连接', 'inherit'));
      appendBindingModels(control, values);
      if (![...control.options].some(o => o.value === choice)) control.add(new Option(choice.split('|').slice(1).join('|') || choice, choice));
      control.value = choice;
      updateEfforts(preferred);
    }
  }
  document.addEventListener('cw:models-loaded', () => { modelKey = ''; updateModels(); });
  q('#cw-qq-model').addEventListener('change', () => updateEfforts('auto'));
  function select(id) {
    if (selected) {
      if (formDirty) drafts.set(selected, { values: readForm(), revision: formRevision });
      manualDrafts.set(selected, q('#cw-qq-message').value);
    }
    q('.cw-qq-start')?.remove();
    selected = id; historyKey = ''; contextKey = ''; historyIdentity = ''; historyMessages = []; form.reset();
    q('#cw-qq-message').value = manualDrafts.get(id) || '';
    const entry = current(), saved = binding(); if (!entry) return;
    const draft = drafts.get(id);
    const values = draft?.values || saved || { label: entry.label.slice(0, 80) };
    formDirty = Boolean(draft); formRevision = draft?.revision ?? state.revision;
    updateModels(values.modelChoice || (saved?.source && saved.source !== 'inherit' ? `${saved.source}|${saved.model || getContext().chatCompletionSettings[saved.source === 'deepseek' ? 'deepseek_model' : 'custom_model']}` : 'inherit'), values.effort || 'auto');
    applyForm(values);
    q('#cw-qq-character').disabled = !!saved;
    setText('#cw-qq-character-note', saved ? '角色已绑定。' : '');
    updateSelection(); renderList(); toggleSettings(!saved); tell(''); void guarded(loadHistory)();
    void api('/api/presets').then(({ presets }) => { const previous = presetControl.value; presetControl.replaceChildren(new Option('选择会话预设', ''), ...presets.map(p => new Option(p.name, p.id))); presetControl.value = previous; }).catch(error => tell(error.message, true));
    if (q('.cw-qq-jobs').open) void guarded(loadContext)();
  }
  function refreshForm() {
    const saved = binding();
    if (!saved) return;
    const model = saved.model || getContext().chatCompletionSettings[saved.source === 'deepseek' ? 'deepseek_model' : 'custom_model'];
    updateModels(saved.source === 'inherit' ? 'inherit' : `${saved.source}|${model}`, saved.effort);
    applyForm(saved);
    q('#cw-qq-character').disabled = true;
    setText('#cw-qq-character-note', '角色已绑定。');
  }
  function updateSelection() {
    const entry = current(), saved = binding();
    settings.disabled = !entry;
    compact.disabled = !saved || !state?.account || !state?.workerReady;
    q('#cw-qq-save').disabled = formSaving || !state?.online;
    if (!entry) {
      setText('#cw-qq-chat-title', '选择一个会话');
      setText('#cw-qq-chat-subtitle', '');
      setText('#cw-qq-settings-target', '');
      q('#cw-qq-compose').hidden = true;
      return;
    }
    setText('#cw-qq-chat-title', entry.label);
    setText('#cw-qq-settings-target', `${entry.kind === 'group' ? '群聊' : '好友'} · ${entry.target}`);
    const role = state.characters.find(c => c.file === saved?.character)?.name;
    const status = saved?.needsConfirmation ? '旧设置待确认' : saved?.enabled ? replyStatus[state.replyStatus] : '会话已暂停';
    setText('#cw-qq-chat-subtitle', `${entry.kind === 'group' ? '群聊 · 仅被 @ 时回复' : '好友私聊'} · ${saved ? `${role || '已配置角色'} · ${status}` : '待配置角色与模型'}`);
    q('#cw-qq-compose').hidden = !saved;
    q('#cw-qq-compose button').disabled = sendingManual || !state.online;
    setText('#cw-qq-reply-note', saved?.needsConfirmation ? '请确认会话，重新勾选并保存。'
      : !state.online ? '连接 QQ 后可保存。' : state.enabled ? '' : '开启总开关后生效。');
  }
  function renderStart(visibleCount, total) {
    const area = q('#cw-qq-history');
    if (selected) return;
    const [key, title, label, icon, next] = !state?.online
      ? ['login', '连接 QQ 后读取好友和群聊', '账号与连接', 'plug', () => {
          account.open = true;
          account.querySelector('summary').focus({ preventScroll: true });
        }]
      : visibleCount
        ? ['choose', '选择好友或群聊，查看消息和会话设置', '选择会话', 'contact-round', () => q('.cw-qq-session')?.focus()]
        : total
          ? ['clear', '没有符合筛选条件的会话', '清除筛选', 'rotate', () => {
              q('#cw-qq-search').value = ''; filter = 'all'; renderList(); q('#cw-qq-search').focus();
            }]
          : syncing
            ? ['pending', '正在同步好友和群聊…']
            : ['sync', '还没有同步到联系人', '同步联系人', 'rotate', () => sync.click()];
    if (area.firstElementChild?.dataset.start === key) return;
    const box = document.createElement('div'), heading = document.createElement('strong');
    box.className = 'cw-qq-start';
    box.dataset.start = key;
    heading.textContent = title;
    box.append(heading);
    if (next) box.append(button(label, icon, event => { event.stopPropagation(); next(); }, 'cw-primary'));
    area.replaceChildren(box);
  }
  function renderList() {
    const search = q('#cw-qq-search').value.trim().toLocaleLowerCase();
    const signature = JSON.stringify([directory.account, directory.updated, state?.bindings, filter, search, selected, syncing, state?.online]);
    if (signature === listKey) return;
    listKey = signature;
    const all = entries(), visible = all.filter(e => (filter === 'all' || filter === e.kind) && `${e.label} ${e.target}`.toLocaleLowerCase().includes(search));
    renderStart(visible.length, all.length);
    for (const tab of q('.cw-qq-filters').querySelectorAll('button')) tab.setAttribute('aria-pressed', String(tab.dataset.filter === filter));
    const list = q('#cw-qq-list'), savedById = new Map((state?.bindings || []).map(b => [b.id, b]));
    list.toggleAttribute('data-long', visible.length >= 200);
    syncRows(list, visible.map(entry => ({ ...entry, saved: savedById.get(entry.id) })), entry => entry.id, initial => {
      const item = button(initial.label, initial.kind === 'group' ? 'contact-round' : 'user-round', () => select(initial.id), 'cw-qq-session');
      const text = item.querySelector('span'), name = document.createElement('span'), note = document.createElement('small');
      name.className = 'cw-qq-session-name';
      text.replaceChildren(name, note);
      return { element: item, update(entry) {
        const saved = entry.saved;
        const statusText = saved ? (saved.needsConfirmation ? '待确认' : saved.enabled ? '已启用' : '已暂停') : '待配置';
        const statusState = saved ? (saved.needsConfirmation ? 'pending' : saved.enabled ? 'active' : 'paused') : 'unconfigured';
        const label = `${entry.kind === 'group' ? '群聊' : '好友'} · ${statusText}`;
        const current = String(selected === entry.id), title = `${entry.label} · ${entry.target}`;
        if (item.getAttribute('aria-current') !== current) item.setAttribute('aria-current', current);
        if (item.title !== title) item.title = title;
        if (name.textContent !== entry.label) name.textContent = entry.label;
        if (note.textContent !== label) note.textContent = label;
        if (note.dataset.state !== statusState) note.dataset.state = statusState;
      } };
    });
    if (!visible.length) { const p = document.createElement('p'); p.className = 'cw-qq-empty'; p.textContent = syncing ? '正在读取好友和群聊…' : search ? '没有匹配的联系人。' : state?.online ? '暂时没有此类会话。可同步联系人重试。' : '尚未连接 QQ。'; list.append(p); }
    if (!syncing && !q('#cw-qq-directory-note').textContent.trim() && all.length) {
      const fCount = all.filter(c => c.kind === 'private').length;
      const gCount = all.filter(c => c.kind === 'group').length;
      q('#cw-qq-directory-note').textContent = `已保存会话：好友 ${fCount} · 群聊 ${gCount}${state?.online ? '' : '（待连接）'}`;
    }
  }
  async function syncContacts(force = false) {
    if (syncing || !state?.online) return; syncing = true; sync.disabled = true;
    q('#cw-qq-directory-note').textContent = '正在同步好友和群聊…'; renderList();
    try {
      const result = await api(`/api/contacts${force ? '?refresh=1' : ''}`);
      if (result.account !== state.account) return;
      directory = result; renderList();
      const allEntries = entries();
      const friendCount = allEntries.filter(c => c.kind === 'private').length;
      const groupCount = allEntries.filter(c => c.kind === 'group').length;
      const pendingCount = (state?.bindings || []).filter(b => b.needsConfirmation).length;
      q('#cw-qq-directory-note').textContent = `好友 ${friendCount} · 群聊 ${groupCount}${pendingCount ? `（含待确认 ${pendingCount}）` : ''}`;
      if (result.errors.length) tell(result.errors.join('；'), true);
      else if (force) tell('好友和群聊已同步。');
    } catch (error) { q('#cw-qq-directory-note').textContent = '同步失败，可重新同步。'; tell(error.message, true); }
    finally { syncing = false; sync.disabled = !state?.online; renderList(); }
  }
  async function loadHistory(older = false) {
    if (historyPending) { if (older === true) { await historyPending; return loadHistory(true); } historyDirty = true; return historyPending; }
    historyPending = updateHistory(older === true).finally(() => { historyPending = null; if (historyDirty) { historyDirty = false; void guarded(() => loadHistory())(); } });
    return historyPending;
  }
  function renderInputImages(row, message, id) {
    if (!message.imageCount) return;
    const box = row.querySelector('.cw-qq-input-images') || document.createElement('div');
    box.className = 'cw-qq-input-images';
    box.replaceChildren();
    for (const item of message.inputMedia || []) {
      const params = new URLSearchParams({ id, file: item.url.split('/').at(-1) });
      const link = document.createElement('a'), image = document.createElement('img');
      link.href = image.src = API + '/api/history/image?' + params;
      link.target = '_blank'; link.rel = 'noopener'; link.referrerPolicy = 'origin';
      image.crossOrigin = 'anonymous'; image.loading = 'lazy'; image.alt = '收到的 QQ 图片';
      link.append(image); box.append(link);
    }
    const missing = message.imageCount - (message.inputMedia?.length || 0);
    if (missing) {
      const note = document.createElement('small');
      note.textContent = message.inputMedia ? `${missing} 张图片未能读取` : `收到 ${missing} 张图片，等待读取`;
      box.append(note);
    }
    if (!box.isConnected) row.append(box);
  }
  async function updateHistory(older) {
    const id = selected, area = q('#cw-qq-history');
    if (!id) return;
    if (!binding()) { if (historyKey === `new:${id}`) return; historyKey = `new:${id}`; area.replaceChildren(); const p = document.createElement('p'); p.className = 'cw-qq-empty'; p.textContent = '在「会话设置」选择角色和模型。'; area.append(p); return; }
    const identity = state.preferenceAccount + ':' + id, fresh = historyIdentity !== identity;
    const params = new URLSearchParams({ id });
    if (!fresh) params.set(older ? 'before' : 'after', older ? historyStart : historyEnd);
    const result = await api('/api/history?' + params), { messages } = result;
    if (id !== selected || identity !== state.preferenceAccount + ':' + selected) return;
    const atBottom = area.scrollHeight - area.scrollTop - area.clientHeight < 72, oldHeight = area.scrollHeight, oldScroll = area.scrollTop;
    if (fresh) { area.replaceChildren(); historyIdentity = identity; historyMessages = messages; historyStart = result.start; }
    else if (!messages.length) return;
    else if (older) { historyMessages.unshift(...messages); historyStart = result.start; }
    else historyMessages.push(...messages);
    historyEnd = older ? historyEnd : result.end;
    area.querySelector('.cw-qq-empty')?.remove();
    if (!messages.length) { const p = document.createElement('p'); p.className = 'cw-qq-empty'; p.textContent = '还没有对话记录。启用后，收到的消息和角色回复会保存在这里。'; area.append(p); }
    const fragment = document.createDocumentFragment();
    for (const [offset, message] of messages.entries()) {
      const row = document.createElement('article'); row.className = 'cw-qq-message';
      row.dataset.messageIndex = result.start + offset;
      const title = document.createElement('small'); title.textContent = `${message.role === 'user' ? '收到' : message.role === 'manual' ? '人工发送' : '角色回复'} · ${new Date(message.time).toLocaleTimeString()}`; row.append(title);
      if (message.text) { const p = document.createElement('p'); p.textContent = message.text; row.append(p); }
      renderInputImages(row, message, id);
      for (const item of message.output || []) {
        if (item.type === 'text') { const p = document.createElement('p'); p.textContent = item.text; row.append(p); }
        else {
          if (!['image', 'audio'].includes(item.type) || !/^\/user\/(images|files)\//.test(item.url) || isMediaRemoved('qq', item.url)) continue;
          const id = 'qq:' + item.url, src = API + '/api/library/file?id=' + encodeURIComponent(id);
          const attachment = document.createElement('div'); attachment.className = 'cw-qq-attachment'; attachment.dataset.mediaKey = mediaKey('qq', item.url);
          if (item.type === 'image') { const a = document.createElement('a'), img = document.createElement('img'); a.href = src; a.target = '_blank'; a.rel = 'noopener'; a.referrerPolicy = 'origin'; img.crossOrigin = 'anonymous'; img.src = src; img.loading = 'lazy'; img.alt = '角色生成的配图'; a.append(img); attachment.append(a); }
          else { const audio = document.createElement('audio'); audio.crossOrigin = 'anonymous'; audio.controls = true; audio.preload = 'metadata'; audio.src = src; audio.setAttribute('aria-label', '角色生成的语音'); attachment.append(audio); }
          attachment.append(mediaDeleteButton(button, { id, type: item.type, channel: 'qq' }, {
            onDeleted() { area.focus({ preventScroll: true }); tell('已删除本机素材。'); },
            onError: error => tell(error, true),
          }));
          row.append(attachment);
        }
      }
      fragment.append(row);
    }
    const arrivals = !fresh && !older && !page.hidden && atBottom ? [...fragment.children].slice(-3) : [];
    if (older && !fresh) area.prepend(fragment); else area.append(fragment);
    for (const arrival of arrivals) enterMotion(arrival, 'message');
    area.querySelector('.cw-qq-older')?.remove();
    if (historyStart > 0) { const previous = button('加载更早消息', 'arrow-up', guarded(() => loadHistory(true))); previous.className += ' cw-qq-older'; area.prepend(previous); }
    if (older && !fresh) area.scrollTop = oldScroll + area.scrollHeight - oldHeight;
    else if (fresh || atBottom) { area.scrollTop = area.scrollHeight; newMessages.hidden = true; }
    else newMessages.hidden = false;
    if (q('.cw-qq-jobs').open) await memoryEditor.load();
    if (!older && result.end < result.total) await updateHistory(false);
  }
  async function loadContext() {
    const id = selected, saved = binding();
    if (!saved || !state.account) { q('#cw-qq-context-status').textContent = '请先保存会话设置。'; q('#cw-qq-context-summary').value = ''; return; }
    const key = JSON.stringify([id, state.account, saved.contextK, state.jobs.map(j => [j.id, j.status])]);
    if (key === contextKey) return;
    const info = await api(`/api/context?id=${encodeURIComponent(id)}`);
    if (id !== selected) return; contextKey = key;
    q('#cw-qq-context-status').textContent = `阈值 ${info.thresholdK}K · ${info.through ? `已压缩前 ${info.through} 条 · 约 ${info.before} → ${info.after} token` : '尚无历史摘要'}`;
    q('#cw-qq-context-summary').value = info.summary || '还没有生成摘要。';
  }
  q('.cw-qq-jobs').addEventListener('toggle', () => {
    const open = q('.cw-qq-jobs').open; manage.setAttribute('aria-expanded', String(open));
    if (open && state) { renderJobs(); void guarded(loadContext)(); void guarded(() => memoryEditor.load())(); }
  });
  async function loadConnection() {
    const connection = await api('/api/connection');
    setText('#cw-qq-login-status', connection.failure || '');
    if (!state?.online && connection.loginPending) setText('#cw-qq-status', connection.qrcodeAvailable ? '用手机 QQ 扫码并确认。' : '正在连接 QQ 账号…');
    if (!state?.online && connection.connected) q('#cw-qq-status').textContent = 'QQ 已登录 · 正在连接酒馆';
    const external = connection.managedLogin === false;
    if (external) q('#cw-qq-login-status').textContent = connection.message;
    const showConnection = external && Boolean(connection.onebotUrl || connection.webuiUrl);
    connectionBox.hidden = !showConnection;
    const extKey = showConnection ? JSON.stringify([connection.transport, connection.provider, connection.onebotUrl, connection.tokenConfigured, connection.webuiUrl]) : '';
    if (showConnection && connectionBox.dataset.key !== extKey) {
      connectionBox.dataset.key = extKey;
      connectionBox.replaceChildren();
      const info = document.createElement('p');
      info.className = 'cw-qq-note';
      info.textContent = [connection.transport === 'reverse' ? '反向 WS' : '正向 WS', connection.onebotUrl, connection.tokenConfigured && '已配置令牌'].filter(Boolean).join(' · ');
      const row = document.createElement('div');
      row.className = 'cw-inline-actions';
      if (connection.onebotUrl) row.append(button('复制 WS 地址', 'copy', async () => {
        await navigator.clipboard.writeText(connection.onebotUrl);
        tell('已复制 OneBot WS 地址。');
      }));
      if (/^https?:\/\//i.test(connection.webuiUrl)) {
        const link = document.createElement('a');
        link.className = 'cw-button';
        link.href = connection.webuiUrl;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = '打开 ' + onebotName(connection) + ' WebUI';
        row.append(link);
      }
      connectionBox.append(info, row);
    }
    login.hidden = external || connection.connected && state?.workerReady;
    restore.hidden = external || connection.connected;
    q('.cw-qq-login-actions').hidden = login.hidden && restore.hidden;
    login.querySelector('span').textContent = connection.connected ? '准备聊天服务' : '获取 / 刷新二维码';
    login.disabled = restore.disabled = loginBusy || connection.preparing;
    const qr = q('#cw-qq-qr');
    if (connection.qrcodeAvailable && !connection.connected) {
      if (qrRevision !== connection.qrcodeRevision || !qr.firstChild) {
        const result = await api('/api/qrcode'); const image = new Image(); image.alt = '使用手机 QQ 扫描的登录二维码'; image.src = `data:image/png;base64,${result.pngBase64}`;
        qr.replaceChildren(image); qrRevision = connection.qrcodeRevision;
      }
      qr.hidden = false;
    } else { qr.hidden = true; qr.replaceChildren(); qrRevision = undefined; }
    return connection;
  }
  async function connect(method) {
    if (loginBusy) return; loginBusy = true; login.disabled = restore.disabled = true;
    try {
      await api('/api/prepare', {});
      for (let i = 0; i < 60; i++) {
        let connection;
        try { connection = await loadConnection(); } catch { /* The local gateway is still starting. */ }
        if (connection && !connection.preparing) {
          if (!connection.connected) await api('/api/login', { method });
          tell(connection.connected ? 'QQ 已连接。' : method === 'restore' ? '恢复登录中…' : '请用手机 QQ 扫码确认。');
          await refresh(true); return;
        }
        await new Promise(resolve => setTimeout(resolve, 500));
      }
      throw Error('QQ 组件启动超时，请稍后再试。');
    } finally { loginBusy = false; await guarded(loadConnection)(); }
  }
  q('#cw-qq-account').addEventListener('toggle', () => { if (q('#cw-qq-account').open) void guarded(loadConnection)(); });
  const localOperations = new Set(['compact', 'regenerate', 'agent-test']);
  const pendingJobs = new Set(['queued', 'working', 'sending', 'held', 'review']);
  const jobLabels = { compact: '上下文压缩', regenerate: '本机重新生成', 'agent-test': '本机工具测试' };
  const toolLabels = { tavern_search: '联网搜索', tavern_image: '本机绘图', tavern_speech: '本机语音' };
  const toolStates = { running: '执行中', done: '已完成', failed: '失败', cancelled: '已取消' };
  function mountJobRow({ id }) {
    const row = document.createElement('div'); row.className = 'cw-qq-job';
    const heading = document.createElement('p'), report = document.createElement('p'), warning = document.createElement('p');
    warning.setAttribute('role', 'status');
    const detail = document.createElement('details'), title = document.createElement('summary'), trace = document.createElement('ol');
    detail.dataset.job = id; detail.append(title, trace);
    const preview = document.createElement('div'); preview.className = 'cw-qq-diagnostic-media';
    const clear = button('清理自检结果', 'trash', guarded(async () => { await api('/api/agent/test/clear', { id }); await refresh(true); }));
    const resume = button('继续处理', 'arrow-right', guarded(async () => {
      await api('/api/resume', { id }); await refresh(true);
    }));
    const confirmDelivery = button('已核实送达', 'check', guarded(async () => {
      if (!window.confirm('已在 QQ 里看到这段消息？确认后将标记为已送达。')) return;
      await api('/api/confirm-delivery', { id, confirmed: true }); await refresh(true);
    }));
    const resend = button('核对后重发', 'arrow-right', guarded(async () => {
      if (!window.confirm('请先在 QQ 核对送达状态。确认后重发尚未确认的消息。')) return;
      await api('/api/resend', { id, confirmed: true }); await refresh(true);
    }));
    const skip = button('跳过并保留记录', 'x', guarded(async () => { await api('/api/skip', { id }); await refresh(true); }));
    row.append(heading, report, warning, detail, preview, clear, resume, confirmDelivery, resend, skip);
    let signature, traceKey;
    return { element: row, update(job) {
      const next = JSON.stringify(job);
      if (next === signature) return;
      signature = next;
      const local = localOperations.has(job.operation);
      const status = local && job.status === 'done' ? '已完成' : statusNames[job.status] || job.status;
      heading.textContent = [job.label, jobLabels[job.operation], status].filter(Boolean).join(' · ') + (job.error ? `：${job.error}` : '');
      report.hidden = !job.compaction?.message; report.textContent = job.compaction?.message || '';
      warning.hidden = !job.toolWarning; warning.textContent = job.toolWarning || '';
      const tools = (job.toolRuns || []).filter(item => Object.hasOwn(toolLabels, item.tool));
      detail.hidden = !tools.length;
      const runs = JSON.stringify(tools);
      if (runs !== traceKey) {
        traceKey = runs; title.textContent = `工具结果 · ${tools.length} 项`;
        trace.replaceChildren(...tools.map(item => {
          const entry = document.createElement('li');
          const elapsed = item.finished ? ` · ${((item.finished - item.started) / 1000).toFixed(1)} 秒` : '';
          entry.textContent = `${toolLabels[item.tool]} · ${toolStates[item.status] || item.status}${elapsed}${item.error ? ` · ${item.error}` : ''}`;
          if (item.sources?.length) {
            const sources = document.createElement('ul'); sources.className = 'cw-qq-tool-sources';
            for (const source of item.sources) {
              const url = URL.parse(source.url);
              if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) continue;
              const line = document.createElement('li'), link = document.createElement('a');
              link.href = url.href; link.textContent = source.title || url.hostname;
              link.target = '_blank'; link.rel = 'noopener noreferrer';
              line.append(link); sources.append(line);
            }
            if (sources.childElementCount) entry.append(sources);
          }
          return entry;
        }));
      }
      const media = job.diagnosticMedia || [];
      preview.hidden = !media.length;
      syncRows(preview, media, item => item.url, item => {
        const element = document.createElement(item.type === 'image' ? 'img' : 'audio');
        element.crossOrigin = 'anonymous';
        element.src = API + '/api/library/file?id=' + encodeURIComponent('qq:' + item.url);
        if (item.type === 'audio') { element.controls = true; element.preload = 'metadata'; element.setAttribute('aria-label', '本机自检语音'); }
        else element.alt = '本机自检生成图片';
        return { element, update() {} };
      });
      clear.hidden = job.operation !== 'agent-test' || ['queued', 'working', 'sending'].includes(job.status);
      resume.hidden = !job.canResume;
      confirmDelivery.hidden = !job.uncertain;
      resend.hidden = local || !['held', 'review'].includes(job.status) || !job.total || job.sent >= job.total;
      skip.hidden = !['queued', 'held', 'review', 'failed'].includes(job.status);
    } };
  }
  function renderJobs() {
    const signature = JSON.stringify([state.jobs, state.queue]);
    if (signature === jobsKey) return;
    jobsKey = signature;
    const list = q('#cw-qq-jobs');
    const ordered = [...state.jobs].sort((a, b) => {
      const ap = pendingJobs.has(a.status), bp = pendingJobs.has(b.status);
      return Number(bp) - Number(ap) || (ap ? a.created - b.created : b.created - a.created);
    });
    setText('#cw-qq-jobs-label', `记忆与队列${state.queue?.waiting ? ` · 等待 ${state.queue.waiting}` : ''}`);
    syncRows(list, ordered, job => job.id, mountJobRow);
    if (!ordered.length) list.textContent = '暂无任务。';
  }
  function refresh(force = false) {
    if (page.hidden && !force) return Promise.resolve();
    if (refreshTask) return force ? refreshTask.then(() => refresh(true)) : refreshTask;
    return refreshTask = refreshPage().finally(() => { refreshTask = undefined; });
  }
  async function refreshPage(incoming) {
    try {
      const count = snapshots;
      const next = incoming || await api('/api/state');
      const previous = state;
      if (next.serverId === retiredServer && retiredServer) return;
      if (previous && (previous.serverId === next.serverId ? previous.sequence >= next.sequence : !incoming && count !== snapshots)) return;
      if (previous && previous.serverId !== next.serverId) retiredServer = previous.serverId;
      state = next; snapshots++;
      if (previous?.preferenceAccount && previous.preferenceAccount !== state.preferenceAccount) {
        directory = { contacts: [], errors: [] }; selected = ''; listKey = ''; drafts.clear(); manualDrafts.clear();
        form.reset(); formDirty = false; historyIdentity = ''; historyMessages = []; q('#cw-qq-history').replaceChildren();
        toggleSettings(false);
      }
      setText('#cw-qq-status', qqStatus(state));
      q('#cw-qq-account').dataset.online = String(state.online);
      renderReplySwitch();
      sync.disabled = syncing || !state.online;
      const choices = q('#cw-qq-character'), existing = choices.value, signature = JSON.stringify(state.characters);
      if (signature !== choices.dataset.signature) { choices.dataset.signature = signature; choices.replaceChildren(new Option('选择酒馆角色', '')); for (const c of state.characters) choices.add(new Option(c.name, c.file)); choices.value = existing; }
      if (!formDirty && !formSaving && formRevision !== state.revision) { refreshForm(); formRevision = state.revision; }
      updateModels(); renderList(); updateSelection();
      if (pendingSelection && state.account === pendingSelection.account && entries().some(e => e.id === pendingSelection.id)) { const target = pendingSelection.id; pendingSelection = null; select(target); }
      if (state.online && (directory.account !== state.account || Date.now() - directory.updated >= 120000)) void syncContacts();
      setText('#cw-qq-queue-status', `${state.queue?.blocked ? '待核对' : state.queue?.active ? '处理中' : '空闲'} · 等待 ${state.queue?.waiting || 0} 条`);
      if (q('.cw-qq-jobs').open) renderJobs();
      if (q('#cw-qq-account').open && (!previous || previous.online !== state.online || previous.workerReady !== state.workerReady)) await guarded(loadConnection)();
      if (q('.cw-qq-jobs').open) await guarded(loadContext)();
      if (!incoming) await loadHistory();
    } catch (error) { tell(error.message, true); q('#cw-qq-status').textContent = 'QQ 服务暂不可用，请重新运行酒馆启动程序。'; globalToggle.disabled = true; }
  }
  form.addEventListener('input', () => { formDirty = true; });
  form.addEventListener('submit', guarded(async event => {
    event.preventDefault(); const entry = current(); if (!entry) return;
    const value = readForm(), [source, id = ''] = value.modelChoice.split('|');
    const selectedId = savedAgyId && modelChoice('agy', savedAgyId) === value.modelChoice ? savedAgyId : id;
    const model = source === 'agy' ? agySelection(selectedId, value.effort).modelId : id;
    if (formSaving || !state.online) return;
    const submit = q('#cw-qq-save'), label = submit.textContent;
    formSaving = true; submit.disabled = true; submit.textContent = '正在保存…'; submit.setAttribute('aria-busy', 'true');
    try {
      const previous = state.bindings.find(item => item.id === entry.id);
      if (source === 'agy' && value.enabled && (previous?.source !== source || previous.model !== model || previous.effort !== value.effort)) {
        submit.textContent = '正在确认 AGY 模型…';
        await api('/api/agy/select', { modelId: model, effort: value.effort });
        if (selected !== entry.id) return;
      }
      const { state: saved } = await api('/api/binding', { ...value, ...writeVersion(), revision: formRevision, kind: entry.kind, target: entry.target, source, model });
      drafts.delete(entry.id);
      await refreshPage(saved);
      if (selected === entry.id) {
        formDirty = false; formRevision = state.revision;
        refreshForm();
        toggleSettings(false); settings.focus({ preventScroll: true });
        await loadHistory();
      }
      tell('会话已保存。');
    } finally {
      formSaving = false; submit.disabled = !state?.online;
      submit.textContent = label; submit.removeAttribute('aria-busy');
    }
  }));
  q('#cw-qq-compose').addEventListener('submit', guarded(async event => {
    event.preventDefault(); const id = selected, field = q('#cw-qq-message');
    const submit = q('#cw-qq-compose button'); if (sendingManual || submit.disabled) return; sendingManual = true; submit.disabled = true;
    try {
      await refreshPage(await api('/api/manual', { id, text: field.value, ...writeVersion() })); manualDrafts.delete(id); if (selected === id) field.value = '';
      await refresh(true); tell('已发送，此会话的自动回复已暂停。');
    } finally { sendingManual = false; submit.disabled = !state?.online; }
  }));
  document.addEventListener('cw:panel-open', event => { if (event.detail !== 'qq') close(); });
  document.addEventListener('click', event => { if (account.open && !account.contains(event.target)) account.open = false; });
  onLayerEscape(60, () => {
    if (page.hidden) return false;
    if (account.open) { account.open = false; account.querySelector('summary').focus({ preventScroll: true }); }
    else if (page.classList.contains('cw-qq-settings-open')) { toggleSettings(false); settings.focus({ preventScroll: true }); }
    else if (q('.cw-qq-jobs').open) { q('.cw-qq-jobs').open = false; manage.focus({ preventScroll: true }); }
    else {
      close(); document.dispatchEvent(new CustomEvent('cw:panel-open', { detail: 'chat' }));
      nav.focus({ preventScroll: true });
    }
    return true;
  });
  subscribe('qq', incoming => { if (!page.hidden) void refreshPage(incoming); });
  subscribe('history', event => {
    if (page.hidden || event.id !== selected || event.account !== state?.preferenceAccount) return;
    if (event.message) {
      const refreshImages = () => {
        if (historyIdentity !== event.account + ':' + event.id) return;
        const row = q(`#cw-qq-history [data-message-index="${event.index}"]`);
        if (row) renderInputImages(row, event.message, event.id);
      };
      if (historyPending) void historyPending.then(refreshImages, () => {});
      else refreshImages();
    } else void guarded(() => loadHistory())();
  });
  q('#cw-qq-history').tabIndex = -1;
  document.addEventListener('cw:media-removed', ({ detail }) => {
    for (const attachment of page.querySelectorAll('.cw-qq-attachment')) if (detail.includes(attachment.dataset.mediaKey)) attachment.remove();
  });
  document.addEventListener('cw:bridge-connected', () => { if (!page.hidden) void refresh(); });
  document.addEventListener('cw:bridge-offline', () => { if (!page.hidden) tell('实时连接已断开，正在重连。', true); });
  document.addEventListener('cw:qq-select', event => { pendingSelection = event.detail; void refresh(true); });
  const timer = setInterval(() => { if (!page.hidden && !document.hidden && q('#cw-qq-account').open && !state?.online) void guarded(loadConnection)(); }, 2500);
  window.addEventListener('pagehide', () => clearInterval(timer), { once: true });
}
