// Only the perimeter bends the backdrop. The text and hit areas never move.
function lensMap(w, h, radius) {
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 1280 / Math.max(w, h));
    const width = canvas.width = Math.ceil(w * scale);
    const height = canvas.height = Math.ceil(h * scale);
    const ctx = canvas.getContext('2d');
    const pixels = ctx.createImageData(width, height);
    const data = pixels.data;
    const rim = Math.min(12, radius * .6);
    for (let j = 0; j < height; j++) {
        const y = (j + .5) / scale - h / 2;
        const dy = Math.max(0, Math.abs(y) - h / 2 + radius);
        for (let i = 0; i < width; i++) {
            const x = (i + .5) / scale - w / 2;
            const dx = Math.max(0, Math.abs(x) - w / 2 + radius);
            const d = Math.sqrt(dx * dx + dy * dy);
            const k = d > radius - rim ? 122 * Math.min(1, (d - radius + rim) / rim) ** 2 / d : 0;
            const p = (j * width + i) * 4;
            data[p] = 128 - Math.sign(x) * dx * k;
            data[p + 1] = 128 - Math.sign(y) * dy * k;
            data[p + 3] = 255;
        }
    }
    ctx.putImageData(pixels, 0, 0);
    return canvas.toDataURL();
}

export function setupGlass() {
    const surfaces = document.querySelectorAll('#top-settings-holder, #courtyard-header, #send_form');
    const defs = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    defs.setAttribute('aria-hidden', 'true');
    defs.style.cssText = 'position:fixed;width:0;height:0;pointer-events:none';
    document.body.append(defs);
    const quiet = matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active), (prefers-reduced-transparency: reduce)');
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
                state.filter.innerHTML = '<feImage width="' + w + '" height="' + h + '" preserveAspectRatio="none" href="' +
                    lensMap(w, h, radius) + '" result="lens"/><feDisplacementMap in="SourceGraphic" in2="lens" scale="26" xChannelSelector="R" yChannelSelector="G"/>';
                state.size = size;
            }
            if (state.size === size) element.style.setProperty('--cw-lens', 'url(#' + state.filter.id + ')');
        }, 90);
    };
    const sizes = new ResizeObserver(entries => entries.forEach(entry => repaint(entry.target)));
    surfaces.forEach((element, i) => {
        const filter = document.createElementNS(defs.namespaceURI, 'filter');
        filter.id = 'cw-lens-' + i;
        for (const [key, value] of Object.entries({ x: 0, y: 0, width: '100%', height: '100%', 'color-interpolation-filters': 'sRGB' })) filter.setAttribute(key, value);
        defs.append(filter);
        maps.set(element, { filter });
        sizes.observe(element);
        let frame;
        element.addEventListener('pointermove', event => {
            if (frame || event.target.closest('.drawer-content') || quiet.matches || document.body.classList.contains('reduced-motion')) return;
            frame = requestAnimationFrame(() => {
                frame = 0;
                const rect = element.getBoundingClientRect();
                if (event.clientX < rect.left || event.clientX > rect.right || event.clientY > rect.bottom || event.clientY < rect.top) return;
                element.style.setProperty('--cw-glint-x', Math.round(event.clientX - rect.left) + 'px');
                element.style.setProperty('--cw-glint-y', Math.round(event.clientY - rect.top) + 'px');
            });
        }, { passive: true });
    });
    const refresh = () => surfaces.forEach(repaint);
    quiet.addEventListener('change', refresh);
    for (const id of ['fast_ui_mode', 'reduced_motion']) document.getElementById(id)?.addEventListener('change', refresh);
}
