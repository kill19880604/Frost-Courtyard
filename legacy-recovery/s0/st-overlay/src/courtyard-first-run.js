// The pinned ST host owns the existing settings file. No caller-supplied path or settings blob.
import { readFileSync } from 'node:fs';
import { sync as writeFileAtomicSync } from 'write-file-atomic';

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export class FirstRunError extends Error {
    constructor(status, code) { super(code); this.status = status; }
}

export function commitFirstRun({ file, account, input, write = writeFileAtomicSync }) {
    if (!account) throw new FirstRunError(401, 'profile-unavailable');
    if (input?.version !== 1 || typeof input.avatarId !== 'string' || !input.avatarId) {
        throw new FirstRunError(400, 'invalid-request');
    }
    if (input.account !== account) throw new FirstRunError(409, 'profile-changed');
    const settings = JSON.parse(readFileSync(file, 'utf8'));
    if (!object(settings)) throw new FirstRunError(409, 'unreadable-profile');
    if (settings.user_avatar !== input.avatarId) throw new FirstRunError(409, 'profile-changed');
    // A lost response or two windows must never generate another write. Re-read the current
    // profile on the client rather than apply the stale form's proposed name.
    if (settings.firstRun !== true) return { version: 1, state: 'already-complete' };
    const power = settings.power_user ?? {};
    const personas = power.personas ?? {};
    const descriptions = power.persona_descriptions ?? {};
    if (!object(power) || !object(personas) || !object(descriptions)) {
        throw new FirstRunError(409, 'unreadable-profile');
    }
    const avatar = settings.user_avatar;
    const bound = Object.hasOwn(personas, avatar) ? personas[avatar] : undefined;
    if (bound != null && typeof bound !== 'string') throw new FirstRunError(409, 'unreadable-profile');
    const existing = typeof bound === 'string' && !!bound.trim();
    // Do not rename an existing persona or reset its potentially rich descriptions, lore,
    // links and unknown fields when an old profile has firstRun enabled again.
    let descriptionCreated = false;
    if (!existing) {
        const name = typeof input.name === 'string' ? input.name.trim() : '';
        if (!name || [...name].length > 64 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(name)) {
            throw new FirstRunError(400, 'invalid-name');
        }
        settings.username = name;
        power.personas = { ...personas, [avatar]: name };
        if (!Object.hasOwn(descriptions, avatar)) {
            // ST persona_description_positions.IN_PROMPT in the pinned settings format.
            power.persona_descriptions = { ...descriptions, [avatar]: { description: '', position: 0 } };
            descriptionCreated = true;
        }
        settings.power_user = power;
    }
    settings.firstRun = false;
    // Synchronous read/check/atomic replace is one event-loop turn of the profile's web
    // server. Do not introduce a second file/store or hand off before the durable commit.
    write(file, JSON.stringify(settings, null, 4), 'utf8');
    return { version: 1, state: 'saved', avatarId: avatar,
        username: settings.username || bound, personaName: existing ? bound : settings.username, descriptionCreated };
}
