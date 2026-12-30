const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const precise = matchMedia('(hover: hover) and (pointer: fine)');
const motionDisabled = () => reduced.matches || document.body.classList.contains('reduced-motion');
const entrances = new WeakMap();
const animated = new Set();
const trackedPills = new WeakSet();
const leaveTimers = new WeakMap();
const enterTimers = new WeakMap();
const PAGE_ORDER = {
    chat: 0,
    rightNavHolder: 1,
    qq: 2,
    'cw-drawing': 3,
    'cw-library': 4,
    'cw-presets': 5,
    'cw-tasks': 6,
    'cw-space-cleanup': 7,
    'sys-settings-button': 8,
    'ai-config-button': 9,
    'advanced-formatting-button': 10,
    'WI-SP-button': 11,
    'persona-management-button': 12,
    'user-settings-button': 13,
    'extensions-settings-button': 14,
};
let activePageEl = null;
let activePageKey = 'chat';
let tokens;

export function transitionPage(nextEl, nextKey) {
    if (!nextKey) return;
    const prevEl = activePageEl;
    const prevKey = activePageKey;
    if (nextEl === prevEl && nextKey === prevKey) return;
    const prevIdx = PAGE_ORDER[prevKey] ?? 0;
    const nextIdx = PAGE_ORDER[nextKey] ?? 0;
    const dir = nextIdx >= prevIdx ? 'down' : 'up';
    const disabled = motionDisabled() || document.hidden;

    if (prevEl && prevEl !== nextEl && prevEl.id !== 'sheld') {
        clearTimeout(enterTimers.get(prevEl));
        prevEl.classList.remove('cw-page-entering');
        clearTimeout(leaveTimers.get(prevEl));
        if (!disabled) {
            prevEl.dataset.cwDir = dir;
            prevEl.classList.add('cw-page-leaving');
            leaveTimers.set(prevEl, setTimeout(() => {
                prevEl.classList.remove('cw-page-leaving');
                delete prevEl.dataset.cwDir;
            }, 135));
        } else {
            prevEl.classList.remove('cw-page-leaving');
            delete prevEl.dataset.cwDir;
        }
    }

    if (nextEl && nextEl.id !== 'sheld') {
        clearTimeout(leaveTimers.get(nextEl));
        nextEl.classList.remove('cw-page-leaving');
        clearTimeout(enterTimers.get(nextEl));
        if (!disabled) {
            nextEl.dataset.cwDir = dir;
            nextEl.classList.add('cw-page-entering');
            enterTimers.set(nextEl, setTimeout(() => {
                nextEl.classList.remove('cw-page-entering');
            }, 250));
        } else {
            delete nextEl.dataset.cwDir;
        }
    }

    activePageEl = nextEl || null;
    activePageKey = nextKey;
}

function motionTokens() {
    if (tokens) return tokens;
    const style = getComputedStyle(document.body);
    const read = name => style.getPropertyValue('--cw-motion-' + name).trim();
    return tokens = {
        duration: Object.fromEntries(['portrait', 'nav', 'panel', 'swap', 'popup', 'notice', 'message', 'ripple', 'exit', 'control'].map(name => [name, parseFloat(read(name)) || 0])),
        ease: read('out') || 'ease-out',
        spring: read('spring') || read('out') || 'ease-out',
        panel: read('panel-offset') || '14px',
        step: read('small-offset') || '6px',
        magnet: parseFloat(read('magnet')) || 2,
    };
}

function play(element, frames, type, cleanup, { spring = false } = {}) {
    if (motionDisabled() || document.hidden || !element?.isConnected) { cleanup?.(); return; }
    const { duration, ease, spring: springEase } = motionTokens();
    if (!duration[type]) { cleanup?.(); return; }
    const animation = element.animate(frames, { duration: duration[type], easing: spring ? springEase : ease });
    animation.id = 'cw-' + type;
    animated.add(animation);
    function settled() { animated.delete(animation); cleanup?.(); }
    animation.onfinish = animation.oncancel = settled;
    return animation;
}

export function enterMotion(element, type) {
    if (!element) return;
    entrances.get(element)?.cancel();
    if (motionDisabled()) return;
    const { panel, step } = motionTokens();
    const from = { opacity: type === 'portrait' ? .15 : type === 'message' ? .46 : .58 };
    if (type === 'panel') { from.translate = panel + ' 0'; from.scale = '.99'; }
    if (['notice', 'message', 'swap', 'popup'].includes(type)) {
        from.translate = '0 ' + step;
        if (type === 'popup' || type === 'swap') from.scale = '.988';
    }
    const animation = play(element, [from, { opacity: 1, translate: 'none', scale: '1' }], type);
    if (animation) entrances.set(element, animation);
}

export function portraitActivity(busy, saved = false) {
    const emblem = document.querySelector('.cw-brand-emblem');
    if (!emblem) return;
    emblem.classList.toggle('cw-responding', Boolean(busy));
    if (saved) play(emblem, [{ translate: '0' }, { translate: '0 2px' }, { translate: '0' }], 'message');
}

function enableRipple(button, event) {
    if (motionDisabled() || button.disabled || button.getAttribute('aria-disabled') === 'true') return;
    const bounds = button.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const x = event ? event.clientX - bounds.left : bounds.width / 2;
    const y = event ? event.clientY - bounds.top : bounds.height / 2;
    const radius = Math.hypot(Math.max(x, bounds.width - x), Math.max(y, bounds.height - y));
    const previous = button.querySelector(':scope > .cw-ripple');
    previous?.getAnimations().forEach(animation => animation.cancel());
    previous?.remove();
    const ripple = document.createElement('i');
    const primary = button.matches('.cw-primary, #send_but, .cw-home-actions .cw-button:first-child');
    ripple.className = primary ? 'cw-ripple cw-ripple-bright' : 'cw-ripple';
    ripple.setAttribute('aria-hidden', 'true');
    Object.assign(ripple.style, { width: radius * 2 + 'px', height: radius * 2 + 'px', left: x - radius + 'px', top: y - radius + 'px' });
    button.prepend(ripple);
    play(ripple, [{ scale: .14, opacity: primary ? .72 : .55 }, { scale: 1.06, opacity: 0 }], 'ripple', () => ripple.remove());
}

export function addMagnet(button) {
    button.classList.add('cw-magnet');
    let frame, bounds, pointer;
    const reset = () => {
        bounds = null;
        cancelAnimationFrame(frame);
        frame = undefined;
        button.style.removeProperty('--cw-magnet-x');
        button.style.removeProperty('--cw-magnet-y');
    };
    button.addEventListener('pointerenter', event => {
        if (precise.matches && !motionDisabled() && event.pointerType === 'mouse' && !button.disabled) bounds = button.getBoundingClientRect();
    }, { passive: true });
    button.addEventListener('pointermove', event => {
        if (!bounds || !button.isConnected || document.hidden) return;
        pointer = event;
        if (frame !== undefined) return;
        frame = requestAnimationFrame(() => {
            frame = undefined;
            if (!bounds || !button.isConnected || document.hidden || motionDisabled()) return reset();
            const { magnet } = motionTokens();
            const unit = value => Math.min(1, Math.max(-1, value * 2 - 1)) * magnet + 'px';
            button.style.setProperty('--cw-magnet-x', unit((pointer.clientX - bounds.left) / bounds.width));
            button.style.setProperty('--cw-magnet-y', unit((pointer.clientY - bounds.top) / bounds.height));
        });
    }, { passive: true });
    for (const event of ['pointerleave', 'pointercancel']) button.addEventListener(event, reset);
    window.addEventListener('blur', reset);
    document.addEventListener('visibilitychange', reset);
    document.addEventListener('cw:panel-open', reset);
    reduced.addEventListener('change', reset);
    precise.addEventListener('change', reset);
}

// Off-main-thread GPU-composited spring indicator for the left sidebar (320Hz locked).
// Measures once on nav/layout change, never mutates width/height per frame, never loops rAF.
export function trackSidebarPill(nav, { activeSelector = '.cw-nav-entry[aria-current="page"], .drawer-icon.cw-nav-entry[aria-expanded="true"]', native = false } = {}) {
    if (!nav || trackedPills.has(nav)) return;
    trackedPills.add(nav);
    const pill = document.createElement('i');
    pill.className = 'cw-nav-selection';
    pill.setAttribute('aria-hidden', 'true');
    nav.prepend(pill);

    let placed = false, raf = 0, layoutTimer = 0, mountedSent = false, lastW = 0, lastH = 0, lastX = NaN, lastY = NaN;

    function resolveAnchor() {
        const active = nav.querySelector(activeSelector);
        if (!active) return null;
        if (active.offsetWidth > 0 && active.offsetHeight > 0) return active;
        const summary = active.closest('details.cw-nav-config')?.querySelector(':scope > summary');
        if (summary && summary.offsetWidth > 0 && summary.offsetHeight > 0) return summary;
        return null;
    }

    function updatePosition() {
        raf = 0;
        const anchor = resolveAnchor();
        if (!anchor) {
            if (native || !placed) {
                pill.hidden = true;
                nav.classList.remove('cw-has-nav-pill');
            }
            return;
        }
        const nr = nav.getBoundingClientRect();
        const er = anchor.getBoundingClientRect();
        const x = Math.round((er.left - nr.left + nav.scrollLeft - (native ? nav.clientLeft : 0)) * 2) / 2;
        const y = Math.round((er.top - nr.top + nav.scrollTop - (native ? nav.clientTop : 0)) * 2) / 2;
        const w = Math.round(er.width);
        const h = Math.round(er.height);
        if (!w || !h) return;

        const sizeChanged = w !== lastW || h !== lastH;
        const posChanged = x !== lastX || y !== lastY;
        if (sizeChanged) {
            lastW = w;
            lastH = h;
            pill.style.width = `${w}px`;
            pill.style.height = `${h}px`;
        }
        if (!placed || motionDisabled()) {
            pill.classList.add('cw-nav-selection-instant');
            pill.style.transform = `translate3d(${x}px, ${y}px, 0)`;
            pill.hidden = false;
            nav.classList.add('cw-has-nav-pill');
            placed = true;
            lastX = x; lastY = y;
            requestAnimationFrame(() => {
                pill.classList.remove('cw-nav-selection-instant');
                if (!mountedSent && pill.isConnected) {
                    mountedSent = true;
                    pill.dispatchEvent(new Event('cw:pill-mounted', { bubbles: true }));
                }
            });
            return;
        }
        if (posChanged) {
            lastX = x; lastY = y;
            pill.style.transform = `translate3d(${x}px, ${y}px, 0)`;
        }
        if (pill.hidden) {
            pill.hidden = false;
            nav.classList.add('cw-has-nav-pill');
        }
        if (sizeChanged && mountedSent) {
            pill.dispatchEvent(new Event('cw:pill-settled', { bubbles: true }));
        }
    }

    function schedule() {
        if (!raf) raf = requestAnimationFrame(updatePosition);
    }

    new MutationObserver(schedule).observe(nav, {
        subtree: true, attributes: true, attributeFilter: ['aria-current', 'aria-expanded'],
    });
    document.addEventListener('cw:nav-layout-changed', () => {
        schedule();
        clearTimeout(layoutTimer);
        layoutTimer = setTimeout(schedule, 235);
    });
    document.addEventListener('cw:panel-open', schedule);
    // Compact desktop layouts change row heights even at a fixed sidebar width.
    new ResizeObserver(schedule).observe(nav);
    window.addEventListener('resize', schedule, { passive: true });
    schedule();
}

function attachDynamicPills() {
    trackSidebarPill(document.querySelector('#top-settings-holder'));
}

// Only a horizontal drag commits here. A tap or Space keeps the label's native
// activation, so QQ and search persist one change through the existing handler.
function bindSwitches() {
    document.addEventListener('pointerdown', e => {
        const track = e.target.closest('.cw-switch-track');
        const input = track?.previousElementSibling;
        if (!input || input.disabled || !e.isPrimary || e.button !== 0) return;
        const box = track.getBoundingClientRect();
        let ratio;
        const events = new AbortController();
        const move = event => {
            if (event.pointerId !== e.pointerId || Math.abs(event.clientX - e.clientX) < 4 && ratio === undefined) return;
            if (ratio === undefined) track.setPointerCapture(e.pointerId);
            ratio = Math.min(1, Math.max(0, (event.clientX - box.left - 15) / (box.width - 30)));
            track.dataset.drag = '';
            track.style.setProperty('--cw-thumb', (box.width - 30) * ratio + 'px');
        };
        const finish = event => {
            if (event.pointerId != null && event.pointerId !== e.pointerId) return;
            events.abort();
            track.removeAttribute('data-drag');
            track.style.removeProperty('--cw-thumb');
            if (ratio === undefined || event.type !== 'pointerup') return;
            const cancelTap = click => { if (click.pointerId === e.pointerId) click.preventDefault(); };
            track.addEventListener('click', cancelTap);
            setTimeout(() => track.removeEventListener('click', cancelTap), 0);
            const inside = event.clientX >= box.left - 16 && event.clientX <= box.right + 16
                && Math.abs(event.clientY - box.top - box.height / 2) < box.height;
            if (inside && input.checked !== (ratio >= .5)) input.click();
        };
        window.addEventListener('pointermove', move, { signal: events.signal });
        for (const type of ['pointerup', 'pointercancel', 'blur']) window.addEventListener(type, finish, { signal: events.signal });
    });
}

// Keep native range semantics. The single CSS fraction is presentation only.
// Number fields and presets also update sliders through SillyTavern's jQuery events.
export function syncRangeFraction(input) {
    const min = Number(input.min || 0), max = Number(input.max || 100);
    const ratio = max > min ? (input.valueAsNumber - min) / (max - min) : 0;
    const next = String(Math.min(1, Math.max(0, ratio)));
    if (input.style.getPropertyValue('--cw-fraction') !== next) input.style.setProperty('--cw-fraction', next);
}
function bindRanges() {
    const ranges = 'input[type="range"]', sync = syncRangeFraction;
    let frame;
    function collect() {
        frame = undefined;
        document.querySelectorAll(ranges).forEach(sync);
    }
    function schedule() { frame ??= requestAnimationFrame(collect); }
    collect();
    const controls = window.jQuery(document);
    controls.on('input.cwRange change.cwRange', ranges, function () { sync(this); });
    controls.on('change.cwRange', 'select,input[type=number]', schedule);
    for (const type of ['cw:panel-open', 'reset', 'toggle']) document.addEventListener(type, schedule, true);
}

export function initializeMotion(context) {
    bindSwitches();
    bindRanges();
    // Mount WebGL2 liquid-glass controls immediately on Stage-1 boot so first paint never flashes dry buttons.
    void import('./liquid-controls.js').then(m => m.setupLiquidControls())
        .catch(error => console.warn('[霜庭] 玻璃控件使用 CSS', error));
    const chat = document.querySelector('#chat');
    attachDynamicPills();
    queueMicrotask(attachDynamicPills);
    document.addEventListener('cw:panel-open', () => requestAnimationFrame(attachDynamicPills));
    const targets = ':is(.cw-button, .cw-nav-entry, .cw-recent-rail-entry, .menu_button, .mes_button, .inline-drawer-toggle, #send_but, #options_button, #extensionsMenuButton, summary):not(:disabled, [aria-disabled="true"], .disabled)';
    const rippleHosts = ':is(.cw-ripple-target, .cw-primary, #send_but):not(:disabled, [aria-disabled="true"], .disabled)';
    const setModality = mode => {
        if (document.body.dataset.cwInput !== mode) document.body.dataset.cwInput = mode;
    };
    let pressed;
    const clearPress = () => { pressed?.removeAttribute('data-cw-key-press'); pressed = undefined; };
    document.addEventListener('pointerdown', event => {
        if (event.isPrimary) setModality('pointer');
        clearPress();
    }, { capture: true, passive: true });
    document.addEventListener('click', event => {
        if (event.button !== 0) return;
        if (event.detail > 0) setModality('pointer');
        const target = event.target.closest(targets);
        if (target?.matches(rippleHosts) && !target.hasAttribute('data-liquid') && target.getClientRects().length) {
            enableRipple(target, event.detail === 0 ? null : event);
        }
    }, true);
    document.addEventListener('keydown', event => {
        const target = event.target;
        if (!(target instanceof Element)) return;
        const editable = target.closest('textarea, [contenteditable], input:not([type="checkbox"],[type="radio"],[type="range"],[type="button"],[type="submit"])');
        if (event.key === 'Tab' || !editable && event.key.startsWith('Arrow')) setModality('keyboard');
        if (event.repeat || !['Enter', ' '].includes(event.key)) return;
        const button = target.closest(targets);
        if (editable || !button) return;
        setModality('keyboard');
        clearPress(); pressed = button; pressed.dataset.cwKeyPress = '';
    }, true);
    document.addEventListener('keyup', clearPress);
    window.addEventListener('blur', clearPress);
    const resetMotion = () => {
        tokens = undefined;
        for (const animation of animated) animation.cancel();
        clearPress();
        const duration = motionDisabled() ? { notice: 0, exit: 0 } : motionTokens().duration;
        Object.assign(window.toastr.options, { showDuration: duration.notice, hideDuration: duration.exit, preventDuplicates: true });
    };
    reduced.addEventListener('change', resetMotion);
    document.querySelector('#reduced_motion')?.addEventListener('change', resetMotion);
    document.addEventListener('visibilitychange', () => { if (document.hidden) resetMotion(); });
    resetMotion();

    const shown = new WeakSet();
    const showMessage = id => {
        const node = Number.isInteger(Number(id)) && chat.querySelector(`.mes[mesid="${Number(id)}"]`);
        if (!node || shown.has(node)) return;
        shown.add(node);
        enterMotion(node, 'message');
    };
    let streamPending = false;
    const { eventSource, eventTypes } = context();
    eventSource.on(eventTypes.GENERATION_STARTED, (type, _, dryRun) => { streamPending = !dryRun && type === 'normal'; });
    eventSource.on(eventTypes.STREAM_TOKEN_RECEIVED, text => {
        if (!streamPending || !text?.trim() || context().chat.at(-1)?.is_user) return;
        streamPending = false;
        showMessage(context().chat.length - 1);
    });
    eventSource.on(eventTypes.USER_MESSAGE_RENDERED, showMessage);
    eventSource.on(eventTypes.CHARACTER_MESSAGE_RENDERED, (id, type) => {
        if (type !== 'first_message' && type !== 'continue' && type !== 'swipe') showMessage(id);
    });

    let lastScroll = chat.scrollTop;
    const jump = document.querySelector('#cw-jump-latest');
    function resetScroll() {
        delete chat.dataset.cwScrollPaused;
        lastScroll = chat.scrollTop;
    }
    eventSource.on(eventTypes.CHAT_CHANGED, resetScroll);
    jump?.addEventListener('click', resetScroll, true);
    chat.addEventListener('scroll', () => {
        if (chat.scrollHeight - chat.clientHeight - chat.scrollTop < 92) delete chat.dataset.cwScrollPaused;
        else if (chat.scrollTop < lastScroll) chat.dataset.cwScrollPaused = 'true';
        lastScroll = chat.scrollTop;
    }, { passive: true });
}
