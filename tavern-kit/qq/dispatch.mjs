// QQ dispatch selection, inherited model resolution, attachment loading, and context/compaction helpers (R2 / R4 / A1).
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { isCompactionCommand } from '../../extensions/courtyard-workspace/compaction-core.js';
import { normalizeBindingPolicy } from './policy.mjs';

export function createQQDispatch({
  source,
  data,
  state,
  history,
  getAgy,
  workerReady,nativeTopology=false,
} = {}) {
  let settingsCache = { version: '', value: null };

  function readWebSettings() {
    const settingsFile = path.join(source, 'settings.json');
    const stat = fs.statSync(settingsFile, { throwIfNoEntry: false });
    if (!stat) return {};
    const version = stat.mtimeMs + ':' + stat.size;
    if (settingsCache.version === version && settingsCache.value) return settingsCache.value;
    try {
      settingsCache = { version, value: JSON.parse(fs.readFileSync(settingsFile, 'utf8')) };
    } catch {
      settingsCache = { version, value: {} };
    }
    return settingsCache.value;
  }

  function imageDefaults() {
    const sd = readWebSettings().extension_settings?.sd || {};
    return { width: sd.width, height: sd.height, prefix: sd.prompt_prefix, negative: sd.negative_prompt };
  }

  function resolveEffectiveBinding(binding) {
    if (!binding) return binding;
    if (binding.source && binding.source !== 'inherit') {
      return { ...binding, source: binding.source, model: binding.model || '', effort: binding.effort || 'auto' };
    }
    const settings = readWebSettings();
    const cw=settings.extension_settings?.courtyardWorkspace||{},oai=settings.oai_settings||{};
    if(nativeTopology&&(cw.nativeProviderSource==='work'||oai.chat_completion_source==='work'))return {...binding,source:'work',model:String(binding.model||oai.work_model||'').trim(),effort:binding.effort||'auto'};
    const agyModel = String(cw.agyModel || '').trim();
    if (agyModel) {
      return { ...binding, source: 'agy', model: agyModel, effort: binding.effort || 'auto' };
    }
    const inheritedSource = String(oai.chat_completion_source || 'inherit').toLowerCase() || 'inherit';
    const inheritedModel = binding.model || String(oai[inheritedSource === 'deepseek' ? 'deepseek_model' : 'custom_model'] || '').trim();
    return { ...binding, source: inheritedSource, model: inheritedModel, effort: binding.effort || 'auto' };
  }

  function bindingPolicyFingerprint(current, effective = resolveEffectiveBinding(current)) {
    const pol = normalizeBindingPolicy(current?.policy);
    return JSON.stringify({
      source: effective?.source || current?.source || 'inherit',
      model: effective?.model || current?.model || '',
      effort: effective?.effort || current?.effort || 'auto',
      policy: {
        enabled: pol.enabled,
        reasoningEffort: pol.reasoningEffort,
        visionFallback: pol.visionFallback,
        quotaFallbacks: pol.quotaFallbacks,
      },
    });
  }

  function isPolicyDecisionValid(job, current, effective = resolveEffectiveBinding(current)) {
    if (!job || !current || job.operation) return false;
    if (job.output?.length || job.sent?.length || job.inFlight !== undefined) return false;
    const pr = job.policyResolved;
    if (!pr || typeof pr !== 'object' || !pr.source) return false;
    if (!normalizeBindingPolicy(current.policy).enabled) return false;
    if (!pr.fingerprint) return false;
    return pr.fingerprint === bindingPolicyFingerprint(current, effective);
  }

  function resolveQueueDispatch(job) {
    if (!job) return { target: 'none', binding: null, effective: null, policyDecision: null, fingerprint: '' };
    if (job.operation === 'agent-test' || job.operation === 'regenerate') {
      return { target: 'worker', binding: job.binding, effective: job.binding, policyDecision: null, fingerprint: '' };
    }
    const current = state.bindings.find(b => b.id === job.binding?.id);
    if (!current) return { target: 'missing', binding: null, effective: null, policyDecision: null, fingerprint: '' };
    const effective = resolveEffectiveBinding(current);
    const fingerprint = bindingPolicyFingerprint(current, effective);
    if (isPolicyDecisionValid(job, current, effective)) {
      const resolved = {
        ...current,
        source: job.policyResolved.source,
        model: job.policyResolved.model || effective.model || current.model || '',
        effort: job.policyResolved.effort || effective.effort || current.effort || 'auto',
      };
      return {
        target: resolved.source === 'agy' ? 'agy' : 'worker',
        binding: current,
        effective: resolved,
        policyDecision: job.policyResolved,
        fingerprint,
      };
    }
    return {
      target: effective.source === 'agy' ? 'agy' : 'worker',
      binding: current,
      effective,
      policyDecision: null,
      fingerprint,
    };
  }

  function buildQQHistoryText(job, { maxRecords = 32, maxChars = 12000 } = {}) {
    const records = history(job.binding.id, job.account);
    const i = records.findIndex(m => m.jobId === job.id);
    const slice = i >= 0
      ? records.slice(Math.max(0, i - maxRecords), i)
      : records.slice(-maxRecords);
    return slice
      .map(m => m.role + ' ' + (m.text || m.output?.map(v => v.text).join(' ') || ''))
      .join('\n')
      .slice(-maxChars);
  }

  function buildQQCompactionHistory(job, { maxChars = 36000 } = {}) {
    const records = history(job.binding.id, job.account)
      .filter(m => m.jobId !== job.id && !(m.role === 'user' && isCompactionCommand(m.text || '')));
    const total = records.length;
    if (!total) return { text: '', total: 0, included: 0 };
    const lines = [];
    let chars = 0;
    for (let i = records.length - 1; i >= 0; i--) {
      const m = records[i];
      const line = `${m.role} ${m.text || m.output?.map(v => v.text || '').filter(Boolean).join(' ') || ''}`.trim();
      if (!line) continue;
      if (lines.length && chars + line.length + 1 > maxChars) break;
      lines.push(line);
      chars += line.length + 1;
    }
    lines.reverse();
    return { text: lines.join('\n'), total, included: lines.length };
  }

  function loadQQJobImages(inputMedia) {
    const images = [];
    const baseDir = path.resolve(data, 'user/images');
    for (const item of inputMedia || []) {
      if (!item?.url?.startsWith('/user/images/')) continue;
      try {
        const rel = decodeURIComponent(item.url.slice('/user/images/'.length));
        const file = path.resolve(baseDir, rel);
        if (file.startsWith(baseDir + path.sep) && fs.existsSync(file)) {
          const ext = path.extname(file).toLowerCase();
          const mimeType = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : ext === '.gif' ? 'image/gif' : 'image/jpeg';
          images.push({ data: fs.readFileSync(file).toString('base64'), mimeType });
        }
      } catch {}
    }
    return images;
  }

  async function contextInfo(binding, account) {
    const defaultContextK = binding.kind === 'group' ? 64 : 256;
    const thresholdK = binding.contextK || defaultContextK;
    const effective = resolveEffectiveBinding(binding);
    const scope = JSON.stringify(['qq', account, binding.id]);
    if (effective.source === 'agy') {
      return getAgy().getContext({
        sessionKey: `qq:${account}:${binding.id}`,
        scope,
        characterFile: binding.character,
        contextK: thresholdK,
        historyCount: history(binding.id, account).length,
      });
    }
    const filename = path.join(data, 'chats', binding.id, `QQ-${account}-${binding.id}.jsonl`);
    const canCompact = workerReady();
    const baseInfo = {
      provider: effective.source,
      thresholdK,
      effectiveBudgetK: thresholdK,
      canCompact,
      unavailableReason: canCompact ? '' : '请先准备酒馆执行端后再压缩此会话。',
      summary: '',
      through: 0,
    };
    if (!fs.existsSync(filename)) return baseInfo;
    const stream = fs.createReadStream(filename, { encoding: 'utf8' });
    const reader = createInterface({ input: stream, crlfDelay: Infinity });
    try {
      for await (const line of reader) return { ...baseInfo, ...JSON.parse(line).chat_metadata?.courtyardCompaction };
      return baseInfo;
    } finally {
      reader.close();
      stream.destroy();
    }
  }

  return {
    readWebSettings,
    imageDefaults,
    resolveEffectiveBinding,
    bindingPolicyFingerprint,
    isPolicyDecisionValid,
    resolveQueueDispatch,
    buildQQHistoryText,
    buildQQCompactionHistory,
    loadQQJobImages,
    contextInfo,
  };
}
