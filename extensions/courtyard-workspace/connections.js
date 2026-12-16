import { showProvider } from './provider-theme.js';
import { bridge } from './bridge-client.js';
import { getContext } from '/scripts/extensions.js';
import { createIcon } from './icons.js';
import { cancelStatusCheck, isGenerating } from '/script.js';
import { getChatCompletionModel, model_list } from '/scripts/openai.js';
import { connectionState } from './connection-state.js';
import { fetchAgyModels, isAgyGenerating, mountAgyQuotaCard } from './agy-chat.js';

import { agyEffort, agyGroups, agySelection, modelChoice, portraitProvider, setAgyModels } from './model-catalog.js';

const KEY = 'courtyardWorkspace';
export let selectConnection;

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
        button.addEventListener('click', checkConnection);
        row.append(label, button);
        parent.append(row);
        return { label, button };
    });
    let checking = false, result = '', failed = false;
    const quota = mountAgyQuotaCard(section);
    const native = document.createElement('details');
    native.className = 'cw-native-connection';
    native.innerHTML = '<summary>高级连接设置与密钥管理</summary>';
    const panel = q('#rm_api_block');
    native.append(...[...panel.children].filter(el => !el.classList.contains('cw-panel-toolbar')));
    panel.append(section, native);
    let signature = '';
    function update() {
        const ctx = getContext();
        const settings = ctx.chatCompletionSettings;
        const cwSettings = (ctx.extensionSettings[KEY] ??= {});
        const agyModel = cwSettings.agyModel || '';
        const source = settings.chat_completion_source;
        // Native status tracks the OpenAI-compatible source even during ACP chats.
        document.body.classList.toggle('cw-agy-active', Boolean(agyModel));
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
        const disabled = checking || Boolean(select.dataset.switching) || isGenerating() || isAgyGenerating();
        select.disabled = connectionSelect.disabled = disabled;
        // A failed validation can leave the DOM on an uncommitted selection.
        select.value = connectionSelect.value = activeValue;
        renderReasoning();
        if (checking) effort.disabled = connectionEffort.disabled = true;
        quota.setModel(agyModel);
        if (select.dataset.confirmed !== activeValue) {
            result = ''; failed = false;
            select.dataset.confirmed = activeValue;
            document.dispatchEvent(new Event('cw:connection-changed'));
        }
        const status = agyModel ? 'Antigravity · ' + agySelection(agyModel).name : connectionState(ctx).text;
        for (const { label, button } of controls) {
            label.textContent = checking ? '正在检查连接…' : select.dataset.switching ? '正在确认模型…' : result || status.replace(' · 点击检查', '');
            label.dataset.error = String(failed);
            button.disabled = disabled;
            button.setAttribute('aria-busy', String(checking));
            button.dataset.check = checking ? 'busy' : failed ? 'error' : result ? 'ok' : 'idle';
            const caption = checking ? '检查中' : failed ? '重新检查' : result ? '再次检查' : '检查连接';
            if (button.firstElementChild.textContent !== caption) button.firstElementChild.textContent = caption;
        }
        const home = q('.cw-home-connection');
        if (home) home.textContent = status;
    }
    function loadCatalog(list) {
        if (!list?.length) return;
        models.agy = list;
        setAgyModels(list);
        update();
        document.dispatchEvent(new Event('cw:models-loaded'));
    }

    async function checkConnection() {
        if (checking || select.disabled) return;
        const ctx = getContext();
        const agy = ctx.extensionSettings[KEY]?.agyModel;
        const current = select.value;
        checking = true;
        failed = false;
        update();
        let timer;
        try {
            if (agy) {
                const reply = await bridge('/api/agy/select', { modelId: agy, effort: agyEffort(agy) }, AbortSignal.timeout(75000));
                if (reply.modelId !== agy) throw Error('当前模型未通过检查');
                loadCatalog(reply.models);
                result = '已连接 · ' + agySelection(agy).name;
            } else {
                if (ctx.mainApi !== 'openai') throw Error('请在高级连接设置检查当前接口');
                cancelStatusCheck();
                timer = setTimeout(() => { if (select.value === current) cancelStatusCheck(); }, 20000);
                await window.jQuery('#api_button_openai').triggerHandler('click');
                const state = connectionState(getContext());
                if (!state.ready) throw Error('未连接，请检查服务和高级连接设置');
                result = state.text;
            }
        } catch (error) {
            failed = true;
            result = error.name === 'TimeoutError' ? '检查超时，请重试' : error.message;
        } finally {
            clearTimeout(timer);
            checking = false;
            if (select.value !== current) { result = ''; failed = false; }
            update();
        }
    }

    selectConnection = async (source, model, requested) => {
        if (checking || select.dataset.switching || isAgyGenerating() || isGenerating()) throw Error('请等待本次操作完成。');
        const ctx = getContext();
        result = ''; failed = false;
        q('#cw-model-feedback').textContent = '';
        const cwSettings = (ctx.extensionSettings[KEY] ??= {});
        const previous = cwSettings.agyModel;
        if (previous) (cwSettings.reasoningByModel ??= {})[modelChoice('agy', previous)] = agyEffort(previous);
        if (source === 'agy') {
            const key = modelChoice(source, model);
            const choice = agySelection(model, requested ?? cwSettings.reasoningByModel?.[key]);
            if (choice.modelId === previous) { update(); return; }
            if (requested && requested !== 'auto' && choice.effort !== requested) throw Error('请选择该模型支持的思考强度。');
            select.dataset.switching = 'true';
            update();
            try {
                const reply = await bridge('/api/agy/select', { modelId: choice.modelId, effort: choice.effort }, AbortSignal.timeout(75000));
                cwSettings.agyModel = choice.modelId;
                loadCatalog(reply.models);
                (cwSettings.reasoningByModel ??= {})[key] = choice.effort;
                ctx.saveSettingsDebounced();
            } finally {
                delete select.dataset.switching;
                update();
            }
            return;
        }
        const settings = ctx.chatCompletionSettings;
        if (ctx.mainApi !== 'openai' && ['openai', 'custom', 'deepseek'].includes(source)) {
            window.jQuery('#main_api').val('openai').trigger('change');
        }
        if (!['custom', 'deepseek'].includes(source)) {
            if (source !== settings.chat_completion_source || model !== getChatCompletionModel()) throw Error('请在高级连接设置中选择此来源。');
            cwSettings.agyModel = '';
            ctx.saveSettingsDebounced();
            update();
            return;
        }
        cwSettings.agyModel = '';
        const field = source === 'deepseek' ? 'deepseek_model' : 'custom_model';
        const target = q(source === 'deepseek' ? '#model_deepseek_select' : '#model_custom_select');
        if (![...target.options].some(option => option.value === model)) target.add(new Option(model, model));
        window.jQuery(target).val(model);
        settings[field] = model;
        if (source === settings.chat_completion_source) window.jQuery(target).trigger('change');
        else window.jQuery('#chat_completion_source').val(source).trigger('change');
        ctx.saveSettingsDebounced();
        update();
    };
    async function change(event) {
        const levelChange = event.target === effort;
        if (levelChange && !getContext().extensionSettings[KEY]?.agyModel) return;
        const value = levelChange ? select.value : event.target.value;
        try {
            const [source, id] = value.split('|');
            await selectConnection(source, id, levelChange ? effort.value : undefined);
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
    document.addEventListener('cw:agy-state', () => { result = ''; failed = false; update(); });
    document.addEventListener('cw:bridge-offline', () => {
        if (!getContext().extensionSettings[KEY]?.agyModel) return;
        result = '本机服务连接中断'; failed = true; update();
    });
    document.addEventListener('cw:bridge-connected', () => {
        if (failed && getContext().extensionSettings[KEY]?.agyModel) void checkConnection();
    });
    const { eventSource, eventTypes } = ctx;
    for (const name of ['CHATCOMPLETION_MODEL_CHANGED', 'CHATCOMPLETION_SOURCE_CHANGED', 'GENERATION_STARTED', 'GENERATION_ENDED', 'GENERATION_STOPPED']) eventSource.on(eventTypes[name], update);
    eventSource.on(eventTypes.ONLINE_STATUS_CHANGED, () => {
        if (getContext().extensionSettings[KEY]?.agyModel) return;
        if (!checking) { result = ''; failed = false; }
        update();
    });
    let probing, verifiedUntil = 0;
    function probe() {
        if (checking || select.dataset.switching || Date.now() < verifiedUntil) return;
        return probing ??= fetchAgyModels().then(({ models: list, verified }) => {
            if (checking || select.dataset.switching) return;
            verifiedUntil = Date.now() + (verified ? 60000 : 3000);
            if (verified) loadCatalog(list);
            else if (getContext().extensionSettings[KEY]?.agyModel) {
                result = '模型列表未验证，请检查连接';
                failed = true;
                update();
            }
        }).finally(() => { probing = null; });
    }
    for (const control of [select, connectionSelect, effort, connectionEffort]) control.addEventListener('focus', probe);
    q('#cw-model-menu').addEventListener('beforetoggle', event => { if (event.newState === 'open') void probe(); });
    document.addEventListener('focusin', event => { if (event.target.matches('#cw-qq-model,#cw-qq-effort')) void probe(); });
    document.addEventListener('click', event => { if (event.target.closest('#cw-qq-nav,#cw-presets-nav,#API-status-top')) void probe(); });
    update();
    if (ctx.extensionSettings[KEY]?.agyModel) void probe();
}
