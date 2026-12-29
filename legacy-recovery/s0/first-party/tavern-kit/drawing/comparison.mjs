import { randomInt, randomUUID } from 'node:crypto';
import { DRAWING_ENGINES, drawingParameters, drawingWorkflow } from './workflow.mjs';

const TURBO_ENGINES = new Set(['anima-turbo', 'krea2-turbo']);

function shallowEqualLoras(a = [], b = []) {
  if (a.length !== b.length) return false;
  return a.every((x, i) => x?.name === b[i]?.name && Number(x?.strength) === Number(b[i]?.strength));
}

/**
 * Pure F2 comparison planner.
 * Clones one base recipe across 2-4 variants, keeps exact prompt/negativePrompt/references/seed/dimensions/pipelineRev,
 * flags engine-inapplicable parameters explicitly as `not_applicable` without silently remapping them,
 * and builds concrete ComfyUI workflows for verification and execution.
 */
export function buildComparisonPlan({ baseRecipe = {}, variants = [] } = {}) {
  if (!Array.isArray(variants) || variants.length < 2 || variants.length > 4) {
    throw Error('对照实验支持 2–4 个方案，请调整方案数量。');
  }
  const sharedSeed = (baseRecipe.seed !== '' && baseRecipe.seed !== undefined && baseRecipe.seed !== null && Number.isFinite(Number(baseRecipe.seed)))
    ? Math.max(0, Math.floor(Number(baseRecipe.seed)))
    : randomInt(1, 2 ** 31);

  const baseInput = {
    ...baseRecipe,
    seed: sharedSeed,
    references: Array.isArray(baseRecipe.references) ? baseRecipe.references.map(r => ({ ...r })) : [],
    loras: Array.isArray(baseRecipe.loras) ? baseRecipe.loras.map(l => ({ ...l })) : [],
  };
  const baseParams = drawingParameters(baseInput);

  const plannedSlots = variants.map((variant, index) => {
    const rawOverride = variant?.overrides && typeof variant.overrides === 'object' ? variant.overrides : (variant || {});
    const targetEngine = rawOverride.engine && Object.hasOwn(DRAWING_ENGINES, rawOverride.engine)
      ? rawOverride.engine
      : baseParams.engine;
    const engineChanged = targetEngine !== baseParams.engine;
    const spec = DRAWING_ENGINES[targetEngine];
    const isTurbo = TURBO_ENGINES.has(targetEngine);

    // Preserve exact prompt, negativePrompt, references order/weights, dimensions & shared numeric seed.
    const merged = {
      ...baseInput,
      engine: targetEngine,
      ...(engineChanged ? {
        model: rawOverride.model || spec.model,
        encoder: rawOverride.encoder || spec.encoder,
        vae: rawOverride.vae || spec.vae,
        device: rawOverride.device || spec.device,
        steps: rawOverride.steps ?? spec.steps,
        cfg: rawOverride.cfg ?? spec.cfg,
        sampler: rawOverride.sampler || spec.sampler,
        scheduler: rawOverride.scheduler || spec.scheduler,
      } : {}),
      ...(rawOverride.steps !== undefined ? { steps: rawOverride.steps } : {}),
      ...(rawOverride.cfg !== undefined ? { cfg: rawOverride.cfg } : {}),
      ...(rawOverride.sampler !== undefined ? { sampler: rawOverride.sampler } : {}),
      ...(rawOverride.scheduler !== undefined ? { scheduler: rawOverride.scheduler } : {}),
      ...(rawOverride.loras !== undefined ? { loras: rawOverride.loras } : {}),
      ...(rawOverride.hiresFix !== undefined ? { hiresFix: rawOverride.hiresFix } : {}),
      // Force exact shared seed & original text/references so comparison never rewrites prompts or drifts seed.
      prompt: baseInput.prompt,
      negativePrompt: baseInput.negativePrompt,
      references: baseInput.references,
      width: baseParams.width,
      height: baseParams.height,
      seed: sharedSeed,
    };

    const inapplicable = [];
    if (isTurbo) {
      if (String(merged.negativePrompt || '').trim()) {
        inapplicable.push({ field: 'negativePrompt', label: '负面提示词：不适用（蒸馏档位固定忽略负词）' });
      }
      if (rawOverride.cfg !== undefined && Number(rawOverride.cfg) !== 1) {
        inapplicable.push({ field: 'cfg', label: 'CFG：不适用（蒸馏档位固定 1.0，未私自映射）' });
      }
      if (merged.hiresFix) {
        inapplicable.push({ field: 'hiresFix', label: '高清精修：不适用（蒸馏档位不启用）' });
      }
      merged.cfg = 1;
      merged.hiresFix = false;
    }

    const params = drawingParameters(merged);
    const workflow = drawingWorkflow(params);

    const diffs = [];
    if (params.engine !== baseParams.engine) diffs.push({ field: 'engine', label: `档位：${DRAWING_ENGINES[params.engine]?.label || params.engine}` });
    if (params.cfg !== baseParams.cfg) diffs.push({ field: 'cfg', label: `CFG：${params.cfg}` });
    if (params.steps !== baseParams.steps) diffs.push({ field: 'steps', label: `步数：${params.steps}` });
    if (params.sampler !== baseParams.sampler) diffs.push({ field: 'sampler', label: `采样器：${params.sampler}` });
    if (params.scheduler !== baseParams.scheduler) diffs.push({ field: 'scheduler', label: `调度器：${params.scheduler}` });
    if (!shallowEqualLoras(params.loras, baseParams.loras)) {
      diffs.push({ field: 'loras', label: `LoRA：${params.loras.length ? params.loras.map(l => `${l.name}(${l.strength})`).join(', ') : '无'}` });
    }
    if (!diffs.length) diffs.push({ field: 'baseline', label: '基准方案（与当前草稿一致）' });

    const label = String(variant?.label || (index === 0 && diffs[0]?.field === 'baseline' ? '基准方案' : `方案 ${String.fromCharCode(65 + index)}`)).slice(0, 60);

    return {
      index,
      label,
      overrides: rawOverride,
      diffs,
      inapplicable,
      payload: {
        ...params,
        references: baseInput.references,
        origin: baseRecipe.origin || null,
      },
      recipe: { ...params, references: baseInput.references, workflow: params.engine, pipelineRev: 7 },
      assets: { model: params.model, encoder: params.encoder, vae: params.vae },
      workflow,
    };
  });

  const crossArchitecture = new Set(plannedSlots.map(s => DRAWING_ENGINES[s.payload.engine]?.family)).size > 1;

  return {
    taskCount: plannedSlots.length,
    seed: sharedSeed,
    width: baseParams.width,
    height: baseParams.height,
    pipelineRev: 7,
    crossArchitecture,
    seedNote: crossArchitecture
      ? `共享数字种子 ${sharedSeed}（跨架构比较仅保证相同数字种子输入，不承诺相同噪声或构图）。`
      : `共享数字种子 ${sharedSeed}，单显卡串行按序执行，不重复扩写提示词。`,
    slots: plannedSlots,
  };
}

export function createDrawingComparisonService({ drawing, publish = () => {} } = {}) {
  const experiments = new Map();

  function publicSlot(slot) {
    return {
      index: slot.index,
      label: slot.label,
      overrides: slot.overrides,
      diffs: slot.diffs,
      inapplicable: slot.inapplicable,
      assets: slot.assets,
      status: slot.status,
      jobId: slot.jobId || null,
      phase: slot.phase || '',
      error: slot.error || '',
      seed: slot.recipe.seed,
      width: slot.result?.width || slot.recipe.width,
      height: slot.result?.height || slot.recipe.height,
      elapsedMs: slot.elapsedMs || 0,
      saved: Boolean(slot.result?.saved),
      result: slot.result || null,
      recipe: slot.recipe,
    };
  }

  function snapshot(exp) {
    return {
      id: exp.id,
      status: exp.status,
      createdAt: exp.createdAt,
      seed: exp.seed,
      taskCount: exp.slots.length,
      crossArchitecture: exp.crossArchitecture,
      seedNote: exp.seedNote,
      activeIndex: exp.activeIndex,
      slots: exp.slots.map(publicSlot),
    };
  }

  function emit(exp) {
    publish('drawing-compare', snapshot(exp));
  }

  function find(id) {
    const exp = experiments.get(id);
    if (!exp) throw Error('找不到该绘图对照实验。');
    return exp;
  }

  async function runSingleSlot(exp, slot) {
    slot.status = 'running';
    slot.phase = '排队中';
    slot.error = '';
    exp.activeIndex = slot.index;
    emit(exp);
    try {
      const started = drawing.start(slot.payload);
      slot.jobId = started.id;
      slot.phase = started.phase || '排队';
      emit(exp);
      await drawing.waitFor(started.id);
      const finalJob = drawing.status(started.id);
      slot.status = finalJob.status;
      slot.phase = finalJob.phase || '';
      slot.error = finalJob.error || '';
      slot.elapsedMs = finalJob.elapsedMs || 0;
      slot.result = finalJob.result || null;
      emit(exp);
    } catch (error) {
      slot.status = exp.cancelRequested ? 'cancelled' : 'failed';
      slot.phase = slot.status === 'cancelled' ? '已停止' : '未完成';
      slot.error = error.message;
      emit(exp);
    }
  }

  function updateExperimentStatus(exp) {
    const statuses = exp.slots.map(s => s.status);
    if (statuses.some(s => s === 'running' || s === 'queued')) exp.status = 'running';
    else if (exp.cancelRequested && statuses.some(s => s === 'cancelled')) exp.status = 'cancelled';
    else if (statuses.every(s => s === 'done')) exp.status = 'done';
    else if (statuses.some(s => s === 'done')) exp.status = 'partial';
    else exp.status = 'failed';
    exp.activeIndex = null;
    emit(exp);
  }

  async function runQueue(exp, indices) {
    exp.running = (async () => {
      for (const idx of indices) {
        const slot = exp.slots[idx];
        if (!slot || slot.status !== 'queued') continue;
        if (exp.cancelRequested) {
          slot.status = 'cancelled';
          slot.phase = '已停止';
          emit(exp);
          continue;
        }
        await runSingleSlot(exp, slot);
      }
      if (exp.cancelRequested) {
        for (const s of exp.slots) {
          if (s.status === 'queued') { s.status = 'cancelled'; s.phase = '已停止'; }
        }
      }
      updateExperimentStatus(exp);
    })().finally(() => { exp.running = null; });
    return exp.running;
  }

  function start({ baseRecipe, variants } = {}) {
    for (const active of experiments.values()) {
      if (active.status === 'running') throw Error('当前已有运行中的绘图对照实验，请等待或停止后再新建。');
    }
    const plan = buildComparisonPlan({ baseRecipe, variants });
    const exp = {
      id: randomUUID(),
      status: 'running',
      createdAt: Date.now(),
      seed: plan.seed,
      crossArchitecture: plan.crossArchitecture,
      seedNote: plan.seedNote,
      cancelRequested: false,
      activeIndex: null,
      running: null,
      slots: plan.slots.map(s => ({
        ...s,
        status: 'queued',
        jobId: null,
        phase: '等待前序方案完成',
        error: '',
        elapsedMs: 0,
        result: null,
      })),
    };
    experiments.set(exp.id, exp);
    if (experiments.size > 10) {
      const oldest = [...experiments.values()].find(e => e.status !== 'running');
      if (oldest) experiments.delete(oldest.id);
    }
    emit(exp);
    void runQueue(exp, exp.slots.map(s => s.index));
    return snapshot(exp);
  }

  async function cancel(id) {
    const exp = find(id);
    exp.cancelRequested = true;
    for (const s of exp.slots) {
      if (s.status === 'queued') {
        s.status = 'cancelled';
        s.phase = '已停止';
      }
    }
    const runningSlot = exp.slots.find(s => s.status === 'running' && s.jobId);
    if (runningSlot) {
      await drawing.cancel(runningSlot.jobId).catch(() => {});
    }
    emit(exp);
    if (exp.running) await exp.running;
    return snapshot(exp);
  }

  function retrySlot(id, slotIndex) {
    const exp = find(id);
    if (exp.status === 'running') throw Error('请等待当前对照方案跑完再重试失败格。');
    const slot = exp.slots[Number(slotIndex)];
    if (!slot) throw Error('找不到要重试的对照格。');
    if (!['failed', 'cancelled'].includes(slot.status)) throw Error('只能重试未完成或已取消的对照格，已成功方案会原样保留。');
    exp.cancelRequested = false;
    exp.status = 'running';
    slot.status = 'queued';
    slot.phase = '重新排队';
    slot.error = '';
    slot.jobId = null;
    emit(exp);
    void runQueue(exp, [slot.index]);
    return snapshot(exp);
  }

  async function saveSlot(id, slotIndex) {
    const exp = find(id);
    const slot = exp.slots[Number(slotIndex)];
    if (!slot || slot.status !== 'done' || !slot.jobId) throw Error('该对照方案尚未生成完成，无法保存。');
    const saved = await drawing.save(slot.jobId);
    slot.result = saved.result;
    emit(exp);
    return snapshot(exp);
  }

  return {
    plan: buildComparisonPlan,
    start,
    cancel,
    retrySlot,
    saveSlot,
    status: id => snapshot(find(id)),
    latest: () => {
      const last = [...experiments.values()].at(-1);
      return last ? snapshot(last) : null;
    },
    waitFor: id => experiments.get(id)?.running || Promise.resolve(),
    async close() {
      for (const exp of experiments.values()) {
        if (exp.status === 'running') exp.cancelRequested = true;
      }
      await Promise.allSettled([...experiments.values()].map(e => e.running).filter(Boolean));
    },
  };
}
