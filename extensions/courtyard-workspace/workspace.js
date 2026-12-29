import { getContext } from '/scripts/extensions.js';
import { isGenerating } from '/script.js';
import { isPlanBridge } from './connection-state.js';
import { onLayerEscape } from './layers.js';
import { mountPersonaPanel } from './persona-profile-panel.js';
import { createPersonaProfileBridge } from './persona-profile-bridge.js';
import { mountWorldbookPanel } from './worldbook-panel.js';
import { createWorldbookBridge } from './worldbook-bridge.js';

const q = selector => document.querySelector(selector);
const all = selector => [...document.querySelectorAll(selector)];
const node = (tag, className, text = '') => Object.assign(document.createElement(tag), { className, textContent: text });

// Move the original controls, retaining their values and native event handlers.
function tabs(root, groups, initial = 0) {
    root.classList.add('cw-settings-tabs');
    const nav = node('div', 'cw-settings-nav');
    nav.setAttribute('role', 'tablist');
    nav.setAttribute('aria-label', '设置分类');
    nav.setAttribute('aria-orientation', 'horizontal');
    const stage = node('div', 'cw-settings-stage');
    const entries = groups.map(([title, description, elements], i) => {
        const tab = node('button', 'cw-button cw-subtab', title);
        tab.type = 'button';
        tab.id = `${root.id}-tab-${i}`;
        tab.setAttribute('role', 'tab');
        const pane = node('section', 'cw-settings-pane');
        pane.id = `${root.id}-pane-${i}`;
        pane.setAttribute('role', 'tabpanel');
        pane.setAttribute('aria-labelledby', tab.id);
        tab.setAttribute('aria-controls', pane.id);
        pane.append(node('h3', 'cw-section-title', title), node('p', 'cw-section-description', description), ...elements);
        nav.append(tab);
        stage.append(pane);
        return { tab, pane };
    });
    const select = index => {
        entries.forEach(({ tab, pane }, i) => {
            tab.setAttribute('aria-selected', String(i === index));
            tab.tabIndex = i === index ? 0 : -1;
            pane.hidden = pane.inert = i !== index;
        });
        root.dispatchEvent(new CustomEvent('cw:subtab-changed', { bubbles: true, detail: { index } }));
    };
    entries.forEach(({ tab }, i) => tab.addEventListener('click', () => select(i)));
    nav.addEventListener('keydown', event => {
        const current = entries.findIndex(({ tab }) => tab === document.activeElement);
        const next = ({ ArrowDown: (current + 1) % entries.length, ArrowRight: (current + 1) % entries.length, ArrowUp: (current + entries.length - 1) % entries.length, ArrowLeft: (current + entries.length - 1) % entries.length, Home: 0, End: entries.length - 1 })[event.key];
        if (next === undefined) return;
        event.preventDefault();
        select(next);
        entries[next].tab.focus();
    });
    root.replaceChildren(nav, stage);
    select(initial);
}

export function revealSetting(target) {
    const pane = target?.closest('.cw-settings-pane');
    if (pane) q(`[aria-controls="${pane.id}"]`).click();
    for (let parent = target?.parentElement; parent; parent = parent.parentElement) {
        if (parent.tagName === 'DETAILS') parent.open = true;
    }
}

function fold(title, elements) {
    const details = node('details', 'cw-setting-fold');
    details.append(node('summary', '', title), ...elements);
    return details;
}

function organizeAppearance() {
    const root = q('#user-settings-block-content');
    const misc = q('[name="MiscellaneousToggles"]');
    const sound = ['play_message_sound', 'play_sound_unfocused'].map(id => q(`#${id}`).closest('label'));
    const notification = q('#toastr_position').parentElement;
    const css = q('#CustomCSS-block');
    // Keep core theme targets attached for native startup and imports, outside settings search.
    const legacy = node('div', 'cw-native-theme');
    legacy.hidden = legacy.inert = true;
    for (const control of all('#UI-presets-block, [name="themeElements"] > .inline-drawer:has(#color-picker-block)')) legacy.append(control);
    root.after(legacy);
    const messageToggles = ['expandMessageActions', 'messageTimerEnabled', 'messageTimestampsEnabled', 'messageModelIconEnabled', 'mesIDDisplayEnabled', 'hideChatAvatarsEnabled', 'messageTokensEnabled', 'show_swipe_num_all_messages', 'click_to_edit'].map(id => q(`#${id}`).closest('label'));
    const interaction = q('[name="themeToggles"]');
    const reading = [q('[name="AvatarAndChatDisplay"]'), q('[name="FontBlurChatWidthBlock"]'), fold('消息标记与编辑', messageToggles)];
    const advanced = [fold('界面交互与效果', [interaction]), fold('维护与实验选项', [misc]), fold('自动补全与脚本', [q('[name="AutoCompleteToggle"]'), q('[name="STscriptToggles"]')]), fold('自定义样式', [css])];
    // Extract nested sections before moving their former parent into Advanced.
    for (const item of [...sound, notification]) item.remove();
    const character = q('[name="CharacterHandlingToggles"]');
    tabs(root, [
        ['阅读与布局', '字体、阅读宽度、玻璃模糊与消息显示。', reading],
        ['聊天与回复', '发送、流式显示与聊天记录的处理方式。', [q('[name="ChatMessageHandlingToggles"]')]],
        ['角色与导入', '角色卡、头像与导入偏好。', [character]],
        ['声音与通知', '通知的位置与消息提示音。', [notification, ...sound]],
        ['高级与维护', '不常用的实验选项按需展开。', advanced],
    ]);
    const search = q('#settingsSearch');
    const utilities = search.parentElement;
    utilities.classList.add('cw-settings-utilities');
    utilities.append(q('#UI-language-block'));
    q('[name="userSettingsRowOne"]').hidden = true;
    const widthLabel = q('[data-i18n="Chat Width"]');
    widthLabel.textContent = '消息阅读宽度';
    widthLabel.dataset.i18n = '消息阅读宽度';
    q('#chat_width_slider').previousElementSibling.querySelector('[title]').title = '调整消息列宽度';
    search.placeholder = '搜索偏好设置：字体、流式、头像…';
    search.setAttribute('aria-label', '搜索偏好设置，不包含参数与扩展');
    const result = node('p', 'cw-search-result');
    result.setAttribute('role', 'status');
    const links = node('div', 'cw-search-links');
    links.setAttribute('aria-label', '设置搜索结果');
    search.parentElement.after(result, links);
    search.addEventListener('input', () => {
        const keyword = search.value.trim().toLocaleLowerCase();
        const matches = [...root.querySelectorAll('.cw-settings-pane')].filter(pane => pane.textContent.toLocaleLowerCase().includes(keyword));
        result.textContent = keyword ? `偏好设置中找到 ${matches.length} 个相关分类，点击结果定位；参数与扩展请从左侧进入。` : '';
        links.replaceChildren();
        for (const pane of root.querySelectorAll('.cw-settings-pane')) {
            const match = Boolean(keyword && matches.includes(pane));
            q(`[aria-controls="${pane.id}"]`).toggleAttribute('data-search-match', match);
            if (!match) continue;
            const target = [...pane.querySelectorAll('label, .range-block-title, summary, h4, small'), ...pane.querySelectorAll('p')].find(el => el.textContent.toLocaleLowerCase().includes(keyword)) || pane.querySelector('h3');
            const open = node('button', 'cw-button cw-search-link', `${pane.querySelector('h3').textContent} · ${target.textContent.trim().slice(0, 50)}`);
            open.type = 'button';
            open.title = '点击定位并展开这个设置';
            open.addEventListener('click', () => {
                revealSetting(target);
                target.scrollIntoView({ block: 'center' });
                const control = target.querySelector('input, select, textarea') || target.closest('.range-block, .flexFlowColumn')?.querySelector('input, select, textarea');
                control?.focus({ preventScroll: true });
            });
            links.append(open);
        }
    });
}

function organizeModel() {
    const source = q('#range_block_openai');
    const children = [...source.children];
    const root = node('div', '');
    root.id = 'cw-completion-settings';
    source.append(root);
    const has = (el, ids) => ids.some(id => el.querySelector(`#${id}`));
    const output = children.filter(el => has(el, ['oai_max_context_unlocked', 'openai_max_context', 'openai_max_tokens', 'n_openai', 'stream_toggle', 'openrouter_middleout']));
    const sampling = children.filter(el => has(el, ['temp_openai', 'freq_pen_openai', 'pres_pen_openai', 'top_k_openai', 'top_p_openai', 'repetition_penalty_openai', 'min_p_openai', 'top_a_openai']));
    tabs(root, [
        ['长度与输出', '上下文、回复长度与流式输出。', output],
        ['采样与重复', '随机性与重复控制', sampling],
        ['提示词与种子', '提示词编辑与其他模型选项。', children.filter(el => !output.includes(el) && !sampling.includes(el))],
    ]);
    const format = q('#AdvancedFormatting > .spaceEvenly');
    format.id = 'cw-format-settings';
    tabs(format, [
        ['系统提示词', '角色之外的系统指令。', [q('#SystemPromptColumn')]],
        ['上下文模板', '聊天历史和角色资料的组织方式。', [q('#ContextSettings')]],
        ['格式指引', '使用需要格式模板的模型时在这里调整。', [q('#InstructSettingsColumn')]],
    ]);
}

function setupModelCapabilities() {
    const ctx = getContext();
    const host = q('#range_block_openai');
    const note = node('p', 'cw-capability-note', 'ChatGPT Work 自动管理回复长度与采样。');
    note.id = 'cw-plan-capabilities';
    host.prepend(note);
    const ids = ['openai_max_tokens', 'n_openai', 'temp_openai', 'freq_pen_openai', 'pres_pen_openai', 'top_k_openai', 'top_p_openai', 'repetition_penalty_openai', 'min_p_openai', 'top_a_openai', 'openai_function_calling', 'tool_reasoning_mode', 'openai_media_inlining', 'openai_inline_image_quality', 'openai_show_thoughts', 'openai_verbosity', 'openai_logit_bias_preset', 'openai_logit_bias_new_preset', 'openai_logit_bias_import_preset', 'openai_logit_bias_delete_preset'];
    const previous = new Map();
    function update() {
        const plan = isPlanBridge(getContext());
        note.hidden = !plan;
        for (const id of ids) {
            const control = q(`#${id}`);
            if (!control) continue;
            if (plan) {
                if (!previous.has(control)) previous.set(control, control.disabled);
                control.disabled = true;
                control.setAttribute('aria-describedby', note.id);
            } else if (previous.has(control)) {
                control.disabled = previous.get(control);
                control.removeAttribute('aria-describedby');
                previous.delete(control);
            }
        }
        const sampling = q('#cw-completion-settings-tab-1');
        sampling.hidden = plan;
        if (plan && sampling.getAttribute('aria-selected') === 'true') q('#cw-completion-settings-tab-0').click();
    }
    for (const name of ['CHATCOMPLETION_SOURCE_CHANGED', 'CHATCOMPLETION_MODEL_CHANGED', 'SETTINGS_UPDATED']) ctx.eventSource.on(ctx.eventTypes[name], update);
    q('#custom_api_url_text').addEventListener('input', update);
    update();
}

function organizeExtensions() {
    const host = q('#extensions_settings');
    const containers = all('#extensions_settings > .extension_container, #extensions_settings2 > .extension_container');
    const groups = [
        ['绘图与图片', '本机生图、图片描述和图像识别。', ['sd', 'caption', 'blip']],
        ['语音与角色', '语音输入输出与角色表情。', ['tts', 'stt', 'rvc', 'expressions', 'audio', 'live2d', 'vrm']],
        ['记忆与文本', '摘要、检索、翻译和文本处理。', ['summarize', 'vectors', 'translation', 'regex', 'chromadb', 'injects']],
        ['资源与快捷操作', '资源下载与聊天快捷回复。', ['assets', 'qr', 'timelines']],
    ];
    const selected = new Set();
    const entries = groups.map(([title, description, ids]) => {
        const elements = containers.filter(el => ids.includes(el.id.replace(/_container$/, '')));
        elements.forEach(el => selected.add(el));
        return [title, description, elements];
    });
    entries.push(['其他扩展', '其余已安装扩展在这里按需展开。', containers.filter(el => !selected.has(el))]);
    tabs(host, entries);
    host.parentElement.classList.add('cw-extension-layout');
}

function organizePersona(button) {
    const root = q('#persona-management-block');
    const list = root.querySelector('.persona_management_left_column');
    const [description, defaults] = root.querySelector('.persona_management_right_column').children;
    list.append(button('编辑描述与关联', 'pencil', () => revealSetting(q('#persona_description')), 'cw-secondary'));
    const compatibility = node('div', '');
    compatibility.id = 'cw-persona-compat-tabs';
    tabs(compatibility, [
        ['我的人设', '选择或导入你在聊天中使用的人设。', [list]],
        ['描述与关联', '编辑当前人设的资料与聊天关联。', [description]],
        ['默认与行为', '人设的自动绑定与通知偏好。', [defaults]],
    ]);
    const foldout = fold('兼容管理：切换、改名、头像、默认和关联', [compatibility]);
    foldout.id = 'cw-persona-compat';
    const ownPanel = node('section', '');
    root.replaceChildren(ownPanel, foldout);
    mountPersonaPanel(ownPanel, { api: createPersonaProfileBridge(), compatibility: foldout });
}

function organizeWorldbook() {
    const root=q('#WorldInfo');
    if(!root)return;
    const compatibility=fold('兼容管理：绑定、导入、删除及高级激活规则', [...root.children]);
    compatibility.id='cw-world-compat';
    const ownPanel=node('section','');
    root.replaceChildren(ownPanel,compatibility);
    mountWorldbookPanel(ownPanel,{api:createWorldbookBridge(),compatibility});
}

export function setupWorkspace({ button, nativeClick, inspector }) {
    organizeAppearance();
    organizeModel();
    organizeExtensions();
    organizePersona(button);
    organizeWorldbook();
    setupModelCapabilities();

    const auxiliary = [['floatingPrompt', 'ANClose', '作者注释'], ['cfgConfig', 'CFGClose', 'CFG 设置'], ['logprobsViewer', 'logprobsViewerClose', '词元概率']];
    for (const [id, closeId, label] of auxiliary) {
        const panel = q(`#${id}`), close = q(`#${closeId}`);
        panel.setAttribute('role', 'dialog');
        panel.setAttribute('aria-label', label);
        close.classList.add('cw-aux-close');
        close.setAttribute('role', 'button');
        close.setAttribute('aria-label', `关闭${label}`);
        close.tabIndex = 0;
        close.addEventListener('keydown', event => {
            if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); close.click(); }
        });
    }

    inspector.register('drawing', {
        panel: q('#courtyard-tools'), label: '为本条配图', title: '为本条配图',
        icon: 'image',
    });

    const strip = node('div', 'cw-conversation-actions');
    strip.setAttribute('aria-label', '当前聊天操作');
    for (const [label, image, selector] of [['续写', 'arrow-right', '#option_continue'], ['重写回复', 'rotate', '#option_regenerate']]) {
        const action = button(label, image, () => nativeClick(selector));
        action.dataset.chatAction = '';
        strip.append(action);
    }
    const story = node('details', 'cw-story-menu');
    story.append(node('summary', '', '剧情工具'));
    const storyActions = node('div', 'cw-story-actions cw-flyout');
    for (const [label, image, selector] of [['作者注释', 'pencil', '#option_toggle_AN'], ['保存检查点', 'save', '#option_new_bookmark'], ['代写我的回复', 'user-round', '#option_impersonate'], ['管理消息', 'settings', '#option_delete_mes'], ['返回上级聊天', 'arrow-right', '#option_back_to_main']]) {
        const action = button(label, image, () => { story.open = false; nativeClick(selector); });
        action.dataset.chatAction = '';
        action.dataset.nativeTarget = selector;
        storyActions.append(action);
    }
    story.append(storyActions);
    strip.append(story);
    q('#send_form').before(strip);
    document.addEventListener('click', event => {
        if (!story.contains(event.target)) story.open = false;
    });
    onLayerEscape(85, () => {
        const floating = auxiliary.find(([id]) => q('#' + id).offsetHeight);
        if (floating) { q('#' + floating[1]).click(); return true; }
        if (!story.open) return false;
        story.open = false;
        story.querySelector('summary').focus({ preventScroll: true });
        return true;
    });
    const syncActions = () => {
        const ctx = getContext();
        const disabled = !(ctx.characterId !== undefined || ctx.groupId) || isGenerating();
        strip.querySelectorAll('[data-chat-action]').forEach(el => {
            el.disabled = disabled;
            if (el.dataset.nativeTarget) {
                const target = q(el.dataset.nativeTarget);
                el.hidden = !target || getComputedStyle(target).display === 'none';
            }
        });
    };
    const ctx = getContext();
    for (const name of ['CHAT_CHANGED', 'GENERATION_STARTED', 'GENERATION_ENDED', 'GENERATION_STOPPED']) ctx.eventSource.on(ctx.eventTypes[name], syncActions);
    syncActions();
    q('#options_button').title = '其他聊天工具（常用操作已移到聊天页面）';
    document.body.classList.add('courtyard-workspace-v2');
}

