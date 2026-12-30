import { showProvider } from './provider-theme.js';
import { bridge, isBridgeConnected } from './bridge-client.js';
import { getContext } from '/scripts/extensions.js';
import { createIcon } from './icons.js';
import { cancelStatusCheck, isGenerating } from '/script.js';
import { getChatCompletionModel, model_list } from '/scripts/openai.js';
import { connectionState, isPlanBridge } from './connection-state.js';
import { fetchAgyModels, isAgyGenerating, mountAgyQuotaCard } from './agy-chat.js';
import { mountCodexCard, mountDeepSeekCard } from './codex-panel.js';

import { agyEffort, agyGroups, agySelection, modelChoice, portraitProvider, setAgyModels } from './model-catalog.js';
import { currentChatSessionKey } from './character-config.js';

const KEY = 'courtyardWorkspace';
export let selectConnection;
export let isConnectionSwitching = () => false;
export let waitForPendingConnection = () => Promise.resolve();

// Shortcuts use the native provider controls, secret store and reconnect path.
export function setupConnections(renderReasoning) {
    const q = selector => document.querySelector(selector);
    const ctx = getContext();
    const models = {
        agy: [
            { id: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
            { id: 'gemini-4-carbon-high', name: 'Gemini 4 Carbon (High)' },
            { id: 'gemini-4-hydrogen-high', name: 'Gemini 4 Hydrogen (High)' },
            { id: 'claude-opus-5-5-medium', name: 'Claude Opus 5.5 (Medium)' },
            { id: 'claude-sonnet-5-5-medium', name: 'Claude Sonnet 5.5 (Medium)' },
        ],
        custom: [],
        deepseek: ['deepseek-flash', 'deepseek-v4-pro'],
    };
    const saved = ctx.extensionSettings[KEY]?.agyModel;
    if (saved && !models.agy.some(item => item.id === saved)) models.agy.push({ id: saved });
    setAgyModels(models.agy);
    const select = document.createElement('select');
    select.id = 'cw-chat-model';
    select.setAttribute('aria-label', '切换聊天模型与连接');
    select.title = '切换聊天模型';
    q('#cw-active-model').hidden = true;
    q('#cw-model-select-row').append(select);
    const section = document.createElement('section');
    section.className = 'cw-connection-shortcuts';
    section.innerHTML = '<h3>聊天模型</h3><div class="cw-connection-fields"><label>连接与模型</label><label>思考强度<select id="cw-connection-effort"></select></label></div>';
    const connectionSelect = select.cloneNode();
    connectionSelect.id = 'cw-connection-model';
    section.querySelector('label').append(connectionSelect);
    const connectionEffort = section.querySelector('#cw-connection-effort');
    const effort = q('#cw-reasoning');
    const composer = q('#send_textarea');
    const offline = composer.getAttribute('no_connection_text');
    const online = composer.getAttribute('connected_text');
    const hint = document.createElement('p');
    hint.className = 'cw-connection-state';
    hint.setAttribute('role', 'status');
    const controls = [section, q('#cw-model-menu')].map((parent, i) => {
        const row = document.createElement('div');
        row.className = 'cw-check-row';
        const label = i ? hint.cloneNode() : hint;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'cw-button cw-check-model';
        const caption = document.createElement('span');
        caption.textContent = '检查连接';
        button.append(caption, createIcon('rotate'));
        button.addEventListener('click', () => void checkConnection());
        row.append(label, button);
        parent.append(row);
        return { label, button };
    });
    let checking = false, checkGeneration = 0, result = '', failed = false;
    const providerHub = document.createElement('div');
    providerHub.className = 'cw-provider-hub';
    section.append(providerHub);
    const quota = mountAgyQuotaCard(providerHub);
    mountCodexCard(providerHub, {
        onSyncModels(list) {
            if (Array.isArray(list) && list.length) {
                models.custom = [...new Set([...list, ...models.custom])];
                signature = '';
                update();
            }
        },
    });
    mountDeepSeekCard(providerHub, {
        onSelectModel: (src, id) => selectConnection(src, id, undefined, { origin: 'user', scopeKey: currentChatSessionKey(getContext()) }),
    });
    const native = document.createElement('details');
    native.className = 'cw-native-connection';
    native.innerHTML = '<summary>高级连接设置与密钥管理</summary>';
    const panel = q('#rm_api_block');
    native.append(...[...panel.children].filter(el => !el.classList.contains('cw-panel-toolbar')));
    panel.append(section, native);
    let signature = '';
    let switchIntentSeq = 0;
    let activeSwitchAbort = null;
    let pendingSwitchCount = 0;
    let switchChain = Promise.resolve();
    let lastCommittedOrigin = 'system';
    let lastCommittedScopeKey = null;
    let lastDispatchedAgyModel = null;

    isConnectionSwitching = () => pendingSwitchCount > 0 || Boolean(select.dataset.switching);
    waitForPendingConnection = () => switchChain;

    function update() {
        const ctx = getContext();
        const settings = ctx.chatCompletionSettings;
        const cwSettings = (ctx.extensionSettings[KEY] ??= {});
        const agyModel = cwSettings.agyModel || '';
        const source = settings.chat_completion_source;
        // Native status tracks the OpenAI-compatible source even during ACP chats.
        const hasAgy = Boolean(agyModel);
        if (document.body.classList.contains('cw-agy-active') !== hasAgy) document.body.classList.toggle('cw-agy-active', hasAgy);
        if (offline && online) {
            composer.setAttribute('no_connection_text', agyModel ? online : offline);
            if (agyModel && composer.placeholder === offline) composer.placeholder = online;
            if (!agyModel && ctx.onlineStatus === 'no_connection' && composer.placeholder === online) composer.placeholder = offline;
        }
        if (models[source] && model_list.length) models[source] = model_list.map(model => model.id);
        if (!models.custom.includes(settings.custom_model) && settings.custom_model) models.custom.unshift(settings.custom_model);
        const nativeValue = modelChoice(source, getChatCompletionModel());
        const activeValue = agyModel ? modelChoice('agy', agyModel) : nativeValue;
        const provider = portraitProvider(agyModel ? 'agy' : source, agyModel || getChatCompletionModel());
        showProvider(provider);
        const key = JSON.stringify([models, activeValue, nativeValue]);
        if (key !== signature) {
            signature = key;
            for (const control of [select, connectionSelect]) {
                control.replaceChildren();
                const sections = new Map();
                const add = (label, title, value) => {
                    if (!sections.has(label)) {
                        const group = document.createElement('optgroup');
                        group.label = label;
                        sections.set(label, group);
                        control.append(group);
                    }
                    sections.get(label).append(new Option(title, value));
                };
                const vendors = { gemini: 'Gemini', claude: 'Claude', deepseek: 'DeepSeek', openai: 'OpenAI' };
                for (const item of agyGroups.values()) {
                    const label = vendors[portraitProvider('agy', item.id)];
                    add(label + ' · Antigravity', item.name || item.id, 'agy|' + item.id);
                }
                for (const [provider, name] of [['custom', 'ChatGPT Work'], ['deepseek', 'DeepSeek API']]) {
                    for (const id of models[provider]) add(name, id, provider + '|' + id);
                }
                for (const value of new Set([nativeValue, activeValue])) {
                    if (![...control.options].some(o => o.value === value)) add('当前连接', value.slice(value.indexOf('|') + 1) || value, value);
                }
            }
        }
        const busyGenerating = isGenerating() || isAgyGenerating();
        const switching = pendingSwitchCount > 0 || Boolean(select.dataset.switching);
        // Keep model selectors interactive while a slow switch is in flight so a newer user intent can supersede it cleanly.
        select.disabled = connectionSelect.disabled = busyGenerating;
        // A failed validation can leave the DOM on an uncommitted selection.
        select.value = connectionSelect.value = activeValue;
        renderReasoning();
        if (checking || busyGenerating) effort.disabled = connectionEffort.disabled = true;
        quota.setModel(agyModel);
        if (select.dataset.confirmed !== activeValue) {
            result = ''; failed = false;
            select.dataset.confirmed = activeValue;
            const committedOrigin = lastCommittedOrigin;
            const committedScopeKey = lastCommittedScopeKey;
            lastCommittedOrigin = 'system';
            lastCommittedScopeKey = null;
            document.dispatchEvent(new CustomEvent('cw:connection-changed', {
                detail: {
                    origin: committedOrigin,
                    scopeKey: committedScopeKey,
                    source: agyModel ? 'agy' : source,
                    model: agyModel || getChatCompletionModel(),
                    effort: agyModel ? agyEffort(agyModel) : (cwSettings.reasoningByModel?.[getChatCompletionModel()] || 'auto'),
                },
            }));
        } else if (lastCommittedOrigin === 'user') {
            // Explicit user re-selection of the same model/effort still notifies session override listeners once.
            const committedScopeKey = lastCommittedScopeKey;
            lastCommittedOrigin = 'system';
            lastCommittedScopeKey = null;
            document.dispatchEvent(new CustomEvent('cw:connection-changed', {
                detail: {
                    origin: 'user',
                    scopeKey: committedScopeKey,
                    source: agyModel ? 'agy' : source,
                    model: agyModel || getChatCompletionModel(),
                    effort: agyModel ? agyEffort(agyModel) : (cwSettings.reasoningByModel?.[getChatCompletionModel()] || 'auto'),
                },
            }));
        }
        const status = agyModel ? 'Antigravity · ' + agySelection(agyModel).name : connectionState(ctx).text;
        for (const { label, button } of controls) {
            label.textContent = checking ? '正在检查连接…' : switching ? '正在确认模型…' : result || status.replace(' · 点击检查', '');
            label.dataset.error = String(failed);
            button.disabled = checking || switching || busyGenerating;
            button.setAttribute('aria-busy', String(checking));
            button.dataset.check = checking ? 'busy' : failed ? 'error' : result ? 'ok' : 'idle';
            const caption = checking ? '检查中' : failed ? '重新检查' : result ? '再次检查' : '检查连接';
            if (button.firstElementChild.textContent !== caption) button.firstElementChild.textContent = caption;
        }
        const home = q('.cw-home-connection');
        if (home) home.textContent = status;
    }
    function loadCatalog(list, { emit = true } = {}) {
        if (!list?.length) return;
        models.agy = list;
        setAgyModels(list);
        if (failed && getContext().extensionSettings[KEY]?.agyModel) {
            failed = false;
            result = '';
        }
        update();
        if (emit) {
            document.dispatchEvent(new Event('cw:models-loaded'));
            document.dispatchEvent(new CustomEvent('cw:connection-changed', { detail: { origin: 'system' } }));
        }
    }

    async function triggerNativeStatusCheck() {
        const pending = window.jQuery('#api_button_openai').triggerHandler('click');
        if (!pending?.then) throw Error('连接检查未就绪，请稍后重试');
        await pending;
    }

    async function checkConnection({ silent = false } = {}) {
        if (checking || select.disabled || select.dataset.switching) return;
        const ctx = getContext();
        const agy = ctx.extensionSettings[KEY]?.agyModel;
        const current = select.value;
        const gen = ++checkGeneration;
        checking = true;
        failed = false;
        update();
        let timer;
        try {
            if (agy) {
                const reply = await bridge('/api/agy/select', { modelId: agy, effort: agyEffort(agy) }, AbortSignal.timeout(75000));
                if (gen !== checkGeneration || select.value !== current) return;
                if (reply.modelId !== agy) throw Error('当前模型未通过检查');
                loadCatalog(reply.models);
                result = '模型已验证 · ' + agySelection(agy).name;
            } else {
                if (ctx.mainApi !== 'openai') throw Error('请在高级连接设置检查当前接口');
                cancelStatusCheck();
                timer = setTimeout(() => { if (gen === checkGeneration && select.value === current) cancelStatusCheck(); }, 20000);
                await triggerNativeStatusCheck();
                if (gen !== checkGeneration || select.value !== current) return;
                const latestCtx = getContext();
                const state = connectionState(latestCtx);
                if (!state.ready) {
                    if (isPlanBridge(latestCtx)) throw Error('ChatGPT Work 网关未就绪或尚未登录，请在下方检查网关状态');
                    if (latestCtx.chatCompletionSettings?.chat_completion_source === 'deepseek') throw Error('DeepSeek 未连接，请检查下方 API 密钥或网络');
                    throw Error('未连接，请检查服务和高级连接设置');
                }
                result = state.text;
            }
        } catch (error) {
            if (gen !== checkGeneration || select.value !== current) return;
            if (silent) {
                failed = false;
                result = '';
            } else {
                failed = true;
                result = error.name === 'TimeoutError' ? '检查超时，请重试' : error.message;
            }
        } finally {
            clearTimeout(timer);
            if (gen === checkGeneration) {
                checking = false;
                if (select.value !== current) { result = ''; failed = false; }
                update();
            }
        }
    }

    selectConnection = (source, model, requested, options = {}) => {
        if (isAgyGenerating() || isGenerating()) {
            return Promise.reject(Error('请等待本次生成完成后切换模型。'));
        }
        // Cancel any passive status probe so an explicit model switch or character switch is never blocked.
        if (checking) {
            checkGeneration += 1;
            checking = false;
            try { cancelStatusCheck(); } catch {}
        }
        const origin = options?.origin || 'user';
        const scopeKey = options?.scopeKey ?? null;
        const guard = typeof options?.guard === 'function' ? options.guard : null;
        const mySeq = ++switchIntentSeq;

        // Latest-intent-wins: immediately abort any superseded in-flight network request, then serialize commit order.
        if (activeSwitchAbort) {
            try { activeSwitchAbort.abort(new DOMException('Superseded by newer model intent', 'AbortError')); } catch {}
        }
        pendingSwitchCount += 1;
        select.dataset.switching = 'true';
        update();

        const runSwitch = async () => {
            const isSuperseded = () => mySeq !== switchIntentSeq || (guard && !guard());
            try {
                if (isSuperseded()) return { ok: false, superseded: true, seq: mySeq };
                const ctx = getContext();
                result = ''; failed = false;
                const feedbackEl = q('#cw-model-feedback');
                if (feedbackEl) feedbackEl.textContent = '';
                const cwSettings = (ctx.extensionSettings[KEY] ??= {});
                const previous = cwSettings.agyModel;

                if (source === 'agy') {
                    const key = modelChoice(source, model);
                    const choice = agySelection(model, requested ?? cwSettings.reasoningByModel?.[key]);
                    if (requested && requested !== 'auto' && choice.effort !== requested) {
                        throw Error('请选择该模型支持的思考强度。');
                    }
                    const alreadyLocal = choice.modelId === previous;
                    const backendMayDiffer = lastDispatchedAgyModel !== null && lastDispatchedAgyModel !== choice.modelId;
                    if (!alreadyLocal || backendMayDiffer) {
                        const ctrl = new AbortController();
                        activeSwitchAbort = ctrl;
                        lastDispatchedAgyModel = choice.modelId;
                        let reply;
                        try {
                            reply = await bridge(
                                '/api/agy/select',
                                { modelId: choice.modelId, effort: choice.effort },
                                AbortSignal.any([ctrl.signal, AbortSignal.timeout(75000)]),
                            );
                        } catch (error) {
                            if (ctrl.signal.aborted && mySeq !== switchIntentSeq) {
                                lastDispatchedAgyModel = '__dirty__';
                                return { ok: false, superseded: true, seq: mySeq };
                            }
                            lastDispatchedAgyModel = '__dirty__';
                            throw error;
                        } finally {
                            if (activeSwitchAbort === ctrl) activeSwitchAbort = null;
                        }
                        // CRITICAL: verify intent and scope BEFORE touching global settings, theme, catalog, or persistence!
                        if (isSuperseded()) {
                            // Server processed our stale /api/agy/select; mark dirty so the active intent reconciles the gateway.
                            if (lastDispatchedAgyModel === choice.modelId) lastDispatchedAgyModel = '__dirty__';
                            return { ok: false, superseded: true, seq: mySeq };
                        }
                        if (reply?.models?.length) {
                            models.agy = reply.models;
                            setAgyModels(reply.models);
                            signature = '';
                        }
                    }
                    if (isSuperseded()) return { ok: false, superseded: true, seq: mySeq };
                    if (previous && previous !== choice.modelId) {
                        (cwSettings.reasoningByModel ??= {})[modelChoice('agy', previous)] = agyEffort(previous);
                    }
                    cwSettings.agyModel = choice.modelId;
                    (cwSettings.reasoningByModel ??= {})[key] = choice.effort;
                    lastDispatchedAgyModel = choice.modelId;
                    lastCommittedOrigin = origin;
                    lastCommittedScopeKey = scopeKey;
                    ctx.saveSettingsDebounced();
                    return { ok: true, source: 'agy', model: choice.modelId, effort: choice.effort, origin, seq: mySeq };
                }

                const settings = ctx.chatCompletionSettings;
                if (isSuperseded()) return { ok: false, superseded: true, seq: mySeq };
                if (ctx.mainApi !== 'openai' && ['openai', 'custom', 'deepseek'].includes(source)) {
                    window.jQuery('#main_api').val('openai').trigger('change');
                }
                if (!['custom', 'deepseek'].includes(source)) {
                    if (source !== settings.chat_completion_source || (model && model !== getChatCompletionModel())) {
                        throw Error('请在高级连接设置中选择此来源。');
                    }
                    if (isSuperseded()) return { ok: false, superseded: true, seq: mySeq };
                    if (previous) (cwSettings.reasoningByModel ??= {})[modelChoice('agy', previous)] = agyEffort(previous);
                    cwSettings.agyModel = '';
                    lastCommittedOrigin = origin;
                    lastCommittedScopeKey = scopeKey;
                    ctx.saveSettingsDebounced();
                    return { ok: true, source, model: getChatCompletionModel(), effort: requested || 'auto', origin, seq: mySeq };
                }
                if (isSuperseded()) return { ok: false, superseded: true, seq: mySeq };
                if (previous) (cwSettings.reasoningByModel ??= {})[modelChoice('agy', previous)] = agyEffort(previous);
                cwSettings.agyModel = '';
                const field = source === 'deepseek' ? 'deepseek_model' : 'custom_model';
                const target = q(source === 'deepseek' ? '#model_deepseek_select' : '#model_custom_select');
                if (target && ![...target.options].some(option => option.value === model)) target.add(new Option(model, model));
                if (target) window.jQuery(target).val(model);
                settings[field] = model;
                if (requested && requested !== 'auto') (cwSettings.reasoningByModel ??= {})[model] = requested;
                lastCommittedOrigin = origin;
                lastCommittedScopeKey = scopeKey;
                if (source === settings.chat_completion_source) {
                    if (target) window.jQuery(target).trigger('change');
                } else {
                    window.jQuery('#chat_completion_source').val(source).trigger('change');
                }
                ctx.saveSettingsDebounced();
                return { ok: true, source, model, effort: requested || 'auto', origin, seq: mySeq };
            } finally {
                pendingSwitchCount = Math.max(0, pendingSwitchCount - 1);
                if (pendingSwitchCount === 0) delete select.dataset.switching;
                if (mySeq === switchIntentSeq || pendingSwitchCount === 0) {
                    update();
                }
            }
        };

        const next = switchChain.then(runSwitch, runSwitch);
        switchChain = next.catch(() => {});
        return next;
    };
    async function change(event) {
        const levelChange = event.target === effort;
        if (levelChange && !getContext().extensionSettings[KEY]?.agyModel) return;
        const value = levelChange ? select.value : event.target.value;
        const scopeKey = currentChatSessionKey(getContext());
        document.dispatchEvent(new CustomEvent('cw:user-model-intent', { detail: { scopeKey } }));
        try {
            const [source, id] = value.split('|');
            const res = await selectConnection(source, id, levelChange ? effort.value : undefined, { origin: 'user', scopeKey });
            if (res?.superseded) return;
            if (source !== 'agy' && !connectionState(getContext()).ready) void checkConnection();
        } catch (error) {
            update();
            window.toastr.error('切换未完成。' + error.message);
        }
    }
    connectionEffort.addEventListener('change', () => {
        effort.value = connectionEffort.value;
        effort.dispatchEvent(new Event('change', { bubbles: true }));
    });
    effort.addEventListener('change', change);
    select.addEventListener('change', change);
    connectionSelect.addEventListener('change', change);
    function checkIfOffline() {
        const current = getContext();
        if (failed || (!current.extensionSettings[KEY]?.agyModel && !connectionState(current).ready)) void checkConnection();
    }
    q('#cw-chat-status').addEventListener('click', checkIfOffline);
    document.addEventListener('click', event => {
        if (event.target.closest('.cw-home-connection')) checkIfOffline();
    });
    document.addEventListener('cw:agy-state', () => {
        if (failed) { result = ''; failed = false; }
        update();
    });
    document.addEventListener('cw:bridge-offline', () => {
        nativeBootWarmed = false;
        verifiedUntil = 0;
        if (!getContext().extensionSettings[KEY]?.agyModel) return;
        result = '本机服务连接中断'; failed = true; update();
    });
    document.addEventListener('cw:bridge-connected', () => {
        if (getContext().extensionSettings[KEY]?.agyModel) {
            if (failed) void checkConnection({ silent: false });
            else if (Date.now() >= verifiedUntil) void probe({ initial: true });
        } else {
            void warmNativeConnection();
        }
    });
    const { eventSource, eventTypes } = ctx;
    for (const name of ['CHATCOMPLETION_MODEL_CHANGED', 'CHATCOMPLETION_SOURCE_CHANGED', 'GENERATION_STARTED', 'GENERATION_ENDED', 'GENERATION_STOPPED']) eventSource.on(eventTypes[name], update);
    eventSource.on(eventTypes.ONLINE_STATUS_CHANGED, () => {
        if (getContext().extensionSettings[KEY]?.agyModel) return;
        if (!checking) { result = ''; failed = false; }
        update();
    });
    let probing, verifiedUntil = 0, nativeBootWarmed = false;
    function probe({ initial = false } = {}) {
        if (checking || select.dataset.switching || Date.now() < verifiedUntil) return;
        return probing ??= fetchAgyModels().then(({ models: list, verified }) => {
            if (checking || select.dataset.switching) return;
            verifiedUntil = Date.now() + (verified ? 60000 : 3000);
            if (verified) {
                loadCatalog(list);
            } else if (getContext().extensionSettings[KEY]?.agyModel) {
                if (initial && !Array.isArray(list)) {
                    result = '模型列表待验证';
                    update();
                    // Cold-start bridge/ACP warm-up race: wait quietly for cw:bridge-connected instead of flashing an error.
                    return;
                }
                if (Array.isArray(list) && list.length) {
                    models.agy = list;
                    setAgyModels(list);
                }
                if (!initial) {
                    result = '模型列表未验证，请检查连接';
                    failed = true;
                }
                update();
            }
        }).finally(() => { probing = null; });
    }
    async function warmNativeConnection() {
        if (nativeBootWarmed || checking || select.dataset.switching) return;
        const currentCtx = getContext();
        if (currentCtx.extensionSettings[KEY]?.agyModel || currentCtx.mainApi !== 'openai') return;
        nativeBootWarmed = true;
        if (isPlanBridge(currentCtx)) {
            if (models.custom.length <= 1) {
                try {
                    const mRes = await bridge('/api/codex/models', {}, AbortSignal.timeout(12000));
                    const rawList = Array.isArray(mRes?.data) ? mRes.data : Array.isArray(mRes?.models) ? mRes.models : [];
                    const ids = rawList.map(m => m.id || m).filter(Boolean);
                    if (ids.length) {
                        models.custom = [...new Set([...ids, ...models.custom])];
                        signature = '';
                        update();
                    }
                } catch {}
            }
            if (!connectionState(getContext()).ready) void checkConnection({ silent: true });
            return;
        }
        if (currentCtx.chatCompletionSettings?.chat_completion_source === 'deepseek' && !connectionState(currentCtx).ready) {
            try {
                const st = await bridge('/api/deepseek/status', undefined, AbortSignal.timeout(8000));
                if (st?.configured && !connectionState(getContext()).ready) void checkConnection({ silent: true });
            } catch { nativeBootWarmed = false; }
        }
    }
    for (const control of [select, connectionSelect, effort, connectionEffort]) control.addEventListener('focus', () => void probe());
    q('#cw-model-menu').addEventListener('beforetoggle', event => { if (event.newState === 'open') void probe(); });
    document.addEventListener('focusin', event => { if (event.target.matches('#cw-qq-model,#cw-qq-effort')) void probe(); });
    document.addEventListener('click', event => { if (event.target.closest('#cw-qq-nav,#cw-presets-nav,#API-status-top')) void probe(); });
    update();
    if (ctx.extensionSettings[KEY]?.agyModel) {
        if (isBridgeConnected()) void probe({ initial: true });
        else setTimeout(() => { if (Date.now() >= verifiedUntil) void probe({ initial: true }); }, 1600);
    } else {
        setTimeout(() => void warmNativeConnection(), 1200);
    }
}
