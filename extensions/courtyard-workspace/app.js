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
import { agySelection, portraitProvider } from './model-catalog.js';
import { isAgyGenerating } from './agy-chat.js';
import { agyEffort } from './model-catalog.js';
import { createCharacterConfigApplier, currentChatSessionKey, readAppDefaults } from './character-config.js';
import { DRAWING_ENGINES } from './drawing-catalog.js';
import { captureOrigin, sameOrigin, setupMediaResults, withImageRecipe } from './media-results.js';
import { isMediaRemoved, setupWebMediaManagement } from './media-management.js';
import { legacyMediaMessages } from './legacy-media-binding.js';
import { connectionState, drawingReady, isPlanBridge } from './connection-state.js';
import { acquireGpu } from './resources.js';
import { startTask } from './task-client.js';
import { interceptCompaction } from './compaction.js';
import { interceptSearch, searchContextSize } from './search.js';
import { applyFixedMemory, createMemoryEditor, memoryScope } from './memory.js';
import { setupAgentTools } from './agent-tools.js';
import { setupChatImages } from './chat-images.js';
import { setupGlass } from './glass-optics.js';
import { createEmblemElement, getProviderMeta, registerProviderOrb, setupProviderEmblems } from './provider-emblem.js';
import { enterMotion, initializeMotion, portraitActivity, transitionPage } from './motion.js';
import { onLayerEscape, pageHeading, setupInspector, setupLayerKeys } from './layers.js';
import { COMFY_URL, friendlyNetworkError } from './endpoints.js';
import { createNewChatCommand } from './conversation-commands.js';
import { loadStConversationAdapter } from './st-conversation-adapter.js';
import { bridge } from './bridge-client.js';
import { sceneFromChat, writeDrawingPrompt } from './drawing-prompts.js';

import { CHAT_IMAGES as MODES, chatImageMode } from './media-profiles.js';

const KEY = 'courtyardWorkspace';
const state = { busy: false, preflight: false, switching: false, imageService: 'checking', phase: '', notice: '', error: false };
let header, tools, status, promptInput, rawPrompt, drawButton;
let emblemTargets = null;
let imageCheckPromise, imageCheckController, imageCheckUrl, nextImageCheck = 0, lastImageCheck = 0, imageCheckSequence = 0;
let activePanel, inspector;
let voice;
let agentTools, initAgentTools;
let saveMediaResult, activeImageTask, imageWaitController;
let portraitKey = '', recentImageKey = '', reasoningKey = '';
let latestReplyState = null;
let chatBranching = null;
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

async function checkImageService(showChecking = true, { wake = false } = {}) {
    if (context().extensionSettings.sd?.source !== 'comfy') {
        imageCheckController?.abort();
        imageCheckSequence++;
        imageCheckPromise = undefined;
        state.imageService = 'other';
        return render();
    }
    const url = context().extensionSettings.sd.comfy_url;
    if (imageCheckPromise && imageCheckUrl === url && !wake) return imageCheckPromise;
    imageCheckController?.abort();
    imageCheckController = new AbortController();
    imageCheckUrl = url;
    const sequence = ++imageCheckSequence;
    const wasReady = state.imageService === 'ready';
    if (showChecking) state.imageService = 'checking';
    render();
    const controller = imageCheckController;
    const timeout = setTimeout(() => controller.abort(), wake ? 95000 : 8000);
    imageCheckPromise = (async () => {
        try {
            const local = url?.replace(/\/+$/, '') === COMFY_URL;
            let ready = local
                ? (await bridge('/api/drawing/health', undefined, controller.signal)).online
                : (await fetch('/api/sd/comfy/ping', {
                    method: 'POST', headers: context().getRequestHeaders(),
                    body: JSON.stringify({ url }), signal: controller.signal,
                })).ok;
            if (!ready && local && wake) {
                const ensured = await bridge('/api/services/ensure', { serviceId: 'comfyui', timeoutMs: 90000 }, controller.signal);
                if (ensured?.ok !== false) {
                    ready = (await bridge('/api/drawing/health', undefined, controller.signal)).online;
                }
            }
            if (sequence === imageCheckSequence) state.imageService = ready ? 'ready' : 'offline';
        } catch {
            if (sequence === imageCheckSequence) state.imageService = 'offline';
        } finally {
            clearTimeout(timeout);
            if (sequence === imageCheckSequence) {
                imageCheckPromise = undefined;
                lastImageCheck = Date.now();
                nextImageCheck = lastImageCheck + (state.imageService === 'ready' ? 30000 : 30000);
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
        try { await checkImageService(true, { wake: true }); }
        finally { state.preflight = false; render(); }
    }
    if (state.imageService !== 'ready') return tell('本机绘图服务未能就绪。请检查 ComfyUI 运行环境或日志后重试。', true, 'image');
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
        args._onResult = async (...result) => { await task.phase('保存配图'); attached = await saveMediaResult(origin, legacyMediaMessages.image(result, origin)); };
        const profileId = MODES[chatImageMode(recipe?.workflow) || mode()]?.engine;
        releaseGpu = await acquireGpu(task, { engine: 'comfyui', profileId, signal: imageWaitController.signal });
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
    if (!agentTools && context().chatCompletionSettings?.function_calling) await initAgentTools?.(true);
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

function formatReplyClock(raw) {
    if (!raw) return '';
    const d = new Date(raw);
    if (!Number.isNaN(d.getTime())) {
        return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
    }
    const hm = /(\d{1,2}):(\d{2})/.exec(String(raw));
    return hm ? `${hm[1].padStart(2, '0')}:${hm[2]}` : '';
}

function formatDurationSec(start, end) {
    if (!start || !end) return '';
    const ms = new Date(end).getTime() - new Date(start).getTime();
    if (!Number.isFinite(ms) || ms < 50 || ms > 3600_000) return '';
    return ms < 10_000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms / 1000)}s`;
}

function countVisibleChars(raw = '') {
    const cleaned = String(raw || '')
        .replace(/<[^>]*>/g, ' ')
        .replace(/```[\s\S]*?```/g, m => m.replace(/```/g, ''))
        .replace(/\s+/g, '');
    return Array.from(cleaned).length;
}

function resolveLocalReplyModel(msg, ctx) {
    const extraModel = String(msg?.extra?.model || '').trim();
    const extraApi = String(msg?.extra?.api || '').trim();
    if (extraModel) {
        if (extraApi === 'agy-acp' || extraApi === 'agy') {
            const sel = agySelection(extraModel);
            return { provider: portraitProvider('agy', extraModel), modelName: sel.name || extraModel };
        }
        return { provider: portraitProvider(extraApi, extraModel), modelName: extraModel };
    }
    const agy = settings().agyModel;
    if (agy) {
        const sel = agySelection(agy);
        return { provider: portraitProvider('agy', agy), modelName: sel.name || agy };
    }
    const activeModel = getChatCompletionModel();
    const source = ctx.chatCompletionSettings?.chat_completion_source || '';
    return {
        provider: document.body.dataset.cwProvider || portraitProvider(source, activeModel),
        modelName: activeModel || '当前模型',
    };
}

function clearLatestReplyMeta() {
    if (!latestReplyState) return;
    latestReplyState.orbHandle?.dispose();
    latestReplyState.barEl?.remove();
    latestReplyState.mesEl?.classList.remove('cw-latest-reply');
    latestReplyState = null;
}

function syncLatestReplyMeta() {
    const chatEl = q('#chat');
    if (!chatEl || !activeCharacter()) {
        clearLatestReplyMeta();
        return;
    }
    const nodes = chatEl.querySelectorAll('.mes[is_user="false"]:not([is_system="true"])');
    const target = nodes.length ? nodes[nodes.length - 1] : null;
    if (!target) {
        clearLatestReplyMeta();
        return;
    }
    const ctx = context();
    const mesId = Number(target.getAttribute('mesid'));
    const msg = Number.isInteger(mesId) && mesId >= 0 ? ctx.chat?.[mesId] : null;
    const { provider, modelName } = resolveLocalReplyModel(msg, ctx);
    const meta = getProviderMeta(provider);
    const busy = isGenerating() || isAgyGenerating();
    const chars = countVisibleChars(msg?.mes || target.querySelector('.mes_text')?.textContent || '');
    const dur = !busy ? formatDurationSec(msg?.gen_started, msg?.gen_finished) : '';
    const clock = formatReplyClock(msg?.send_date);
    const swipes = Array.isArray(msg?.swipes) && msg.swipes.length > 1
        ? `${(Number(msg.swipe_id) || 0) + 1}/${msg.swipes.length}` : '';
    const turnTag = Number.isInteger(mesId) ? `#${mesId + 1}` : '';

    const metrics = [];
    if (busy) metrics.push({ kind: 'live', text: '生成中' });
    else {
        if (chars > 0) metrics.push({ kind: 'chars', text: `${chars} 字` });
        if (dur) metrics.push({ kind: 'dur', text: dur });
        if (swipes) metrics.push({ kind: 'swipes', text: `版本 ${swipes}` });
        if (turnTag) metrics.push({ kind: 'turn', text: turnTag });
        if (clock && !target.querySelector('.timestamp')?.textContent?.trim()) metrics.push({ kind: 'clock', text: clock });
    }
    const sig = JSON.stringify([mesId, provider, modelName, busy, metrics]);

    if (!latestReplyState || latestReplyState.mesEl !== target) {
        clearLatestReplyMeta();
        const block = target.querySelector('.mes_block');
        if (!block) return;
        target.classList.add('cw-latest-reply');
        const bar = document.createElement('footer');
        bar.className = 'cw-reply-meta-bar';
        bar.setAttribute('aria-label', '最新回复信息');

        const idCluster = document.createElement('div');
        idCluster.className = 'cw-reply-meta-id';
        const orb = createEmblemElement('message');
        const modelEl = document.createElement('span');
        modelEl.className = 'cw-reply-meta-model';
        const brandMark = document.createElement('span');
        brandMark.className = 'cw-reply-meta-mark';
        brandMark.setAttribute('aria-hidden', 'true');
        idCluster.append(orb.wrap, modelEl, brandMark);

        const statsCluster = document.createElement('div');
        statsCluster.className = 'cw-reply-meta-stats';
        bar.append(idCluster, statsCluster);
        block.append(bar);

        const stateObj = {
            mesEl: target,
            barEl: bar,
            modelEl,
            brandMark,
            statsCluster,
            providerKey: provider,
            signature: '',
            orbHandle: null,
        };
        stateObj.orbHandle = registerProviderOrb({
            canvas: orb.canvas,
            host: bar,
            getProvider: () => stateObj.providerKey,
            isVisible: () => !document.body.matches('.cw-native-page-open, .cw-workbench-open, .cw-qq-open') && bar.isConnected,
            isBusy: () => isGenerating() || isAgyGenerating(),
            phaseOffset: 0.45,
        });
        latestReplyState = stateObj;
    }

    if (latestReplyState.signature === sig) return;
    latestReplyState.signature = sig;
    latestReplyState.providerKey = provider;
    latestReplyState.barEl.dataset.provider = provider;
    latestReplyState.barEl.dataset.busy = String(busy);
    latestReplyState.modelEl.textContent = modelName;
    latestReplyState.modelEl.title = `${meta.company} · ${modelName}`;
    if (latestReplyState.brandMark.dataset.company !== provider) {
        latestReplyState.brandMark.dataset.company = provider;
        latestReplyState.brandMark.innerHTML = meta.markSvg;
    }
    latestReplyState.statsCluster.replaceChildren(...metrics.map(item => {
        const span = document.createElement('span');
        span.className = `cw-reply-stat cw-reply-stat--${item.kind}`;
        span.textContent = item.text;
        return span;
    }));
    latestReplyState.orbHandle?.refresh();
}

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
    const subtitle = selected ? (chat && chat !== title ? chat : '酒馆对话') : '本机酒馆';
    text(q('#cw-character-name'), title);
    q('#cw-character-name').title = title;
    const displayChat = subtitle.startsWith(title + ' - ') ? subtitle.slice(title.length + 3) : subtitle;
    const stamp = /^(\d{4}-\d{1,2}-\d{1,2}) @(\d+)h (\d+)m .*$/u.exec(displayChat);
    const stampText = stamp ? stamp[1] + ' · ' + stamp[2].padStart(2, '0') + ':' + stamp[3].padStart(2, '0') : displayChat;
    const msgCount = selected ? (ctx.chat || []).filter(m => !m.is_system).length : 0;
    const headerSub = selected && msgCount > 0 ? `${msgCount} 条消息 · ${stampText}` : stampText;
    text(q('#cw-chat-subtitle'), headerSub);
    q('#cw-chat-subtitle').title = subtitle;
    header.dataset.activeChat = String(selected);
    renderIdentity(selected);
    syncLatestReplyMeta();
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
    q('#cw-new-chat').disabled ||= isAgyGenerating() || state.switching;
    q('#cw-gallery').disabled = !selected;
    updateLatest();
    const focus = Boolean(settings().focus);
    if (document.body.classList.contains('courtyard-focus') !== focus) document.body.classList.toggle('courtyard-focus', focus);
    if (focus) inspector?.dismiss();
    q('#cw-focus').setAttribute('aria-pressed', String(focus));
    text(q('#cw-focus span'), focus ? '退出专注' : '专注阅读');
    q('#cw-focus').setAttribute('aria-label', focus ? '退出专注' : '专注阅读');
    q('#cw-focus').title = '收起左侧导航和辅助工具，保留输入框；再次点击恢复';
    let message = state.notice;
    if (state.busy) message = state.phase;
    else if (state.preflight) message = '正在检查并唤醒本机绘图服务…';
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
        const inCollapsedDetails = Boolean(target.closest('details.cw-nav-config:not([open])'));
        if (!inCollapsedDetails) toggle?.click();
        if (target.classList.contains('openDrawer')) {
            target.classList.remove('openDrawer', 'pinnedOpen');
            target.classList.add('closedDrawer');
            const iconEl = toggle?.querySelector('.drawer-icon');
            iconEl?.classList.remove('openIcon', 'drawerPinnedOpen');
            iconEl?.classList.add('closedIcon');
        }
        if (restoreFocus && !inCollapsedDetails) toggle?.querySelector('.drawer-icon')?.focus({ preventScroll: true });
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
            transitionPage(next, next.closest('.drawer')?.id || 'page');
        } else if (changed && !next && !document.body.matches('.cw-workbench-open, .cw-qq-open')) {
            transitionPage(q('#sheld'), 'chat');
        }
        if (next) {
            const ownerDetails = next.closest('details.cw-nav-config');
            if (ownerDetails && !ownerDetails.open) ownerDetails.open = true;
            if (changed) {
                for (const group of holder.querySelectorAll('details.cw-nav-config[open]')) {
                    if (group !== ownerDetails) group.open = false;
                }
            }
        }
        for (const group of holder.querySelectorAll('details.cw-nav-config')) {
            const hasActive = Boolean(next && group.contains(next));
            group.classList.toggle('cw-nav-config-active', hasActive);
        }
        holder.classList.toggle('cw-nav-config-open', Boolean(holder.querySelector('details.cw-nav-config[open]')));
        const blockMainStage = Boolean(next) && !document.body.matches('.cw-workbench-open, .cw-qq-open');
        if (scrim.hidden !== !blockMainStage) scrim.hidden = !blockMainStage;
        const stageEl = q('#cw-main-stage');
        if (stageEl && stageEl.inert !== blockMainStage) stageEl.inert = blockMainStage;
        if (document.body.classList.contains('cw-native-page-open') !== blockMainStage) document.body.classList.toggle('cw-native-page-open', blockMainStage);
        for (const panel of panels) {
            panel.inert = panel !== next;
            panel.closest('.drawer').querySelector('.drawer-icon')?.setAttribute('aria-expanded', String(panel === next));
        }
        if (changed && next) {
            document.dispatchEvent(new CustomEvent('cw:panel-open', { detail: 'page' }));
            const group = next.closest('details.cw-nav-config');
            if (group) group.dispatchEvent(new CustomEvent('cw:show-config', { detail: next }));
            if (!next.querySelector('.cw-config-tabs :focus')) next.querySelector('.cw-back-home')?.focus({ preventScroll: true });
        } else if (changed && !document.body.matches('.cw-workbench-open, .cw-qq-open') && !q('#sheld').hasAttribute('data-cw-inspector-open')) {
            q('#sheld').inert = false;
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

function createHeader(conversations) {
    header = document.createElement('header');
    header.id = 'courtyard-header';
    header.innerHTML = '<div class="cw-chat-profile"><div id="cw-character-avatar" role="img"></div><div class="cw-chat-identity"><strong id="cw-character-name"></strong><span id="cw-chat-subtitle"></span></div></div><div class="cw-header-actions"><div class="cw-inspector-actions" role="group" aria-label="右侧工具"></div></div>';
    q('#sheld').prepend(header);
    const actions = header.querySelector('.cw-header-actions');
    const menu = document.createElement('div');
    menu.id = 'cw-model-menu';
    menu.className = 'cw-flyout';
    menu.setAttribute('popover', 'auto');
    menu.innerHTML = '<div class="cw-model-menu-hero"><div class="cw-model-menu-hero-copy"><strong id="cw-provider-title"></strong><div id="cw-provider-brand" class="cw-provider-brand"></div></div></div><div id="cw-model-select-row"><label for="cw-chat-model">聊天模型</label><span id="cw-active-model" hidden></span></div><div id="cw-reasoning-control"><label for="cw-reasoning">思考强度</label><select id="cw-reasoning" aria-label="模型思考强度"><option value="auto">默认</option></select></div><p id="cw-model-feedback" role="status"></p>';
    const heroEmblem = createEmblemElement('hero');
    menu.querySelector('.cw-model-menu-hero').prepend(heroEmblem.wrap);
    const modelToggle = button('聊天模型', null, null, 'cw-model-trigger');
    modelToggle.id = 'cw-model-toggle';
    modelToggle.setAttribute('popovertarget', menu.id);
    const pillEmblem = createEmblemElement('pill');
    modelToggle.prepend(pillEmblem.wrap);
    modelToggle.querySelector('span:not(.cw-provider-emblem)').id = 'cw-model-name';
    const effort = document.createElement('small');
    effort.id = 'cw-model-effort';
    modelToggle.append(effort);
    modelToggle.setAttribute('aria-label', '模型与思考强度');
    modelToggle.setAttribute('aria-expanded', 'false');
    modelToggle.setAttribute('aria-controls', menu.id);
    actions.prepend(modelToggle);
    header.append(menu);
    emblemTargets = {
        pillCanvas: pillEmblem.canvas,
        pillHost: modelToggle,
        heroCanvas: heroEmblem.canvas,
        heroHost: menu,
        heroTitle: menu.querySelector('#cw-provider-title'),
        heroBrand: menu.querySelector('#cw-provider-brand'),
    };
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
    const history = button('聊天记录', 'clock-rotate-left', event => {
        const opener = event.currentTarget;
        void import('./history-manager.js').then(({openHistory}) => openHistory({
            opener, openNew: () => fresh.click(), legacy: () => nativeClick('#option_select_chat'),
        })).catch(error => tell(error.message, true));
    });
    history.id = 'cw-history';
    history.setAttribute('aria-label', '聊天记录');
    history.title = '聊天记录';
    history.setAttribute('aria-haspopup', 'dialog');
    history.dataset.needsCharacter = '';
    const newChat = createNewChatCommand({ port: conversations, getHistoryAction: () => history.disabled ? null : () => history.click() });
    const fresh = button('新聊天', 'plus', event => { void newChat(event.currentTarget); });
    fresh.setAttribute('aria-haspopup', 'dialog');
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
    const imageStatus = button('检查绘图连接…', 'circle', () => state.imageService === 'other' ? openImageSettings() : checkImageService(true, { wake: true }), 'cw-status');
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
    createHeader(await loadStConversationAdapter(() => isAgyGenerating() || state.busy || state.preflight || state.switching || voice?.isBusy()));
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
    let agentInitPromise = null;
    initAgentTools = (silentOnBoot = false) => {
        if (agentTools) return Promise.resolve(agentTools);
        if (agentInitPromise) return agentInitPromise;
        agentInitPromise = setupAgentTools({
            deliver: (origin, message) => saveMediaResult(origin, message),
            feedback(message, error) {
                if (toolFeedback.textContent === message) return;
                toolFeedback.textContent = message; toolFeedback.dataset.error = String(Boolean(error));
                toolFeedback.hidden = !message;
                if (message) enterMotion(toolFeedback, 'notice');
            },
        }).then(ready => {
            agentTools = ready;
            return ready;
        }).catch(error => {
            if (!silentOnBoot) window.toastr.error('智能工具未连接 · ' + friendlyNetworkError(error));
            return null;
        }).finally(() => { agentInitPromise = null; });
        return agentInitPromise;
    };
    // Non-blocking background Agent MCP discovery so UI, editor, and window controls mount immediately (fixes P05).
    void initAgentTools(true).then(ok => {
        if (ok) return;
        const retry = async () => {
            if (agentTools || await initAgentTools(true)) document.removeEventListener('cw:bridge-connected', retry);
        };
        document.addEventListener('cw:bridge-connected', retry);
        setTimeout(retry, 15000);
    });
    voice = setupVoice({ button, inspector, imageBusy: () => state.busy || state.preflight || state.switching || isGenerating(), changed: render, saveMediaResult });
    setupStudio({ button, closePanel });
    initializeMotion(context);
    setupGlass();
    improveRecentChats();
    setupConnections(renderReasoning);
    if (emblemTargets) {
        let mounted = false;
        const startEmblems = () => {
            if (mounted) return;
            mounted = true;
            const ctx = context();
            setupProviderEmblems({
                ...emblemTargets,
                isBusy: () => isGenerating() || isAgyGenerating(),
                eventSource: ctx.eventSource,
                eventTypes: ctx.eventTypes,
            });
        };
        emblemTargets.heroHost?.addEventListener('beforetoggle', startEmblems, { once: true });
        if (typeof requestIdleCallback === 'function') requestIdleCallback(startEmblems, { timeout: 350 });
        else requestAnimationFrame(startEmblems);
    }
    document.addEventListener('cw:connection-changed', render);
    document.addEventListener('cw:models-loaded', render);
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
                    chatBranching?.decorateMessages(node);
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
    textarea.setAttribute('no_connection_text', '文字未连接，点击左侧「连接」选择模型');
    if (/未连接到 API|Not connected/i.test(textarea.placeholder || '')) {
        textarea.placeholder = '文字未连接，点击左侧「连接」选择模型';
    }

    // Cross-session unsent draft isolation (keyed by avatar + groupId + chatId, persisted across restarts).
    (() => {
        const DRAFT_STORAGE_KEY = 'cw:chat-drafts:v1';
        const MAX_DRAFTS = 40;
        const drafts = new Map();
        try {
            const raw = localStorage.getItem(DRAFT_STORAGE_KEY);
            const parsed = raw ? JSON.parse(raw) : null;
            if (Array.isArray(parsed)) {
                for (const entry of parsed) {
                    if (Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'string' && entry[1]) {
                        drafts.set(entry[0], entry[1]);
                    }
                }
            }
        } catch {}
        let saveTimer = 0;
        const flushDrafts = () => {
            clearTimeout(saveTimer);
            saveTimer = 0;
            try {
                while (drafts.size > MAX_DRAFTS) drafts.delete(drafts.keys().next().value);
                localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify([...drafts.entries()]));
            } catch {}
        };
        const scheduleFlush = () => {
            if (!saveTimer) saveTimer = setTimeout(flushDrafts, 150);
        };
        const currentChatDraftKey = () => {
            const ctx = context();
            const chatId = ctx.getCurrentChatId?.();
            if (!chatId && ctx.characterId === undefined && !ctx.groupId) return '';
            const avatar = !ctx.groupId ? (ctx.characters?.[ctx.characterId]?.avatar || '') : '';
            return JSON.stringify([avatar, String(ctx.groupId || ''), String(chatId || '')]);
        };
        let activeDraftKey = currentChatDraftKey();
        let restoringDraft = false;
        const recordDraft = (key, value) => {
            if (!key) return;
            if (value) {
                drafts.delete(key);
                drafts.set(key, value);
            } else {
                drafts.delete(key);
            }
            scheduleFlush();
        };
        textarea.addEventListener('input', () => {
            if (restoringDraft) return;
            const key = activeDraftKey || currentChatDraftKey();
            activeDraftKey = key;
            recordDraft(key, textarea.value);
        });
        const syncDraftOnChatChange = () => {
            const nextKey = currentChatDraftKey();
            if (nextKey === activeDraftKey) return;
            if (activeDraftKey) recordDraft(activeDraftKey, textarea.value);
            activeDraftKey = nextKey;
            const nextValue = nextKey ? (drafts.get(nextKey) || '') : '';
            if (textarea.value !== nextValue) {
                restoringDraft = true;
                textarea.value = nextValue;
                textarea.dispatchEvent(new Event('input', { bubbles: true }));
                restoringDraft = false;
            }
        };
        const ctxNow = context();
        ctxNow.eventSource.on(ctxNow.eventTypes.CHAT_CHANGED, syncDraftOnChatChange);
        if (ctxNow.eventTypes.MESSAGE_SENT) {
            ctxNow.eventSource.on(ctxNow.eventTypes.MESSAGE_SENT, () => {
                if (activeDraftKey && !textarea.value) recordDraft(activeDraftKey, '');
            });
        }
        window.addEventListener('pagehide', () => {
            if (activeDraftKey) recordDraft(activeDraftKey, textarea.value);
            flushDrafts();
        }, { once: true });
        if (activeDraftKey && !textarea.value && drafts.has(activeDraftKey)) {
            restoringDraft = true;
            textarea.value = drafts.get(activeDraftKey) || '';
            textarea.dispatchEvent(new Event('input', { bubbles: true }));
            restoringDraft = false;
        }
    })();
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
    document.addEventListener('cw:agy-state', event => {
        portraitActivity(event.detail?.busy, event.detail?.saved);
        scheduleRender();
    });
    for (const type of ['CHAT_CHANGED', 'SETTINGS_UPDATED', 'ONLINE_STATUS_CHANGED', 'GENERATION_STARTED', 'GENERATION_ENDED', 'GENERATION_STOPPED', 'CHARACTER_EDITED', 'MESSAGE_SENT', 'MESSAGE_RECEIVED', 'MESSAGE_EDITED', 'MESSAGE_DELETED', 'MESSAGE_SWIPED', 'CHATCOMPLETION_MODEL_CHANGED', 'CHATCOMPLETION_SOURCE_CHANGED']) {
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
        if (!activeImageTask) await voice?.release();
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
}

function mountDeferredShell() {
    const nav = q('#top-settings-holder');
    const ctx = context();

    // One rail follows the active native drawer, keeping all editor state in place.
    const config = nav.querySelector('.cw-nav-group[aria-label="对话配置"]');
    function navigationGroup(label, iconName) {
        const details = document.createElement('details');
        details.className = 'cw-nav-config';
        const summary = document.createElement('summary');
        summary.className = 'cw-nav-entry';
        summary.title = label;
        summary.append(createIcon(iconName), Object.assign(document.createElement('span'), { textContent: label }));
        details.append(summary);
        details.addEventListener('toggle', () => {
            if (!details.open) {
                for (const panel of details.querySelectorAll('.drawer-content.openDrawer')) {
                    closePanel(panel, false);
                }
            } else {
                for (const sibling of nav.querySelectorAll('.cw-nav-config[open]')) {
                    if (sibling !== details && !sibling.querySelector('.drawer-content.openDrawer')) {
                        sibling.open = false;
                    }
                }
            }
            nav.classList.toggle('cw-nav-config-open', Boolean(nav.querySelector('.cw-nav-config[open]')));
            document.dispatchEvent(new CustomEvent('cw:nav-layout-changed', { detail: { open: details.open } }));
        });
        return details;
    }
    if (config) {
        const details = navigationGroup('对话配置', 'sliders');
        details.append(...config.querySelectorAll(':scope > .drawer'));
        config.replaceChildren(details);
    }
    const openNative = id => {
        const drawer = q('#' + id);
        if (!drawer) return;
        const parentDetails = drawer.closest('details.cw-nav-config');
        if (parentDetails && !parentDetails.open) parentDetails.open = true;
        if (drawer.querySelector('.drawer-content.openDrawer')) return;
        drawer.querySelector('.drawer-icon')?.click();
    };
    if (config) {
        const group = config.querySelector('.cw-nav-config');
        const drawers = [...group.querySelectorAll(':scope > .drawer')];
        const rail = document.createElement('div');
        rail.className = 'cw-settings-nav cw-config-tabs';
        rail.setAttribute('role', 'tablist');
        rail.setAttribute('aria-label', '对话配置');
        let current = 0;
        const tabs = drawers.map((drawer, index) => {
            const panel = drawer.querySelector('.drawer-content');
            const title = panel.querySelector('.cw-page-copy h2');
            const tab = button(title.textContent, '', () => openNative(drawer.id), 'cw-subtab');
            title.textContent = '对话配置';
            tab.setAttribute('role', 'tab');
            tab.setAttribute('aria-controls', panel.id);
            rail.append(tab);
            return tab;
        });
        group.querySelector('summary').addEventListener('click', event => {
            event.preventDefault();
            openNative(drawers[current].id);
        });
        group.addEventListener('cw:show-config', ({ detail: panel }) => {
            current = drawers.indexOf(panel.closest('.drawer'));
            const restoreFocus = rail.contains(document.activeElement) || rail.dataset.keyboard === 'true';
            delete rail.dataset.keyboard;
            panel.querySelector('.cw-page-heading').after(rail);
            panel.scrollTop = 0;
            tabs.forEach((tab, i) => {
                tab.setAttribute('aria-selected', String(i === current));
                tab.tabIndex = i === current ? 0 : -1;
            });
            if (restoreFocus) tabs[current].focus({ preventScroll: true });
            rail.scrollLeft = tabs[current].offsetLeft - (rail.clientWidth - tabs[current].offsetWidth) / 2;
        });
        rail.addEventListener('keydown', event => {
            const to = { ArrowLeft: current - 1, ArrowRight: current + 1, Home: 0, End: tabs.length - 1 }[event.key];
            if (to === undefined) return;
            event.preventDefault();
            const index = (to + tabs.length) % tabs.length;
            if (index === current) return;
            rail.dataset.keyboard = 'true';
            tabs[index].click();
        });
        rail.addEventListener('wheel', event => {
            if (event.ctrlKey || rail.scrollWidth <= rail.clientWidth) return;
            rail.scrollLeft += event.deltaY || event.deltaX;
            event.preventDefault();
        }, { passive: false });
    }
    for (const [label, id, iconName] of [['世界书', 'WI-SP-button', 'book-open'], ['我的设定', 'persona-management-button', 'user-round']]) {
        const action = button(label, iconName, () => openNative(id));
        q('#right-nav-panel .cw-page-actions')?.append(action);
    }
    const startChat = button('与此角色聊天', 'arrow-right', () => q('#cw-chat-home').click(), 'cw-primary');
    q('#right-nav-panel .cw-page-actions')?.append(startChat);
    const updateCharacter = () => { startChat.disabled = getContext().characterId === undefined && !getContext().groupId; };
    ctx.eventSource.on(ctx.eventTypes.CHAT_CHANGED, updateCharacter);
    updateCharacter();
    for (const iconEl of nav.querySelectorAll('.cw-nav-config .drawer-icon')) iconEl.classList.add('cw-nav-subentry');
    nav.addEventListener('click', event => {
        const drawer = event.target.closest('.drawer');
        if (drawer?.closest('details')) drawer.closest('details').open = true;
    }, true);
    onLayerEscape(15, () => {
        const group = document.activeElement?.closest('.cw-nav-config[open]');
        if (!group) return false;
        group.open = false;
        group.querySelector('summary').focus({ preventScroll: true });
        return true;
    });

    // 2. Stage-3 single-flight lazy loader for QQ workspace.
    let qqInstance = null, qqPromise = null;
    const qqNav = button('QQ', 'contact-round', null, 'cw-nav-entry');
    qqNav.id = 'cw-qq-nav';
    qqNav.setAttribute('aria-label', 'QQ');
    qqNav.setAttribute('aria-controls', 'cw-qq-page');
    nav.querySelector('.cw-nav-group[aria-label="工作区"]')?.append(qqNav);
    async function ensureQQ() {
        if (qqInstance) return qqInstance;
        if (qqPromise) return qqPromise;
        const t0 = performance.now();
        qqPromise = import('./qq.js').then(({ setupQQ }) => {
            qqInstance = setupQQ({ button, closePanel, nav: qqNav });
            if (globalThis.__cwBootMarks?.panels) {
                globalThis.__cwBootMarks.panels.qqMountMs = Math.round((performance.now() - t0) * 10) / 10;
            }
            return qqInstance;
        }).catch(error => {
            qqPromise = null;
            window.toastr?.error?.('QQ 工作区载入失败：' + error.message);
            throw error;
        });
        return qqPromise;
    }
    qqNav.addEventListener('click', async () => {
        if (qqInstance) { qqInstance.open(); return; }
        qqNav.setAttribute('aria-busy', 'true');
        try { (await ensureQQ()).open(); }
        catch {}
        finally { qqNav.removeAttribute('aria-busy'); }
    });
    document.addEventListener('cw:qq-select', event => {
        if (qqInstance) return;
        void ensureQQ().then(api => api.selectPending?.(event.detail)).catch(() => {});
    });

    // 3. Stage-3 single-flight lazy loader for Workbench pages (Drawing / Library / Presets / Tasks / Cleanup).
    let wbInstance = null, wbPromise = null;
    const wbGroup = document.createElement('div');
    wbGroup.className = 'cw-nav-group';
    wbGroup.setAttribute('aria-label', '创作与管理');
    wbGroup.innerHTML = '<span class="cw-nav-group-label">创作与管理</span>';
    nav.querySelector('.cw-nav-group')?.after(wbGroup);
    const navButtons = {};
    async function ensureWorkbench() {
        if (wbInstance) return wbInstance;
        if (wbPromise) return wbPromise;
        const t0 = performance.now();
        wbPromise = import('./workbench.js').then(({ setupWorkbench }) => {
            wbInstance = setupWorkbench({ button, closePanel, generate, saveMediaResult, navButtons });
            if (globalThis.__cwBootMarks?.panels) {
                globalThis.__cwBootMarks.panels.workbenchMountMs = Math.round((performance.now() - t0) * 10) / 10;
            }
            return wbInstance;
        }).catch(error => {
            wbPromise = null;
            window.toastr?.error?.('工作台载入失败：' + error.message);
            throw error;
        });
        return wbPromise;
    }
    for (const [id, label, iconName] of [
        ['cw-drawing', '绘图', 'image'],
        ['cw-library', '素材库', 'images'],
        ['cw-presets', '会话预设', 'sliders'],
        ['cw-tasks', '任务与运行', 'clock-rotate-left'],
        ['cw-space-cleanup', '空间清理', 'trash'],
    ]) {
        const navBtn = button(label, iconName, async () => {
            if (wbInstance) { void wbInstance.openPage(id); return; }
            navBtn.setAttribute('aria-busy', 'true');
            try { void (await ensureWorkbench()).openPage(id); }
            catch {}
            finally { navBtn.removeAttribute('aria-busy'); }
        }, 'cw-nav-entry');
        navBtn.id = id + '-nav';
        navBtn.setAttribute('aria-controls', id);
        navBtn.setAttribute('aria-label', label);
        navBtn.title = label;
        wbGroup.append(navBtn);
        navButtons[id] = navBtn;
    }

    // 4. Memory inspector: lightweight shell in Stage 1, editor DOM mounted on first open.
    const memory = document.createElement('aside');
    memory.id = 'cw-memory-panel';
    memory.hidden = true;
    memory.setAttribute('aria-label', '会话记忆');
    memory.innerHTML = '<div class="cw-memory-content"><div class="cw-memory-compaction"></div></div>';
    const compaction = q('#cw-context-manager');
    if (compaction) memory.querySelector('.cw-memory-compaction').append(compaction);
    let memoryEditor = null;
    let localDocsLoaded = false;
    function ensureMemoryEditor() {
        if (memoryEditor) return memoryEditor;
        memoryEditor = createMemoryEditor({
            button,
            scope: memoryScope,
            unifiedCenter: true,
            sources: () => getContext().chat.map((m, index) => ({ index, text: m.mes || '' })).filter(m => m.text),
            locate: (index, quote) => {
                if (quote && !getContext().chat[index]?.mes?.startsWith(quote)) throw Error('原消息已编辑或移除。');
                const message = q('#chat .mes[mesid="' + index + '"]');
                if (!message) throw Error('这条原消息当前没有渲染，请从聊天记录中查找。');
                message.scrollIntoView({ block: 'center' });
            },
        });
        memory.querySelector('.cw-memory-content').append(memoryEditor.root);
        if (!localDocsLoaded) {
            localDocsLoaded = true;
            void import('./local-docs.js').then(({ createLocalDocsPanel }) => {
                const docsPanel = createLocalDocsPanel({ button });
                memory.querySelector('.cw-memory-content').append(docsPanel.root);
            }).catch(() => { localDocsLoaded = false; });
        }
        return memoryEditor;
    }
    const loadMemory = () => {
        const editor = ensureMemoryEditor();
        void editor.load().catch(error => {
            if (/Failed to fetch|NetworkError|Load failed|AbortError/i.test(String(error?.message || ''))) {
                document.addEventListener('cw:bridge-connected', () => {
                    if (!memory.hidden && !memory.closest('[inert]')) void editor.load().catch(() => {});
                }, { once: true });
                return;
            }
            window.toastr.error(error.message);
        });
    };
    inspector.register('memory', {
        panel: memory, label: '记忆', title: '会话记忆',
        icon: 'notebook', onOpen: () => loadMemory(),
    });
    ctx.eventSource.on(ctx.eventTypes.CHAT_CHANGED, () => { if (!memory.hidden && !memory.closest('[inert]')) loadMemory(); });

    // 5. Home quick tools & composer drawing trigger (reusing lazy Workbench loader).
    q('.cw-conversation-actions').prepend(button('绘图工作台', 'image', async () => {
        const text = q('#send_textarea').value.trim();
        try { await (await ensureWorkbench()).drawing.openFromChat(text); } catch {}
    }));
    function mountHomeTools(root) {
        const homepage = root.querySelector('.cw-home-guide');
        if (!homepage || homepage.querySelector('.cw-home-tools')) return;
        const tools = document.createElement('div');
        tools.className = 'cw-home-tools';
        for (const [label, iconName, id] of [
            ['绘图工作台', 'image', 'cw-drawing-nav'], ['查看素材库', 'images', 'cw-library-nav'],
            ['会话预设', 'sliders', 'cw-presets-nav'], ['任务与运行', 'clock-rotate-left', 'cw-tasks-nav'],
        ]) tools.append(button(label, iconName, () => q('#' + id)?.click()));
        homepage.append(tools);
    }
    mountHomeTools(document);
    document.addEventListener('cw:recent-chats-rendered', event => mountHomeTools(event.detail));
    document.addEventListener('cw:preset-applied', () => {
        document.dispatchEvent(new Event('visibilitychange'));
        document.dispatchEvent(new CustomEvent('cw:context-status'));
    });

    // 6. F3/D8: Auto-apply character/session config on chat switch via shared resolveCharacterConfig
    //    (turnOverride > sessionSettings > characterPreset > appDefaults), with explicit origin tracking,
    //    per-chat scope keys (supporting same-character different chats), and zero shared boolean races.
    let cachedPresets = null;
    let lastAutoScopeKey = currentChatSessionKey(ctx);
    let skipAutoScopeKey = '';
    let lastAppliedScopedOverride = false;
    const imageModeOf = file => Object.keys(MODES).find(k => MODES[k].file === file) || 'preview';
    // Capture clean app-level defaults before any character preset overrides them.
    const initialWs = ctx.extensionSettings.courtyardWorkspace ??= {};
    if (!initialWs.appDefaults) {
        initialWs.appDefaults = readAppDefaults(ctx, { agyEffort, chatImageMode: imageModeOf });
    }
    const configApplier = createCharacterConfigApplier({
        getContext,
        selectConnection: async (source, model, effort, options) => {
            const { selectConnection } = await import('./connections.js');
            return selectConnection(source, model, effort, options);
        },
        activateVoiceProfile: id => bridge('/api/voice/profiles/activate', { id, allowOffline: true }),
        resolveImageWorkflow: mode => MODES[mode]?.file || null,
        isAllowedDrawingEngine: id => Object.hasOwn(DRAWING_ENGINES, id),
        isBusy: () => isGenerating() || isAgyGenerating(),
        agyEffort,
        chatImageMode: imageModeOf,
        onApplied: ({ avatar, scopeKey, config, provenance }) => {
            document.dispatchEvent(new CustomEvent('cw:preset-applied', { detail: { character: avatar, scopeKey, auto: true, config, provenance } }));
        },
        onError: (err) => {
            window.toastr?.warning?.(`角色默认模型连接未生效：${err.message}`);
        },
    });
    function getSessionOverrides(currentCtx, scopeKey = currentChatSessionKey(currentCtx)) {
        if (!scopeKey) return null;
        return currentCtx.extensionSettings?.courtyardWorkspace?.sessionOverrides?.[scopeKey] || null;
    }
    function recordSessionOverride(patch, explicitScopeKey = null) {
        const cur = getContext();
        const key = explicitScopeKey || currentChatSessionKey(cur);
        if (!key) return;
        // Guard against recording a stale scope's selection onto a different active chat.
        const liveKey = currentChatSessionKey(cur);
        if (explicitScopeKey && liveKey && explicitScopeKey !== liveKey) return;
        const ws = cur.extensionSettings.courtyardWorkspace ??= {};
        const map = ws.sessionOverrides ??= {};
        map[key] = { ...(map[key] || {}), ...patch };
        const keys = Object.keys(map);
        if (keys.length > 64) {
            for (const old of keys.slice(0, keys.length - 64)) delete map[old];
        }
        cur.saveSettingsDebounced?.();
    }
    document.addEventListener('cw:presets-updated', () => { cachedPresets = null; });
    document.addEventListener('cw:preset-applying', ev => {
        configApplier.invalidate();
        if (ev.detail?.character) skipAutoScopeKey = ev.detail.scopeKey || ev.detail.character;
    });
    document.addEventListener('cw:user-model-intent', () => {
        // Explicit user model click immediately invalidates any in-flight auto-preset apply.
        configApplier.invalidate();
    });
    document.addEventListener('cw:connection-changed', ev => {
        // ONLY explicit manual user selection may persist a session override (never auto-preset or system refresh).
        if (ev?.detail?.origin !== 'user') return;
        const { source, model, effort, scopeKey } = ev.detail;
        if (!source || !model) return;
        const cur = getContext();
        const liveKey = currentChatSessionKey(cur);
        if (scopeKey && liveKey && scopeKey !== liveKey) return;
        recordSessionOverride({ source, model, effort: effort || 'auto' }, scopeKey || liveKey);
        // Update appDefaults only when outside a character-default preset (e.g. home or character without default preset).
        const avatar = cur.groupId ? '' : (cur.characters?.[cur.characterId]?.avatar || '');
        const hasCharDefault = Boolean(avatar && cachedPresets?.some(p => p.character === avatar && p.isCharacterDefault === true));
        if (!hasCharDefault) {
            const ws = cur.extensionSettings.courtyardWorkspace ??= {};
            ws.appDefaults = { ...(ws.appDefaults || readAppDefaults(cur, { agyEffort, chatImageMode: imageModeOf })), source, model, effort: effort || 'auto' };
            cur.saveSettingsDebounced?.();
        }
    });
    document.addEventListener('cw:user-web-search-changed', ev => {
        const webSearch = ev?.detail?.webSearch;
        if (typeof webSearch !== 'boolean') return;
        recordSessionOverride({ webSearch }, ev.detail?.scopeKey || null);
    });
    let presetFetchSeq = 0;
    ctx.eventSource.on(ctx.eventTypes.CHAT_CHANGED, () => {
        const cur = getContext();
        const avatar = cur.groupId ? '' : (cur.characters?.[cur.characterId]?.avatar || '');
        const scopeKey = currentChatSessionKey(cur);
        if (!avatar || !scopeKey) {
            lastAutoScopeKey = '';
            configApplier.invalidate();
            return;
        }
        if (scopeKey === lastAutoScopeKey) return;
        lastAutoScopeKey = scopeKey;
        configApplier.invalidate();
        if (skipAutoScopeKey && (skipAutoScopeKey === scopeKey || skipAutoScopeKey === avatar)) {
            skipAutoScopeKey = '';
            return;
        }
        if (isGenerating() || isAgyGenerating()) return;
        const fetchSeq = ++presetFetchSeq;
        void (async () => {
            try {
                if (!cachedPresets) {
                    const data = await bridge('/api/presets');
                    cachedPresets = Array.isArray(data?.presets) ? data.presets : [];
                }
                if (fetchSeq !== presetFetchSeq) return;
                const latest = getContext();
                const latestKey = currentChatSessionKey(latest);
                if (latest.groupId || latest.characters?.[latest.characterId]?.avatar !== avatar || latestKey !== scopeKey) return;
                if (isGenerating() || isAgyGenerating()) return;
                const def = cachedPresets.find(p => p.character === avatar && p.isCharacterDefault === true) || null;
                const sessionSettings = getSessionOverrides(latest, scopeKey);
                if (!def && !sessionSettings && !lastAppliedScopedOverride) return;
                const appDefaults = latest.extensionSettings?.courtyardWorkspace?.appDefaults
                    || readAppDefaults(latest, { agyEffort, chatImageMode: imageModeOf });
                const applied = await configApplier.apply({
                    avatar,
                    scopeKey,
                    appDefaults,
                    characterPreset: def,
                    sessionSettings,
                    manual: false,
                });
                if (applied?.ok) {
                    lastAppliedScopedOverride = Boolean(def || sessionSettings);
                }
            } catch {}
        })();
    });
}

export async function setupApp(preloaded = {}) {
    // Stage 1: mount frameless desktop controls + real chat UI + lightweight nav shell immediately.
    const desktopShellMod = preloaded.desktopShellMod || await import('./desktop-shell.js');
    desktopShellMod.setupDesktopShell();
    await init();
    const [{ setupCompactionUI }, { setupSearchUI }, { setupAgyWebChat }] = preloaded.compactionMod
        ? [preloaded.compactionMod, preloaded.searchMod, preloaded.agyChatMod]
        : await Promise.all([
            import('./compaction.js'), import('./search.js'), import('./agy-chat.js'),
        ]);
    setupAgyWebChat();
    setupCompactionUI({ button });
    setupSearchUI({ button });
    mountDeferredShell();
    // Extend the existing native character list without replacing its advanced editor.
    void import('./character-card-transfer.js').then(({setupCharacterCardTransfer})=>setupCharacterCardTransfer()).catch(()=>{});
    void import('./role-vault.js').then(({setupRoleVault})=>setupRoleVault()).catch(()=>{});
    // Report true SillyTavern Stage-1 full interactive readiness after 2 rAFs, then run Stage-2 background probes.
    requestAnimationFrame(() => requestAnimationFrame(() => {
        if (globalThis.__cwBootMarks) {
            globalThis.__cwBootMarks.firstScreenReadyMs = Math.round(performance.now() * 10) / 10;
        }
        void desktopShellMod.notifyDesktopReady();
        const runStage2 = () => {
            void checkImageService(false);
            void import('./chat-branch.js').then(({ setupChatBranching }) => {
                chatBranching = setupChatBranching({ button });
            }).catch(() => {});
            void import('./command-palette.js').then(({ setupCommandPalette }) => {
                setupCommandPalette({
                    getScope: () => document.body.classList.contains('cw-qq-open') ? 'qq' : document.body.classList.contains('cw-workbench-open') ? 'workbench' : 'chat',
                    getCommands: () => [
                        { title: '切回聊天主页', hint: '回到当前对话窗口', keywords: ['聊天', '主页', 'chat'], run: () => q('#cw-chat-home')?.click() },
                        { title: '切换角色与聊天记录', hint: '打开角色与最近聊天列表', keywords: ['切换', '角色', '会话', '聊天'], run: () => { q('#cw-chat-home')?.click(); q('#rightNavDrawerIcon')?.click(); } },
                        { title: '切换对话模型', hint: '打开主模型与思考强度菜单', keywords: ['模型', '切换', 'gemini', 'claude', 'gpt', 'deepseek'], run: () => { q('#cw-chat-home')?.click(); q('#cw-model-toggle')?.click(); } },
                        { title: '打开绘图工作台', hint: '进入多引擎绘图与对照实验', keywords: ['绘图', '画图', '生图', '对照'], run: () => q('#cw-drawing-nav')?.click() },
                        { title: '朗读上一条回复', hint: '打开语音面板并朗读最近一条角色消息', keywords: ['朗读', '语音', 'tts', '念出来'], scopes: ['chat'], run: () => { q('#cw-voice-toggle')?.click(); requestAnimationFrame(() => q('#courtyard-voice .cw-voice-actions .cw-primary:not([hidden])')?.click()); } },
                        { title: '打开统一记忆中心与本地资料', hint: '管理固定记忆、历史版本与本地文档', keywords: ['记忆', '摘要', '资料', 'memory', 'docs'], run: () => { q('#cw-chat-home')?.click(); q('#cw-memory-toggle')?.click(); } },
                        { title: '定位运行任务与模型管理', hint: '查看队列、分步重试与模型状态', keywords: ['任务', '模型', '管理', '诊断', 'tasks'], run: () => q('#cw-tasks-nav')?.click() },
                        { title: '打开 QQ 会话工作区', hint: '管理 QQ 好友/群自动回复与策略', keywords: ['qq', '好友', '群聊'], run: () => q('#cw-qq-nav')?.click() },
                        { title: '打开素材库', hint: '按角色、模型、标签筛选图音素材', keywords: ['素材', '图片', '标签', 'library'], run: () => q('#cw-library-nav')?.click() },
                        { title: '打开角色预设', hint: '管理角色级默认模型、音色与风格', keywords: ['预设', '配置', 'presets'], run: () => q('#cw-presets-nav')?.click() },
                    ],
                });
            }).catch(() => {});
        };
        if (typeof requestIdleCallback === 'function') requestIdleCallback(runStage2, { timeout: 500 });
        else setTimeout(runStage2, 120);
    }));
}
