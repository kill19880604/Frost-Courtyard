// Tauri 2 desktop frameless window bridge and desktop-only host guard.
// Uses Frost Courtyard's shared Lucide icon stroke treatment and bilalgursen/liquid-glass controls.
import { createIcon } from './icons.js';

export function isStandaloneWebBlocked(win = globalThis) {
  const search = String(win?.location?.search || '');
  if (new URLSearchParams(search).has('qq-worker')) return false;
  if (win?.__TAURI_INTERNALS__?.invoke) return false;
  if (win?.__CW_ALLOW_STANDALONE_WEB__) return false;
  return true;
}

export function renderDesktopOnlyGate(doc = document) {
  if (!doc?.body) return;
  doc.title = '霜庭酒馆 · 请使用桌面应用';
  const preloader = doc.getElementById('preloader');
  if (preloader) preloader.remove();
  doc.body.className = 'cw-desktop-only-gate';
  doc.body.style.cssText = 'margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;box-sizing:border-box;font-family:"Microsoft YaHei UI",system-ui,sans-serif;background:radial-gradient(circle at 20% 15%,#eef4f8 0%,#dde7ef 52%,#d2dee9 100%);color:#1f343c;';
  doc.body.replaceChildren();
  const card = doc.createElement('main');
  card.style.cssText = 'max-width:460px;width:100%;padding:28px 30px;border-radius:22px;background:rgba(255,255,255,0.84);border:1px solid rgba(255,255,255,0.94);box-shadow:0 20px 56px rgba(34,60,64,0.12),inset 0 1px 0 rgba(255,255,255,0.96);backdrop-filter:blur(18px);';
  const h1 = doc.createElement('h1');
  h1.textContent = '霜庭酒馆网页版入口已取消';
  h1.style.cssText = 'margin:0 0 12px;font-size:20px;font-weight:700;letter-spacing:.01em;';
  const p1 = doc.createElement('p');
  p1.textContent = '本机酒馆已全面切换为 Windows 桌面应用，不再通过外部浏览器提供网页版入口。';
  p1.style.cssText = 'margin:0 0 10px;font-size:14px;line-height:1.7;color:#3d5560;';
  const p2 = doc.createElement('p');
  p2.textContent = '请关闭此标签页，双击桌面快捷方式「霜庭酒馆」或运行项目根目录的 Frost Courtyard.exe 打开应用。';
  p2.style.cssText = 'margin:0;font-size:13.5px;line-height:1.65;color:#546c77;';
  card.append(h1, p1, p2);
  doc.body.append(card);
}

async function tauriInvoke(cmd, args = {}, fallbackCmd = null) {
  const core = window.__TAURI_INTERNALS__;
  if (!core?.invoke) return null;
  try {
    return await core.invoke(cmd, args);
  } catch (err) {
    if (fallbackCmd) {
      try {
        return await core.invoke(fallbackCmd, { label: 'main', ...args });
      } catch (fallbackErr) {
        console.warn('[DesktopShell]', cmd, fallbackErr);
      }
    } else {
      console.warn('[DesktopShell]', cmd, err);
    }
    return null;
  }
}

function makeWindowButton(label, title, iconName, onClick, extraClass = '') {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = `cw-button cw-tauri-btn ${extraClass}`.trim();
  btn.setAttribute('aria-label', label);
  btn.title = title;
  btn.append(createIcon(iconName));
  btn.addEventListener('click', event => {
    event.stopPropagation();
    void onClick();
  });
  return btn;
}

export function isDesktopHost() {
  return Boolean(window.__TAURI_INTERNALS__?.invoke);
}

export function notifyDesktopReady() {
  return tauriInvoke('window_ready_handshake');
}

let closeBtnRef = null;
let desktopShellBackgroundActive = true;

function applyCloseButtonPrefs(closeToTray) {
  if (!closeBtnRef) return;
  const toTray = closeToTray !== false;
  const label = toTray ? '隐藏到系统托盘' : '关闭并退出霜庭酒馆';
  const title = toTray ? (desktopShellBackgroundActive?'最小化到系统托盘（QQ 后台继续运行）':'最小化到系统托盘') : '关闭并退出霜庭酒馆';
  closeBtnRef.setAttribute('aria-label', label);
  closeBtnRef.title = title;
  closeBtnRef.dataset.closeToTray = String(toTray);
}

export async function getDesktopPrefs() {
  const res = await tauriInvoke('get_desktop_prefs');
  const prefs = res && typeof res === 'object' ? res : { closeToTray: true };
  applyCloseButtonPrefs(prefs.closeToTray);
  return prefs;
}

export async function setDesktopCloseToTray(closeToTray) {
  const res = await tauriInvoke('set_close_to_tray', { closeToTray: Boolean(closeToTray) });
  const prefs = res && typeof res === 'object' ? res : { closeToTray: Boolean(closeToTray) };
  applyCloseButtonPrefs(prefs.closeToTray);
  document.dispatchEvent(new CustomEvent('cw:desktop-prefs-changed', { detail: prefs }));
  return prefs;
}

export function ensureDesktopService(serviceId, waitReady = true) {
  return tauriInvoke('ensure_service', { serviceId, waitReady });
}

export async function openExternalUrl(url) {
  if (!url || !/^https?:\/\//i.test(url)) return false;
  if (!isDesktopHost()) return false;
  await tauriInvoke('open_external', { url });
  return true;
}

export function setupDesktopShell({backgroundActive=true}={}) {
  if (!window.__TAURI_INTERNALS__?.invoke) return;
  if (document.querySelector('.cw-tauri-controls')) return;
  desktopShellBackgroundActive=backgroundActive;
  document.body.classList.add('cw-tauri-desktop');

  const controls = document.createElement('div');
  controls.className = 'cw-tauri-controls';
  controls.dataset.drawerKeepOpen = '';
  controls.setAttribute('role', 'group');
  controls.setAttribute('aria-label', '窗口控制');

  let maximized = false;
  const maxBtn = makeWindowButton('最大化窗口', '最大化 / 还原窗口', 'window-maximize', async () => {
    const res = await tauriInvoke('window_toggle_maximize', {}, 'plugin:window|toggle_maximize');
    if (typeof res === 'boolean') {
      updateMaxState(res);
    } else {
      await syncMaxState();
    }
  }, 'cw-tauri-max');

  function updateMaxState(next) {
    maximized = Boolean(next);
    maxBtn.setAttribute('aria-pressed', String(maximized));
    maxBtn.setAttribute('aria-label', maximized ? '还原窗口' : '最大化窗口');
    maxBtn.title = maximized ? '还原窗口' : '最大化窗口';
    const currentIcon = maxBtn.querySelector('.cw-icon');
    const replacement = createIcon(maximized ? 'window-restore' : 'window-maximize');
    if (currentIcon) currentIcon.replaceWith(replacement);
    else maxBtn.prepend(replacement);
  }

  async function syncMaxState() {
    const res = await tauriInvoke('window_is_maximized', {}, 'plugin:window|is_maximized');
    if (typeof res === 'boolean') updateMaxState(res);
  }

  const minBtn = makeWindowButton('最小化窗口', '最小化窗口', 'window-minus', () =>
    tauriInvoke('window_minimize', {}, 'plugin:window|minimize'), 'cw-tauri-min');

  const closeBtn = makeWindowButton('隐藏到系统托盘', backgroundActive?'最小化到系统托盘（QQ 后台继续运行）':'关闭本地只读候选', 'x', () =>
    tauriInvoke('window_close_to_tray', {}, 'plugin:window|hide'), 'cw-tauri-close');
  closeBtnRef = closeBtn;

  controls.append(minBtn, maxBtn, closeBtn);
  document.body.append(controls);
  document.dispatchEvent(new CustomEvent('cw:desktop-controls-mounted'));
  void syncMaxState();
  void getDesktopPrefs();

  window.addEventListener('focus', () => { void getDesktopPrefs(); }, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void getDesktopPrefs();
  });
  document.addEventListener('cw:desktop-prefs-changed', event => {
    applyCloseButtonPrefs(event.detail?.closeToTray);
  });

  let resizeTimer;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => void syncMaxState(), 120);
  }, { passive: true });

  // Drag empty header bar space to move window; double-click empty bar space to toggle maximize.
  document.addEventListener('mousedown', event => {
    if (event.button !== 0) return;
    const bar = event.target.closest('#courtyard-header, .cw-page-heading, .cw-panel-toolbar, .cw-workbench-heading');
    if (!bar) return;
    if (event.target.closest('button, a, input, select, textarea, summary, label, details, [role="button"], .cw-tauri-controls')) return;
    event.preventDefault();
    if (event.detail === 2) {
      void tauriInvoke('window_toggle_maximize', {}, 'plugin:window|toggle_maximize').then(res => {
        if (typeof res === 'boolean') updateMaxState(res);
        else void syncMaxState();
      });
    } else {
      void tauriInvoke('window_start_dragging', {}, 'plugin:window|start_dragging');
    }
  });
}
