// Shared F3/D8 character-level configuration resolver & safe production applier.
// Single source of truth used by frontend (app.js, presets.js), backend (tavern-kit/workspace/character-presets.mjs),
// and automated tests.
// Priority: turnOverride > sessionSettings > characterPreset > appDefaults.
// Channel guardrails (QQ permissions, quota guards, allowed drawing tiers) ALWAYS supersede presets.

export const CONFIG_FIELDS = [
    'source',
    'model',
    'effort',
    'voiceProfileId',
    'voiceMode',
    'voiceSpeed',
    'imageMode',
    'drawingEngine',
    'drawingMotif',
    'webSearch',
    'contextK',
];

function isExplicitValue(field, val) {
    if (val === undefined || val === null || val === '') return false;
    if (field === 'source' && val === 'inherit') return false;
    return true;
}

export function resolveCharacterConfig({
    appDefaults = {},
    characterPreset = null,
    sessionSettings = null,
    turnOverride = null,
    channelPolicy = null,
} = {}) {
    const resolved = {};
    const provenance = {};
    const presetOverrides = characterPreset?.overrides && typeof characterPreset.overrides === 'object'
        ? characterPreset.overrides
        : null;

    for (const field of CONFIG_FIELDS) {
        // 4. App default
        let value = appDefaults[field];
        let source = 'app_default';

        // 3. Character preset (only if field is not marked as inherited)
        const presetAllows = characterPreset && (!presetOverrides || presetOverrides[field] !== false);
        if (presetAllows && isExplicitValue(field, characterPreset[field])) {
            value = characterPreset[field];
            source = 'character_preset';
        }

        // 2. Explicit session setting
        if (sessionSettings && isExplicitValue(field, sessionSettings[field])) {
            value = sessionSettings[field];
            source = 'session';
        }

        // 1. Per-turn user override
        if (turnOverride && isExplicitValue(field, turnOverride[field])) {
            value = turnOverride[field];
            source = 'turn_override';
        }

        resolved[field] = value;
        provenance[field] = source;
    }

    // Channel policy guardrails ALWAYS override presets (e.g. QQ webSearch, quota, allowed drawing tiers).
    if (channelPolicy && typeof channelPolicy === 'object') {
        if (channelPolicy.allowWebSearch === false && resolved.webSearch === true) {
            resolved.webSearch = false;
            provenance.webSearch = 'channel_policy';
        }
        if (Array.isArray(channelPolicy.allowedImageModes) && channelPolicy.allowedImageModes.length) {
            if (!channelPolicy.allowedImageModes.includes(resolved.imageMode)) {
                resolved.imageMode = channelPolicy.allowedImageModes[0];
                provenance.imageMode = 'channel_policy';
            }
        }
        if (Array.isArray(channelPolicy.allowedDrawingEngines) && channelPolicy.allowedDrawingEngines.length && resolved.drawingEngine) {
            if (!channelPolicy.allowedDrawingEngines.includes(resolved.drawingEngine)) {
                resolved.drawingEngine = channelPolicy.allowedDrawingEngines[0];
                provenance.drawingEngine = 'channel_policy';
            }
        }
    }

    return { config: resolved, provenance };
}

export function readAppDefaults(ctx, { agyEffort = () => 'auto', chatImageMode = () => 'preview' } = {}) {
    const s = ctx?.chatCompletionSettings || {};
    const w = ctx?.extensionSettings?.courtyardWorkspace || {};
    const v = ctx?.extensionSettings?.courtyardVoice || {};
    const d = ctx?.extensionSettings?.courtyardDrawing || {};
    const activeModel = w.agyModel || (typeof ctx?.getChatCompletionModel === 'function' ? ctx.getChatCompletionModel() : (s.custom_model || s.deepseek_model || ''));
    const activeSource = w.agyModel ? 'agy' : (s.chat_completion_source || 'openai');
    return {
        source: activeSource,
        model: activeModel,
        effort: w.agyModel ? agyEffort(w.agyModel) : (w.reasoningByModel?.[activeModel] || 'auto'),
        voiceProfileId: '',
        voiceMode: v.mode || 'preview',
        voiceSpeed: Number(v.speed) || 1,
        imageMode: chatImageMode(ctx?.extensionSettings?.sd?.comfy_workflow) || 'preview',
        drawingEngine: d.engine || '',
        drawingMotif: d.motif || '',
        webSearch: w.webSearch === true,
        contextK: Number(w.compactionK) || 256,
    };
}

export function currentChatSessionKey(ctx) {
    if (!ctx || ctx.groupId) return '';
    const avatar = ctx.characters?.[ctx.characterId]?.avatar || '';
    const chatId = (typeof ctx.getCurrentChatId === 'function' ? ctx.getCurrentChatId() : ctx.chatId) || '';
    return avatar && chatId ? `${avatar}::${chatId}` : avatar;
}

export function createCharacterConfigApplier({
    getContext,
    selectConnection,
    activateVoiceProfile = async () => {},
    resolveImageWorkflow = null,
    isAllowedDrawingEngine = () => true,
    isBusy = () => false,
    agyEffort = () => 'auto',
    chatImageMode = () => 'preview',
    onApplied = () => {},
    onError = () => {},
} = {}) {
    let applySeq = 0;

    function matchesTarget(ctx, avatar, expectedScopeKey) {
        if (!ctx || ctx.groupId || !avatar) return false;
        if (ctx.characters?.[ctx.characterId]?.avatar !== avatar) return false;
        if (expectedScopeKey) {
            const liveKey = currentChatSessionKey(ctx);
            if (liveKey && liveKey !== expectedScopeKey) return false;
        }
        return true;
    }

    async function apply({
        avatar,
        scopeKey = null,
        characterPreset = null,
        sessionSettings = null,
        turnOverride = null,
        channelPolicy = null,
        appDefaults = null,
        manual = false,
    } = {}) {
        const seq = ++applySeq;
        const initialCtx = getContext();
        const targetScopeKey = scopeKey || currentChatSessionKey(initialCtx) || avatar || '';
        if (!matchesTarget(initialCtx, avatar, targetScopeKey)) {
            return { ok: false, stale: true };
        }
        if (isBusy()) {
            return { ok: false, busy: true };
        }

        const baseDefaults = appDefaults || readAppDefaults(initialCtx, { agyEffort, chatImageMode });
        const { config, provenance } = resolveCharacterConfig({
            appDefaults: baseDefaults,
            characterPreset,
            sessionSettings,
            turnOverride,
            channelPolicy,
        });

        // Apply model connection FIRST with origin & scope guard so superseded switches produce ZERO side effects.
        const needsModelSwitch = Boolean(
            config.source
            && config.source !== 'inherit'
            && config.model
            && (
                provenance.source !== 'app_default'
                || provenance.model !== 'app_default'
                || provenance.effort !== 'app_default'
                || Boolean(appDefaults)
            ),
        );
        const connOrigin = manual ? 'manual-preset' : 'auto-preset';
        const isCurrent = () => seq === applySeq && matchesTarget(getContext(), avatar, targetScopeKey) && !isBusy();

        if (needsModelSwitch) {
            let connResult;
            try {
                connResult = await selectConnection(config.source, config.model, config.effort || 'auto', {
                    origin: connOrigin,
                    scopeKey: targetScopeKey,
                    guard: isCurrent,
                });
            } catch (error) {
                if (seq !== applySeq || !matchesTarget(getContext(), avatar, targetScopeKey)) {
                    return { ok: false, stale: true };
                }
                const err = error instanceof Error ? error : new Error(String(error));
                onError(err, { avatar, scopeKey: targetScopeKey, config, provenance, manual });
                return { ok: false, connectionFailed: true, error: err, config, provenance };
            }
            if (connResult?.superseded || !isCurrent()) {
                return { ok: false, stale: true };
            }
        }

        if (config.voiceProfileId && provenance.voiceProfileId !== 'app_default') {
            try {
                await activateVoiceProfile(config.voiceProfileId);
            } catch {
                // Offline voice service does not invalidate the rest of the character config.
            }
            if (!isCurrent()) {
                return { ok: false, stale: true };
            }
        }

        const latest = getContext();
        const ws = latest.extensionSettings.courtyardWorkspace ??= {};
        const vc = latest.extensionSettings.courtyardVoice ??= {};
        const dw = latest.extensionSettings.courtyardDrawing ??= {};

        if (needsModelSwitch && config.source !== 'agy' && config.source !== 'inherit' && config.model) {
            (ws.reasoningByModel ??= {})[config.model] = config.effort || 'auto';
        }
        if (typeof config.webSearch === 'boolean') ws.webSearch = config.webSearch;
        if (Number.isFinite(Number(config.contextK)) && Number(config.contextK) >= 8) {
            ws.compactionK = Number(config.contextK);
        }
        if (config.voiceMode) vc.mode = config.voiceMode;
        if (Number.isFinite(Number(config.voiceSpeed)) && Number(config.voiceSpeed) > 0) {
            vc.speed = Number(config.voiceSpeed);
        }
        if (config.drawingEngine && isAllowedDrawingEngine(config.drawingEngine)) {
            dw.engine = config.drawingEngine;
        }
        if (config.drawingMotif) dw.motif = config.drawingMotif;
        if (config.imageMode && typeof resolveImageWorkflow === 'function') {
            const workflowFile = resolveImageWorkflow(config.imageMode);
            if (workflowFile) {
                latest.extensionSettings.sd ??= {};
                latest.extensionSettings.sd.comfy_workflow = workflowFile;
            }
        }
        latest.saveSettingsDebounced?.();
        onApplied({ avatar, scopeKey: targetScopeKey, config, provenance, manual });
        return { ok: true, config, provenance };
    }

    function invalidate() {
        applySeq += 1;
    }

    return { apply, invalidate };
}
