import { enterMotion } from './motion.js';

const escapeLayers = [];

export function onLayerEscape(order, close) {
    escapeLayers.push({ order, close });
    escapeLayers.sort((a, b) => b.order - a.order);
}

export function setupLayerKeys() {
    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog[open]')) return;
        // Chromium closes its picker as the default action. Keep this keydown
        // away from the upstream document handler that also closes the drawer.
        if (document.querySelector('select:open')) {
            event.stopPropagation();
            return;
        }
        if (document.querySelector('.select2-container--open')) return;
        if (!escapeLayers.some(({ close }) => close())) return;
        document.body.dataset.cwInput = 'keyboard';
        event.preventDefault();
        event.stopImmediatePropagation();
    }, true);

    onLayerEscape(75, () => {
        const fold = document.activeElement?.closest('.cw-inspector-content details[open], #cw-qq-binding details[open], .cw-setting-fold[open]');
        if (!fold) return false;
        fold.open = false;
        fold.querySelector('summary').focus({ preventScroll: true });
        return true;
    });
}

export function pageHeading({ button, label, close, backName = '返回工作区' }) {
    const root = document.createElement('header');
    root.className = 'cw-page-heading';
    const back = button('工作区', 'arrow-right', close, 'cw-back-home');
    back.setAttribute('aria-label', backName);
    back.title = backName;
    const copy = document.createElement('div');
    copy.className = 'cw-page-copy';
    const title = document.createElement('h2');
    title.textContent = label;
    copy.append(title);
    const actions = document.createElement('div');
    actions.className = 'cw-page-actions';
    root.append(back, copy, actions);
    return { root, back, actions };
}

export function setupInspector({ button, closePage, shell, actions }) {
    const tools = new Map();
    let current = '';
    const root = document.createElement('aside');
    root.id = 'cw-inspector';
    root.className = 'cw-inspector-shell';
    root.inert = true;
    root.setAttribute('aria-labelledby', 'cw-inspector-title');
    root.innerHTML = '<header class="cw-inspector-heading"><div><h2 id="cw-inspector-title"></h2></div></header><div class="cw-inspector-body"></div>';
    const content = root.querySelector('.cw-inspector-body');
    const close = button('收起右栏', 'x', () => dismiss(true), 'cw-inspector-close cw-drawing-close');
    root.querySelector('header').append(close);
    shell.append(root);
    const focus = target => target?.focus({ preventScroll: true });

    function dismiss(restore = false) {
        if (!current) return false;
        const last = tools.get(current);
        last.toggle.setAttribute('aria-expanded', 'false');
        current = '';
        root.inert = true;
        delete shell.dataset.cwInspectorOpen;
        if (restore) focus(last.toggle);
        return true;
    }

    function select(key, fromControl = false) {
        if (current === key) return;
        const entry = tools.get(key);
        if (document.body.classList.contains('courtyard-focus')) document.querySelector('#cw-focus').click();
        closePage();
        document.dispatchEvent(new CustomEvent('cw:panel-open', { detail: 'inspector' }));
        const alreadyOpen = Boolean(current);
        current = key;
        root.dataset.cwTool = key;
        root.querySelector('h2').textContent = entry.title;
        close.title = '收起' + entry.label;
        close.setAttribute('aria-label', close.title);
        for (const [name, item] of tools) {
            item.panel.hidden = name !== key;
            item.toggle.setAttribute('aria-expanded', String(name === key));
        }
        root.inert = false;
        shell.dataset.cwInspectorOpen = '';
        content.scrollTop = 0;
        if (alreadyOpen) enterMotion(entry.panel, 'swap');
        if (fromControl) focus(close);
        entry.onOpen?.();
    }

    function register(key, { panel, label, title, icon, onOpen }) {
        const toggle = button(label, icon, () => current === key ? dismiss(true) : select(key, true), 'cw-inspector-tab');
        toggle.id = 'cw-' + key + '-toggle';
        toggle.dataset.cwInspector = key;
        toggle.setAttribute('aria-controls', root.id);
        toggle.setAttribute('aria-expanded', 'false');
        toggle.setAttribute('aria-label', title);
        toggle.title = '右侧 · ' + title;
        panel.classList.add('cw-inspector-content');
        panel.hidden = true;
        tools.set(key, { panel, label, title, toggle, onOpen });
        actions.append(toggle);
        content.append(panel);
        return { open: () => select(key), isOpen: () => current === key };
    }

    document.addEventListener('cw:panel-open', event => { if (event.detail !== 'inspector') dismiss(); });
    onLayerEscape(40, () => dismiss(true));
    return { register, dismiss };
}

