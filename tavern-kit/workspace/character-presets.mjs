// F3/D8: Re-exports the single canonical character-configuration resolver shared with the browser runtime.
// Priority: turnOverride > sessionSettings > characterPreset > appDefaults.
// QQ permissions, quota guards, and channel-allowed drawing tiers ALWAYS supersede presets.

export { CONFIG_FIELDS, resolveCharacterConfig } from '../../extensions/courtyard-workspace/character-config.js';
