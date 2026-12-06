import { getContext } from '/scripts/extensions.js';
import { isGenerating } from '/script.js';
import { getChatCompletionModel, model_list } from '/scripts/openai.js';
import { connectionState } from './connection-state.js';
import { fetchAgyModels, isAgyGenerating, mountAgyQuotaCard } from './agy-chat.js';

const KEY = 'courtyardWorkspace';

// Shortcuts use the native provider controls, secret store and reconnect path.
export function setupConnections() {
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
    const select = document.createElement('select');
    select.id = 'cw-chat-model';
    select.setAttribute('aria-label', '切换聊天模型与连接');
    select.title = '切换聊天模型';
    q('#cw-active-model').hidden = true;
    q('#cw-model-select-row').append(select);
    const section = document.createElement('section');
    section.className = 'cw-connection-shortcuts';
    section.innerHTML = '<h3>聊天模型</h3><label for="cw-connection-model">连接与模型</label>';
    const connectionSelect = select.cloneNode();
    connectionSelect.id = 'cw-connection-model';
    section.append(connectionSelect);
    const hint = document.createElement('p');
    hint.className = 'cw-connection-state';
    hint.setAttribute('role', 'status');
    section.append(hint);
    mountAgyQuotaCard(section);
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
        if (models[source] && model_list.length) models[source] = model_list.map(model => model.id);
        if (!models.custom.includes(settings.custom_model) && settings.custom_model) models.custom.unshift(settings.custom_model);
        const activeValue = agyModel ? `agy|${agyModel}` : `${source}|${getChatCompletionModel()}`;
        const key = JSON.stringify([models, activeValue]);
        if (key !== signature) {
            signature = key;
            for (const control of [select, connectionSelect]) {
                control.replaceChildren();
                const agyGroup = document.createElement('optgroup');
                agyGroup.label = 'Antigravity (反重力额度 · ACP)';
                for (const item of models.agy) agyGroup.append(new Option(item.name || item.id, `agy|${item.id}`));
                control.append(agyGroup);
                for (const [provider, name] of [['custom', 'ChatGPT Work'], ['deepseek', 'DeepSeek API']]) {
                    const group = document.createElement('optgroup');
                    group.label = name;
                    for (const id of models[provider]) group.append(new Option(id, `${provider}|${id}`));
                    control.append(group);
                }
                if (![...control.options].some(o => o.value === activeValue)) {
                    control.append(new Option(activeValue.split('|').slice(1).join('|') || activeValue, activeValue));
                }
                control.value = activeValue;
            }
        }
        const disabled = isGenerating() || isAgyGenerating();
        select.disabled = connectionSelect.disabled = disabled;
        if (agyModel) {
            const label = models.agy.find(m => m.id === agyModel)?.name || agyModel;
            hint.textContent = `当前使用官方 Antigravity ACP（${label}），走本机反重力额度与 5h/周双重熔断保护。`;
            const nameEl = q('#cw-model-name');
            if (nameEl) nameEl.textContent = `AGY · ${label}`;
            const effortEl = q('#cw-model-effort');
            if (effortEl) effortEl.textContent = '反重力 ACP';
        } else {
            const state = connectionState(ctx);
            hint.textContent = `${state.text}。${state.ready ? '设置自动保存；生成仍受网络与额度限制。' : '展开高级设置检查地址与授权，再点击连接重试。'}`;
        }
    }
    function change(event) {
        const [source, model] = event.target.value.split('|');
        const cwSettings = (ctx.extensionSettings[KEY] ??= {});
        if (source === 'agy') {
            cwSettings.agyModel = model;
            ctx.saveSettingsDebounced();
            update();
            return;
        }
        cwSettings.agyModel = '';
        const settings = ctx.chatCompletionSettings;
        const field = source === 'deepseek' ? 'deepseek_model' : 'custom_model';
        const target = q(source === 'deepseek' ? '#model_deepseek_select' : '#model_custom_select');
        if (![...target.options].some(option => option.value === model)) target.add(new Option(model, model));
        window.jQuery(target).val(model);
        settings[field] = model;
        if (source === settings.chat_completion_source) window.jQuery(target).trigger('change');
        else window.jQuery('#chat_completion_source').val(source).trigger('change');
        ctx.saveSettingsDebounced();
        update();
    }
    select.addEventListener('change', change);
    connectionSelect.addEventListener('change', change);
    q('#cw-chat-status').addEventListener('click', () => { if (!connectionState(getContext()).ready) native.open = true; });
    const { eventSource, eventTypes } = ctx;
    for (const name of ['ONLINE_STATUS_CHANGED', 'CHATCOMPLETION_MODEL_CHANGED', 'CHATCOMPLETION_SOURCE_CHANGED', 'GENERATION_STARTED', 'GENERATION_ENDED', 'GENERATION_STOPPED']) eventSource.on(eventTypes[name], update);
    void fetchAgyModels(false).then(list => {
        if (Array.isArray(list) && list.length) {
            models.agy = list.map(m => ({ id: m.modelId || m.id, name: m.name || m.modelId || m.id }));
            signature = '';
            update();
        }
    });
    update();
}
