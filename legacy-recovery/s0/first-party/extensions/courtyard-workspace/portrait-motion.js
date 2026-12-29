/**
 * F8: Optional low-priority Live Portrait Motion (default OFF).
 * Uses approved existing portrait elements, syncs gently with TTS playback / speaking state,
 * automatically reverts to static on reduced-motion, hidden tab, or toggle OFF,
 * and loads lazily after Stage-1 boot so chat first paint is never delayed.
 */
export function setupPortraitMotion({ getEnabled, setEnabled, audioElement }) {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  let speaking = false;

  function sync() {
    const active = Boolean(getEnabled?.()) && !reduced.matches && !document.hidden && !document.body.classList.contains('reduced-motion');
    document.body.dataset.cwPortraitMotion = active ? (speaking ? 'speaking' : 'idle') : 'off';
  }

  if (audioElement) {
    audioElement.addEventListener('play', () => { speaking = true; sync(); });
    audioElement.addEventListener('pause', () => { speaking = false; sync(); });
    audioElement.addEventListener('ended', () => { speaking = false; sync(); });
  }
  reduced.addEventListener('change', sync);
  document.addEventListener('visibilitychange', sync);

  sync();
  return {
    sync,
    setEnabled(val) {
      setEnabled?.(Boolean(val));
      sync();
    },
  };
}
