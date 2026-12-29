// Only the perimeter bends the backdrop. The text and hit areas never move.
// S5 320Hz upgrade: generates perimeter lens maps off the main thread in a lightweight Worker
// (with instant sync fallback) and coalesces high-frequency pointermove to the latest coordinates.

function buildLensPixels(w, h, radius) {
    const scale = Math.min(1, 1280 / Math.max(w, h));
    const width = Math.ceil(w * scale);
    const height = Math.ceil(h * scale);
    const data = new Uint8ClampedArray(width * height * 4);
    const rim = Math.min(12, radius * 0.6);
    for (let j = 0; j < height; j++) {
        const y = (j + 0.5) / scale - h / 2;
        const dy = Math.max(0, Math.abs(y) - h / 2 + radius);
        for (let i = 0; i < width; i++) {
            const x = (i + 0.5) / scale - w / 2;
            const dx = Math.max(0, Math.abs(x) - w / 2 + radius);
            const d = Math.sqrt(dx * dx + dy * dy);
            const k = d > radius - rim ? 122 * Math.min(1, (d - radius + rim) / rim) ** 2 / d : 0;
            const p = (j * width + i) * 4;
            data[p] = 128 - Math.sign(x) * dx * k;
            data[p + 1] = 128 - Math.sign(y) * dy * k;
            data[p + 3] = 255;
        }
    }
    return { width, height, data };
}

function lensMapSync(w, h, radius) {
    const { width, height, data } = buildLensPixels(w, h, radius);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.putImageData(new ImageData(data, width, height), 0, 0);
    return canvas.toDataURL();
}

function createLensWorker() {
    if (typeof Worker !== 'function' || typeof OffscreenCanvas !== 'function') return null;
    try {
        const src = `
            self.onmessage = async (e) => {
                const { id, w, h, radius } = e.data;
                const scale = Math.min(1, 1280 / Math.max(w, h));
                const width = Math.ceil(w * scale);
                const height = Math.ceil(h * scale);
                const data = new Uint8ClampedArray(width * height * 4);
                const rim = Math.min(12, radius * 0.6);
                for (let j = 0; j < height; j++) {
                    const y = (j + 0.5) / scale - h / 2;
                    const dy = Math.max(0, Math.abs(y) - h / 2 + radius);
                    for (let i = 0; i < width; i++) {
                        const x = (i + 0.5) / scale - w / 2;
                        const dx = Math.max(0, Math.abs(x) - w / 2 + radius);
                        const d = Math.sqrt(dx * dx + dy * dy);
                        const k = d > radius - rim ? 122 * Math.min(1, (d - radius + rim) / rim) ** 2 / d : 0;
                        const p = (j * width + i) * 4;
                        data[p] = 128 - Math.sign(x) * dx * k;
                        data[p + 1] = 128 - Math.sign(y) * dy * k;
                        data[p + 3] = 255;
                    }
                }
                const canvas = new OffscreenCanvas(width, height);
                const ctx = canvas.getContext('2d');
                ctx.putImageData(new ImageData(data, width, height), 0, 0);
                const blob = await canvas.convertToBlob({ type: 'image/png' });
                self.postMessage({ id, blob });
            };
        `;
        const url = URL.createObjectURL(new Blob([src], { type: 'application/javascript' }));
        const worker = new Worker(url);
        URL.revokeObjectURL(url);
        return worker;
    } catch {
        return null;
    }
}

export function setupGlass() {
    const surfaces = document.querySelectorAll('#top-settings-holder, #courtyard-header, #send_form');
    const defs = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    defs.setAttribute('aria-hidden', 'true');
    defs.style.cssText = 'position:fixed;width:0;height:0;pointer-events:none';
    document.body.append(defs);
    const quiet = matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active), (prefers-reduced-transparency: reduce)');
    const worker = createLensWorker();
    const pendingJobs = new Map();
    let jobSeq = 0;

    if (worker) {
        worker.onmessage = ({ data }) => {
            const job = pendingJobs.get(data.id);
            pendingJobs.delete(data.id);
            if (!job) return;
            const { element, state, w, h, size } = job;
            if (state.latestJob !== data.id || !element.isConnected) return;
            const nextUrl = URL.createObjectURL(data.blob);
            if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
            state.objectUrl = nextUrl;
            state.filter.innerHTML = '<feImage width="' + w + '" height="' + h + '" preserveAspectRatio="none" href="' +
                nextUrl + '" result="lens"/><feDisplacementMap in="SourceGraphic" in2="lens" scale="26" xChannelSelector="R" yChannelSelector="G"/>';
            state.size = size;
            element.style.setProperty('--cw-lens', 'url(#' + state.filter.id + ')');
        };
    }

    const maps = new Map();
    const repaint = element => {
        const state = maps.get(element);
        clearTimeout(state.timer);
        state.timer = setTimeout(() => {
            const w = element.offsetWidth, h = element.offsetHeight;
            if (!w || !h || quiet.matches || document.body.matches('.no-blur,.reduced-motion')) {
                element.style.removeProperty('--cw-lens');
                return;
            }
            const radius = parseFloat(getComputedStyle(element).borderTopLeftRadius);
            const size = [w, h, radius].join('/');
            if (state.size !== size && radius > 2) {
                if (worker) {
                    const id = ++jobSeq;
                    state.latestJob = id;
                    pendingJobs.set(id, { element, state, w, h, size });
                    worker.postMessage({ id, w, h, radius });
                    return;
                }
                state.filter.innerHTML = '<feImage width="' + w + '" height="' + h + '" preserveAspectRatio="none" href="' +
                    lensMapSync(w, h, radius) + '" result="lens"/><feDisplacementMap in="SourceGraphic" in2="lens" scale="26" xChannelSelector="R" yChannelSelector="G"/>';
                state.size = size;
            }
            if (state.size === size) element.style.setProperty('--cw-lens', 'url(#' + state.filter.id + ')');
        }, 90);
    };

    const drawGlint = (state, x, y) => {
        const { canvas, ctx, w, h } = state;
        if (!ctx || !w || !h) return;
        ctx.clearRect(0, 0, w, h);
        if (x < -160 || y < -160) return;
        const g = ctx.createRadialGradient(x, y, 0, x, y, 150);
        g.addColorStop(0, 'rgba(255,255,255,0.96)');
        g.addColorStop(0.55, 'rgba(255,255,255,0.34)');
        g.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = g;
        ctx.fillRect(Math.max(0, x - 152), Math.max(0, y - 152), 304, 304);
    };
    const syncGlintCanvas = (element, state) => {
        const w = Math.max(1, element.offsetWidth);
        const h = Math.max(1, element.offsetHeight);
        if (state.w !== w || state.h !== h) {
            state.w = w;
            state.h = h;
            state.canvas.width = w;
            state.canvas.height = h;
        }
    };
    const sizes = new ResizeObserver(entries => entries.forEach(entry => {
        const st = maps.get(entry.target);
        if (st) {
            st.rect = null;
            syncGlintCanvas(entry.target, st);
        }
        repaint(entry.target);
    }));
    surfaces.forEach((element, i) => {
        const filter = document.createElementNS(defs.namespaceURI, 'filter');
        filter.id = 'cw-lens-' + i;
        for (const [key, value] of Object.entries({ x: 0, y: 0, width: '100%', height: '100%', 'color-interpolation-filters': 'sRGB' })) filter.setAttribute(key, value);
        defs.append(filter);
        // Zero-DOM-mutation <canvas> rim spotlight: never mutates any style attribute on pointermove,
        // avoiding SillyTavern's :has([style*=...]) document-wide RecalcStyle invalidations at 320Hz.
        const canvas = document.createElement('canvas');
        canvas.className = element.id === 'top-settings-holder' ? 'cw-glass-glint cw-glass-glint-rail' : 'cw-glass-glint';
        canvas.setAttribute('aria-hidden', 'true');
        element.append(canvas);
        const state = { filter, latestJob: 0, objectUrl: '', canvas, ctx: canvas.getContext('2d'), w: 0, h: 0, rect: null };
        maps.set(element, state);
        syncGlintCanvas(element, state);
        sizes.observe(element);

        // Coalesce high-frequency pointermove to the LATEST pointer coordinates without DOM/style mutations.
        // Never call getBoundingClientRect() synchronously inside pointerenter; compute lazily in rAF.
        let frame = 0;
        let lastClientX = 0;
        let lastClientY = 0;
        element.addEventListener('pointerleave', () => {
            state.rect = null;
            if (frame) { cancelAnimationFrame(frame); frame = 0; }
            drawGlint(state, -999, -999);
        }, { passive: true });
        element.addEventListener('pointermove', event => {
            if (event.target.closest('.drawer-content') || quiet.matches || document.body.classList.contains('reduced-motion')) return;
            lastClientX = event.clientX;
            lastClientY = event.clientY;
            if (frame) return;
            frame = requestAnimationFrame(() => {
                frame = 0;
                const rect = state.rect || (state.rect = element.getBoundingClientRect());
                if (state.w !== Math.max(1, Math.round(rect.width)) || state.h !== Math.max(1, Math.round(rect.height))) {
                    state.w = Math.max(1, Math.round(rect.width));
                    state.h = Math.max(1, Math.round(rect.height));
                    state.canvas.width = state.w;
                    state.canvas.height = state.h;
                }
                if (lastClientX < rect.left || lastClientX > rect.right || lastClientY > rect.bottom || lastClientY < rect.top) return;
                drawGlint(state, lastClientX - rect.left, lastClientY - rect.top);
            });
        }, { passive: true });
    });

    const refresh = () => surfaces.forEach(repaint);
    quiet.addEventListener('change', refresh);
    for (const id of ['fast_ui_mode', 'reduced_motion']) document.getElementById(id)?.addEventListener('change', refresh);
    window.addEventListener('pagehide', () => {
        worker?.terminate();
        for (const state of maps.values()) {
            if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
        }
    }, { once: true });
}
