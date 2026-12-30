import { onLayerEscape } from './layers.js';
import { filterCommands } from './command-filter.js';
export { filterCommands };

/**
 * F6: Shortcut Command Palette (Ctrl+K / Meta+K).
 * - Never hijacks Chinese IME composition (`isComposing` / `keyCode === 229`).
 * - Reuses existing navigation & tool callbacks; never bypasses send/delete/paid confirmation flows.
 * - Restores exact focus on Escape or close.
 */
export function setupCommandPalette({ getCommands, getScope = () => 'chat', registerEscape = onLayerEscape,
  canOpen = () => true, canExecute = () => true, onBlocked = () => {}, trapFocus = false } = {}) {
  const overlay = document.createElement('div');
  overlay.id = 'cw-cmd-palette';
  overlay.className = 'cw-cmd-overlay';
  overlay.hidden = true;
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', '快捷命令面板');
  overlay.innerHTML = `
    <div class="cw-cmd-sheet">
      <div class="cw-cmd-head">
        <input type="search" class="cw-cmd-input" placeholder="搜索命令…" aria-label="搜索快捷命令" autocomplete="off">
        <span class="cw-cmd-scope"></span>
      </div>
      <ul class="cw-cmd-list" role="listbox" aria-label="可用命令"></ul>
      <p class="cw-cmd-foot">↑↓ 选择 · Enter 执行 · Esc 关闭</p>
    </div>
  `;
  document.body.append(overlay);

  const input = overlay.querySelector('.cw-cmd-input');
  const scopeBadge = overlay.querySelector('.cw-cmd-scope');
  const list = overlay.querySelector('.cw-cmd-list');

  const SCOPE_LABELS = { chat: '当前：酒馆聊天', qq: '当前：QQ 会话', workbench: '当前：工作台' };
  let isOpen = false;
  let activeIndex = 0;
  let visibleCommands = [];
  let previousFocus = null;

  function renderList() {
    const scope = getScope();
    scopeBadge.textContent = SCOPE_LABELS[scope] || scope;
    const all = typeof getCommands === 'function' ? getCommands() : [];
    visibleCommands = filterCommands(all, input.value, scope);
    if (activeIndex >= visibleCommands.length) activeIndex = Math.max(0, visibleCommands.length - 1);
    list.replaceChildren();
    if (!visibleCommands.length) {
      const empty = document.createElement('li');
      empty.className = 'cw-cmd-empty';
      empty.textContent = '没有匹配的快捷命令。';
      list.append(empty);
      return;
    }
    visibleCommands.forEach((cmd, idx) => {
      const li = document.createElement('li');
      li.className = 'cw-cmd-item';
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', String(idx === activeIndex));
      li.dataset.index = String(idx);
      const title = document.createElement('strong');
      title.textContent = cmd.title;
      const hint = document.createElement('span');
      hint.textContent = cmd.hint || '';
      li.append(title, hint);
      li.addEventListener('pointerenter', () => {
        activeIndex = idx;
        updateHighlight();
      });
      li.addEventListener('click', () => executeAt(idx));
      list.append(li);
    });
  }

  function updateHighlight() {
    for (const el of list.querySelectorAll('.cw-cmd-item')) {
      el.setAttribute('aria-selected', String(Number(el.dataset.index) === activeIndex));
    }
    list.querySelector('.cw-cmd-item[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }

  function open() {
    if (isOpen) return;
    if (!canOpen()) { onBlocked(); return; }
    previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    isOpen = true;
    overlay.hidden = false;
    input.value = '';
    activeIndex = 0;
    renderList();
    requestAnimationFrame(() => input.focus({ preventScroll: true }));
  }

  function close({ restoreFocus = true } = {}) {
    if (!isOpen) return;
    isOpen = false;
    overlay.hidden = true;
    if (restoreFocus && previousFocus?.isConnected) {
      previousFocus.focus({ preventScroll: true });
    }
    previousFocus = null;
  }

  function executeAt(idx) {
    const cmd = visibleCommands[idx];
    if (!cmd) return;
    if (!canExecute(cmd)) { close({ restoreFocus: true }); onBlocked(); return; }
    close({ restoreFocus: false });
    try { void cmd.run?.(); } catch {}
  }

  input.addEventListener('input', () => { activeIndex = 0; renderList(); });
  input.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (trapFocus && event.key === 'Tab') {
      // The search field is the only tab stop; Arrow/Enter operate the options.
      event.preventDefault(); input.focus({ preventScroll: true });
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (visibleCommands.length) activeIndex = (activeIndex + 1) % visibleCommands.length;
      updateHighlight();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (visibleCommands.length) activeIndex = (activeIndex - 1 + visibleCommands.length) % visibleCommands.length;
      updateHighlight();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      executeAt(activeIndex);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close({ restoreFocus: true });
    }
  });

  overlay.addEventListener('click', event => {
    if (event.target === overlay) close({ restoreFocus: true });
  });

  // Global non-conflicting Ctrl+K / Meta+K trigger (strictly skips IME composition).
  window.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229 || trapFocus && event.defaultPrevented) return;
    if (trapFocus && isOpen && event.key === 'Escape') {
      event.preventDefault(); close({ restoreFocus: true }); return;
    }
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      if (isOpen) close({ restoreFocus: true });
      else open();
    }
  });

  if (trapFocus) document.addEventListener('focusin', event => {
    if (isOpen && !overlay.contains(event.target)) input.focus({ preventScroll: true });
  });
  registerEscape(95, () => {
    if (!isOpen) return false;
    close({ restoreFocus: true });
    return true;
  });

  return { open, close, isOpen: () => isOpen };
}
