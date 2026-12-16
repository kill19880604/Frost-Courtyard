import { getContext } from '/scripts/extensions.js';
import { isGenerating } from '/script.js';
import { createIcon } from './icons.js';
import { getChatCompletionModel, model_list } from '/scripts/openai.js';
import { yaml } from '/lib.js';
import { EFFORT_LABELS, getEffortOptions, withReasoningOverride } from './reasoning.js';
import { setupWorkspace, revealSetting } from './workspace.js';
import { parseImageRequest } from './image-requests.js';
import { setupVoice } from './voice.js';
import { parseVoiceRequest } from './voice-requests.js';
import { setupStudio, improveRecentChats } from './studio.js';
import { setupConnections } from './connections.js';
import { agySelection } from './model-catalog.js';
import { isAgyGenerating } from './agy-chat.js';
import { captureOrigin, sameOrigin, setupMediaResults, withImageRecipe } from './media-results.js';
import { isMediaRemoved, setupWebMediaManagement } from './media-management.js';
import { createImageMessage } from '/scripts/extensions/stable-diffusion/index.js';
import { connectionState, drawingReady, isPlanBridge } from './connection-state.js';
import { acquireGpu } from './resources.js';
import { startTask } from './task-client.js';
import { interceptCompaction } from './compaction.js';
import { interceptSearch, searchContextSize } from './search.js';
import { applyFixedMemory } from './memory.js';
import { setupAgentTools } from './agent-tools.js';
import { setupChatImages } from './chat-images.js';
import { setupGlass } from './glass-optics.js';
import { enterMotion, initializeMotion, portraitActivity } from './motion.js';
import { onLayerEscape, pageHeading, setupInspector, setupLayerKeys } from './layers.js';
import { COMFY_URL } from './endpoints.js';
import { bridge } from './bridge-client.js';
import { sceneFromChat, writeDrawingPrompt } from './drawing-prompts.js';

import { CHAT_IMAGES as MODES, chatImageMode } from './media-profiles.js';

const KEY = 'courtyardWorkspace';
const state = { busy: false, preflight: false, switching: false, imageService: 'checking', phase: '', notice: '', error: false };
let header, tools, status, promptInput, rawPrompt, drawButton;
let imageCheckPromise, imageCheckController, imageCheckUrl, nextImageCheck = 0, lastImageCheck = 0, imageCheckSequence = 0;
let activePanel, inspector;
let voice;
let agentTools;
let saveMediaResult, activeImageTask, imageWaitController;
let portraitKey = '', recentImageKey = '', reasoningKey = '';
const q = (selector) => document.querySelector(selector);
const context = () => getContext();
const settings = () => (context().extensionSettings[KEY] ??= { focus: false });
const activeCharacter = () => context().characterId !== undefined || Boolean(context().groupId);
const connected = () => drawingReady(context());
const mode = () => chatImageMode(context().extensionSettings.sd?.comfy_workflow);
const text = (el, value) => { if (el.textContent !== value) el.textContent = value; };

function icon(name) {
    return createIcon(name);
}

function button(label, image, action, className = '') {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = `cw-button ${className}`.trim();
    if (image) el.append(icon(image));
    const text = document.createElement('span');
    text.textContent = label;
    el.append(text);
    if (action) el.addEventListener('click', action);
    return el;
}

function nativeClick(selector) {
    const target = q(selector);
    if (!target) return tell('这个入口暂未加载，请刷新页面后重试。', true);
    target.click();
}

function tell(text, error = false, source = '') {
    const changed = state.notice !== text || state.error !== error;
    state.notice = text;
    state.error = error;
    state.noticeSource = source;
    render();
    if (changed && text && status && !status.hidden) enterMotion(status, 'notice');
}

function updateLatest() {
    const chat = q('#chat');
    const jump = q('#cw-jump-latest');
    if (chat && jump) jump.hidden = !activeCharacter() || chat.scrollHeight - chat.scrollTop - chat.clientHeight < 100;
}

function currentReasoning() {
    const model = getChatCompletionModel();
    const source = context().chatCompletionSettings.chat_completion_source;
    const entry = source === 'deepseek' ? { metadata: { default_reasoning_effort: 'high' } } : model_list.find(item => item.id === model);
    const options = context().mainApi !== 'openai' ? [] : source === 'deepseek' ? ['none', 'low', 'high', 'max'] : source === 'custom' ? getEffortOptions(entry) : [];
    const preferences = settings().reasoningByModel;
    const stored = preferences?.[model];
    const native = context().chatCompletionSettings.reasoning_effort;
    const value = stored ?? (preferences && Object.keys(preferences).some(id => !id.startsWith('agy|')) ? 'auto' : options.includes(native) ? native : 'auto');
    return { model, entry, options, value, valid: value === 'auto' || options.includes(value) };
}

function renderReasoning() {
    const primary = q('#cw-reasoning');
    const other = q('#cw-connection-effort');
    renderEffort();
    if (q('#cw-chat-model')?.dataset.switching) primary.disabled = true;
    if (!other) return;
    if (other.dataset.key !== reasoningKey) {
        other.replaceChildren(...Array.from(primary.options, option => option.cloneNode(true)));
        other.dataset.key = reasoningKey;
    }
    other.value = primary.value;
    other.disabled = primary.disabled;
    other.title = primary.title;
}

function renderEffort() {
    const select = q('#cw-reasoning');
    const agy = context().extensionSettings.courtyardWorkspace?.agyModel;
    if (agy) {
        const { name, levels, effort } = agySelection(agy);
        const key = JSON.stringify(['agy', levels]);
        if (reasoningKey !== key) {
            reasoningKey = key;
            select.replaceChildren(...levels.map(v => new Option(EFFORT_LABELS[v], v)));
        }
        select.value = effort;
        select.disabled = levels.length < 2 || isGenerating() || isAgyGenerating() || state.busy;
        select.title = levels.length > 1 ? '思考强度' : '该模型仅提供一个档位';
        q('#cw-reasoning-control').dataset.available = String(levels.length > 1);
        text(q('#cw-model-name'), name);
        q('#cw-model-toggle').title = 'Antigravity · ' + name + ' · ' + EFFORT_LABELS[effort];
        text(q('#cw-model-effort'), EFFORT_LABELS[effort]);
        return;
    }
    const { model, entry, options, value, valid } = currentReasoning();
    const key = JSON.stringify([model, options, entry?.metadata?.default_reasoning_effort, options.length ? null : value]);
    if (reasoningKey !== key) {
        reasoningKey = key;
        select.replaceChildren();
        const efforts = options.length ? ['auto', ...options] : [...new Set(['auto', value])];
        for (const effort of efforts) {
            const option = document.createElement('option');
            option.value = effort;
            option.textContent = effort === 'auto' ? `默认${entry?.metadata?.default_reasoning_effort ? ` · ${EFFORT_LABELS[entry.metadata.default_reasoning_effort] || entry.metadata.default_reasoning_effort}` : ''}` : EFFORT_LABELS[effort];
            select.append(option);
        }
    }
    select.value = valid || !options.length ? value : 'auto';
    if (options.length && valid) syncNativeReasoning(value);
    select.disabled = !options.length || isGenerating() || state.busy;
    select.title = options.length ? '思考强度' : '请选择支持思考强度的模型';
    text(q('#cw-active-model'), model || '尚未选择文字模型');
    const modelText = model || '选择聊天模型';
    text(q('#cw-model-name'), modelText);
    q('#cw-model-toggle').title = modelText + ' · 模型与思考强度';
    const effort = select.value === 'auto' ? '默认' : EFFORT_LABELS[select.value];
    text(q('#cw-model-effort'), options.length ? effort : '固定');
    q('#cw-reasoning-control').dataset.available = String(Boolean(options.length));
}

function applyReasoning(parameters) {
    if (isPlanBridge(context())) {
        parameters.n = 1;
        for (const key of ['functions', 'function_call']) delete parameters[key];
    }
    const { model, options, value, valid } = currentReasoning();
    if (parameters.model !== model || !options.length) return;
    if (!valid) throw new Error('模型的思考档位已变化，请重新选择思考强度后发送。');
    if (parameters.chat_completion_source === 'deepseek') {
        parameters.include_reasoning = value !== 'none';
        if (value === 'auto' || value === 'none') delete parameters.reasoning_effort;
        else parameters.reasoning_effort = value;
        return;
    }
    if (parameters.chat_completion_source !== 'custom') return;
    withReasoningOverride(parameters, value, value => yaml.parse(value));
}

function setReasoning() {
    if (settings().agyModel) return;
    const { model, options } = currentReasoning();
    const value = q('#cw-reasoning').value;
    if (value !== 'auto' && !options.includes(value)) return;
    (settings().reasoningByModel ??= {})[model] = value;
    syncNativeReasoning(value);
    context().saveSettingsDebounced();
    renderReasoning();
    const feedback = q('#cw-model-feedback');
    feedback.textContent = '已设为' + EFFORT_LABELS[value];
    enterMotion(feedback, 'notice');
}

function syncNativeReasoning(value) {
    context().chatCompletionSettings.reasoning_effort = value;
    const native = q('#openai_reasoning_effort');
    if (!native) return;
    if (![...native.options].some(option => option.value === value)) {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = EFFORT_LABELS[value];
        native.append(option);
    }
    native.value = value;
}

function renderIdentity(selected) {
    const ctx = context();
    const character = selected && !ctx.groupId ? ctx.characters[ctx.characterId] : null;
    const source = character?.avatar && character.avatar !== 'none' ? ctx.getThumbnailUrl('avatar', character.avatar) : '';
    const key = `${ctx.name2}|${source}|${selected}`;
    if (key !== portraitKey) {
        portraitKey = key;
        const frame = q('#cw-character-avatar');
        frame.replaceChildren();
        frame.classList.remove('cw-has-portrait');
        text(frame, [...(selected ? ctx.name2 || '对话' : '霜庭')][0]);
        frame.setAttribute('aria-label', selected ? `${ctx.name2 || '当前角色'}头像` : '霜庭');
        if (source) {
            const image = document.createElement('img');
            image.alt = '';
            image.onload = () => { if (portraitKey === key) { frame.replaceChildren(image); frame.classList.add('cw-has-portrait'); } };
            image.src = source;
        }
    }
    q('#cw-chat-welcome').hidden = !selected || ctx.chat.length > 0;
    text(q('#cw-welcome-title'), selected ? '故事从这一句开始' : '在霜庭，留一段对话');
    text(q('#cw-welcome-copy'), selected ? '写下想说的话，也可以为这个场景配一张图。' : '从左侧选择角色，再慢慢聊。');
}

function renderRecentImage() {
    const images = q('#chat').querySelectorAll('.mes_img');
    let image = null;
    for (let i = images.length - 1; i >= 0; i--) {
        const candidate = images[i];
        if (candidate.closest('.mes[is_user="true"]')) continue;
        try {
            const url = new URL(candidate.src, location.href);
            if (url.origin === location.origin && url.pathname.startsWith('/user/images/') && !isMediaRemoved('web', url.pathname)) {
                image = candidate;
                break;
            }
        } catch {}
    }
    const source = image?.src || '';
    if (source === recentImageKey) return;
    recentImageKey = source;
    const recent = q('#cw-recent-image');
    recent.hidden = !source;
    if (source) {
        let thumbnail = recent.querySelector('img');
        if (!thumbnail) {
            thumbnail = document.createElement('img');
            thumbnail.alt = '当前聊天最近的配图';
            thumbnail.loading = 'lazy';
            recent.querySelector('a').prepend(thumbnail);
        }
        thumbnail.src = source;
        recent.querySelector('a').href = source;
    } else {
        recent.querySelector('img')?.remove();
        recent.querySelector('a').removeAttribute('href');
    }
}

function openImageSettings() {
    const drawer = q('#extensions-settings-button');
    if (drawer?.querySelector('.closedDrawer')) nativeClick('#extensions-settings-button .drawer-toggle');
    const sd = q('#sd_container');
    revealSetting(sd);
    const toggle = sd?.querySelector('.inline-drawer-toggle');
    if (sd && toggle && sd.querySelector('.inline-drawer-content')?.offsetHeight === 0) toggle.click();
    q('#sd_comfy_workflow')?.focus({ preventScroll: false });
}

async function runCommand(text) {
    const result = await context().executeSlashCommandsWithOptions(text, { handleParserErrors: false, handleExecutionErrors: false });
    if (result?.isError) throw new Error('酒馆未能完成操作，请查看提示后重试。');
    return result;
}

async function setMode(key) {
    if (state.busy || state.preflight || state.switching || isGenerating()) return;
    state.switching = true;
    state.notice = '';
    render();
    try {
        await runCommand(`/icw ${MODES[key].file}`);
        if (mode() !== key) throw new Error('没有切换成功，请在“绘图设置”中确认两个 Anima 工作流仍然存在。');
        tell(`已切换至${MODES[key].name}。`);
    } catch (error) {
        tell(error.message, true);
    } finally {
        state.switching = false;
        render();
    }
}

async function checkImageService(showChecking = true) {
    if (context().extensionSettings.sd?.source !== 'comfy') {
        imageCheckController?.abort();
        imageCheckSequence++;
        imageCheckPromise = undefined;
        state.imageService = 'other';
        return render();
    }
    const url = context().extensionSettings.sd.comfy_url;
    if (imageCheckPromise && imageCheckUrl === url) return imageCheckPromise;
    imageCheckController?.abort();
    imageCheckController = new AbortController();
    imageCheckUrl = url;
    const sequence = ++imageCheckSequence;
    const wasReady = state.imageService === 'ready';
    if (showChecking) state.imageService = 'checking';
    render();
    const controller = imageCheckController;
    const timeout = setTimeout(() => controller.abort(), 8000);
    imageCheckPromise = (async () => {
        try {
            const local = url?.replace(/\/+$/, '') === COMFY_URL;
            const ready = local
                ? (await bridge('/api/drawing/health', undefined, controller.signal)).online
                : (await fetch('/api/sd/comfy/ping', {
                    method: 'POST', headers: context().getRequestHeaders(),
                    body: JSON.stringify({ url }), signal: controller.signal,
                })).ok;
            if (sequence === imageCheckSequence) state.imageService = ready ? 'ready' : 'offline';
        } catch {
            if (sequence === imageCheckSequence) state.imageService = 'offline';
        } finally {
            clearTimeout(timeout);
            if (sequence === imageCheckSequence) {
                imageCheckPromise = undefined;
                lastImageCheck = Date.now();
                nextImageCheck = lastImageCheck + (state.imageService === 'ready' ? 30000 : 5000);
                if (!wasReady && state.imageService === 'ready') document.dispatchEvent(new Event('cw:comfy-ready'));
                if (state.imageService === 'ready' && state.noticeSource === 'image') { state.notice = ''; state.error = false; state.noticeSource = ''; }
                render();
            }
        }
    })();
    return imageCheckPromise;
}

async function generate({ request = null, description = '', raw = false } = {}) {
    if (state.busy || state.preflight || state.switching || isGenerating() || !activeCharacter()) return;
    const origin = captureOrigin();
    if (voice?.isBusy()) return tell('语音正在合成，完成后再配图。', true);
    if (request?.mode && request.mode !== mode()) {
        await setMode(request.mode);
        if (request.mode !== mode()) return;
    }
    const recipe = request?.recipe;
    const needsDraft = !raw && !recipe;
    const selectedMode = mode();
    if (needsDraft && !selectedMode) return tell('先选择「快速」或「精画」。', true);
    if (needsDraft && !connected()) return tell('主模型未连接。打开左侧「连接」重试。', true);
    const brief = (recipe?.prompt || description).trim();
    if (context().extensionSettings.sd?.source !== 'comfy') return tell('绘图来源已改变，请先在绘图设置中选择 ComfyUI。', true);
    if (state.imageService !== 'ready' || Date.now() - lastImageCheck > 10000) {
        state.preflight = true;
        render();
        try { await checkImageService(); }
        finally { state.preflight = false; render(); }
    }
    if (state.imageService !== 'ready') return tell('本机绘图服务还未就绪。请运行 Start-Tavern.cmd；页面会每隔几秒自动重连，也可点击连接状态立即重试。', true, 'image');
    if (!sameOrigin(origin)) return tell('聊天已切换，请在目标聊天重新配图。', true);
    const command = context().SlashCommandParser.commands.imagine;
    if (!command) return tell('图像生成扩展尚未就绪，请刷新页面后重试。', true);
    state.busy = true;
    state.notice = '';
    state.error = false;
    state.phase = '准备配图…';
    render();
    let releaseGpu, task, taskError, generated = false;
    try {
        imageWaitController = new AbortController();
        task = activeImageTask = await startTask('image', { phase: '准备配图', cancel: async () => {
            imageWaitController?.abort();
        } });
        // Pass a literal argument to the registered native callback: user text cannot become a slash-command pipeline.
        let trigger = recipe ? brief : `{{charPrefix}}, ${brief}`;
        if (needsDraft) {
            state.phase = '主模型正在编写提示词…';
            render();
            await task.phase('主模型编写绘图提示词');
            const ctx = context(), sd = ctx.extensionSettings.sd;
            const character = ctx.characters[ctx.characterId];
            const characterTags = ctx.substituteParams('{{charPrefix}}');
            const matchHint = [request?.text || brief, character?.name].filter(Boolean).join(' ').slice(0, 240);
            const archiveCharacters = matchHint
                ? await bridge('/api/drawing/characters?match=' + encodeURIComponent(matchHint), undefined, AbortSignal.timeout(900))
                    .then(res => Array.isArray(res?.characters) ? res.characters : []).catch(() => [])
                : [];
            const { text } = await writeDrawingPrompt(ctx, {
                mode: selectedMode, signal: imageWaitController.signal, description: request?.text || brief || '根据当前对话为最近的场景配图。',
                background: [sceneFromChat(ctx.chat, character), characterTags && '角色绘图标签：' + characterTags].filter(Boolean).join('\n\n'),
                archiveCharacters,
                prefix: sd.prompt_prefix, aspect: sd.width + '×' + sd.height,
            });
            imageWaitController.signal.throwIfAborted();
            if (!sameOrigin(origin)) return tell('聊天已切换。请在目标聊天重新发送配图请求。', true);
            if (request) {
                trigger = text;
            } else {
                state.phase = '等待确认提示词…';
                render();
                await task.phase('等待确认提示词');
                const edited = await ctx.Popup.show.input('确认绘图提示词', null, text, {
                    rows: 8, okButton: '确认生成', cancelButton: '取消',
                });
                if (typeof edited !== 'string' || !edited.trim()) {
                    imageWaitController.abort();
                    return tell('已取消配图。');
                }
                imageWaitController.signal.throwIfAborted();
                if (!sameOrigin(origin)) return tell('聊天已切换。请在目标聊天重新配图。', true);
                trigger = edited;
            }
        }
        const args = { _literalPrompt: true };
        args._abortController = imageWaitController.signal;
        let attached = false;
        args._onResult = async (...result) => { await task.phase('保存配图'); attached = await saveMediaResult(origin, createImageMessage(...result.slice(0, 7), origin.name, result[7])); };
        releaseGpu = await acquireGpu(task, { signal: imageWaitController.signal });
        await task.phase('本机绘图');
        const url = await withImageRecipe(recipe, () => command.callback(args, trigger));
        generated = !!url;
        if (!generated && !imageWaitController.signal.aborted) taskError = Error('本次未生成图片。');
        if (url && !attached) tell('图片已生成。打开页头「待保存结果」。');
        else tell(url ? '配图已加入聊天。' : '本次未生成图片。');
    } catch (error) {
        taskError = error;
        console.error('[霜庭工作台]', error);
        tell(imageWaitController?.signal.aborted ? '已取消配图。' : needsDraft ? error.message : '配图失败。检查绘图连接后重试。', !imageWaitController?.signal.aborted);
    } finally {
        await releaseGpu?.();
        await task?.finish(taskError, imageWaitController?.signal.aborted);
        activeImageTask = null; imageWaitController = null;
        state.busy = false;
        state.phase = '';
        render();
    }
}

globalThis.CW_ImageRequest = async (chat, contextSize, abort, type) => {
    try { contextSize = await applyFixedMemory(contextSize); }
    catch (error) { abort(true); window.toastr.error(error.message, '会话记忆'); return; }
    if (await interceptCompaction(chat, searchContextSize(contextSize), abort, type)) return;
    if (agentTools?.enabled()) {
        try { if (await agentTools.prepare(type)) return; }
        catch (error) { abort(true); window.toastr.error(error.message, '智能工具'); return; }
    }
    const userText = [...chat].reverse().find(m => m.is_user)?.mes || '';
    const voiceRequest = parseVoiceRequest(userText);
    if (await interceptSearch(chat, contextSize, abort, type, { skip: Boolean(parseImageRequest(userText) || voiceRequest && voiceRequest.action !== 'reply') })) return;
    if (voice?.intercept(chat, abort, type)) return;
    if (type && type !== 'normal') return;
    const last = chat.at(-1);
    if (!last?.is_user || !last.mes || context().extensionSettings.sd?.source !== 'comfy') return;
    const request = parseImageRequest(last.mes);
    if (!request) return;
    abort(true);
    if (state.busy || state.preflight || state.switching) return tell('已有配图任务正在处理，完成后再发送下一张。');
    // The native generation must release its busy flag before the quiet prompt request starts.
    setTimeout(() => generate({ request }), 1);
};

function render() {
    if (!header || !tools) return;
    const ctx = context();
    const selected = activeCharacter();
    const working = state.busy || state.preflight || isGenerating() || voice?.isBusy();
    const selectedMode = mode();
    const imageReady = state.imageService === 'ready';
    const role = ctx.groupId ? ctx.groups?.find(group => group.id === ctx.groupId)?.name || '群聊' : ctx.name2;
    const chat = selected ? ctx.getCurrentChatId() : '';
    const title = selected ? role || chat || '当前聊天' : '聊天工作区';
    const subtitle = selected ? (chat && chat !== title ? chat : '网页对话') : '本机酒馆';
    text(q('#cw-character-name'), title);
    q('#cw-character-name').title = title;
    const displayChat = subtitle.startsWith(title + ' - ') ? subtitle.slice(title.length + 3) : subtitle;
    const stamp = /^(\d{4}-\d{1,2}-\d{1,2}) @(\d+)h (\d+)m .*$/u.exec(displayChat);
    text(q('#cw-chat-subtitle'), stamp ? stamp[1] + ' · ' + stamp[2].padStart(2, '0') + ':' + stamp[3].padStart(2, '0') : displayChat);
    q('#cw-chat-subtitle').title = subtitle;
    header.dataset.activeChat = String(selected);
    renderIdentity(selected);
    renderReasoning();
    const chatStatus = q('#cw-chat-status');
    const agy = settings().agyModel;
    text(chatStatus.querySelector('span'), agy ? 'Antigravity · ' + agySelection(agy).name : connectionState(ctx).text);
    chatStatus.setAttribute('aria-label', chatStatus.textContent);
    chatStatus.dataset.state = agy ? 'agy' : connected() ? 'ready' : 'offline';
    const imageStatus = q('#cw-image-status');
    text(imageStatus.querySelector('span'), ({ ready: '本机绘图已连接', offline: '绘图未就绪 · 自动重连', checking: '检查绘图连接…', other: '切换到 ComfyUI 设置' })[state.imageService]);
    imageStatus.setAttribute('aria-label', imageStatus.textContent);
    imageStatus.dataset.state = imageReady ? 'ready' : state.imageService;
    imageStatus.disabled = state.imageService === 'checking';
    for (const el of tools.querySelectorAll('[data-mode]')) {
        const active = el.dataset.mode === selectedMode;
        el.setAttribute('aria-pressed', String(active));
        el.disabled = working || state.switching || state.imageService === 'other';
    }
    text(q('#cw-mode-detail'), selectedMode ? `${MODES[selectedMode].detail} · ${ctx.extensionSettings.sd.width} × ${ctx.extensionSettings.sd.height}` : '正在使用其他工作流');
    q('#cw-scene-image').disabled = !selected || !connected() || working || state.switching || state.imageService === 'other';
    q('#cw-scene-image').title = !selected ? '先选择一个角色' : !connected() ? '请连接酒馆主模型' : '由主模型为最近的对话写绘图提示词';
    q('#cw-scene-image').hidden = !q('#cw-prompt-panel').hidden;
    drawButton.disabled = !selected || !promptInput.value.trim() || working || state.switching || state.imageService === 'other' || (!rawPrompt.checked && !connected());
    drawButton.hidden = q('#cw-prompt-panel').hidden;
    header.querySelectorAll('[data-needs-character]').forEach(el => { el.disabled = !selected || working; });
    q('#cw-gallery').disabled = !selected;
    updateLatest();
    const focus = Boolean(settings().focus);
    document.body.classList.toggle('courtyard-focus', focus);
    if (focus) inspector?.dismiss();
    q('#cw-focus').setAttribute('aria-pressed', String(focus));
    text(q('#cw-focus span'), focus ? '退出专注' : '专注阅读');
    q('#cw-focus').setAttribute('aria-label', focus ? '退出专注' : '专注阅读');
    q('#cw-focus').title = '收起左侧导航和辅助工具，保留输入框；再次点击恢复';
    let message = state.notice;
    if (state.busy) message = state.phase;
    else if (state.preflight) message = '正在检查本机绘图连接…';
    else if (isGenerating()) message = '正在回复，稍候再配图。';
    else if (!selected) message = '从左侧选择角色开始聊天；配图可切换精画与快速。';
    status.hidden = !message;
    text(status, message);
    status.dataset.state = state.error && !state.busy ? 'error' : 'normal';
    tools.setAttribute('aria-busy', String(state.busy || state.preflight));
    voice?.update();
}

function closePanel(panel = activePanel, restoreFocus = true) {
    const targets = panel ? [panel] : [...document.querySelectorAll('#top-settings-holder .drawer-content.openDrawer')];
    for (const target of targets) {
        if (!target?.classList.contains('openDrawer')) continue;
        const drawer = target.closest('.drawer');
        const toggle = drawer?.querySelector('.drawer-toggle');
        toggle?.click();
        if (target.classList.contains('openDrawer')) {
            target.classList.remove('openDrawer', 'pinnedOpen');
            target.classList.add('closedDrawer');
            const iconEl = toggle?.querySelector('.drawer-icon');
            iconEl?.classList.remove('openIcon', 'drawerPinnedOpen');
            iconEl?.classList.add('closedIcon');
        }
        if (restoreFocus) toggle?.querySelector('.drawer-icon')?.focus({ preventScroll: true });
    }
}

function setupPanelLayout() {
    const holder = q('#top-settings-holder');
    const panels = [...holder.querySelectorAll('.drawer-content')];
    holder.dataset.drawerKeepOpen = '';
    const scrim = document.createElement('div');
    scrim.id = 'cw-panel-scrim';
    scrim.hidden = true;
    scrim.addEventListener('click', () => closePanel());
    document.body.append(scrim);
    let measureFrame;
    const measure = () => {
        measureFrame = 0;
        const body = document.body;
        const rect = holder.getBoundingClientRect();
        if (rect.height) {
            const edge = `${Math.ceil(rect.bottom + 12)}px`;
            if (body.style.getPropertyValue('--cw-nav-edge') !== edge) body.style.setProperty('--cw-nav-edge', edge);
        }
        const height = `${Math.floor(window.visualViewport?.height || window.innerHeight)}px`;
        if (body.style.getPropertyValue('--cw-viewport-height') !== height) body.style.setProperty('--cw-viewport-height', height);
    };
    const scheduleMeasure = () => { measureFrame ||= requestAnimationFrame(measure); };
    new ResizeObserver(scheduleMeasure).observe(holder);
    window.addEventListener('resize', scheduleMeasure, { passive: true });
    window.visualViewport?.addEventListener('resize', scheduleMeasure, { passive: true });
    for (const panel of panels) {
        panel.dataset.drawerTransition = 'overlap';
        const drawer = panel.closest('.drawer');
        const label = drawer.querySelector('.cw-nav-label')?.textContent || '设置';
        const original = panel.querySelector('h3');
        const { root: bar, actions } = pageHeading({ button, label, close: () => closePanel(panel) });
        bar.classList.add('cw-panel-toolbar');
        if (original) {
            const help = original.querySelector('a.notes-link');
            if (help) actions.append(help.cloneNode(true));
            original.classList.add('cw-original-panel-title');
        }
        panel.prepend(bar);
        panel.setAttribute('role', 'region');
        panel.setAttribute('aria-label', label);
        drawer.querySelector('.drawer-icon')?.setAttribute('aria-controls', panel.id);
    }
    const syncPanels = () => {
        const open = panels.filter(panel => panel.classList.contains('openDrawer'));
        const next = open.find(panel => panel !== activePanel) || open[0];
        for (const panel of open) if (panel !== next) closePanel(panel, false);
        const changed = activePanel !== next;
        activePanel = next;
        if (changed && next) {
            document.dispatchEvent(new CustomEvent('cw:panel-open', { detail: 'page' }));
        }
        const blockMainStage = Boolean(next) && !document.body.matches('.cw-workbench-open, .cw-qq-open');
        scrim.hidden = !blockMainStage;
        q('#cw-main-stage')?.toggleAttribute('inert', blockMainStage);
        document.body.classList.toggle('cw-native-page-open', blockMainStage);
        for (const panel of panels) {
            panel.inert = panel !== next;
            panel.closest('.drawer').querySelector('.drawer-icon')?.setAttribute('aria-expanded', String(panel === next));
        }
        if (changed && next) {
            next.querySelector('.cw-back-home')?.focus({ preventScroll: true });
        } else if (changed && !document.body.matches('.cw-workbench-open, .cw-qq-open') && !q('#sheld').hasAttribute('data-cw-inspector-open')) {
            document.dispatchEvent(new CustomEvent('cw:panel-open', { detail: 'chat' }));
        }
    };
    const observer = new MutationObserver(syncPanels);
    for (const panel of panels) observer.observe(panel, { attributes: true, attributeFilter: ['class'] });
    onLayerEscape(25, () => {
        if (!activePanel) return false;
        closePanel();
        return true;
    });
    measure();
    syncPanels();
}

function improveNavigation() {
    const navIcons = {
        'ai-config-button': 'sliders', 'sys-settings-button': 'plug',
        'advanced-formatting-button': 'type', 'WI-SP-button': 'book-open',
        'user-settings-button': 'palette',
        'extensions-settings-button': 'puzzle', 'persona-management-button': 'user-round',
        'rightNavHolder': 'contact-round',
    };
    const entries = [
        ['rightNavHolder', '角色'], ['sys-settings-button', '连接'],
        ['user-settings-button', '设置'], ['extensions-settings-button', '扩展'],
        ['ai-config-button', '参数', true],
        ['advanced-formatting-button', '格式', true], ['WI-SP-button', '世界书', true],
        ['persona-management-button', '我的设定', true],
    ];
    for (const [id, label, secondary] of entries) {
        const drawer = document.getElementById(id);
        const target = drawer?.querySelector('.drawer-icon');
        if (!target) continue;
        if (secondary) drawer.classList.add('cw-nav-secondary');
        target.classList.add('cw-drawn-icon');
        target.prepend(icon(navIcons[id]));
        const text = document.createElement('span');
        text.className = 'cw-nav-label';
        text.textContent = label;
        text.setAttribute('aria-hidden', 'true');
        target.append(text);
        target.setAttribute('aria-label', label);
    }
    const holder = q('#top-settings-holder');
    for (const [id, , secondary] of entries) if (!secondary) holder.append(document.getElementById(id));
    for (const [id, , secondary] of entries) if (secondary) holder.append(document.getElementById(id));
}

function createHeader() {
    header = document.createElement('header');
    header.id = 'courtyard-header';
    header.innerHTML = '<div class="cw-chat-profile"><div id="cw-character-avatar" role="img"></div><div class="cw-chat-identity"><strong id="cw-character-name"></strong><span id="cw-chat-subtitle"></span></div></div><div class="cw-header-actions"><div class="cw-inspector-actions" role="group" aria-label="右侧工具"></div></div>';
    q('#sheld').prepend(header);
    const actions = header.querySelector('.cw-header-actions');
    const menu = document.createElement('div');
    menu.id = 'cw-model-menu';
    menu.className = 'cw-flyout';
    menu.setAttribute('popover', 'auto');
    menu.innerHTML = '<div id="cw-model-select-row"><label for="cw-chat-model">聊天模型</label><span id="cw-active-model" hidden></span></div><div id="cw-reasoning-control"><label for="cw-reasoning">思考强度</label><select id="cw-reasoning" aria-label="模型思考强度"><option value="auto">默认</option></select></div><p id="cw-model-feedback" role="status"></p>';
    const modelToggle = button('聊天模型', 'wand-sparkles', null, 'cw-model-trigger');
    modelToggle.id = 'cw-model-toggle';
    modelToggle.setAttribute('popovertarget', menu.id);
    modelToggle.querySelector('span').id = 'cw-model-name';
    const effort = document.createElement('small');
    effort.id = 'cw-model-effort';
    modelToggle.append(effort);
    modelToggle.setAttribute('aria-label', '模型与思考强度');
    modelToggle.setAttribute('aria-expanded', 'false');
    modelToggle.setAttribute('aria-controls', menu.id);
    actions.prepend(modelToggle);
    header.append(menu);
    function place() {
        const rect = modelToggle.getBoundingClientRect();
        menu.style.transformOrigin = 'calc(100% - ' + rect.width / 2 + 'px) top';
        menu.style.setProperty('--cw-flyout-top', (rect.bottom + 8) + 'px');
        menu.style.setProperty('--cw-flyout-right', Math.max(14, innerWidth - rect.right) + 'px');
    }
    menu.addEventListener('beforetoggle', event => {
        modelToggle.setAttribute('aria-expanded', String(event.newState === 'open'));
        if (event.newState === 'open') place();
    });
    window.addEventListener('resize', () => { if (menu.matches(':popover-open')) place(); }, { passive: true });
    document.addEventListener('cw:panel-open', () => menu.hidePopover());
    onLayerEscape(95, () => {
        if (!menu.matches(':popover-open')) return false;
        menu.hidePopover();
        modelToggle.focus({ preventScroll: true });
        return true;
    });
    q('#cw-reasoning').addEventListener('change', setReasoning);
    const history = button('聊天记录', 'clock-rotate-left', () => nativeClick('#option_select_chat'));
    history.id = 'cw-history';
    history.setAttribute('aria-label', '聊天记录');
    history.title = '聊天记录';
    history.dataset.needsCharacter = '';
    const fresh = button('新聊天', 'plus', () => nativeClick('#option_start_new_chat'));
    fresh.id = 'cw-new-chat';
    fresh.setAttribute('aria-label', '新聊天');
    fresh.title = '新聊天';
    fresh.dataset.needsCharacter = '';
    const focus = button('专注阅读', 'book-open', () => {
        closePanel(activePanel, false);
        settings().focus = !settings().focus;
        context().saveSettingsDebounced();
        render();
        q('#send_textarea')?.focus({ preventScroll: true });
    });
    focus.id = 'cw-focus';
    actions.append(history, fresh, focus);
    const welcome = document.createElement('div');
    welcome.id = 'cw-chat-welcome';
    welcome.hidden = true;
    welcome.append(icon('courtyard'));
    const title = document.createElement('strong');
    title.id = 'cw-welcome-title';
    const copy = document.createElement('p');
    copy.id = 'cw-welcome-copy';
    welcome.append(title, copy);
    q('#chat').before(welcome);
}

function prepareGallery() {
    const panel = q('#gallery');
    if (!panel || panel.dataset.cwReady) return;
    panel.dataset.cwReady = 'true';
    panel.setAttribute('role', 'region');
    panel.setAttribute('aria-label', '角色图库');
    const close = panel.querySelector('#galleryclose');
    if (close) {
        close.setAttribute('role', 'button');
        close.setAttribute('aria-label', '关闭图库');
        close.title = '关闭图库';
        close.tabIndex = 0;
        close.addEventListener('keydown', event => {
            if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); close.click(); }
            if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close.click(); }
        });
        close.addEventListener('click', () => q('#cw-gallery')?.focus());
    }
    panel.querySelector('.gallery-sort-select')?.setAttribute('aria-label', '图库排序');
    const add = panel.querySelector('.dragTitle .menu_button');
    if (add) {
        add.title = '添加图片';
        add.setAttribute('aria-label', '添加图片');
        const label = add.querySelector('div');
        if (label) label.textContent = '添加图片';
    }
    const folder = panel.querySelector('.gallery-folder-input');
    folder?.setAttribute('aria-label', '图库文件夹');
    folder?.setAttribute('placeholder', '文件夹名称');
    const hint = document.createElement('p');
    hint.className = 'cw-gallery-hint';
    hint.textContent = '聊天中生成的配图会保存在这里，也可添加本地图片。';
    panel.querySelector('#dragGallery')?.before(hint);
    const empty = document.createElement('div');
    empty.className = 'cw-gallery-empty';
    empty.append(icon('courtyard'));
    const title = document.createElement('strong');
    title.textContent = '把故事里的画面，留在这里';
    const copy = document.createElement('p');
    copy.textContent = '点击上方“添加图片”，或回到聊天生成第一张配图。';
    empty.append(title, copy);
    panel.querySelector('#dragGallery')?.before(empty);
    const updateEmpty = () => { empty.hidden = Boolean(panel.querySelector('.nGY2GThumbnail')); };
    const observer = new MutationObserver(updateEmpty);
    observer.observe(panel.querySelector('#dragGallery'), { childList: true, subtree: true });
    panel.querySelector('#galleryclose')?.addEventListener('click', () => observer.disconnect(), { once: true });
    context().eventSource.once(context().eventTypes.CHAT_CHANGED, () => observer.disconnect());
    updateEmpty();
}

function createTools() {
    tools = document.createElement('section');
    tools.id = 'courtyard-tools';
    tools.setAttribute('aria-label', '聊天与配图工具');
    tools.innerHTML = '<div class="cw-tools-row"><div class="cw-mode-group"><span class="cw-label">配图</span><div class="cw-mode-switch" role="group" aria-label="绘图模型"></div></div><div class="cw-picture-actions"></div></div><div class="cw-tools-footer"><div class="cw-service-row"></div><div class="cw-secondary-tools"></div></div><p id="cw-operation-status" role="status" aria-live="polite" aria-atomic="true" hidden></p>';
    const modes = tools.querySelector('.cw-mode-switch');
    for (const [key, value] of Object.entries(MODES)) {
        const el = button(value.name, null, () => setMode(key), 'cw-mode');
        el.dataset.mode = key;
        el.title = key === 'preview' ? '适合预览构图；使用快速工作流' : '适合细化画面；使用精画工作流';
        el.setAttribute('aria-pressed', 'false');
        modes.append(el);
    }
    const scene = button('为此刻配图', 'image', () => generate(), 'cw-primary cw-ripple-target');
    scene.id = 'cw-scene-image';
    const custom = document.createElement('div');
    custom.id = 'cw-prompt-panel';
    custom.className = 'cw-prompt-body';
    custom.hidden = true;
    custom.innerHTML = `<label for="cw-prompt">想画什么？</label>
        <textarea id="cw-prompt" rows="2" placeholder="例如：白裙、坐在窗边、双手端着茶杯，温暖的午后阳光。"></textarea>
        <div class="cw-prompt-actions"><label class="cw-check"><input type="checkbox" id="cw-use-raw-prompt"><span class="cw-check-mark" aria-hidden="true"></span>使用现成提示词</label></div>`;
    const describe = button('自己描述画面', 'pencil', () => {
        custom.hidden = !custom.hidden;
        describe.setAttribute('aria-expanded', String(!custom.hidden));
        render();
        if (!custom.hidden) { enterMotion(custom, 'swap'); promptInput.focus({ preventScroll: true }); }
    }, 'cw-secondary');
    describe.id = 'cw-describe';
    describe.setAttribute('aria-expanded', 'false');
    describe.setAttribute('aria-controls', custom.id);
    const gallery = button('图库', 'images', async () => {
        try {
            await runCommand('/show-gallery');
            prepareGallery();
        } catch { tell('图库未打开，请稍后重试。', true); }
    });
    gallery.id = 'cw-gallery';
    gallery.setAttribute('aria-label', '图库');
    tools.querySelector('.cw-picture-actions').append(scene, describe, gallery);
    const chatStatus = button('文字未连接', 'circle', () => nativeClick('#sys-settings-button .drawer-toggle'), 'cw-status');
    chatStatus.id = 'cw-chat-status';
    chatStatus.dataset.short = '文字';
    chatStatus.title = '文字连接状态；点击打开连接设置';
    const imageStatus = button('检查绘图连接…', 'circle', () => state.imageService === 'other' ? openImageSettings() : checkImageService(), 'cw-status');
    imageStatus.id = 'cw-image-status';
    imageStatus.dataset.short = '绘图';
    imageStatus.title = '点击立即检查；未就绪时会自动重连。连通表示服务可访问，生成时才会加载模型。';
    const detail = document.createElement('span');
    detail.id = 'cw-mode-detail';
    tools.querySelector('.cw-service-row').append(chatStatus, imageStatus, detail);
    promptInput = custom.querySelector('textarea');
    rawPrompt = custom.querySelector('#cw-use-raw-prompt');
    rawPrompt.addEventListener('change', render);
    promptInput.addEventListener('input', render);
    drawButton = button('生成这张图', 'image', () => generate({ description: promptInput.value, raw: rawPrompt.checked }), 'cw-primary');
    drawButton.id = 'cw-direct-image';
    drawButton.hidden = true;
    tools.querySelector('.cw-picture-actions').prepend(drawButton);
    const advanced = button('绘图设置', 'sliders', openImageSettings, 'cw-text-button');
    advanced.setAttribute('aria-label', '绘图设置');
    advanced.title = '绘图设置';
    const help = document.createElement('div');
    help.id = 'cw-help-panel';
    help.className = 'cw-help-body';
    help.hidden = true;
    help.innerHTML = '<p>在聊天中说「用精画给这一幕配图」，即可指定配图档位。</p>';
    const helpToggle = button('操作提示', 'circle-help', () => {
        help.hidden = !help.hidden;
        helpToggle.setAttribute('aria-expanded', String(!help.hidden));
        if (!help.hidden) enterMotion(help, 'swap');
    }, 'cw-text-button');
    helpToggle.setAttribute('aria-expanded', 'false');
    helpToggle.setAttribute('aria-label', '操作提示');
    helpToggle.title = '操作提示';
    helpToggle.setAttribute('aria-controls', help.id);
    tools.querySelector('.cw-secondary-tools').append(advanced, helpToggle);
    const recent = document.createElement('figure');
    recent.id = 'cw-recent-image';
    recent.hidden = true;
    recent.innerHTML = '<a target="_blank" rel="noopener" aria-label="查看最近配图原图"><span>最近配图 · 查看原图</span></a>';
    tools.querySelector('.cw-picture-actions').before(recent);
    tools.append(custom, help);
    status = tools.querySelector('#cw-operation-status');
    q('#form_sheld').prepend(tools);
    const jump = button('回到最新', 'arrow-down', () => context().scrollChatToBottom({ force: true }), 'cw-jump');
    jump.id = 'cw-jump-latest';
    q('#chat').insertAdjacentElement('afterend', jump);
    q('#chat').addEventListener('scroll', updateLatest, { passive: true });
    q('#chat').addEventListener('load', event => { if (event.target.matches?.('.mes_img')) renderRecentImage(); }, true);
    new ResizeObserver(entries => {
        const height = entries[0].target.getBoundingClientRect().height;
        q('#sheld').style.setProperty('--cw-composer-size', `${height}px`);
    }).observe(q('#form_sheld'));
}

function harmonizeNativeIcons(root = document) {
    const mappings = {
        'fa-save': ['save', '保存'], 'fa-floppy-disk': ['save', '保存'],
        'fa-trash': ['trash', '删除'], 'fa-trash-can': ['trash', '删除'],
        'fa-pen': ['pencil', '编辑'], 'fa-pencil': ['pencil', '编辑'], 'fa-pen-to-square': ['pencil', '编辑'],
        'swipe_left': ['chevron-left', '上一条回复'], 'swipe_right': ['chevron-right', '下一条回复'],
        'extraMesButtonsHint': ['ellipsis', '更多操作'],
        'fa-question-circle': ['circle-help', '文档'], 'fa-circle-question': ['circle-help', '帮助'],
        'fa-comment': ['message', '消息'], 'fa-thumbtack': ['pin', '置顶'],
        'fa-chevron-down': ['chevron-down', '展开'], 'fa-circle-chevron-down': ['chevron-down', '显示最近的聊天'],
        'fa-github': ['code', 'GitHub'], 'fa-discord': ['community', 'Discord'], 'fa-comment-dots': ['message', '聊天'],
        'fa-info-circle': ['circle-help', '详情'], 'fa-file-circle-plus': ['plus', '新建'],
        'fa-key': ['key', '密钥'], 'fa-repeat': ['rotate', '刷新'], 'fa-plug': ['plug', '连接'],
        'fa-plus': ['plus', '添加'], 'fa-copy': ['copy', '复制'],
        'fa-clone': ['copy', '复制'], 'fa-paste': ['clipboard', '粘贴'],
        'fa-arrows-rotate': ['rotate', '刷新'], 'fa-recycle': ['rotate', '重置'],
        'fa-compress': ['minimize', '收起'],
        'fa-file-import': ['upload', '导入'], 'fa-file-export': ['download', '导出'],
        'fa-download': ['download', '下载'], 'fa-upload': ['upload', '上传'],
        'fa-search': ['search', '搜索'], 'fa-magnifying-glass': ['search', '搜索'],
        'fa-expand': ['maximize', '展开'], 'fa-cog': ['settings', '设置'], 'fa-gear': ['settings', '设置'],
        'fa-times': ['x', '关闭'], 'fa-xmark': ['x', '关闭'],
        'fa-circle-xmark': ['x', '关闭'], 'fa-times-circle': ['x', '关闭'],
    };
    const selector = Object.keys(mappings).map(name => `.${name}`).join(',');
    const elements = [...(root.matches?.(selector) ? [root] : []), ...root.querySelectorAll(selector)];
    for (const element of elements) {
        if (element.classList.contains('cw-drawn-icon')) continue;
        if (element.matches('.fa-thumbtack,.fa-comment,.fa-chevron-down,.fa-circle-chevron-down') && !element.closest('.welcomePanel')) continue;
        const [, [name, label]] = Object.entries(mappings).find(([className]) => element.classList.contains(className));
        element.classList.add('cw-drawn-icon', 'cw-native-icon');
        element.append(icon(name));
        const control = element.matches('.menu_button, [role="button"]') ? element : null;
        if (control && !control.textContent.trim() && !control.hasAttribute('aria-label')) {
            control.setAttribute('aria-label', control.title || element.title || label);
        }
    }
    const filterLabels = {
        filterByFavorites: '只显示收藏角色', filterByGroups: '只显示群聊', filterByFolder: '按标签文件夹筛选',
        manageTags: '管理标签', showTagList: '显示标签列表', clearAllFilters: '清除所有筛选',
    };
    const filterSelector = Object.keys(filterLabels).map(name => `.${name}`).join(',');
    const filterControls = [...(root.matches?.(filterSelector) ? [root] : []), ...root.querySelectorAll(filterSelector)];
    for (const control of filterControls) {
        const label = Object.entries(filterLabels).find(([className]) => control.classList.contains(className))?.[1];
        if (label) { control.setAttribute('aria-label', label); control.title = label; }
    }
}

function localizeGalleryNotice(root) {
    const notices = [...(root.matches?.('.toast-info') ? [root] : []), ...root.querySelectorAll('.toast-info')];
    for (const notice of notices) {
        const title = notice.querySelector('.toast-title');
        const message = notice.querySelector('.toast-message');
        if (title?.textContent.includes('Drag and drop images onto the gallery')) {
            title.textContent = '也可以拖入图片';
            if (message) message.textContent = '原图保存在本机 user/images 文件夹。';
        }
    }
}

function prepareTypography() {
    // Record successful local-face resolution for diagnostics; never delay readable fallback text.
    if (!document.fonts?.load) return;
    for (const [kind, family, sample, weights] of [
        ['Han', 'Courtyard Han', '主人，霜庭', [400, 500, 600, 700]],
        ['Latin', 'Courtyard Latin', 'ChatGPT 012345', [400, 500, 600, 700]],
    ]) {
        Promise.all(weights.map(weight => document.fonts.load(`${weight} 16px "${family}"`, sample)))
            .then(groups => { document.body.dataset[`cwFont${kind}`] = groups.every(faces => faces.length && faces.every(face => face.status === 'loaded')) ? 'ready' : 'fallback'; })
            .catch(() => { document.body.dataset[`cwFont${kind}`] = 'fallback'; });
    }
}

async function init() {
    if (q('#courtyard-header')) return;
    document.body.classList.add('courtyard-ui');
    prepareTypography();
    improveNavigation();
    createHeader();
    createTools();
    setupChatImages(button);
    setupLayerKeys();
    setupPanelLayout();
    inspector = setupInspector({ button, closePage: () => closePanel(undefined, false), shell: q('#sheld'), actions: q('.cw-inspector-actions') });
    setupWorkspace({ button, nativeClick, inspector });
    saveMediaResult = setupMediaResults(button);
    const decorateMedia = setupWebMediaManagement(button, renderRecentImage);
    const toolFeedback = document.createElement('p');
    toolFeedback.id = 'cw-agent-feedback'; toolFeedback.setAttribute('role', 'status'); toolFeedback.hidden = true;
    q('#send_form').before(toolFeedback);
    const initAgentTools = async (silentOnBoot = false) => {
        if (agentTools) return agentTools;
        try {
            agentTools = await setupAgentTools({
                deliver: (origin, message) => saveMediaResult(origin, message),
                feedback(message, error) {
                    if (toolFeedback.textContent === message) return;
                    toolFeedback.textContent = message; toolFeedback.dataset.error = String(Boolean(error));
                    toolFeedback.hidden = !message;
                    if (message) enterMotion(toolFeedback, 'notice');
                },
            });
            return agentTools;
        } catch (error) {
            if (!silentOnBoot) window.toastr.error('智能工具未连接：' + error.message);
            return null;
        }
    };
    if (!(await initAgentTools(true))) {
        document.addEventListener('cw:bridge-connected', () => { void initAgentTools(true); }, { once: true });
        setTimeout(() => { if (!agentTools) void initAgentTools(false); }, 15000);
    }
    voice = setupVoice({ button, inspector, imageBusy: () => state.busy || state.preflight || state.switching || isGenerating(), changed: render, saveMediaResult });
    setupStudio({ button, closePanel });
    initializeMotion(context);
    setupGlass();
    improveRecentChats();
    setupConnections(renderReasoning);
    document.addEventListener('cw:connection-changed', render);
    harmonizeNativeIcons();
    prepareGallery();
    const pendingNodes = new Set();
    const chatEl = q('#chat');
    let mutationFrame;
    new MutationObserver(records => {
        for (const record of records) for (const node of record.addedNodes) {
            if (node.nodeType !== 1 || node.namespaceURI === 'http://www.w3.org/2000/svg') continue;
            if (node.classList.contains('cw-ripple') || node.classList.contains('cw-nav-selection') || node.classList.contains('cw-pill-indicator')) continue;
            // Streaming prose updates inside .mes_text and Courtyard's own workbench/QQ/inspector pages never contain legacy FontAwesome icons or galleries.
            if (node.parentElement?.closest('.mes_text, .cw-workbench-page, #cw-qq-page, #cw-inspector')) continue;
            pendingNodes.add(node);
        }
        if (!pendingNodes.size || mutationFrame) return;
        mutationFrame = requestAnimationFrame(() => {
            mutationFrame = 0;
            const batch = [...pendingNodes];
            pendingNodes.clear();
            const roots = batch.filter(node => {
                if (!node.isConnected) return false;
                for (let parent = node.parentElement; parent; parent = parent.parentElement) {
                    if (batch.includes(parent)) return false;
                }
                return true;
            });
            for (const node of roots) {
                const inChat = chatEl.contains(node);
                if (inChat) {
                    decorateMedia(node);
                    if (node.matches('.mes_img') || node.querySelector('.mes_img')) renderRecentImage();
                    if (node.matches('.welcomePanel, .recentChat') || node.querySelector('.welcomePanel, .recentChat')) improveRecentChats(node);
                } else {
                    if (node.id === 'toast-container' || node.classList.contains('toast-info') || node.closest('#toast-container')) localizeGalleryNotice(node);
                    if (node.id === 'gallery' || node.querySelector('#gallery')) prepareGallery();
                    if (node.id === 'select_chat_popup' || node.classList.contains('select_chat_block') || node.closest('#select_chat_popup')) improveRecentChats(node);
                }
                harmonizeNativeIcons(node);
            }
        });
    }).observe(document.body, { childList: true, subtree: true });
    decorateMedia(q('#chat'));
    const textarea = q('#send_textarea');
    textarea.setAttribute('aria-label', '聊天消息');
    textarea.setAttribute('connected_text', '和角色说点什么…');
    textarea.setAttribute('no_connection_text', '文字未连接，点击左侧“连接”设置');
    const label = (selector, text) => {
        const el = q(selector);
        if (el) { el.setAttribute('aria-label', text); el.title = text; }
    };
    label('#options_button', '聊天菜单');
    label('#extensionsMenuButton', '更多聊天工具');
    label('#send_but', '发送消息');
    label('#select_chat_cross', '关闭聊天记录');
    for (const [selector, name] of [
        ['#rm_button_characters', '角色列表'], ['#rm_button_create', '新建角色'],
        ['#external_import_button', '从链接导入角色'], ['#rm_button_group_chats', '创建新群聊'],
        ['#charListGridToggle', '切换角色网格视图'], ['#bulkEditButton', '批量编辑角色'],
        ['#persona_search_bar', '搜索我的人设'],
    ]) label(selector, name);
    for (const [selector, name] of [['#options_button', 'menu'], ['#extensionsMenuButton', 'wand-sparkles'], ['#send_but', 'arrow-up']]) {
        const target = q(selector);
        if (target) { target.classList.add('cw-drawn-icon'); target.append(icon(name)); }
    }
    const historyPopup = q('#select_chat_popup');
    historyPopup?.setAttribute('role', 'dialog');
    historyPopup?.setAttribute('aria-label', '聊天记录');
    historyPopup?.setAttribute('aria-modal', 'true');
    onLayerEscape(100, () => {
        if (q('#gallery')?.offsetHeight && q('#galleryclose')) { q('#galleryclose').click(); return true; }
        if (!historyPopup?.offsetHeight) return false;
        q('#select_chat_cross').click();
        return true;
    });
    const historyClose = q('#select_chat_cross');
    const historyShadow = q('#shadow_select_chat_popup');
    historyShadow?.addEventListener('click', event => {
        if (event.target === historyShadow && historyPopup?.offsetHeight) historyClose?.click();
    });
    if (historyClose) {
        historyClose.setAttribute('role', 'button');
        historyClose.tabIndex = 0;
        historyClose.addEventListener('keydown', event => {
            if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); historyClose.click(); }
        });
        historyClose.addEventListener('click', () => q('#cw-history').focus());
    }
    document.addEventListener('keydown', event => {
        if (!historyPopup?.offsetHeight) return;
        if (event.key !== 'Tab') return;
        const focusable = Array.from(historyPopup.querySelectorAll('button, input, select, a[href], [tabindex="0"]')).filter(el => el.offsetHeight && !el.disabled);
        const first = focusable[0], last = focusable.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }, true);
    let renderFrame;
    const scheduleRender = () => { renderFrame ||= requestAnimationFrame(() => { renderFrame = 0; render(); }); };
    const { eventSource, eventTypes } = context();
    eventSource.on(eventTypes.CHAT_COMPLETION_SETTINGS_READY, applyReasoning);
    let awaitingReply = false;
    document.addEventListener('cw:agy-state', event => portraitActivity(event.detail?.busy, event.detail?.saved));
    for (const type of ['CHAT_CHANGED', 'SETTINGS_UPDATED', 'ONLINE_STATUS_CHANGED', 'GENERATION_STARTED', 'GENERATION_ENDED', 'GENERATION_STOPPED', 'CHARACTER_EDITED', 'MESSAGE_RECEIVED', 'MESSAGE_DELETED', 'CHATCOMPLETION_MODEL_CHANGED', 'CHATCOMPLETION_SOURCE_CHANGED']) {
        if (eventTypes[type]) eventSource.on(eventTypes[type], () => {
            if (type === 'GENERATION_STARTED') {
                awaitingReply = true;
                portraitActivity(true);
            } else if (awaitingReply && ['MESSAGE_RECEIVED', 'CHAT_CHANGED', 'GENERATION_ENDED', 'GENERATION_STOPPED'].includes(type)) {
                awaitingReply = false;
                portraitActivity(false, type === 'MESSAGE_RECEIVED');
            }
            if (type === 'CHAT_CHANGED') { state.notice = ''; state.error = false; }
            if (['CHAT_CHANGED', 'MESSAGE_RECEIVED', 'MESSAGE_DELETED'].includes(type)) renderRecentImage();
            scheduleRender();
        });
    }
    eventSource.on(eventTypes.SD_PROMPT_PROCESSING, async () => {
        if (voice?.isBusy()) throw new Error('语音正在合成，完成后再配图。');
        await voice?.release();
        await activeImageTask?.phase('加载绘图模型与生成');
        if (state.busy) { state.phase = '绘图中…'; render(); }
    });
    document.addEventListener('change', (event) => {
        if (event.target.id === 'sd_comfy_workflow') render();
        if (['sd_source', 'sd_comfy_url'].includes(event.target.id)) checkImageService();
    });
    q('#openai_reasoning_effort')?.addEventListener('input', event => {
        const { model, options } = currentReasoning();
        const value = event.target.value;
        if (value === 'auto' || options.includes(value)) {
            (settings().reasoningByModel ??= {})[model] = value;
            context().saveSettingsDebounced();
            render();
        }
    });
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) { render(); checkImageService(); }
    });
    // Native commands can change the workflow without emitting a DOM change event.
    let lastWorkflow = context().extensionSettings.sd?.comfy_workflow;
    const timer = setInterval(() => {
        if (document.hidden) return;
        const workflow = context().extensionSettings.sd?.comfy_workflow;
        if (workflow !== lastWorkflow) { lastWorkflow = workflow; render(); }
        if (!state.busy && Date.now() >= nextImageCheck) checkImageService(false);
    }, 1500);
    window.addEventListener('pagehide', () => { clearInterval(timer); imageCheckController?.abort(); }, { once: true });
    render();
    renderRecentImage();
    if (q('.welcomePanel')) q('#chat').scrollTop = 0;
    checkImageService();
}

export async function setupApp() {
    await init();
    const [{ setupCompactionUI }, { setupSearchUI }, { setupQQ }, { setupWorkbench }, { setupAgyWebChat }] = await Promise.all([
        import('./compaction.js'), import('./search.js'), import('./qq.js'), import('./workbench.js'), import('./agy-chat.js'),
    ]);
    setupAgyWebChat();
    setupCompactionUI({ button }); setupSearchUI({ button }); setupQQ({ button, closePanel });
    const drawing = setupWorkbench({ button, closePanel, generate, inspector, saveMediaResult });
    q('.cw-conversation-actions').prepend(button('绘图工作台', 'image', () => drawing.openFromChat(q('#send_textarea').value.trim())));
}
