// U5: Optional QQ session model policy & per-local-day media budget tracker.
// Default OFF: existing manual model, reasoning effort, and tool permissions remain untouched
// unless the user explicitly opts in and configures fallback candidates / budgets.

const VALID_SOURCES = new Set(['inherit', 'custom', 'deepseek', 'agy','work']);
const VALID_EFFORTS = new Set(['', 'auto', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']);

function normalizeCandidate(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const source = String(raw.source || '').trim();
  const model = String(raw.model || '').trim().slice(0, 120);
  const effort = String(raw.effort || 'auto').trim();
  if (!VALID_SOURCES.has(source) || source === 'inherit' || !model) return null;
  return {
    source,
    model,
    effort: VALID_EFFORTS.has(effort) && effort ? effort : 'auto',
  };
}

export function normalizeBindingPolicy(raw) {
  if (!raw || typeof raw !== 'object') {
    return {
      enabled: false,
      reasoningEffort: '',
      visionFallback: null,
      quotaFallbacks: [],
      dailyImageLimit: 0,
      dailyVoiceLimit: 0,
    };
  }
  const reasoningEffort = VALID_EFFORTS.has(String(raw.reasoningEffort || '')) ? String(raw.reasoningEffort || '') : '';
  const visionFallback = normalizeCandidate(raw.visionFallback);
  const quotaFallbacks = Array.isArray(raw.quotaFallbacks)
    ? raw.quotaFallbacks.map(normalizeCandidate).filter(Boolean).slice(0, 4)
    : [];
  const clampBudget = v => {
    const n = Math.floor(Number(v) || 0);
    return n > 0 ? Math.min(500, n) : 0;
  };
  return {
    enabled: raw.enabled === true,
    reasoningEffort,
    visionFallback,
    quotaFallbacks,
    dailyImageLimit: clampBudget(raw.dailyImageLimit),
    dailyVoiceLimit: clampBudget(raw.dailyVoiceLimit),
  };
}

export function localDateKey(timestampMs = Date.now()) {
  const d = new Date(timestampMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function providerDisplayName(source, model = '') {
  const raw = String(source || '').trim();
  const src = raw.toLowerCase();
  const m = String(model || '').toLowerCase();
  if (!src || src === 'inherit') return '沿用主连接';
  if (src === 'agy') return m.includes('claude') ? 'Antigravity (Claude)' : 'Antigravity (Gemini)';
  if (src === 'deepseek') return 'DeepSeek API（按量计费）';
  if (src === 'work') return 'ChatGPT Work / Codex';
  if (src === 'custom') return m.includes('codex')?'ChatGPT Work / Codex':'自定义连接';
  if (src === 'openai') return 'OpenAI 接口';
  if (src === 'claude') return 'Anthropic Claude';
  if (src === 'makersuite' || src === 'vertexai') return 'Google Gemini';
  if (src === 'openrouter') return 'OpenRouter';
  return `外部连接（${raw}）`;
}

/**
 * Computes every provider that may receive messages for this binding before saving (U5 transparency).
 */
export function listPolicyProviders(binding, effectiveDefault = null) {
  const seen = new Set();
  const list = [];
  const add = (source, model, role) => {
    const src = source || 'inherit';
    const key = `${src}|${src === 'agy' && String(model || '').toLowerCase().includes('claude') ? 'claude' : ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    list.push({ source: src, model: model || '', label: providerDisplayName(src, model), role });
  };
  const def = effectiveDefault || binding || {};
  add(def.source, def.model, '默认模型');
  const policy = normalizeBindingPolicy(binding?.policy);
  if (policy.enabled) {
    if (policy.visionFallback) add(policy.visionFallback.source, policy.visionFallback.model, '图片消息候选');
    for (const cand of policy.quotaFallbacks) add(cand.source, cand.model, '额度不足有序候选');
  }
  return list;
}

const EXPLICIT_REASONING_RE = /(深度思考|仔细推理|认真推导|一步步推导|严谨证明|详细分析|think carefully|step by step)/i;

export function requestsExplicitReasoning(text) {
  return EXPLICIT_REASONING_RE.test(String(text || ''));
}

/**
 * Priority order (U5):
 *   1. Session permissions & budget (caller checks daily budgets before media steps)
 *   2. Explicit per-turn override (if provided)
 *   3. Enabled scene rules (vision fallback -> explicit reasoning effort -> quota ordered candidates)
 *   4. Default binding model
 * Never silently switches to an unconfigured provider or paid API.
 */
export async function resolvePolicyModel({
  binding,
  effectiveDefault,
  hasImages = false,
  userText = '',
  explicitOverride = null,
  checkCandidate = async () => ({ available: true }),
} = {}) {
  const base = {
    source: effectiveDefault?.source || binding?.source || 'inherit',
    model: effectiveDefault?.model || binding?.model || '',
    effort: effectiveDefault?.effort || binding?.effort || 'auto',
  };
  const policy = normalizeBindingPolicy(binding?.policy);

  // Priority 2: explicit override
  if (explicitOverride?.source && explicitOverride?.model) {
    const chk = await checkCandidate(explicitOverride, { hasImages });
    if (chk.available) {
      return { allowed: true, ...explicitOverride, switchReason: '显式指定模型' };
    }
    return { allowed: false, pauseReason: chk.reason || '显式指定的模型当前不可用，已暂停本次回复。' };
  }

  // Policy OFF: preserve exact manual default behavior without silent switching.
  if (!policy.enabled) {
    const chk = await checkCandidate(base, { hasImages });
    if (chk.available) {
      return { allowed: true, ...base, switchReason: '' };
    }
    return { allowed: false, pauseReason: chk.reason || '当前模型不可用或额度不足（策略已关闭，未自动切换供应商）。' };
  }

  // Scene rule: explicit reasoning effort boost
  const wantsReasoning = Boolean(policy.reasoningEffort && requestsExplicitReasoning(userText));
  const preferredEffort = wantsReasoning ? policy.reasoningEffort : base.effort;
  const primary = { ...base, effort: preferredEffort };
  const primaryCheck = await checkCandidate(primary, { hasImages });
  if (primaryCheck.available) {
    return {
      allowed: true,
      ...primary,
      switchReason: wantsReasoning && preferredEffort !== base.effort ? `场景规则：深度推理档位（${preferredEffort}）` : '',
    };
  }

  // Scene rule: image message unsupported by primary -> try explicitly configured visionFallback ONLY
  if (hasImages && primaryCheck.reasonCode === 'image_unsupported') {
    if (!policy.visionFallback) {
      return { allowed: false, pauseReason: '当前模型不支持读图，且未配置图片候选模型，已暂停本次回复。' };
    }
    const vis = { ...policy.visionFallback };
    const visCheck = await checkCandidate(vis, { hasImages: true });
    if (visCheck.available) {
      return { allowed: true, ...vis, switchReason: `图片消息切换至已配置视觉候选（${vis.model}）` };
    }
    return { allowed: false, pauseReason: visCheck.reason || '已配置的图片候选模型当前也不可用，已暂停本次回复。' };
  }

  // Scene rule: quota insufficient -> walk explicitly configured quotaFallbacks in order
  if (primaryCheck.reasonCode === 'quota_exceeded') {
    for (let i = 0; i < policy.quotaFallbacks.length; i++) {
      const cand = { ...policy.quotaFallbacks[i] };
      const chk = await checkCandidate(cand, { hasImages });
      if (chk.available) {
        return {
          allowed: true,
          ...cand,
          switchReason: `默认通道额度不足，按序切换至第 ${i + 1} 候选（${cand.model}）`,
        };
      }
    }
    return {
      allowed: false,
      pauseReason: policy.quotaFallbacks.length
        ? '默认模型与全部已配置候选均不可用或额度不足，已暂停本次回复（未扩大数据范围）。'
        : '默认模型额度不足且未配置备用候选，已暂停本次回复。',
    };
  }

  return { allowed: false, pauseReason: primaryCheck.reason || '当前模型不可用，已暂停本次回复。' };
}

/**
 * Per-local-day media budget tracker with step-key idempotency (U5).
 * Stores counters inside QQ state (`state.policyBudgets`) so persistence shares R1's single write chain.
 */
export function createDailyBudgetTracker(state, { now = Date.now } = {}) {
  function bucketFor(account, bindingId, dateStr) {
    state.policyBudgets ??= {};
    const key = `${account}:${bindingId}:${dateStr}`;
    state.policyBudgets[key] ??= { image: 0, voice: 0, steps: [] };
    return state.policyBudgets[key];
  }

  function pruneOld(todayStr) {
    if (!state.policyBudgets) return;
    for (const key of Object.keys(state.policyBudgets)) {
      const datePart = key.slice(key.lastIndexOf(':') + 1);
      if (/^\d{4}-\d{2}-\d{2}$/.test(datePart) && datePart < todayStr && !Object.keys(state.policyBudgets[key]?.reserved || {}).length) {
        // Keep only today's active local day counters (older days reset automatically).
        delete state.policyBudgets[key];
      }
    }
  }

  function checkBudget({ account, bindingId, kind, limit }) {
    const cap = Math.floor(Number(limit) || 0);
    const date = localDateKey(now());
    pruneOld(date);
    if (cap <= 0) return { allowed: true, used: 0, limit: 0, date };
    const bucket = bucketFor(account, bindingId, date);
    const used = Number(bucket[kind] || 0) + Object.values(bucket.reserved || {}).filter(r => r.kind === kind).length;
    return {
      allowed: used < cap,
      used,
      limit: cap,
      date,
      ...(used >= cap ? { reason: `今日${kind === 'image' ? '绘图' : '语音'}次数已达上限（${used}/${cap}，按本地日期 ${date} 统计，次日自动恢复）。` } : {}),
    };
  }

  function recordSuccess({ account, bindingId, kind, stepKey }) {
    if (!['image', 'voice'].includes(kind)) return { recorded: false };
    const date = localDateKey(now());
    pruneOld(date);
    const bucket = bucketFor(account, bindingId, date);
    const token = `${kind}:${String(stepKey || '')}`;
    if (stepKey && bucket.steps.includes(token)) {
      return { recorded: false, duplicate: true, used: bucket[kind], date };
    }
    bucket[kind] = Number(bucket[kind] || 0) + 1;
    if (stepKey) {
      bucket.steps.push(token);
      if (bucket.steps.length > 500) bucket.steps = bucket.steps.slice(-500);
    }
    return { recorded: true, duplicate: false, used: bucket[kind], date };
  }

  function reserve({ account, bindingId, kind, limit, stepKey }) {
    const date = localDateKey(now()), bucket = bucketFor(account, bindingId, date);
    const token = `${kind}:${stepKey}`; bucket.reserved ??= {};
    if (bucket.steps.includes(token) || bucket.reserved[token]) return { allowed: false, reason: '相同步骤已有预算记录，请核对旧任务。' };
    const verdict = checkBudget({ account, bindingId, kind, limit });
    if (!verdict.allowed) return verdict;
    bucket.reserved[token] = { kind, at: now() }; return { ...verdict, date, token };
  }
  function settle({ account, bindingId, date, token, success, uncertain }) {
    const b = state.policyBudgets?.[`${account}:${bindingId}:${date}`], row = b?.reserved?.[token];
    if (!row) return false;
    if (uncertain) { row.status = 'review'; return true; }
    if (success && !b.steps.includes(token)) { b[row.kind] = Number(b[row.kind] || 0) + 1; b.steps.push(token); }
    delete b.reserved[token]; return true;
  }
  return { checkBudget, recordSuccess, reserve, settle };
}
