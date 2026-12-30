// Local DOM adapter for bilalgursen/liquid-glass. Controls keep their native hit areas,
// names, focus and click handlers. All canvases share the engine's single WebGL2 context.
import { getGlassEngineAsync, stepSpring, SPRINGS, clamp, smooth, lerp, mixRgb } from './vendor/liquid-glass.js';

const buttons = [
    '.cw-back-home', '.cw-panel-toolbar .cw-button', '.cw-preset-form .cw-primary', '.cw-preset-row .cw-button',
    '.cw-home-actions button', '.cw-recent-open', '.cw-conversation-actions .cw-button',
    '.cw-qq-start .cw-primary', '.cw-qq-login-actions button', '#cw-qq-chat-actions button', '#cw-qq-account > summary', '#cw-model-toggle', '.cw-header-actions > button:not(.cw-back-home)',
    '.cw-check-model', '.cw-agy-refresh', '.cw-agy-login', '.cw-codex-login', '.cw-codex-account-actions .cw-button',
    '.cw-ds-save-btn', '.cw-ds-toggle-vis', '.cw-ds-model-chip',
    '.cw-drawing-refresh button', '.cw-drawing-result-heading a.cw-button',
    '#cw-inspector .cw-primary', '#cw-memory-panel .cw-primary', '.cw-memory-actions button', '.cw-speech-hold',
    '.cw-drawing-submit button', '.cw-drawing-output .cw-button', '.cw-drawing-draft-actions button',
    '.cw-compare-actions button', '.cw-compare-head-actions button',
    '.cw-library-filters button', '.cw-task-tools button',
    '#cw-qq-save', '#cw-qq-settings .cw-qq-settings-footer button', '#cw-qq-page .cw-qq-sync',
    '#cw-send-image', '#send_but',
    '.cw-mm-actions button', '.cw-mm-drawing-actions button', '.cw-mm-provider-actions button',
    '.cw-mm-card .cw-inline-actions .cw-button', '.cw-mm-bundle-dl', '.cw-mm-mini-dl', '.cw-diag-btn',
    '.cw-space-actions .cw-primary',
    '.cw-tauri-controls > button',
].join(',');
const segments = '.cw-inspector-actions,.cw-mode-switch,.cw-qq-filters,.cw-drawing-engines,.cw-drawing-variants,.cw-drawing-sizes,.cw-drawing-sizes-hd,.cw-task-tabs,.cw-settings-nav';
const markers = '.cw-nav-selection,.cw-pill-indicator,.cw-segment-lens';
const selected = 'button:is([aria-pressed=true],[aria-expanded=true],[aria-selected=true])';
const white = [1, 1, 1];
const spring = (x = 0) => ({ x, v: 0 });
const quiet = matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active), (prefers-reduced-transparency: reduce)');

function canvasView(kind) {
    const canvas = document.createElement('canvas');
    canvas.className = 'cw-liquid-' + kind;
    canvas.setAttribute('aria-hidden', 'true');
    return { canvas, ctx: canvas.getContext('2d'), dirty: true, visible: false, intersecting: false };
}

function isHostHidden(host) {
    if (!host?.isConnected) return true;
    if (host.closest('[hidden], [inert], .cw-page-leaving, [popover]:not(:popover-open)')) return true;
    const closedDetails = host.closest('details:not([open])');
    if (closedDetails && !host.closest('summary')) return true;
    const body = document.body;
    if (body.matches('.cw-native-page-open, .cw-workbench-open, .cw-qq-open') && host.closest('#sheld')) return true;
    if (host.closest('#cw-inspector') && !document.getElementById('sheld')?.hasAttribute('data-cw-inspector-open')) return true;
    if (host.closest('#cw-qq-settings') && !document.getElementById('cw-qq-page')?.classList.contains('cw-qq-settings-open')) return true;
    return false;
}

// Press and hover are independent: the shell grows before the label, then both
// settle at their own rate. Geometry is sampled on resize, never in a pointer loop.
function buttonView(engine, host, parentSignal, { colorCache, getThemeRev, isLegacy }) {
    const view = canvasView('button');
    const listeners = new AbortController();
    const signal = AbortSignal.any([parentSignal, listeners.signal]);
    const marker = host.matches(markers);
    const split = host.matches('.cw-check-model');
    const tinted = host.matches('.cw-primary,#send_but,.cw-home-actions button:first-child,.cw-nav-selection');
    const x = spring(), y = spring(), press = spring(), drop = spring(split ? 1 : 0);
    let w, h, surface, color, r, left, top, hover = false, busy = false, joined = false;
    let drawnVisible = false;
    let lastDisabled = Boolean(host.disabled);
    let lastGeomKey = '', lastToneRaw = null, lastAccentRaw = null, lastClassName = null, lastParent = null, lastThemeRev = -1, hasStyle = false;
    const wake = () => { view.dirty = true; engine.wake(); };
    function hide() {
        const wasVisible = view.visible;
        view.visible = false;
        drawnVisible = false;
        lastGeomKey = '';
        hover = false;
        if (!host.isConnected && host.hasAttribute('data-liquid')) host.removeAttribute('data-liquid');
        if (wasVisible) engine.wake();
    }
    const resolveColor = raw => {
        if (colorCache.has(raw)) return colorCache.get(raw);
        const parsed = engine.resolveColor(raw).slice(0, 3);
        colorCache.set(raw, parsed);
        return parsed;
    };
    function applyStyle(css) {
        const rawTone = css.getPropertyValue('--cw-tone').trim();
        const rawAccent = tinted ? css.getPropertyValue('--cw-accent').trim() : '';
        const changed = !hasStyle || rawTone !== lastToneRaw || rawAccent !== lastAccentRaw;
        if (changed) {
            lastToneRaw = rawTone;
            lastAccentRaw = rawAccent;
            const tone = resolveColor(rawTone);
            surface = mixRgb(white, tone, marker ? .29 : .16);
            color = tinted ? resolveColor(rawAccent) : surface;
            hasStyle = true;
        }
        lastThemeRev = getThemeRev();
        lastClassName = host.className;
        lastParent = host.parentElement;
        return changed;
    }
    function read(force = false, { themeChanged = false, geom = null } = {}) {
        if (!host.isConnected || (!force && !view.visible && !view.intersecting)) return false;
        if (isLegacy()) {
            if (isHostHidden(host)) { hide(); return false; }
            const nextW = host.offsetWidth;
            const nextH = host.offsetHeight;
            if (!nextW || !nextH) { hide(); return false; }
            r = host.getBoundingClientRect();
            w = nextW;
            h = nextH;
            left = host.clientLeft;
            top = host.clientTop;
            const css = getComputedStyle(host);
            const tone = engine.resolveColor(css.getPropertyValue('--cw-tone').trim()).slice(0, 3);
            surface = mixRgb(white, tone, marker ? .29 : .16);
            color = tinted ? engine.resolveColor(css.getPropertyValue('--cw-accent').trim()).slice(0, 3) : surface;
            view.visible = true;
            drawnVisible = true;
            wake();
            return true;
        }
        if (isHostHidden(host)) {
            hide();
            return false;
        }
        const nextW = geom ? geom.w : host.offsetWidth;
        const nextH = geom ? geom.h : host.offsetHeight;
        if (!nextW || !nextH) {
            hide();
            return false;
        }
        const nextR = geom ? geom.r : host.getBoundingClientRect();
        const nextLeft = geom ? geom.left : host.clientLeft;
        const nextTop = geom ? geom.top : host.clientTop;
        const geomKey = `${nextW}:${nextH}:${nextLeft}:${nextTop}:${Math.round(nextR.x * 2)}:${Math.round(nextR.y * 2)}:${Math.round(nextR.width * 2)}:${Math.round(nextR.height * 2)}`;
        const wasDrawn = drawnVisible && view.visible && host.hasAttribute('data-liquid');
        const geomChanged = geomKey !== lastGeomKey;
        const needStyle = themeChanged || !hasStyle || lastThemeRev !== getThemeRev() || host.className !== lastClassName || (marker && host.parentElement !== lastParent);
        if (!needStyle && !geomChanged && wasDrawn) return false;
        r = nextR;
        w = nextW;
        h = nextH;
        left = nextLeft;
        top = nextTop;
        view._cx = r.x + r.width / 2;
        view._cy = r.y + r.height / 2;
        view._reach = marker || lastDisabled ? 0 : Math.max(w, h) * 0.5 + 96;
        lastGeomKey = geomKey;
        let styleChanged = false;
        if (needStyle) {
            styleChanged = applyStyle(getComputedStyle(host));
        }
        view.visible = true;
        drawnVisible = true;
        if (geomChanged || styleChanged || !wasDrawn || themeChanged) {
            if (force) view.intersecting = true;
            wake();
            return true;
        }
        return false;
    }
    function sampleGeom() {
        if (isHostHidden(host)) return { w: 0, h: 0 };
        const nextW = host.offsetWidth;
        const nextH = host.offsetHeight;
        if (!nextW || !nextH) return { w: 0, h: 0 };
        return { w: nextW, h: nextH, left: host.clientLeft, top: host.clientTop, r: host.getBoundingClientRect() };
    }
    function invalidateStyle() {
        hasStyle = false;
        lastGeomKey = '';
    }
    function sync(forceWake = false) {
        const wasBusy = busy;
        const wasJoined = joined;
        const wasDisabled = lastDisabled;
        const wasConnected = view.canvas.isConnected;
        busy = host.getAttribute('aria-busy') === 'true';
        joined = busy || host.dataset.check === 'ok';
        lastDisabled = Boolean(host.disabled);
        const interactive = !marker && (!lastDisabled || busy);
        view.button = interactive;
        view.pull = interactive;
        if (w && h) view._reach = interactive ? Math.max(w, h) * 0.5 + 96 : 0;
        if (wasBusy && !busy && joined && view.visible) engine.light(view);
        if (lastDisabled) hover = false;
        if (!wasConnected && host.isConnected) host.append(view.canvas);
        if (isLegacy() || forceWake || wasBusy !== busy || wasJoined !== joined || wasDisabled !== lastDisabled || !wasConnected) {
            wake();
        }
    }
    Object.assign(view, {
        // A selection sits behind its own real button. It must not merge with
        // adjacent actions or intercept any press, especially when sliding.
        button: !marker, pull: !marker, choices: false, grow: 1, read, hide, sampleGeom, invalidateStyle, sync,
        isHostConnected: () => host.isConnected,
        dispose: () => listeners.abort(),
        step(dt) {
            if (marker || !view.visible) return false;
            const down = view.held || host.hasAttribute('data-cw-key-press');
            const target = hover || down ? 1 : 0;
            const a = stepSpring(x, target, SPRINGS.hoverX, dt);
            const b = stepSpring(y, target, SPRINGS.hoverY, dt);
            const c = stepSpring(press, down ? 1 : 0, SPRINGS.press, dt);
            const d = split && stepSpring(drop, joined || down ? 0 : 1, joined || down ? SPRINGS.dropletIn : SPRINGS.dropletOut, dt);
            view.grow = 1 + .017 * x.x + .027 * press.x;
            return a || b || c || d;
        },
        lens() {
            if (!w || !h) return null;
            const p = clamp(press.x);
            const hy = h * (.5 + .064 * y.x + .027 * p);
            const t = clamp(drop.x, 0, 1.03);
            const cut = h * 1.22 * t;
            const pad = 8;
            const gap = w / 2 - h / 2;
            return {
                left: -pad - left, top: -pad - top,
                width: w + 2 * pad, height: h + pad + Math.ceil(.34 * h),
                cx: w / 2 + pad, cy: h / 2 + pad, unit: h / 120,
                hx: (w - cut) / 2 + h * (.048 * x.x + .017 * p), hy, radius: 999,
                bodyX: -cut / 2,
                droplet: t > .001 ? { x: gap, r: hy, k: h * .34 * smooth(0, .15, t) * (1 - smooth(.8, 1, t)) } : undefined,
                bevel: lerp(50, 62, p), shadow: lerp(.07, .124, p),
                shadowSoftness: lerp(20, 33, p), shadowOffset: lerp(10, 19, p),
                // Moving the mouse over chat must not relight every button on every frame.
                strength: 1, surface, color, edgeClear: .2,
                cursorLight: (!lastDisabled || busy) && (hover || view.held),
                pointerLight: !marker && (!lastDisabled || busy),
                screenX: r.x + r.width / 2, screenY: r.y + r.height / 2,
                scale: view.grow,
            };
        },
        drawn() { if (!host.hasAttribute('data-liquid')) host.dataset.liquid = split ? 'action' : tinted ? 'tinted' : 'clear'; },
        lost() { host.removeAttribute('data-liquid'); },
    });
    if (!marker) {
        host.addEventListener('pointerenter', () => { hover = !host.disabled; wake(); }, { signal });
        host.addEventListener('pointerleave', () => { hover = false; wake(); }, { signal });
        host.addEventListener('pointercancel', () => { hover = false; view.held = false; wake(); }, { signal });
        host.addEventListener('blur', () => { hover = false; view.held = false; wake(); }, { signal });
    }
    host.append(view.canvas);
    sync();
    return view;
}

// A single resting lens follows the selection. During travel, paint only labels into the
// refraction texture. No screenshots of chat, account surfaces or the desktop.
function bindSegments(host, engine, signal, watch) {
    const seat = engine && document.createElement('i');
    function place() {
        if (!seat) return;
        active = host.querySelector(selected);
        if (!active) { seat.remove(); return; }
        if (seat.parentNode !== active) {
            seat.className = 'cw-segment-lens';
            seat.setAttribute('aria-hidden', 'true');
            active.append(seat);
        }
        watch(seat, { fromMount: false });
    }
    const view = engine ? canvasView('track') : { visible: false };
    const icons = host.matches('.cw-inspector-actions');
    const isConfig = host.matches('.cw-config-tabs');
    const syncOverflow = () => {
        if (isConfig) host.toggleAttribute('data-native-scroll', host.scrollWidth > host.clientWidth + 1);
    };
    const resize = isConfig ? new ResizeObserver(syncOverflow) : null;
    if (resize) { resize.observe(host); syncOverflow(); }
    const x = spring(), width = spring(), lift = spring();
    let active = host.querySelector(selected), items = [], aim, box, held, dragging, hoverAt, base, left, top;
    let elapsed = 0;
    place();
    function stop() {
        if (!view.visible) return;
        engine.remove(view);
        view.visible = false;
        view.canvas.remove();
        host.removeAttribute('data-travel');
    }
    function measure() {
        box = host.getBoundingClientRect();
        left = host.clientLeft;
        top = host.clientTop;
        const sx = host.scrollLeft || 0;
        if (engine) base = mixRgb(white, engine.resolveColor(getComputedStyle(host).getPropertyValue('--cw-tone').trim()).slice(0, 3), .29);
        items = [...host.querySelectorAll(':scope > button')].filter(b => b.offsetWidth && !b.hidden).map(b => {
            const rect = b.getBoundingClientRect(), style = getComputedStyle(b);
            return { b, x: rect.left - box.left + sx + rect.width / 2, y: rect.top - box.top + rect.height / 2,
                w: rect.width, h: rect.height, label: b.innerText,
                font: style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily, color: style.color };
        });
    }
    function start(from, to) {
        measure();
        const origin = items.find(i => i.b === from);
        aim = items.find(i => i.b === to);
        if (!engine || !origin || !aim || Math.abs(origin.y - aim.y) > 4) return stop();
        if (!view.visible || !view.canvas.isConnected) {
            x.x = origin.x;
            width.x = origin.w;
            x.v = width.v = 0;
            lift.x = lift.v = 0;
            host.append(view.canvas);
            view.visible = true;
            engine.add(view);
        }
        elapsed = 0;
        view.dirty = true;
        engine.wake();
    }
    const pad = 12;
    function paint(back, front) {
        for (const item of items) {
            for (const ctx of [back, front]) {
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.font = item.font;
                ctx.fillStyle = item.color;
                ctx.fillText(item.label, item.x + pad, item.y + pad + 1, item.w - 4);
            }
        }
    }
    Object.assign(view, {
        choices: false,
        step(dt) {
            elapsed += dt;
            const tuning = dragging ? SPRINGS.drag : SPRINGS.slide;
            const a = stepSpring(x, dragging ? hoverAt : aim.x, tuning, dt);
            const b = stepSpring(width, aim.w, tuning, dt);
            const c = stepSpring(lift, held || elapsed < .15 ? 1 : 0, SPRINGS.press, dt);
            if (!held && !a && !b && !c) { stop(); return false; }
            return a || b || c || elapsed < .15;
        },
        lens() {
            const p = clamp(lift.x), h = aim.h;
            return {
                left: -pad - left, top: -pad - top,
                width: box.width + 2 * pad, height: box.height + pad + h * .72,
                cx: pad + x.x, cy: pad + aim.y, unit: h / 96,
                hx: width.x / 2 + p * 3 + Math.min(7, Math.abs(x.v) * .008),
                hy: h * (.5 + .15 * p), radius: 999, bodyX: 0, bevel: lerp(42, 53, p),
                shadow: lerp(.055, .146, p), shadowSoftness: lerp(16, 29, p), shadowOffset: lerp(7, 18, p),
                strength: 1, color: base, surface: base, edgeClear: 0,
                refraction: icons ? undefined : { paint, refract: lerp(.4, 29, p), magnify: .115 * p,
                    dispersion: .12 * p, blurCenter: .06, blurEdge: 1.65, frost: 1 - p },
                cursorLight: true, pointerLight: true, screenX: box.left + x.x, screenY: box.top + aim.y,
            };
        },
        drawn() { if (!host.hasAttribute('data-travel')) host.dataset.travel = ''; },
        lost: stop,
    });
    const changes = new MutationObserver(() => {
        const next = host.querySelector(selected);
        if (next !== active) {
            if (engine && active && next && host.offsetWidth && !document.hidden) start(active, next);
            else stop();
            active = next;
        }
        place(); if (isConfig) syncOverflow();
    });
    changes.observe(host, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-pressed', 'aria-expanded', 'aria-selected'] });
    // Inspector tools open and close panels, so only exclusive choices accept drag.
    if (!icons) {
        host.addEventListener('pointerdown', e => {
            const b = e.target.closest('button:enabled');
            if (!b || !e.isPrimary || e.button !== 0) return;
            // On overflow the OS owns touch scrolling; a stationary tap remains a native button click.
            if (e.pointerType === 'touch' && isConfig && host.scrollWidth > host.clientWidth + 1) return;
            active = host.querySelector(selected) || b;
            measure();
            if (items.length < 2) return;
            held = { id: e.pointerId, at: e.clientX, y: e.clientY, b };
            start(active, b);
        }, { signal });
        host.addEventListener('pointermove', e => {
            if (held?.id !== e.pointerId || !items.length) return;
            if (!dragging && (Math.abs(e.clientX - held.at) < 4 || (isConfig && e.pointerType === 'touch'
                    && Math.abs(e.clientX - held.at) <= Math.abs(e.clientY - held.y)))) return;
            if (!dragging) {
                try { held.b.setPointerCapture(e.pointerId); } catch {}
            }
            dragging = true;
            const sx = host.scrollLeft || 0;
            hoverAt = clamp(e.clientX - box.left + sx, items[0].x, items.at(-1).x);
            aim = items.reduce((a, b) => Math.abs(a.x - hoverAt) < Math.abs(b.x - hoverAt) ? a : b);
            if (engine) engine.wake();
            else for (const item of items) item.b.toggleAttribute('data-drag-over', item === aim);
        }, { signal });
        const release = e => {
            if (!held || (e.pointerId != null && held.id !== e.pointerId)) return;
            const commit = dragging && e.type === 'pointerup' && e.clientY >= box.top - 12 && e.clientY <= box.bottom + 12
                && e.clientX >= box.left - 16 && e.clientX <= box.right + 16;
            const pick = commit && aim.b;
            aim?.b.removeAttribute('data-drag-over');
            if (dragging && e.type === 'pointerup') {
                // The captured native click belongs to the previous option.
                const heldId = held.id;
                const ignore = click => { if (click.isTrusted && click.pointerId === heldId) click.stopImmediatePropagation(); };
                host.addEventListener('click', ignore, true);
                setTimeout(() => host.removeEventListener('click', ignore, true), 0);
            }
            held = null;
            dragging = false;
            if (pick && pick !== active && !pick.disabled) {
                pick.click();
                const nextTab = isConfig && host.querySelector(selected);
                if (nextTab?.isConnected) nextTab.focus({ preventScroll: true });
            }
            const next = host.querySelector(selected);
            if (view.visible && next === active) start(active, next);
        };
        for (const event of ['pointerup','pointercancel','blur']) window.addEventListener(event, release, { signal, capture: event !== 'blur' });
    }
    signal.addEventListener('abort', () => { changes.disconnect(); resize?.disconnect(); if (isConfig) host.removeAttribute('data-native-scroll'); seat?.remove(); aim?.b.removeAttribute('data-drag-over'); stop(); });
}

export function setupLiquidControls({ buttonSelector = buttons, segmentSelector = segments, markerSelector = markers, dynamicHostSelectors = ['#cw-main-stage', '#cw-inspector', '#cw-qq-page', '#rm_api_block', '#sheld'], nativeControls = false } = {}) {
    // The renderer has no authority over native actions. Native callers opt into
    // their own DOM scopes and deliberately leave segment gestures to their owner.
    const body = document.body;
    const buttons = buttonSelector, segments = segmentSelector, markers = markerSelector;
    let current, lifetime, refreshSeq = 0, lastEnabled = null, pendingInit = false;
    const refresh = async () => {
        const enabled = !quiet.matches && !body.matches('.no-blur,.reduced-motion');
        if (enabled === lastEnabled && (lifetime || pendingInit)) return;
        lastEnabled = enabled;
        pendingInit = true;
        const seq = ++refreshSeq;
        const engine = enabled ? await getGlassEngineAsync() : null;
        if (seq !== refreshSeq) return;
        pendingInit = false;
        if (lifetime && current === engine) return;
        if (engine && !globalThis.__cwGlassReadyMs) globalThis.__cwGlassReadyMs = Math.round(performance.now());
        lifetime?.abort();
        current = engine;
        lifetime = new AbortController();
        const { signal } = lifetime;
        const views = new Map(), groups = new WeakSet(), colorCache = new Map();
        const isLegacy = () => globalThis.__cwLegacyLiquidControls === true;
        let themeRev = 0;
        const getThemeRev = () => themeRev;
        let batchFrame = 0;
        let batchForce = false;
        let batchTheme = false;
        let batchAll = false;
        const batchTargets = new Set();
        function runBatchRead() {
            batchFrame = 0;
            const force = batchForce;
            const themeChanged = batchTheme;
            const targets = batchAll ? [...views.values()] : [...batchTargets];
            batchAll = false;
            batchForce = false;
            batchTheme = false;
            batchTargets.clear();
            // Phase 1: pure geometry reads (prevents layout/style interleaving across controls).
            const snapshots = [];
            for (const view of targets) {
                if (!view.isHostConnected?.()) continue;
                if (!force && !view.visible && !view.intersecting && !themeChanged) continue;
                const geom = view.sampleGeom?.();
                if (!geom) continue;
                snapshots.push([view, geom]);
            }
            // Phase 2: dirty-checked updates and conditional style reads.
            for (const [view, geom] of snapshots) {
                if (!geom.w || !geom.h) {
                    view.hide?.();
                    continue;
                }
                view.read(force, { themeChanged, geom });
            }
        }
        function scheduleBatchRead({ force = false, themeChanged = false, view = null } = {}) {
            if (isLegacy()) {
                if (view) view.read(force, { themeChanged });
                else views.forEach(v => { if (force || v.visible) v.read(force, { themeChanged }); });
                return;
            }
            if (force) batchForce = true;
            if (themeChanged) batchTheme = true;
            // A forced read of one control must not rescan every panel. A full pass
            // requested by a panel/theme change still wins over later resize events.
            if (!view) batchAll = true;
            else if (!batchAll) batchTargets.add(view);
            if (!batchFrame) batchFrame = requestAnimationFrame(runBatchRead);
        }
        let settleTimer = 0;
        function scheduleSettledRead(delayMs = 280) {
            clearTimeout(settleTimer);
            settleTimer = setTimeout(() => {
                settleTimer = 0;
                scheduleBatchRead({ force: true });
            }, delayMs);
        }
        const resize = new ResizeObserver(entries => {
            if (isLegacy()) {
                for (const { target } of entries) views.get(target)?.read();
                return;
            }
            for (const { target } of entries) {
                const view = views.get(target);
                if (view) scheduleBatchRead({ view });
            }
        });
        const visibility = new IntersectionObserver(entries => {
            for (const { target, isIntersecting } of entries) {
                const view = views.get(target);
                if (!view) continue;
                if (!isIntersecting) {
                    // Guard against stale detach callbacks after reparenting markers (.cw-segment-lens / .cw-nav-selection / .cw-pill-indicator).
                    const rect = target.isConnected && !isHostHidden(target) ? target.getBoundingClientRect() : null;
                    const inView = Boolean(rect && rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth);
                    if (inView) {
                        view.intersecting = true;
                        scheduleBatchRead({ force: true, view });
                        continue;
                    }
                    view.intersecting = false;
                    view.hide?.();
                } else {
                    view.intersecting = true;
                    if (isLegacy()) {
                        view.visible = true;
                        view.read();
                    } else {
                        scheduleBatchRead({ force: true, view });
                    }
                }
            }
        });
        const state = new MutationObserver(records => {
            for (const target of new Set(records.map(r => r.target))) {
                const view = views.get(target);
                if (!view) continue;
                view.sync();
            }
        });
        const theme = new MutationObserver(() => {
            themeRev += 1;
            colorCache.clear();
            if (isLegacy()) views.forEach(v => { if (v.visible) v.read(); });
            else scheduleBatchRead({ force: true, themeChanged: true });
        });
        theme.observe(body, { attributes: true, attributeFilter: ['data-cw-provider'] });
        function watch(host, { fromMount = false } = {}) {
            if (!engine || !host) return;
            const existing = views.get(host);
            if (existing) {
                if (isLegacy()) {
                    existing.sync();
                    existing.read(true);
                    requestAnimationFrame(() => existing.read(true));
                } else if (!fromMount) {
                    visibility.unobserve(host);
                    visibility.observe(host);
                    existing.invalidateStyle?.();
                    existing.sync();
                    scheduleBatchRead({ force: true, view: existing });
                }
                return;
            }
            const view = buttonView(engine, host, signal, { colorCache, getThemeRev, isLegacy });
            views.set(host, view);
            engine.add(view);
            visibility.observe(host);
            resize.observe(host);
            if (view.button) state.observe(host, { childList: true, attributes: true, attributeFilter: ['disabled','aria-busy','data-check','data-cw-key-press'] });
            if (isLegacy()) requestAnimationFrame(() => view.read(true));
            else scheduleBatchRead({ force: true, view });
        }
        function mount(event) {
            for (const [host, view] of views) {
                if (host.isConnected) continue;
                visibility.unobserve(host);
                resize.unobserve(host);
                engine.remove(view);
                view.dispose();
                view.lost();
                view.canvas.remove();
                views.delete(host);
            }
            if (engine) {
                if (isLegacy()) {
                    document.querySelectorAll(buttons + ',' + markers).forEach(host => watch(host, { fromMount: false }));
                    for (const [host, view] of views) {
                        if (host.matches(markers) && host.isConnected) view.read(true);
                    }
                } else {
                    document.querySelectorAll(buttons + ',' + markers).forEach(host => watch(host, { fromMount: true }));
                    // New controls queue their own reads. Surface switches, subtabs,
                    // popovers, and nav submenu toggles move or reveal controls without a resize.
                    if (event && ['cw:panel-open', 'cw:subtab-changed', 'cw:nav-layout-changed', 'toggle'].includes(event.type)) {
                        scheduleBatchRead({ force: true });
                        scheduleSettledRead(event.type === 'toggle' ? 360 : 280);
                    }
                }
            }
            for (const group of document.querySelectorAll(segments)) {
                if (groups.has(group)) continue;
                bindSegments(group, engine, signal, watch);
                groups.add(group);
            }
            observeDynamicHosts();
        }
        // Watch dynamic controls in lazy-mounted workbench, inspector, QQ, and connections panels (rAF-coalesced).
        let dynamicMountFrame = 0;
        let dynamicNeedsFullRead = false;
        const scheduleDynamicMount = (needsFullRead = false) => {
            if (needsFullRead) dynamicNeedsFullRead = true;
            if (dynamicMountFrame) return;
            dynamicMountFrame = requestAnimationFrame(() => {
                dynamicMountFrame = 0;
                const full = dynamicNeedsFullRead;
                dynamicNeedsFullRead = false;
                mount();
                if (full) scheduleBatchRead({ force: true });
            });
        };
        const dynamicHosts = new WeakSet();
        const dynamicObs = new MutationObserver(records => {
            for (const r of records) {
                if (r.type === 'attributes') {
                    const target = r.target;
                    if (!(target instanceof Element)) continue;
                    if (target.hasAttribute('hidden') || target.hasAttribute('inert')) continue;
                    if (target.matches(buttons + ',' + segments + ',' + markers) || target.querySelector?.(buttons + ',' + segments)) {
                        scheduleDynamicMount(true);
                        return;
                    }
                    continue;
                }
                const parent = r.target instanceof Element ? r.target : null;
                if (nativeControls && [...r.removedNodes].some(node => node instanceof Element && (node.matches(buttons) || node.querySelector?.(buttons)))) scheduleDynamicMount(false);
                if (parent?.closest?.('[hidden], [inert]')) continue;
                for (const node of r.addedNodes) {
                    if (!(node instanceof Element)) continue;
                    if (node.classList.contains('cw-liquid-button') || node.classList.contains('cw-liquid-track') || node.classList.contains('cw-segment-lens')) continue;
                    if (node.matches(buttons + ',' + segments + ',' + markers) || node.querySelector?.(buttons + ',' + segments)) {
                        scheduleDynamicMount(false);
                        return;
                    }
                }
            }
        });
        function observeDynamicHosts() {
            for (const sel of dynamicHostSelectors) {
                const el = document.querySelector(sel);
                if (el && !dynamicHosts.has(el)) {
                    dynamicObs.observe(el, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'inert'] });
                    dynamicHosts.add(el);
                }
            }
        }
        mount();
        document.addEventListener('cw:pill-mounted', e => watch(e.target), { signal });
        document.addEventListener('cw:pill-settled', e => {
            const view = views.get(e.target);
            if (!view) { watch(e.target); return; }
            view.invalidateStyle?.();
            scheduleBatchRead({ force: true, view });
        }, { signal });
        document.addEventListener('cw:desktop-controls-mounted', mount, { signal });
        document.addEventListener('cw:panel-open', mount, { signal });
        document.addEventListener('cw:subtab-changed', mount, { signal });
        document.addEventListener('cw:nav-layout-changed', mount, { signal });
        document.addEventListener('cw:recent-chats-rendered', mount, { signal });
        document.addEventListener('toggle', e => {
            if (e.target instanceof Element && e.target.matches('details, [popover]')) mount(e);
        }, { signal, capture: true });
        document.addEventListener('transitionend', e => {
            if (!(e.target instanceof Element)) return;
            if (!['transform', 'scale', 'translate', 'opacity', 'block-size'].includes(e.propertyName)) return;
            if (e.target.matches('.drawer-content, .cw-workbench-page, #cw-qq-page, #cw-model-menu, #cw-inspector, #cw-qq-settings, .cw-flyout, .cw-nav-config, .cw-settings-pane')) {
                scheduleBatchRead({ force: true });
            }
        }, { signal });
        let scrollScanFrame = 0;
        const dirtyScrollContainers = new Set();
        document.addEventListener('scroll', event => {
            const target = event.target;
            if (!(target instanceof Element)) return;
            if (target.id === 'cw-qq-history') return;
            if (target.id === 'chat' && !body.classList.contains('cw-home')) return;
            dirtyScrollContainers.add(target);
            if (!scrollScanFrame) {
                scrollScanFrame = requestAnimationFrame(() => {
                    scrollScanFrame = 0;
                    const containers = [...dirtyScrollContainers];
                    dirtyScrollContainers.clear();
                    for (const [host, view] of views) {
                        if (!view.visible) continue;
                        for (const c of containers) {
                            if (c.contains(host)) { scheduleBatchRead({ force: false, view }); break; }
                        }
                    }
                });
            }
        }, { signal, capture: true, passive: true });
        window.addEventListener('resize', () => {
            if (isLegacy()) views.forEach(v => { if (v.visible) v.read(); });
            else scheduleBatchRead({ force: true });
        }, { signal, passive: true });
        signal.addEventListener('abort', () => {
            if (batchFrame) { cancelAnimationFrame(batchFrame); batchFrame = 0; }
            if (dynamicMountFrame) { cancelAnimationFrame(dynamicMountFrame); dynamicMountFrame = 0; }
            if (scrollScanFrame) { cancelAnimationFrame(scrollScanFrame); scrollScanFrame = 0; }
            dirtyScrollContainers.clear();
            clearTimeout(settleTimer);
            colorCache.clear();
            for (const observer of [state, visibility, resize, theme, dynamicObs]) observer.disconnect();
            for (const view of views.values()) {
                engine.remove(view);
                view.lost();
                view.canvas.remove();
            }
        });
    };
    quiet.addEventListener('change', refresh);
    new MutationObserver(refresh).observe(body, { attributes: true, attributeFilter: ['class'] });
    refresh();
}
