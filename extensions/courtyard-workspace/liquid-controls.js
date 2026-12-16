// Local DOM adapter for bilalgursen/liquid-glass. Controls keep their native hit areas,
// names, focus and click handlers. All canvases share the engine's single WebGL2 context.
import { getGlassEngine, stepSpring, SPRINGS, clamp, smooth, lerp, mixRgb } from './vendor/liquid-glass.js';

const buttons = [
    '.cw-back-home', '.cw-panel-toolbar .cw-primary', '.cw-preset-form .cw-primary',
    '.cw-home-actions button', '.cw-qq-start .cw-primary', '.cw-qq-login-actions button', '#cw-qq-chat-actions button', '#cw-model-toggle', '.cw-header-actions > button:not(.cw-back-home)',
    '.cw-check-model', '.cw-agy-refresh', '.cw-drawing-refresh button', '#cw-inspector .cw-primary',
    '.cw-drawing-submit .cw-primary', '.cw-drawing-output .cw-primary', '.cw-drawing-draft-actions button', '#cw-qq-save',
    '#cw-qq-page .cw-qq-sync', '#cw-send-image', '#send_but',
].join(',');
const segments = '.cw-inspector-actions,.cw-mode-switch,.cw-qq-filters,.cw-drawing-engines,.cw-drawing-variants,.cw-drawing-sizes';
const markers = '.cw-nav-selection,.cw-pill-indicator,.cw-segment-lens';
const selected = 'button:is([aria-pressed=true],[aria-expanded=true])';
const white = [1, 1, 1];
const spring = (x = 0) => ({ x, v: 0 });
const quiet = matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active), (prefers-reduced-transparency: reduce)');

function canvasView(kind) {
    const canvas = document.createElement('canvas');
    canvas.className = 'cw-liquid-' + kind;
    canvas.setAttribute('aria-hidden', 'true');
    return { canvas, ctx: canvas.getContext('2d'), dirty: true, visible: false };
}

// Press and hover are independent: the shell grows before the label, then both
// settle at their own rate. Geometry is sampled on resize, never in a pointer loop.
function buttonView(engine, host, parentSignal) {
    const view = canvasView('button');
    const listeners = new AbortController();
    const signal = AbortSignal.any([parentSignal, listeners.signal]);
    const marker = host.matches(markers);
    const split = host.matches('.cw-check-model');
    const tinted = host.matches('.cw-primary,#send_but,.cw-home-actions button:first-child,.cw-nav-selection');
    const x = spring(), y = spring(), press = spring(), drop = spring(split ? 1 : 0);
    let w, h, surface, color, r, left, top, hover = false, busy = false, joined = false;
    const wake = () => { view.dirty = true; engine.wake(); };
    function read(force = false) {
        if (!host.isConnected || (!force && !view.visible)) return;
        const nextW = host.offsetWidth;
        const nextH = host.offsetHeight;
        if (!nextW || !nextH) return;
        r = host.getBoundingClientRect();
        w = nextW;
        h = nextH;
        left = host.clientLeft;
        top = host.clientTop;
        const css = getComputedStyle(host);
        const tone = engine.resolveColor(css.getPropertyValue('--cw-tone').trim()).slice(0, 3);
        surface = mixRgb(white, tone, marker ? .29 : .16);
        color = tinted ? engine.resolveColor(css.getPropertyValue('--cw-accent').trim()).slice(0, 3) : surface;
        if (force) view.visible = true;
        wake();
    }
    function sync() {
        const wasBusy = busy;
        busy = host.getAttribute('aria-busy') === 'true';
        joined = busy || host.dataset.check === 'ok';
        if (wasBusy && !busy && joined && view.visible) engine.light(view);
        if (host.disabled) hover = false;
        if (!view.canvas.isConnected && host.isConnected) host.append(view.canvas);
        wake();
    }
    Object.assign(view, {
        // A selection sits behind its own real button. It must not merge with
        // adjacent actions or intercept any press, especially when sliding.
        button: !marker, pull: !marker, choices: false, grow: 1, read, sync, dispose: () => listeners.abort(),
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
                strength: 1, surface, color, edgeClear: .2, cursorLight: hover || view.held, pointerLight: !marker,
                screenX: r.x + r.width / 2, screenY: r.y + r.height / 2,
                scale: view.grow,
            };
        },
        drawn() { if (!host.hasAttribute('data-liquid')) host.dataset.liquid = split ? 'action' : tinted ? 'tinted' : 'clear'; },
        lost() { host.removeAttribute('data-liquid'); },
    });
    if (!marker) host.addEventListener('pointerenter', () => { hover = !host.disabled; r = host.getBoundingClientRect(); wake(); }, { signal });
    if (!marker) host.addEventListener('pointerleave', () => { hover = false; wake(); }, { signal });
    host.append(view.canvas);
    sync();
    return view;
}

// A single resting lens follows the selection. During travel, paint only labels into the
// refraction texture. No screenshots of chat, account surfaces or the desktop.
function bindSegments(host, engine, signal, watch) {
    const seat = engine && document.createElement('i');
    function place() {
        if (!seat || seat.parentNode === active) return;
        if (!active) { seat.remove(); return; }
        seat.className = 'cw-segment-lens';
        seat.setAttribute('aria-hidden', 'true');
        active.append(seat);
        watch(seat);
    }
    const view = engine ? canvasView('track') : { visible: false };
    const icons = host.matches('.cw-inspector-actions');
    const x = spring(), width = spring(), lift = spring();
    let active = host.querySelector(selected), items, aim, box, held, dragging, hoverAt, base, left, top;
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
        if (engine) base = mixRgb(white, engine.resolveColor(getComputedStyle(host).getPropertyValue('--cw-tone').trim()).slice(0, 3), .29);
        items = [...host.querySelectorAll(':scope > button')].filter(b => b.offsetWidth).map(b => {
            const rect = b.getBoundingClientRect(), style = getComputedStyle(b);
            return { b, x: rect.left - box.left + rect.width / 2, y: rect.top - box.top + rect.height / 2,
                w: rect.width, h: rect.height, label: b.innerText,
                font: style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily, color: style.color };
        });
    }
    function start(from, to) {
        measure();
        const origin = items.find(i => i.b === from);
        aim = items.find(i => i.b === to);
        if (!engine || !origin || !aim || Math.abs(origin.y - aim.y) > 3) return stop();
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
        place();
    });
    changes.observe(host, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-pressed', 'aria-expanded'] });
    // Inspector tools open and close panels, so only exclusive choices accept drag.
    if (!icons) {
        host.addEventListener('pointerdown', e => {
            const b = e.target.closest('button:enabled');
            if (!b || !e.isPrimary || e.button !== 0 || !active) return;
            held = { id: e.pointerId, at: e.clientX, b };
            start(active, b);
        }, { signal });
        host.addEventListener('pointermove', e => {
            if (held?.id !== e.pointerId) return;
            if (!dragging && Math.abs(e.clientX - held.at) < 5) return;
            if (!dragging) held.b.setPointerCapture(e.pointerId);
            dragging = true;
            hoverAt = clamp(e.clientX - box.left, items[0].x, items.at(-1).x);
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
            if (pick && pick !== active && !pick.disabled) pick.click();
            const next = host.querySelector(selected);
            if (view.visible && next === active) start(active, next);
        };
        for (const event of ['pointerup','pointercancel','blur']) window.addEventListener(event, release, { signal, capture: event !== 'blur' });
    }
    signal.addEventListener('abort', () => { changes.disconnect(); seat?.remove(); aim?.b.removeAttribute('data-drag-over'); stop(); });
}

export function setupLiquidControls() {
    const body = document.body;
    let current, lifetime;
    const refresh = () => {
        const enabled = !quiet.matches && !body.matches('.no-blur,.reduced-motion');
        const engine = enabled ? getGlassEngine() : null;
        if (lifetime && current === engine) return;
        lifetime?.abort();
        current = engine;
        lifetime = new AbortController();
        const { signal } = lifetime;
        const views = new Map(), groups = new WeakSet();
        const resize = new ResizeObserver(entries => {
            for (const { target } of entries) views.get(target)?.read();
        });
        const visibility = new IntersectionObserver(entries => {
            for (const { target, isIntersecting } of entries) {
                const view = views.get(target);
                if (!view) continue;
                view.visible = isIntersecting;
                if (isIntersecting) view.read();
            }
        });
        const state = new MutationObserver(records => {
            for (const target of new Set(records.map(r => r.target))) views.get(target)?.sync();
        });
        const theme = new MutationObserver(() => views.forEach(v => { if (v.visible) v.read(); }));
        theme.observe(body, { attributes: true, attributeFilter: ['data-cw-provider'] });
        function watch(host) {
            if (!engine || !host) return;
            const existing = views.get(host);
            if (existing) {
                existing.sync();
                existing.read(true);
                requestAnimationFrame(() => existing.read(true));
                return;
            }
            const view = buttonView(engine, host, signal);
            views.set(host, view);
            engine.add(view);
            visibility.observe(host);
            resize.observe(host);
            if (view.button) state.observe(host, { childList: true, attributes: true, attributeFilter: ['disabled','aria-busy','data-check','data-cw-key-press'] });
            requestAnimationFrame(() => view.read(true));
        }
        function mount() {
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
                document.querySelectorAll(buttons + ',' + markers).forEach(watch);
                for (const [host, view] of views) {
                    if (host.matches(markers) && host.isConnected) view.read(true);
                }
            }
            for (const group of document.querySelectorAll(segments)) {
                if (groups.has(group)) continue;
                bindSegments(group, engine, signal, watch);
                groups.add(group);
            }
        }
        mount();
        document.addEventListener('cw:pill-mounted', e => watch(e.target), { signal });
        document.addEventListener('cw:panel-open', mount, { signal });
        document.addEventListener('cw:recent-chats-rendered', mount, { signal });
        window.addEventListener('resize', () => views.forEach(v => { if (v.visible) v.read(); }), { signal, passive: true });
        // The welcome action is replaced when the login/contact state changes.
        const history = document.getElementById('cw-qq-history');
        const start = new MutationObserver(records => {
            if (records.some(r => [...r.addedNodes, ...r.removedNodes].some(n => n.classList?.contains('cw-qq-start')))) mount();
        });
        if (history) start.observe(history, { childList: true });
        signal.addEventListener('abort', () => {
            for (const observer of [state, visibility, resize, theme, start]) observer.disconnect();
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
