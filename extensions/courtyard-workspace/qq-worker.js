import { readSecretState } from '/scripts/secrets.js';
import { getContext } from '/scripts/extensions.js';
import { sendMessageAsUser } from '/script.js';
import { getChatCompletionModel, isChatImageInputSupported, model_list } from '/scripts/openai.js';
import { CHAT_IMAGE_QUESTION } from '/scripts/vision-input.js';
import { yaml } from '/lib.js';
import { withReasoningOverride, getEffortOptions } from './reasoning.js';
import { setTaskContext, startTask } from './task-client.js';
import { initializeMemory, applyFixedMemory } from './memory.js';
import { captureOrigin, registerMedia } from './media-results.js';
import { compactCurrent, initializeCompaction, interceptCompaction, compactionFailure } from './compaction.js';
import { isCompactionCommand, formatCompactionResult } from './compaction-core.js';
import { setupAgentTools } from './agent-tools.js';
import { executeQQJob } from './qq-agent-execute.js';
import { BRIDGE_URL, bridgeHeaders } from './endpoints.js';

const API = BRIDGE_URL;
const ctx = () => getContext();
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let agentClient;
async function api(route, body = {}) {
  const response = await fetch(API + route, { method: 'POST', headers: bridgeHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify(body) });
  const result = await response.json(); if (!response.ok) throw Error(result.error || 'QQ 接入服务未完成请求。'); return result;
}
async function connect(binding, baseline) {
  await readSecretState();
  const settings = ctx().chatCompletionSettings;
  const source = binding.source === 'inherit' ? baseline.source : binding.source;
  const model = binding.model || (source === 'deepseek' ? baseline.deepseek : baseline.custom);
  const field = source === 'deepseek' ? 'deepseek_model' : 'custom_model';
  if (!['custom', 'deepseek'].includes(source) || !model) throw Error('QQ 会话尚未配置可用的文字模型，请先在酒馆连接页配置。');
  const changed = settings.chat_completion_source !== source || settings[field] !== model;
  settings[field] = model;
  const select = document.querySelector(source === 'deepseek' ? '#model_deepseek_select' : '#model_custom_select');
  if (![...select.options].some(o => o.value === model)) select.add(new Option(model, model));
  window.jQuery(select).val(model);
  if (settings.chat_completion_source !== source) window.jQuery('#chat_completion_source').val(source).trigger('change');
  else if (changed) window.jQuery(select).trigger('change');
  document.querySelector('#api_button_openai').click();
  for (let i = 0; i < 100; i++) {
    const status = ctx().onlineStatus;
    if (i > 2 && status && !['no_connection', 'Bypassed'].includes(status) && (source !== 'custom' || model_list.some(m => m.id === model))) return;
    await sleep(200);
  }
  throw Error('QQ 文字模型未连接，请检查酒馆连接设置或套餐授权。');
}

export async function startWorker() {
  const original = ctx().chatCompletionSettings;
  const baseline = { source: original.chat_completion_source, custom: original.custom_model, deepseek: original.deepseek_model };
  let activeJob;
  setTaskContext(() => activeJob ? { label: activeJob.binding.label, scope: activeJob.binding.id, origin: { ...captureOrigin(), account: activeJob.account, bindingId: activeJob.binding.id } } : {});
  initializeMemory(() => activeJob ? JSON.stringify(['qq', activeJob.account, activeJob.binding.id]) : '');
  initializeCompaction({ thresholdK: () => activeJob?.binding.contextK || 256 });
  agentClient = await setupAgentTools({ worker: true, deliver: async (origin, message) => {
    ctx().chat.push(message);
    await registerMedia(origin, message, ctx().chat.length - 1);
    await ctx().saveChat();
  } });
  globalThis.CW_ImageRequest = async (chat, size, abort, type) => {
    try { size = await applyFixedMemory(size); }
    catch (error) { abort(true); throw error; }
    await interceptCompaction(chat, size, abort, type, { commands: false });
  };
  ctx().eventSource.on(ctx().eventTypes.CHAT_COMPLETION_SETTINGS_READY, parameters => {
    if (!activeJob) return;
    const effort = activeJob.binding.effort;
    if (parameters.chat_completion_source === 'custom') {
      parameters.n = 1;
      for (const key of ['functions', 'function_call']) delete parameters[key];
      if (effort !== 'auto' && !getEffortOptions(model_list.find(m => m.id === getChatCompletionModel())).includes(effort)) throw Error('所选模型不支持这个思考强度，请在 QQ 会话设置中调整。');
      withReasoningOverride(parameters, effort, yaml.parse);
    } else if (parameters.chat_completion_source === 'deepseek') {
      if (!['auto', 'none', 'low', 'high', 'max'].includes(effort)) throw Error('DeepSeek 不支持所选思考强度。');
      parameters.include_reasoning = effort !== 'none';
      if (['auto', 'none'].includes(effort)) delete parameters.reasoning_effort; else parameters.reasoning_effort = effort;
    }
  });
  setInterval(() => { api('/worker/heartbeat').catch(() => {}); }, 4000);
  document.title = '霜庭 QQ 后台执行端';
  for (;;) {
    try {
      const pending = sessionStorage.getItem('courtyardQQResult');
      if (pending) {
        const saved = JSON.parse(pending);
        await api('/worker/complete', saved);
        sessionStorage.removeItem('courtyardQQResult'); activeJob = null;
        if (saved.error) { location.reload(); return; }
      }
      const { job } = await api('/worker/next');
      if (!job) { await sleep(1200); continue; }
      activeJob = job;
      const result = { id: job.id, output: [] };
      let cancelled = false;
      let task;
      try {
        task = await startTask('text', { phase: '生成回复', cancel: () => { cancelled = true; ctx().stopGeneration(); } });
        Object.assign(result, await execute(job, baseline)); if (cancelled) result.error = '本轮已停止，未继续发送。';
      }
      catch (error) { result.error = error.message; }
      finally { await task?.finish(result.error, cancelled); }
      // Keep the exact completed result locally across a temporary bridge disconnect.
      sessionStorage.setItem('courtyardQQResult', JSON.stringify(result));
      await api('/worker/complete', result);
      sessionStorage.removeItem('courtyardQQResult'); activeJob = null;
      if (result.error) { location.reload(); return; }
    } catch (error) {
      document.title = `QQ 执行端：${error.message}`;
      await sleep(4000);
    }
  }
}

async function execute(job, baseline) {
  return executeQQJob(job, {
    context: ctx, connect: binding => connect(binding, baseline),
    sendUser: (text, name, media) => sendMessageAsUser(text, '', null, false, name, undefined, media),
    canReadImages: isChatImageInputSupported,
    imageQuestion: CHAT_IMAGE_QUESTION,
    agent: agentClient, compact: compactCurrent, compactCommand: isCompactionCommand,
    compactReport: formatCompactionResult, compactionFailure,
  });
}
