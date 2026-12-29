import { createIcon } from './icons.js';
import { closeCurrentChat } from '/script.js';
import { getContext } from '/scripts/extensions.js';
import { connectionState } from './connection-state.js';
import { agySelection } from './model-catalog.js';
import { transitionPage } from './motion.js';

function homeStatus(ctx) {
    const model = ctx.extensionSettings.courtyardWorkspace?.agyModel;
    return model ? 'Antigravity · ' + agySelection(model).name : connectionState(ctx).text;
}
import { setupRecentRail } from './recent-rail.js';

function setClass(el, name, enabled) {
    if (!el) return;
    const want = Boolean(enabled);
    if (el.classList.contains(name) !== want) el.classList.toggle(name, want);
}

function improveWelcome(root) {
    const panels = root.matches?.('.welcomePanel') ? [root] : root.querySelectorAll('.welcomePanel');
    for (const panel of panels) {
        if (panel.classList.contains('cw-home-layout')) continue;
        panel.classList.add('cw-home-layout');
        setClass(document.body, 'cw-home', true);
        const intro = document.createElement('section');
        intro.className = 'cw-home-intro';
        intro.innerHTML = '<div><h1>欢迎回到霜庭</h1><p>继续熟悉的对话，也为下一段故事留一点想象。</p><div class="cw-home-actions"></div></div><div class="cw-home-emblem" aria-hidden="true"><span></span></div>';
        intro.querySelector('.cw-home-emblem').append(createIcon('courtyard'));
        for (const [label, target, icon] of [['选择角色', '#rightNavDrawerIcon', 'book-open'], ['连接与模型', '#API-status-top', 'settings']]) {
            const action = document.createElement('button');
            action.type = 'button';
            action.className = 'cw-button';
            action.append(createIcon(icon), Object.assign(document.createElement('span'), { textContent: label }));
            action.addEventListener('click', () => document.querySelector(target).click());
            intro.querySelector('.cw-home-actions').append(action);
        }
        const recents = document.createElement('section');
        recents.className = 'cw-home-recents';
        recents.append(...[...panel.children]);
        const resources = document.createElement('details');
        resources.className = 'cw-resources';
        const summary = document.createElement('summary');
        summary.textContent = '帮助与版本';
        resources.append(summary, ...recents.querySelectorAll('.welcomeHeaderVersionDisplay, .welcomeShortcuts a'));
        recents.querySelector('.welcomeShortcutsSeparator')?.remove();
        const titleTools = recents.querySelector('.welcomeHeaderTitle');
        if (titleTools) recents.querySelector('.welcomeHeader')?.append(titleTools);
        for (const action of recents.querySelectorAll('.welcomeHeaderTitle .mes_button')) {
            action.tabIndex = 0;
            action.setAttribute('role', 'button');
            action.setAttribute('aria-label', action.title);
            action.addEventListener('keydown', event => {
                if (!['Enter', ' '].includes(event.key)) return;
                event.preventDefault();
                event.stopPropagation();
                action.click();
            });
        }
        const shortcuts = document.createElement('div');
        shortcuts.className = 'cw-home-keys';
        shortcuts.setAttribute('aria-label', '键盘快捷操作');
        shortcuts.innerHTML = '<span><kbd>Enter</kbd>发送</span><span><kbd>Shift + Enter</kbd>换行</span><span><kbd>Esc</kbd>收起工具</span>';
        shortcuts.append(resources);
        recents.append(shortcuts);
        const guide = document.createElement('aside');
        guide.className = 'cw-home-guide';
        guide.setAttribute('aria-label', '创作指引');
        guide.innerHTML = '<h2>常用操作</h2><button type="button" class="cw-home-connection" title="连接与模型"></button>';
        panel.replaceChildren(intro, recents, guide);
        const connection = guide.querySelector('.cw-home-connection');
        connection.textContent = homeStatus(getContext());
        connection.addEventListener('click', () => document.querySelector('#API-status-top').click());
        document.dispatchEvent(new CustomEvent('cw:recent-chats-rendered', { detail: panel }));
    }
}

export function improveRecentChats(root = document) {
    improveWelcome(root);
    const selector = '.recentChat .chatMessage, .select_chat_block_mes';
    const previews = root.matches?.(selector) ? [root] : root.querySelectorAll(selector);
    for (const preview of previews) {
        if (!/^<details>\s*<summary>Tool calls:/.test(preview.textContent.trim())) continue;
        preview.textContent = '';
        preview.removeAttribute('title');
    }
    const rows = root.matches?.('.recentChat') ? [root] : root.querySelectorAll('.recentChat');
    const populated = new Set();
    for (const row of rows) {
        if (row.querySelector('.cw-recent-open')) continue;
        const preview = row.querySelector('.chatMessage');
        if (/^\[.* sends a picture that contains:/.test(preview.textContent.trim())) preview.textContent = '场景配图';
        const open = document.createElement('button');
        open.type = 'button';
        open.className = 'cw-button cw-recent-open';
        open.title = '打开这条聊天记录';
        const label = document.createElement('span');
        label.textContent = '继续聊天';
        open.append(label, createIcon('arrow-right'));
        // Let the click bubble to the existing native chat-opening handler.
        row.querySelector('.recentChatInfo').append(open);
        populated.add(row.closest('.welcomePanel'));
    }
    for (const panel of populated) if (panel) document.dispatchEvent(new CustomEvent('cw:recent-chats-rendered', { detail: panel }));
}

// Reparent the live controls once; their native state and handlers stay attached.
export function setupStudio({ button, closePanel }) {
    const q = selector => document.querySelector(selector);
    document.body.classList.add('courtyard-studio');
    const activeBeforeMove = document.activeElement;
    const sheldEl = q('#sheld');
    const keepFocus = activeBeforeMove && sheldEl?.contains(activeBeforeMove);
    const selStart = keepFocus && typeof activeBeforeMove.selectionStart === 'number' ? activeBeforeMove.selectionStart : null;
    const selEnd = keepFocus && typeof activeBeforeMove.selectionEnd === 'number' ? activeBeforeMove.selectionEnd : null;
    const stage = document.createElement('main');
    stage.id = 'cw-main-stage';
    stage.setAttribute('aria-label', '聊天工作区');
    stage.append(sheldEl);
    document.body.append(stage);
    if (keepFocus && activeBeforeMove.isConnected) {
        activeBeforeMove.focus({ preventScroll: true });
        if (selStart !== null && selEnd !== null) {
            try { activeBeforeMove.setSelectionRange(selStart, selEnd); } catch {}
        }
    }

    const nav = q('#top-settings-holder');
    nav.setAttribute('role', 'navigation');
    nav.setAttribute('aria-label', '主导航');
    const brand = document.createElement('div');
    brand.className = 'cw-brand';
    const mark = document.createElement('span'); mark.className = 'cw-brand-emblem'; mark.append(createIcon('courtyard')); brand.append(mark);
    const name = document.createElement('div');
    name.innerHTML = '<strong>霜庭</strong><span>聊天与创作</span>';
    brand.append(name);
    nav.prepend(brand);
    const chat = button('聊天', 'book-open', () => {
        nav.scrollTop = 0;
        transitionPage(sheld, 'chat');
        closePanel(undefined, false);
        sheld.inert = false;
        document.dispatchEvent(new CustomEvent('cw:panel-open', { detail: 'chat' }));
        update();
        requestAnimationFrame(() => {
            if (document.body.classList.contains('cw-workbench-open') || document.body.classList.contains('cw-qq-open')) return;
            const ta = q('#send_textarea');
            if (ta && !ta.closest('[inert]')) ta.focus({ preventScroll: true });
        });
    }, 'cw-nav-chat');
    chat.id = 'cw-chat-home';
    chat.setAttribute('aria-label', '聊天工作区');
    const leave = button('工作区', 'arrow-right', async () => {
        if (await closeCurrentChat()) {
            closePanel(undefined, false);
            document.dispatchEvent(new CustomEvent('cw:panel-open', { detail: 'chat' }));
            q('#chat').scrollTop = 0;
        }
    }, 'cw-back-home');
    leave.id = 'cw-back-home';
    leave.title = '返回首页';
    leave.setAttribute('aria-label', '返回首页');
    q('#courtyard-header').prepend(leave);
    const inspectorActions = q('.cw-inspector-actions');
    const groups = [
        ['工作区', [chat, q('#rightNavHolder')]],
        ['对话配置', [q('#sys-settings-button'), q('#ai-config-button'), q('#advanced-formatting-button'), q('#WI-SP-button'), q('#persona-management-button')]],
        ['偏好', [q('#user-settings-button'), q('#extensions-settings-button')]],
    ];
    for (const [title, controls] of groups) {
        const group = document.createElement('div');
        group.className = 'cw-nav-group';
        group.setAttribute('role', 'group');
        group.setAttribute('aria-label', title);
        const label = document.createElement('span');
        label.className = 'cw-nav-group-label';
        label.textContent = title;
        group.append(label, ...controls);
        nav.append(group);
        for (const control of controls) {
            const target = control.matches('.drawer') ? control.querySelector('.drawer-icon') : control;
            target.classList.add('cw-nav-entry');
            target.title = target.getAttribute('aria-label') || target.textContent.trim();
        }
    }
    setupRecentRail(nav);
    for (const target of nav.querySelectorAll('.drawer-icon')) target.title = `打开${target.getAttribute('aria-label')}页面`;

    const sheld = q('#sheld');
    let updateFrame;
    const update = () => {
        updateFrame = 0;
        const panelOpen = Boolean(nav.querySelector('.drawer-content.openDrawer'));
        const utilityOpen = document.body.matches('.cw-qq-open, .cw-workbench-open');
        const otherPage = panelOpen || utilityOpen;
        if (!panelOpen) {
            if (stage.inert) stage.inert = false;
            setClass(document.body, 'cw-native-page-open', false);
            const scrim = q('#cw-panel-scrim');
            if (scrim && !scrim.hidden) scrim.hidden = true;
        }
        if (sheld.inert !== otherPage) sheld.inert = otherPage;
        const currentPage = otherPage ? 'false' : 'page';
        if (chat.getAttribute('aria-current') !== currentPage) chat.setAttribute('aria-current', currentPage);
        const ctx = getContext();
        const isHome = !(ctx.characterId !== undefined || ctx.groupId);
        if (leave.hidden !== isHome) leave.hidden = isHome;
        if (inspectorActions.hidden !== isHome) inspectorActions.hidden = isHome;
        setClass(nav, 'cw-nav-other-page', otherPage);
        setClass(document.body, 'cw-home', isHome && Boolean(q('.welcomePanel')));
        const status = q('.cw-home-connection');
        if (status) {
            const nextText = homeStatus(ctx);
            if (status.textContent !== nextText) status.textContent = nextText;
        }
    };
    const scheduleUpdate = () => { updateFrame ||= requestAnimationFrame(update); };
    const observer = new MutationObserver(records => {
        if (records.some(r => r.oldValue !== r.target.getAttribute('class'))) update();
    });
    observer.observe(document.body, { attributes: true, attributeFilter: ['class'], attributeOldValue: true });
    for (const panel of nav.querySelectorAll('.drawer-content')) observer.observe(panel, { attributes: true, attributeFilter: ['class'], attributeOldValue: true });
    const ctx = getContext();
    ctx.eventSource.on(ctx.eventTypes.CHAT_CHANGED, scheduleUpdate);
    ctx.eventSource.on(ctx.eventTypes.ONLINE_STATUS_CHANGED, scheduleUpdate);
    document.addEventListener('cw:panel-open', update);
    document.addEventListener('cw:connection-changed', scheduleUpdate);
    document.addEventListener('cw:models-loaded', scheduleUpdate);
    window.addEventListener('pagehide', () => { observer.disconnect(); cancelAnimationFrame(updateFrame); }, { once: true });
    document.addEventListener('error', event => {
        const audio = event.target.closest?.('audio');
        if (!audio?.closest('#chat') || audio.parentElement.querySelector('.cw-media-error')) return;
        const note = document.createElement('p');
        note.className = 'cw-media-error';
        note.setAttribute('role', 'status');
        note.textContent = '音频不可用。打开「语音」重新生成。';
        audio.after(note);
    }, true);
    update();
}
