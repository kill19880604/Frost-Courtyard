import { enterMotion } from './motion.js';

let target, transition;

export function showProvider(provider) {
    const body = document.body;
    if (target === provider) return;
    target = provider;
    transition?.skipTransition();
    const apply = () => { if (provider === target) body.dataset.cwProvider = provider; };
    const motion = body.dataset.cwProvider && !document.hidden && !body.classList.contains('reduced-motion')
        && !matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active)').matches;
    if (!motion || !document.startViewTransition) {
        apply();
        if (motion) for (const image of body.querySelectorAll('.cw-portrait')) enterMotion(image, 'portrait');
        return;
    }
    document.documentElement.classList.add('cw-theme-changing');
    const current = transition = document.startViewTransition(() => {
        apply();
        document.documentElement.style.setProperty('--cw-sweep', getComputedStyle(body).getPropertyValue('--cw-pair'));
    });
    // Rapid choices skip the old snapshot before Chrome has painted it.
    current.ready.catch(error => {
        if (error.name !== 'AbortError') console.warn('配色过渡已跳过', error);
    });
    current.finished.finally(() => {
        if (transition !== current) return;
        transition = null;
        document.documentElement.style.removeProperty('--cw-sweep');
        document.documentElement.classList.remove('cw-theme-changing');
    });
}
