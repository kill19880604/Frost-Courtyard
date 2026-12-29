import { getContext } from '/scripts/extensions.js';
import { createFrostMediaMessages } from './media-runtime.js';
const mediaMessages = createFrostMediaMessages();
import { parseVoiceRequest, speechText, VOICE_REPLY_PROMPT } from './voice-requests.js';
import { captureOrigin, sameOrigin } from './media-results.js';
import { isMediaRemoved } from './media-management.js';
import { acquireGpu } from './resources.js';
import { startTask } from './task-client.js';
import { bridge } from './bridge-client.js';
import { renderDiagnosticsPanel, runDiagnostics } from './diagnostics-ui.js';
import { setupSpeechInput } from './speech-input.js';
import { setupPortraitMotion } from './portrait-motion.js';

import { VOICE_URL, friendlyNetworkError, voiceHeaders } from './endpoints.js';
const API = VOICE_URL;
const q = selector => document.querySelector(selector);

export function setupVoice({ button, inspector, imageBusy, changed, saveMediaResult }) {
    const context = () => getContext();
    const settings = () => (context().extensionSettings.courtyardVoice ??= { mode: 'preview', speed: 1, skipActions: true });
    let profile;
    let busy = false, controller, pendingReply, connected = false, ownsGpu = false;
    const panel = document.createElement('aside');
    panel.id = 'courtyard-voice';
    panel.setAttribute('aria-label', '语音工作台');
    panel.innerHTML = '<div class="cw-voice-content"><div class="cw-mode-group"><span class="cw-label">语音</span><div class="cw-mode-switch"></div></div><p class="cw-voice-note" id="cw-voice-model"></p><div class="cw-voice-actions"></div><details id="cw-voice-custom"><summary>自定义朗读文本</summary><div class="cw-voice-field"><label for="cw-voice-text">朗读文字</label><textarea id="cw-voice-text" class="text_pole" rows="4" placeholder="写下想让角色说的话…"></textarea></div></details><div class="cw-voice-settings"><div class="cw-voice-field"><label for="cw-voice-speed">语速</label><select id="cw-voice-speed" class="text_pole"><option value="0.8">舒缓 · 0.8 倍</option><option value="1">正常 · 1 倍</option><option value="1.2">轻快 · 1.2 倍</option><option value="1.5">快速 · 1.5 倍</option></select></div><label class="cw-voice-check cw-check"><input id="cw-voice-skip" type="checkbox"><span class="cw-check-mark" aria-hidden="true"></span>略过动作描写</label><div class="cw-voice-field"><label for="cw-voice-stt-endpoint">本机 STT 接口（可选）</label><input id="cw-voice-stt-endpoint" type="url" class="text_pole" placeholder="http://127.0.0.1:8080/transcribe"></div></div><details class="cw-voice-reference"><summary>参考音色</summary><p class="cw-voice-note">上传 3–10 秒中文 WAV 与对应原文。</p><div class="cw-voice-field"><label for="cw-voice-reference-file">参考音频</label><input id="cw-voice-reference-file" type="file" accept=".wav,audio/wav"></div><div class="cw-voice-field"><label for="cw-voice-reference-text">音频原文</label><textarea id="cw-voice-reference-text" class="text_pole" rows="3" placeholder="逐字填写音频中的话"></textarea></div></details><div class="cw-voice-connection"></div><p id="cw-voice-status" role="status" aria-live="polite" class="cw-voice-note"></p><div id="cw-voice-result" hidden><label>最近语音</label><audio controls preload="none"></audio></div></div>';
    const dock = inspector.register('voice', {
        panel, label: '语音', title: '语音工作台',
        icon: 'volume-2',
        onOpen: () => { render(); check({ wake: false }); },
    });
    const status = panel.querySelector('#cw-voice-status');
    const player = panel.querySelector('audio');
    document.addEventListener('cw:media-removed', () => {
        if (!isMediaRemoved('web', player.getAttribute('src'))) return;
        player.removeAttribute('src');
        player.load();
        panel.querySelector('#cw-voice-result').hidden = true;
        tell('最近语音已删除。');
    });
    const custom = panel.querySelector('#cw-voice-custom');
    const textInput = panel.querySelector('#cw-voice-text');
    const speed = panel.querySelector('#cw-voice-speed');
    speed.value = String(settings().speed);
    const skip = panel.querySelector('#cw-voice-skip');
    skip.checked = settings().skipActions;
    const sttInput = panel.querySelector('#cw-voice-stt-endpoint');
    if (sttInput) {
        sttInput.value = String(settings().sttEndpoint || '');
        sttInput.addEventListener('change', () => {
            settings().sttEndpoint = sttInput.value.trim();
            context().saveSettingsDebounced();
        });
    }
    for (const [key, name] of [['preview', '快速'], ['quality', '高质量']]) {
        const choice = button(name, '', () => { settings().mode = key; context().saveSettingsDebounced(); render(); check(); }, 'cw-mode');
        choice.dataset.voiceMode = key;
        panel.querySelector('.cw-mode-switch').append(choice);
    }
    const last = button('朗读上一条回复', 'volume-2', () => speak(lastReply()), 'cw-primary');
    const generate = button('生成这段语音', 'volume-2', () => speak(textInput.value), 'cw-primary');
    const stopButton = button('停止', 'square', stop);
    generate.hidden = true;
    panel.querySelector('.cw-voice-actions').append(last, generate, stopButton);
    const speechHost = document.createElement('div');
    panel.querySelector('.cw-voice-actions').after(speechHost);
    setupSpeechInput({
        container: speechHost,
        button,
        onStatus: (msg, err) => tell(msg, err),
        isBusy: () => busy || imageBusy(),
        isPlaybackActive: () => !player.paused,
        stopPlayback: () => { player.pause(); player.currentTime = 0; },
        getSttEndpoint: () => String(settings().sttEndpoint || '').trim(),
    });
    const portraitToggleWrap = document.createElement('label');
    portraitToggleWrap.className = 'cw-voice-check cw-check';
    portraitToggleWrap.title = '随发声轻幅呼吸微动，开启减动效时保持静止';
    portraitToggleWrap.innerHTML = '<input id="cw-portrait-motion-toggle" type="checkbox"><span class="cw-check-mark" aria-hidden="true"></span>立绘轻动效';
    const portraitToggle = portraitToggleWrap.querySelector('input');
    portraitToggle.checked = settings().portraitMotion === true;
    panel.querySelector('.cw-voice-settings').append(portraitToggleWrap);
    const portraitMotion = setupPortraitMotion({
        getEnabled: () => settings().portraitMotion === true,
        setEnabled: v => { settings().portraitMotion = Boolean(v); context().saveSettingsDebounced(); },
        audioElement: player,
    });
    portraitToggle.addEventListener('change', () => portraitMotion.setEnabled(portraitToggle.checked));
    custom.addEventListener('toggle', () => { last.hidden = custom.open; generate.hidden = !custom.open; });
    let savingRef = false;
    const saveReference = button('使用这个音色', 'save', async () => {
        if (savingRef || busy) return;
        const file = panel.querySelector('#cw-voice-reference-file').files[0];
        const text = panel.querySelector('#cw-voice-reference-text').value.trim();
        if (!file || !text) return tell('请先选择参考 WAV，并填写音频中的原文。', true);
        savingRef = true;
        saveReference.disabled = true;
        try {
            const updated = await bridge('/api/voice/profiles/add', {
                name: file.name.replace(/\.wav$/i, '').slice(0, 60) || '参考音色', text,
                audio: await asBase64(file), activate: true,
            }, AbortSignal.timeout(30000));
            if (updated.synced && updated.appliedId === updated.desiredId) {
                await check({ wake:false });
                tell('已收到语音引擎回执，正在使用这个音色。');
            } else {
                tell('样本已保存；引擎还没有确认切换。可在「模型与模块 → 音色」重试，无需再次上传。', true);
            }
        } catch (error) { tell(error.message, true); }
        finally {
            savingRef = false;
            saveReference.disabled = busy || imageBusy();
        }
    });
    panel.querySelector('.cw-voice-reference').append(saveReference);
    const connection = button('检查本机语音', 'circle', () => check({ wake: true, manual: true }), 'cw-status');
    const voiceDiagBox = document.createElement('div');
    voiceDiagBox.hidden = true;
    const voiceDiagnose = button('诊断原因', 'sliders', async () => {
        voiceDiagnose.disabled = true;
        voiceDiagnose.setAttribute('aria-busy', 'true');
        try {
            const res = await runDiagnostics({ symptom: 'voice' });
            renderDiagnosticsPanel({
                container: voiceDiagBox,
                result: res,
                button,
                handlers: { check_voice: () => check({ wake: true, manual: true }) },
                onError: msg => tell(msg, true),
            });
        } catch (error) {
            tell(error.message, true);
        } finally {
            voiceDiagnose.disabled = false;
            voiceDiagnose.removeAttribute('aria-busy');
        }
    }, 'cw-diag-btn');
    panel.querySelector('.cw-voice-connection').append(connection, voiceDiagnose);
    panel.querySelector('.cw-voice-connection').after(voiceDiagBox);
    function tell(message, error = false) {
        status.textContent = error ? friendlyNetworkError(message, '本机语音服务暂未启动或正在唤醒，请稍候重试。') : message;
        status.dataset.state = error ? 'error' : 'normal';
    }
    function renderModel(mode) {
        const preset = profile?.presets?.[mode];
        panel.querySelector('#cw-voice-model').textContent = [
            profile?.voice_name || '本机音色', profile?.engine_label,
            preset && preset.steps + ' 步', preset && 'CFG ' + preset.cfg,
        ].filter(Boolean).join(' · ');
    }
    function render() {
        speed.value = String(settings().speed);
        const mode = settings().mode;
        renderModel(mode);
        panel.querySelectorAll('[data-voice-mode]').forEach(el => { el.setAttribute('aria-pressed', String(el.dataset.voiceMode === mode)); el.disabled = busy; });
        last.disabled = generate.disabled = busy || imageBusy();
        saveReference.disabled = savingRef || busy || imageBusy();
        stopButton.disabled = !busy && player.paused;
        speed.disabled = skip.disabled = busy;
        panel.setAttribute('aria-busy', String(busy));
    }
    async function api(route, body, signal) {
        let response;
        try {
            response = await fetch(API + route, { method: 'POST', headers: voiceHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify(body ?? {}), signal });
        } catch (err) {
            if (err?.name === 'AbortError') throw err;
            throw new Error(friendlyNetworkError(err, '本机语音服务未启动或正在唤醒，请稍候重试。'));
        }
        if (!response.ok) { const error = await response.json().catch(() => ({})); throw new Error(typeof error.detail === 'string' ? error.detail : '语音请求未完成，请检查文本和本机服务。'); }
        return response;
    }
    let passiveCheck, wakeCheck, waking, checkSeq = 0;
    function applyHealth(health) {
        profile = health;
        renderModel(settings().mode);
        const hasRef = Boolean(health.reference);
        const hasModel = Boolean(health.models?.[settings().mode]);
        connected = hasRef && hasModel;
        connection.querySelector('span').textContent = connected
            ? '本机语音已连接'
            : !hasRef
                ? '语音已启动 · 缺少参考音色'
                : '语音已启动 · 模型权重待准备';
        connection.dataset.state = connected ? 'ready' : 'offline';
        if (health.reference_name) panel.querySelector('.cw-voice-reference .cw-voice-note').textContent = `${health.reference_name} · 支持 3–10 秒中文 WAV`;
        return health;
    }
    async function probeHealth(signal) {
        const response = await fetch(API + '/health', { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(3000)]) : AbortSignal.timeout(3000) });
        if (!response.ok) throw new Error(`语音健康检查失败（HTTP ${response.status}）`);
        return applyHealth(await response.json());
    }
    async function ensureVoiceService(signal) {
        try {
            return await probeHealth(signal);
        } catch (firstErr) {
            if (signal?.aborted) throw firstErr;
        }
        connection.querySelector('span').textContent = '正在唤醒本机语音…';
        connection.dataset.state = 'offline';
        const wakePromise = waking ??= bridge(
            '/api/services/ensure',
            { serviceId: 'voice', timeoutMs: 90000 },
            AbortSignal.timeout(95000),
        ).finally(() => { waking = null; });
        const wakeResult = signal
            ? await Promise.race([
                wakePromise,
                new Promise((_, reject) => {
                    if (signal.aborted) return reject(signal.reason || Object.assign(new Error('已取消唤醒等待。'), { name: 'AbortError' }));
                    signal.addEventListener('abort', () => reject(signal.reason || Object.assign(new Error('已取消唤醒等待。'), { name: 'AbortError' })), { once: true });
                }),
            ])
            : await wakePromise;
        if (wakeResult && wakeResult.ok === false) {
            throw new Error(wakeResult.error || '语音服务未能按需启动，请检查运行环境或日志。');
        }
        return probeHealth(signal);
    }
    function check(options = {}) {
        const isEvent = options && typeof options === 'object' && 'isTrusted' in options;
        const wake = isEvent ? true : Boolean(options?.wake);
        const manual = isEvent ? true : Boolean(options?.manual);
        if (wake) {
            if (wakeCheck) return wakeCheck;
            const seq = ++checkSeq;
            connection.disabled = true;
            connection.querySelector('span').textContent = '正在检查并唤醒语音…';
            wakeCheck = readHealth({ wake: true, seq }).finally(() => {
                wakeCheck = null;
                if (seq === checkSeq) connection.disabled = false;
            });
            return wakeCheck;
        }
        if (wakeCheck) return wakeCheck;
        if (passiveCheck) return passiveCheck;
        const seq = ++checkSeq;
        if (manual) connection.querySelector('span').textContent = '正在检查语音…';
        passiveCheck = readHealth({ wake: false, seq }).finally(() => { passiveCheck = null; });
        return passiveCheck;
    }
    async function readHealth({ wake = false, seq = checkSeq } = {}) {
        try {
            if (wake) {
                await ensureVoiceService();
            } else {
                const response = await fetch(API + '/health', { signal: AbortSignal.timeout(3000) });
                if (!response.ok) throw new Error(`语音健康检查失败（HTTP ${response.status}）`);
                const data = await response.json();
                if (seq !== checkSeq) return;
                applyHealth(data);
            }
        } catch (err) {
            if (seq !== checkSeq) return;
            connected = false;
            profile = null;
            renderModel(settings().mode);
            const msg = String(err?.message || '');
            connection.querySelector('span').textContent = !wake
                ? '本机语音未启动'
                : /超时/.test(msg)
                    ? '语音启动超时 · 重试'
                    : /未安装/.test(msg)
                        ? '未安装语音环境'
                        : '语音未就绪 · 重试';
            connection.dataset.state = 'offline';
        }
    }
    function lastReply() {
        return [...context().chat].reverse().find(message => !message.is_user && !message.is_system && !message.extra?.media?.length && message.mes)?.mes || '';
    }
    async function asBase64(blob) {
        return new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1]); reader.onerror = reject; reader.readAsDataURL(blob); });
    }
    async function speak(source, request = {}) {
        if (busy) return tell('已有语音任务正在处理。');
        if (imageBusy()) return tell('请在当前配图或文字回复完成后生成语音。', true);
        const origin = captureOrigin();
        if (!origin.chatId) return tell('请先打开一条聊天，再生成语音。', true);
        const text = speechText(source || '', settings().skipActions);
        if (!text) return tell('暂无可朗读的回复。可自行填写朗读内容。', true);
        if (text.length > 3000) return tell('这段文字超过 3000 字，请分成几段朗读。', true);
        if (request.mode) settings().mode = request.mode;
        dock.open();
        busy = true;
        controller = new AbortController();
        tell('合成语音中…');
        player.pause();
        render(); changed();
        let releaseGpu, task, taskError, unconfirmedRelease = false;
        try {
            task = await startTask('audio', { phase: '准备语音', cancel: stop });
            tell('正在检查并唤醒本机语音服务…');
            await task.phase('唤醒本机语音服务');
            const health = await ensureVoiceService(controller.signal);
            if (!health.reference) throw new Error('语音服务已就绪，但尚未设置参考音色。请展开「参考音色」上传 3–10 秒 WAV 和原文。');
            if (!health.models?.[settings().mode]) throw new Error('所选语音模型权重未就绪，请前往「任务与运行 → 模型与模块」检查。');
            tell('等待显卡并合成语音…');
            releaseGpu = await acquireGpu(task, { engine: 'voice', signal: controller.signal });
            ownsGpu = true;
            await task.phase('加载音色与合成');
            tell('合成语音中…');
            const response = await api('/synthesize', { text, mode: settings().mode, speed: Number(settings().speed), gpu_managed: true }, controller.signal);
            const blob = await response.blob();
            controller.signal.throwIfAborted();
            await task.update({ phase: '保存语音', voiceTiming: response.headers.get('X-Tavern-Timing') });
            const upload = await fetch('/api/files/upload', { method: 'POST', headers: context().getRequestHeaders(), body: JSON.stringify({ name: `voice-${crypto.randomUUID()}.wav`, data: await asBase64(blob) }), signal: controller.signal });
            if (!upload.ok) throw new Error('语音保存失败。');
            const { path } = await upload.json();
            controller.signal.throwIfAborted();
            const url = path.startsWith('/') ? path : `/${path}`;
            player.src = url;
            panel.querySelector('#cw-voice-result').hidden = false;
            const message = mediaMessages.audio({ url, text, origin, recipe:{ text, mode:settings().mode, speed:settings().speed, voice:profile?.voice_name } });
            const saved = await saveMediaResult(origin, message);
            try { await player.play(); }
            catch { /* The visible player remains available if autoplay is blocked. */ }
            tell(saved ? '语音已加入聊天。' : '语音已生成。打开页头「待保存结果」。');
        } catch (error) {
            taskError = error;
            if (error.name === 'AbortError' && ownsGpu) {
                try {
                    const h = await fetch(API + '/health', { signal: AbortSignal.timeout(2500) }).then(r => r.json());
                    if (h?.busy) unconfirmedRelease = true;
                } catch { unconfirmedRelease = true; }
            }
            const msg = error.name === 'AbortError' ? '已停止语音合成。' : error.message;
            tell(msg, error.name !== 'AbortError');
        } finally {
            await releaseGpu?.({ unconfirmed: unconfirmedRelease, error: unconfirmedRelease ? '语音停止后仍在占用显卡，等待核对。' : '' });
            ownsGpu = false;
            await task?.finish(taskError, controller?.signal.aborted);
            busy = false;
            controller = null;
            render(); changed();
            context().saveSettingsDebounced();
        }
    }
    async function stop() {
        player.pause(); player.currentTime = 0;
        controller?.abort();
        if (ownsGpu) try { await api('/stop'); } catch { /* Playback can still stop if the service is offline. */ }
        tell('已停止。'); render();
    }
    document.addEventListener('cw:repeat-voice', event => { void speak(event.detail.text, event.detail); });
    document.addEventListener('cw:preset-applied', render);
    speed.addEventListener('change', () => { settings().speed = Number(speed.value); context().saveSettingsDebounced(); });
    skip.addEventListener('change', () => { settings().skipActions = skip.checked; context().saveSettingsDebounced(); });
    for (const event of ['play', 'pause', 'ended']) player.addEventListener(event, render);
    const { eventSource, eventTypes } = context();
    eventSource.on(eventTypes.GENERATION_ENDED, () => {
        if (!pendingReply) return;
        const request = pendingReply; pendingReply = null;
        context().setExtensionPrompt('courtyard_voice_reply', '', 1, 0, false, 0);
        if (sameOrigin(request.origin) && !context().chat.at(-1)?.is_user) setTimeout(() => speak(lastReply(), request), 1);
    });
    eventSource.on(eventTypes.CHAT_CHANGED, () => { pendingReply = null; context().setExtensionPrompt('courtyard_voice_reply', '', 1, 0, false, 0); render(); });
    const connectionTimer = setInterval(() => {
        if (!document.hidden && !busy && dock.isOpen()) check();
    }, 5000);
    window.addEventListener('pagehide', () => clearInterval(connectionTimer), { once: true });
    if (location.hash === '#voice') dock.open();
    render();
    return {
        isBusy: () => busy,
        update: render,
        release: () => api('/unload').catch(error => { if (!(error instanceof TypeError)) throw error; }),
        intercept(chat, abort, type) {
            if (type && type !== 'normal') return false;
            context().setExtensionPrompt('courtyard_voice_reply', '', 1, 0, false, 0);
            const last = chat.at(-1);
            if (!last?.is_user) return false;
            const request = parseVoiceRequest(last.mes);
            if (!request) return false;
            if (request.action === 'reply') {
                pendingReply = { ...request, origin: captureOrigin() };
                context().setExtensionPrompt('courtyard_voice_reply', VOICE_REPLY_PROMPT, 1, 0, false, 0);
                return true;
            }
            abort(true);
            setTimeout(() => request.action === 'stop' ? stop() : speak(request.action === 'text' ? request.text : lastReply(), request), 1);
            return true;
        },
    };
}
