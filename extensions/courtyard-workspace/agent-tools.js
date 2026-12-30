import { chatImageMode } from './media-profiles.js';
import { getContext } from '/scripts/extensions.js';
import { saveSettings } from '/script.js';
import { captureOrigin, sameOrigin } from './media-results.js';
import { speechText } from './voice-requests.js';
import { readMcpResponse } from './mcp-client.js';
import { publishSearchResult } from './search.js';
import { configureAgentRequest } from './agent-protocol.js';

import { BRIDGE_URL, bridgeHeaders } from './endpoints.js';
const API = BRIDGE_URL;
const toolLabels = { tavern_search: '联网搜索', tavern_image: '本机配图', tavern_speech: '本机语音' };
export async function setupAgentTools({ worker = false, deliver, feedback = () => {} }) {
    const ctx = () => getContext();
    async function api(route, body, signal) {
        const response = await fetch(API + route, { method: body ? 'POST' : 'GET', headers: bridgeHeaders(body ? { 'Content-Type': 'application/json' } : {}), body: body ? JSON.stringify(body) : undefined, signal });
        const result = await response.json(); if (!response.ok) throw Error(result.error || '本机工具服务未响应。'); return result;
    }
    const catalogPromise = api('/api/agent/catalog', null, AbortSignal.timeout(10000));
    let run, sequence = 0;
    async function rpc(method, params, signal, id = crypto.randomUUID()) {
        const response = await fetch(API + '/mcp', { method: 'POST', headers: bridgeHeaders({ 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-11-25' }), body: JSON.stringify({ jsonrpc: '2.0', id, method, params }), signal });
        return readMcpResponse(response, id);
    }
    // Run catalog fetch concurrently with MCP initialize handshake while preserving initialize -> tools/list order (fixes P05).
    const [catalogue] = await Promise.all([
        catalogPromise,
        rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'tavern-workspace', version: '1.0.0' } }, AbortSignal.timeout(10000)),
    ]);
    const discovery = await rpc('tools/list', {}, AbortSignal.timeout(10000));
    const guidance = catalogue.policy;
    const settings = ctx().chatCompletionSettings;
    const workspace = ctx().extensionSettings.courtyardWorkspace ??= {};
    if (worker || workspace.agentProtocolVersion !== 1) {
        settings.function_calling = true; settings.tool_call_recurse_limit = Math.max(8, settings.tool_call_recurse_limit || 0);
        ctx().ToolManager.RECURSE_LIMIT = settings.tool_call_recurse_limit;
        const toggle = document.querySelector('#openai_function_calling'); if (toggle) toggle.checked = true;
        for (const selector of ['#tool_call_recurse_limit', '#tool_call_recurse_limit_counter']) { const input = document.querySelector(selector); if (input) input.value = settings.tool_call_recurse_limit; }
        if (!worker) { workspace.agentProtocolVersion = 1; await saveSettings(); }
    }
    const enabled = () => settings.function_calling && ['custom', 'deepseek'].includes(settings.chat_completion_source);
    async function begin(reference, origin = captureOrigin(), config = {}) {
        run?.controller.abort();
        run = { reference, origin, plan: null, done: new Set(), attempts: {}, controller: new AbortController(), artifacts: new Set() };
        feedback('');
        ctx().setExtensionPrompt('courtyard_agent', guidance + `\n本轮会话能力：联网${config.webSearch ? '已开启，允许按需搜索' : '已关闭，请说明需先开启，不调用搜索'}；默认${config.imageMode === 'quality' ? '精画' : '快速配图'}；默认${config.voiceMode === 'quality' ? '高质量' : '快速'}语音。未指定的创作参数由工具沿用这些默认值。\n当前本机日期：` + new Date().toLocaleDateString('zh-CN'), 1, 0, false, 0);
    }
    async function prepare(type) {
        if (!enabled() || !['normal', 'regenerate', 'swipe', undefined].includes(type)) return false;
        if (worker) return Boolean(run);
        const c = ctx(), user = [...c.chat].reverse().find(m => m.is_user);
        if (!user) return false;
        const origin = captureOrigin(), key = JSON.stringify([origin, c.chat.indexOf(user), user.send_date, user.mes]);
        if (!run || run.key !== key || ['regenerate', 'swipe'].includes(type)) {
            if (run?.reference.channel === 'web') void api('/api/agent/session/close', { id: run.reference.id }).catch(() => {});
            const sd = c.extensionSettings.sd || {}, voice = c.extensionSettings.courtyardVoice || {};
            const config = { imageMode: chatImageMode(sd.comfy_workflow) || 'preview', voiceMode: voice.mode, voiceSpeed: voice.speed, webSearch: workspace.webSearch === true };
            const session = await api('/api/agent/session', { origin, config });
            await begin({ channel: 'web', id: session.id }, origin, config); run.key = key;
        }
        return true;
    }
    async function call(name, args) {
        if (!run) throw Error('工具会话尚未准备。');
        const current = run, callId = 'tool-' + (++sequence) + '-' + crypto.randomUUID();
        const label = toolLabels[name];
        const tell = (message, error = false) => {
            if (label && !worker && current === run && !current.controller.signal.aborted && sameOrigin(current.origin)) {
                feedback(label + message, error);
            }
        };
        current.activeTool = name;
        if (name === 'tavern_speech') args = { ...args, text: speechText(args.text) };
        current.attempts[name] = (current.attempts[name] || 0) + 1;
        const params = { name, arguments: args, _meta: { 'local.tavern/context': current.reference } };
        let result;
        tell('进行中…');
        try {
            // Repeating this exact request id is safe: the backend keeps the completed result.
            for (let attempt = 0; attempt < 2; attempt++) {
                try { result = await rpc('tools/call', params, current.controller.signal, callId); break; }
                catch (error) { if (attempt || current.controller.signal.aborted || !(error instanceof TypeError)) throw error; }
            }
            if (result.isError) {
                if (result.structuredContent?.retryable === false) current.attempts[name] = 2;
                throw Error(result.structuredContent?.error || result.content?.[0]?.text || '工具执行失败。');
            }
            const value = result.structuredContent || JSON.parse(result.content[0].text);
            if (name === 'tavern_plan') current.plan = value;
            else current.done.add(name);
            if (name === 'tavern_search' && !worker) publishSearchResult(value, current.origin);
            if (value.artifact && !current.artifacts.has(value.artifact.url)) {
                current.artifacts.add(value.artifact.url);
                const artifact = value.artifact;
                const message = { name: current.origin.name, is_user: false, is_system: true, send_date: new Date().toISOString(), mes: artifact.type === 'image' ? '本机配图已生成。' : '本机语音已生成。', extra: { cw_recipe: artifact.recipe, media: [{ url: artifact.url, type: artifact.type, title: artifact.title, source: 'generated' }] } };
                await deliver(current.origin, message);
            }
            tell(name === 'tavern_search' ? '完成。来源见「连接与来源」。' : '完成。');
            return JSON.stringify(value);
        } catch (error) {
            tell('未完成。' + error.message, true);
            throw error;
        }
    }
    for (const tool of discovery.tools) ctx().registerFunctionTool({ name: tool.name, displayName: tool.title, description: tool.description, parameters: tool.inputSchema, shouldRegister: () => enabled() && Boolean(run), stealth: false, formatMessage: () => '', action: args => call(tool.name, args) });
    ctx().eventSource.on(ctx().eventTypes.CHAT_COMPLETION_SETTINGS_READY, parameters => {
        if (!enabled() || !run || !parameters.tools?.some(tool => tool.function?.name?.startsWith('tavern_'))) return;
        configureAgentRequest(parameters, run, ctx().chat);
    });
    function cancel() { if (!run) return; run.controller.abort(); void api('/api/agent/cancel', run.reference).catch(() => {}); }
    ctx().eventSource.on(ctx().eventTypes.GENERATION_STOPPED, cancel);
    document.addEventListener('change', event => { if (event.target.id === 'cw-search-enabled' && !event.target.checked && run?.activeTool === 'tavern_search') cancel(); });
    ctx().eventSource.on(ctx().eventTypes.CHAT_CHANGED, () => { if (!worker && run) { const reference = run.reference; cancel(); run = null; feedback(''); void api('/api/agent/session/close', { id: reference.id }).catch(() => {}); } });
    return { enabled, prepare, begin, call, async report() { return run ? api('/api/agent/status', run.reference) : { required: [], missing: [], artifacts: [], runs: [] }; } };
}
