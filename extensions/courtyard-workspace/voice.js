import { getContext } from '/scripts/extensions.js';
import { MEDIA_TYPE, MEDIA_SOURCE, MEDIA_DISPLAY } from '/scripts/constants.js';
import { parseVoiceRequest, speechText, VOICE_REPLY_PROMPT } from './voice-requests.js';
import { captureOrigin, sameOrigin } from './media-results.js';
import { isMediaRemoved } from './media-management.js';
import { acquireGpu } from './resources.js';
import { startTask } from './task-client.js';

import { VOICE_URL } from './endpoints.js';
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
    panel.innerHTML = '<div class="cw-voice-content"><div class="cw-mode-group"><span class="cw-label">语音</span><div class="cw-mode-switch"></div></div><p class="cw-voice-note" id="cw-voice-model"></p><div class="cw-voice-actions"></div><details id="cw-voice-custom"><summary>自己填写朗读内容</summary><div class="cw-voice-field"><label for="cw-voice-text">朗读文字</label><textarea id="cw-voice-text" class="text_pole" rows="4" placeholder="写下想让角色说的话……"></textarea></div></details><div class="cw-voice-settings"><div class="cw-voice-field"><label for="cw-voice-speed">语速</label><select id="cw-voice-speed" class="text_pole"><option value="0.8">舒缓 · 0.8 倍</option><option value="1">正常 · 1 倍</option><option value="1.2">轻快 · 1.2 倍</option><option value="1.5">快速 · 1.5 倍</option></select></div><label class="cw-voice-check cw-check"><input id="cw-voice-skip" type="checkbox"><span class="cw-check-mark" aria-hidden="true"></span>略过动作描写</label></div><details class="cw-voice-reference"><summary>参考音色</summary><p class="cw-voice-note">上传 3–10 秒中文 WAV 和对应原文。</p><div class="cw-voice-field"><label for="cw-voice-reference-file">参考音频</label><input id="cw-voice-reference-file" type="file" accept=".wav,audio/wav"></div><div class="cw-voice-field"><label for="cw-voice-reference-text">音频中的原文</label><textarea id="cw-voice-reference-text" class="text_pole" rows="3" placeholder="逐字填写音频中说的话"></textarea></div></details><div class="cw-voice-connection"></div><p id="cw-voice-status" role="status" aria-live="polite" class="cw-voice-note"></p><div id="cw-voice-result" hidden><label>最近语音</label><audio controls preload="none"></audio></div><p class="cw-voice-note">在聊天里说「把上一条回复念出来」也可生成语音。</p></div>';
    const dock = inspector.register('voice', {
        panel, label: '语音', title: '语音工作台',
        icon: 'volume-2',
        onOpen: () => { render(); check(); },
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
    custom.addEventListener('toggle', () => { last.hidden = custom.open; generate.hidden = !custom.open; });
    const saveReference = button('使用这个音色', 'save', async () => {
        const file = panel.querySelector('#cw-voice-reference-file').files[0];
        const text = panel.querySelector('#cw-voice-reference-text').value.trim();
        if (!file || !text) return tell('请先选择参考 WAV，并填写音频中的原文。', true);
        try {
            await api('/reference', { audio: await asBase64(file), text });
            tell('参考音色已更新。');
            check();
        } catch (error) { tell(error.message, true); }
    });
    panel.querySelector('.cw-voice-reference').append(saveReference);
    const connection = button('检查本机语音', 'circle', check, 'cw-status');
    panel.querySelector('.cw-voice-connection').append(connection);
    function tell(message, error = false) { status.textContent = message; status.dataset.state = error ? 'error' : 'normal'; }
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
        last.disabled = generate.disabled = saveReference.disabled = busy || imageBusy();
        stopButton.disabled = !busy && player.paused;
        speed.disabled = skip.disabled = busy;
        panel.setAttribute('aria-busy', String(busy));
    }
    async function api(route, body, signal) {
        const response = await fetch(API + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}), signal });
        if (!response.ok) { const error = await response.json(); throw new Error(typeof error.detail === 'string' ? error.detail : '语音请求未完成，请检查文本和本机服务。'); }
        return response;
    }
    let checking;
    function check(event) {
        if (event) connection.querySelector('span').textContent = '正在检查语音…';
        return checking ??= readHealth().finally(() => { checking = null; });
    }
    async function readHealth() {
        try {
            const response = await fetch(API + '/health', { signal: AbortSignal.timeout(3000) });
            if (!response.ok) throw new Error();
            const health = await response.json();
            profile = health;
            renderModel(settings().mode);
            connected = health.reference && health.models[settings().mode];
            connection.querySelector('span').textContent = connected ? '本机语音已连接' : '模型或参考音色待准备';
            connection.dataset.state = connected ? 'ready' : 'offline';
            if (health.reference_name) panel.querySelector('.cw-voice-reference .cw-voice-note').textContent = `${health.reference_name} · 支持 3–10 秒中文 WAV`;
        } catch {
            connected = false;
            profile = null;
            renderModel(settings().mode);
            connection.querySelector('span').textContent = '语音未就绪 · 点击重试';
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
        let releaseGpu, task, taskError;
        try {
            task = await startTask('audio', { phase: '准备语音', cancel: stop });
            releaseGpu = await acquireGpu(task, { signal: controller.signal });
            ownsGpu = true;
            await task.phase('加载音色与合成');
            const response = await api('/synthesize', { text, mode: settings().mode, speed: Number(settings().speed) }, controller.signal);
            const blob = await response.blob();
            await task.phase('保存语音');
            const upload = await fetch('/api/files/upload', { method: 'POST', headers: context().getRequestHeaders(), body: JSON.stringify({ name: `voice-${crypto.randomUUID()}.wav`, data: await asBase64(blob) }) });
            if (!upload.ok) throw new Error('语音保存失败。');
            const { path } = await upload.json();
            const url = path.startsWith('/') ? path : `/${path}`;
            player.src = url;
            panel.querySelector('#cw-voice-result').hidden = false;
            const message = { name: origin.name, is_user: false, is_system: true, send_date: new Date().toISOString(), mes: '已生成本机语音。', extra: { cw_recipe: { text, mode: settings().mode, speed: settings().speed, voice: profile?.voice_name }, media: [{ url, type: MEDIA_TYPE.AUDIO, source: MEDIA_SOURCE.GENERATED, title: text }], media_display: MEDIA_DISPLAY.GALLERY, media_index: 0 } };
            const saved = await saveMediaResult(origin, message);
            try { await player.play(); }
            catch { /* The visible player remains available if autoplay is blocked. */ }
            tell(saved ? '语音已加入聊天。' : '语音已生成。打开页头「待保存结果」。');
        } catch (error) {
            taskError = error;
            tell(error.name === 'AbortError' ? '已停止语音合成。' : error.message, error.name !== 'AbortError');
        } finally {
            await releaseGpu?.();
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
