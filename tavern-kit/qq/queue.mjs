export const pendingStatuses = ['queued', 'working', 'sending', 'held', 'review'];
export const queueHead = jobs => jobs.find(job => pendingStatuses.includes(job.status));

export function trimJobs(jobs) {
  return jobs.length <= 200 ? jobs : jobs.filter((job, index) => pendingStatuses.includes(job.status) || index >= jobs.length - 100);
}

// Release the queue even when the worker returns malformed output or a missing file.
export async function completeReply(job, body, run, { prepareOutput, append, persist, send }) {
  try {
    job.toolWarning = String(body.toolWarning || '').slice(0, 500);
    if (job.operation === 'agent-test') {
      job.output = prepareOutput(body.output);
      job.status = body.error || body.toolWarning ? 'failed' : 'done'; job.error = String(body.error || body.toolWarning || '').slice(0, 500);
      return;
    }
    if (job.operation === 'compact') {
      job.status = body.error ? 'failed' : 'done'; job.error = String(body.error || '').slice(0, 500);
      job.compaction = body.compaction; return;
    }
    job.output = prepareOutput(body.output);
    if (job.output.length) append(job, { role: 'assistant', output: job.output });
    if (job.operation === 'regenerate') { job.status = body.error || !job.output.length ? 'failed' : 'done'; job.error = String(body.error || (!job.output.length ? '没有生成内容。' : '')).slice(0, 500); return; }
    if (body.error || !job.output.length) {
      job.status = job.output.length ? 'held' : 'failed';
      job.error = String(body.error || '没有生成可发送的内容。').slice(0, 500); return;
    }
    await send(job);
  } catch (error) {
    job.status = job.inFlight !== undefined ? 'review' : job.output.length ? 'held' : 'failed';
    job.error = error.message;
  } finally { run.current = null; persist(); }
}

// One confirmed segment, then a length-based reading/typing pause before the next.
export function segmentDelay(text = '') {
  return Math.min(3000, 1000 + Array.from(String(text)).length * 10);
}

const RISK_CONTROL_RE = /风控|安全验证|安全风险|频率限制|发送频繁|操作频繁|发言频繁|账号异常|冻结|封禁|禁言|限制发送|被踢|强制下线|异地登录|retcode\s*[:=]?\s*(?:110|120|10006|10007)\b|QQ 返回错误\s*(?:110|120|10006|10007)\b/i;

export function isRiskControlError(error) {
  const msg = typeof error === 'string' ? error : String(error?.message || error || '');
  return RISK_CONTROL_RE.test(msg);
}

// Humanized inter-segment pacing with organic jitter and sliding-window anti-flood throttling.
export function createSendPacer({
  now = Date.now,
  rand = Math.random,
  groupMinGapMs = 3200,
  privateMinGapMs = 1800,
  maxPerMinuteGroup = 6,
  maxPerMinuteGlobal = 10,
  jitterRatio = 0.25,
} = {}) {
  const globalHistory = [];
  const targetHistory = new Map();
  const jitter = ms => {
    if (!ms || ms <= 0) return 0;
    const factor = 1 + (rand() * 2 - 1) * jitterRatio;
    return Math.max(200, Math.round(ms * factor));
  };
  const prune = (list, cutoff) => {
    while (list.length && list[0] < cutoff) list.shift();
  };
  return {
    nextBeforeSendDelay(job) {
      const t = now();
      const cutoff = t - 60_000;
      prune(globalHistory, cutoff);
      const targetKey = `${job.kind}:${job.target}`;
      const list = targetHistory.get(targetKey) || [];
      prune(list, cutoff);

      let waitMs = 0;
      const minGap = job.kind === 'group' ? groupMinGapMs : privateMinGapMs;
      if (list.length) {
        const sinceLast = t - list[list.length - 1];
        if (sinceLast < minGap) waitMs = Math.max(waitMs, jitter(minGap - sinceLast));
      }
      if (job.kind === 'group' && list.length >= maxPerMinuteGroup) {
        waitMs = Math.max(waitMs, Math.max(1000, list[0] + 60_000 - t + jitter(1200)));
      }
      if (globalHistory.length >= maxPerMinuteGlobal) {
        waitMs = Math.max(waitMs, Math.max(1000, globalHistory[0] + 60_000 - t + jitter(1200)));
      }
      return waitMs;
    },
    nextSegmentDelay(item, job) {
      const isMedia = item?.type === 'image' || item?.type === 'audio';
      const base = isMedia ? 2400 : Math.min(4600, 1600 + Array.from(String(item?.text || '')).length * 14);
      const groupBoost = job?.kind === 'group' ? 500 : 0;
      return jitter(base + groupBoost);
    },
    recordSent(job) {
      const t = now();
      globalHistory.push(t);
      const targetKey = `${job.kind}:${job.target}`;
      const list = targetHistory.get(targetKey) || [];
      list.push(t);
      targetHistory.set(targetKey, list);
    },
  };
}

export function claimNext(jobs, run, { enabled, online, account, bindings, isEnabled = binding => binding.enabled }) {
  if (run.current || run.manual || jobs.some(job => job.status === 'sending')) return null;
  const job = queueHead(jobs);
  if (!job || job.status !== 'queued') return null;
  const diagnostic = job.operation === 'agent-test';
  const local = ['compact', 'regenerate', 'agent-test'].includes(job.operation);
  if (!local && (!enabled || !online)) return null;
  if (!diagnostic && (job.account !== account || !bindings.some(b => b.id === job.binding.id && (local || isEnabled(b))))) {
    job.status = 'held'; job.error = '账号或会话状态已变化，请核对后处理队首任务。'; return null;
  }
  run.current = job.id; job.status = 'working'; job.started = Date.now();
  return job;
}

export async function sendSegments(job, { ready, transmit, persist, wait, beforeSend, segmentWait, onSent, onRiskControl }) {
  if (!ready()) { job.status = 'held'; job.error = '自动回复已暂停，结果已保留。'; persist(); return; }
  job.status = 'sending'; persist();
  for (let i = job.sent.length; i < job.output.length; i++) {
    if (!ready()) { job.status = 'held'; job.error = '发送已暂停，未发送部分已保留。'; persist(); return; }
    if (beforeSend) await beforeSend(job, job.output[i], i);
    if (!ready()) { job.status = 'held'; job.error = '发送已暂停，未发送部分已保留。'; persist(); return; }
    job.inFlight = i; persist();
    let result;
    try {
      result = await transmit(job.output[i]);
    } catch (error) {
      if (isRiskControlError(error)) {
        delete job.inFlight;
        job.status = 'held';
        job.error = `触发 QQ 官方风控/限流保护（${error.message}），已自动暂停自动回复以免加重处罚；请先在 QQ 客户端确认账号状态、确保 QQ 走国内直连，稍后再手动恢复。`;
        if (onRiskControl) onRiskControl(error, job);
        persist();
        return;
      }
      throw error;
    }
    job.sent.push({ index: i, messageId: String(result.message_id) }); delete job.inFlight;
    if (onSent) onSent(job, job.output[i]);
    persist();
    if (i + 1 < job.output.length) {
      const ms = segmentWait ? segmentWait(job.output[i], job) : segmentDelay(job.output[i].text);
      await wait(ms);
    }
  }
  job.status = 'done'; job.error = ''; persist();
}
