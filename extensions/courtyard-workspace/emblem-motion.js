// Pure motion model in CSS pixels and seconds. One sample per paint, independent
// of the mouse polling rate. Positions follow the lens faster than angular drift.
export function createReflection() {
    return { x: 0, y: 0, vx: 0, vy: 0, spin: 0, spinVel: 0 };
}

export function advanceReflection(t, rect, pointer, ageMs, seconds) {
    let tx = 0, ty = 0;
    if (rect && ageMs < 900) {
        const dx = pointer.x - rect.cx, dy = rect.cy - pointer.y;
        const d2 = dx * dx + dy * dy;
        const reach = Math.max(110, rect.width * 3.2);
        const fade = Math.max(0, 1 - d2 / (reach * reach));
        const hold = Math.max(0, ageMs - 140) / 760;
        const weight = fade * fade * (1 - hold * hold * (3 - 2 * hold));
        const scale = 1 / Math.sqrt(d2 + (rect.width * .48) ** 2);
        tx = dx * scale * weight;
        ty = dy * scale * weight;

        // Tangential movement rolls the bezel. A straight swipe also transfers
        // a smaller impulse through the centre, where there is no lever arm.
        const torque = (dy * pointer.mx + dx * pointer.my) * scale;
        const kick = (.052 * torque + .024 * pointer.mx - .012 * pointer.my) * weight;
        t.spinVel = Math.max(-4.2, Math.min(4.2, t.spinVel + kick));
    }

    // Bound integration steps across refresh rates and long UI frames.
    const dt = Math.min(.05, Math.max(0, seconds));
    const steps = Math.ceil(dt * 240);
    for (let i = 0; i < steps; i++) {
        const h = dt / steps;
        t.vx += ((tx - t.x) * 300 - t.vx * 21) * h;
        t.vy += ((ty - t.y) * 300 - t.vy * 21) * h;
        t.x += t.vx * h;
        t.y += t.vy * h;
        t.spinVel -= (t.spin * 38 + t.spinVel * 6.8) * h;
        t.spin += t.spinVel * h;
    }
    return Math.hypot(t.vx, t.vy, t.spinVel) > .035;
}
