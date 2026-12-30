import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { advanceReflection, createReflection } from '../../../extensions/courtyard-workspace/emblem-motion.js';

const lens = { cx: 0, cy: 0, width: 48 };

test('emblem optics table ships with the shader and both complete timelines', () => {
  const file = new URL('../../../extensions/courtyard-workspace/emblem-optics.webp', import.meta.url);
  const data = fs.readFileSync(file);
  assert.equal(data.toString('ascii', 8, 16), 'WEBPVP8 ');
  assert.equal(data.readUInt16LE(26) & 0x3fff, 16 * 160);
  assert.equal(data.readUInt16LE(28) & 0x3fff, 45 * 48 + 4 * 40);
});

test('a sweep carries the reflection past release, settles and leaves distant lenses alone', () => {
  const lensMotion = createReflection(), far = createReflection();
  const swipe = { x: 26, y: 10, mx: 52, my: 0 };
  advanceReflection(lensMotion, lens, swipe, 0, 1 / 120);
  advanceReflection(far, { ...lens, cx: 400 }, swipe, 0, 1 / 120);
  assert.deepEqual(far, createReflection());
  const released = { ...lensMotion };
  const parked = { ...swipe, mx: 0 };
  for (let i = 1; i <= 240; i++) {
    advanceReflection(lensMotion, lens, parked, i * 1000 / 120, 1 / 120);
    if (i === 12) {
      assert.ok(lensMotion.x > released.x && lensMotion.y < 0);
      assert.ok(lensMotion.spin > released.spin);
    }
  }
  assert.ok(Math.hypot(lensMotion.x, lensMotion.y, lensMotion.spin) < .002);
});

test('clockwise and reverse strokes mirror each other across refresh rates', () => {
  const drag = (hz, sign) => {
    const state = createReflection();
    for (let i = 1; i <= hz / 4; i++) {
      const dx = sign * 160 / hz;
      advanceReflection(state, lens, { x: -20 * sign + i * dx, y: -18, mx: dx, my: 0 }, 0, 1 / hz);
    }
    return state;
  };
  const fast = drag(320, 1), slow = drag(60, 1), mid = drag(120, 1), reverse = drag(120, -1);
  assert.ok(fast.spin > .1);
  assert.ok(Math.abs(fast.spin - slow.spin) < .025);
  assert.ok(Math.abs(fast.spin - mid.spin) < .015);
  assert.ok(Math.abs(fast.x - slow.x) < .05);
  assert.ok(Math.abs(fast.spin + reverse.spin) < .025);
});

test('P4: fast swipe + hard stop rebounds smoothly and settles after pointer leave / blur / long frame', () => {
  const state = createReflection();
  // Fast horizontal swipe across upper bezel of 48px hero lens then immediate hard stop
  for (let i = 0; i < 12; i++) {
    advanceReflection(state, lens, { x: -24 + i * 5, y: -18, mx: 18, my: 0 }, 0, 1 / 120);
  }
  const peakSpin = Math.abs(state.spin);
  assert.ok(peakSpin > 0.05, `fast swipe builds spin impulse (got ${peakSpin})`);
  // Hard stop + pointer leaves window (ageMs = Infinity, mx = my = 0)
  let overshot = false;
  let crossedZero = false;
  const initialSign = Math.sign(state.spin);
  for (let i = 0; i < 240; i++) {
    advanceReflection(state, lens, { x: 36, y: -18, mx: 0, my: 0 }, Infinity, 1 / 120);
    if (Math.abs(state.spin) > peakSpin) overshot = true;
    if (Math.sign(state.spin) === -initialSign && Math.abs(state.spin) > 0.002) crossedZero = true;
  }
  assert.ok(overshot || crossedZero, 'hard stop carries momentum / spring rebound before settling');
  assert.ok(Math.hypot(state.x, state.y, state.spin, state.spinVel) < 0.01, 'settles cleanly to rest after leave/blur');

  // Long hidden-tab frame (e.g. 5s elapsed) is bounded by dt <= 0.05 and never diverges
  const resumeState = createReflection();
  advanceReflection(resumeState, lens, { x: 10, y: 8, mx: 40, my: -15 }, 0, 5.0);
  assert.ok(Number.isFinite(resumeState.x) && Math.abs(resumeState.x) < 2);
  assert.ok(Number.isFinite(resumeState.spin) && Math.abs(resumeState.spin) < 5);
});

test('P4: 28/30/48 px lens sizes stay well-scaled and zero-rect / null-rect settles', () => {
  const results = [28, 30, 48].map(width => {
    const s = createReflection();
    const rect = { cx: 0, cy: 0, width };
    for (let i = 0; i < 12; i++) {
      advanceReflection(s, rect, { x: width * 0.35, y: -width * 0.25, mx: 10, my: -4 }, 0, 1 / 120);
    }
    return s;
  });
  for (const s of results) {
    assert.ok(s.x > 0.1 && s.x < 1.2);
    assert.ok(s.y > 0.05 && s.y < 1.2);
    assert.ok(Math.abs(s.spin) > 0.02 && Math.abs(s.spin) < 3.0);
  }
  // Hidden / closed menu passes null rect and decays back to origin
  const closed = { ...results[2] };
  for (let i = 0; i < 240; i++) advanceReflection(closed, null, { x: 10, y: 10, mx: 20, my: 0 }, 0, 1 / 120);
  assert.ok(Math.hypot(closed.x, closed.y, closed.spin) < 0.005);
});

test('P4: provider-emblem keeps event-driven geometry, viewport culling, and rAF-deferred schedule without touching optics LUT', () => {
  const emblemSrc = fs.readFileSync(new URL('../../../extensions/courtyard-workspace/provider-emblem.js', import.meta.url), 'utf8');
  assert.match(emblemSrc, /measureDirtyRects/);
  assert.match(emblemSrc, /inViewport/);
  assert.match(emblemSrc, /cw:nav-layout-changed/);
  assert.doesNotMatch(emblemSrc, /now - orb\.rectTs > 240/);
});
