import { bridge, subscribe, withBridgeToken } from './bridge-client.js';
import { DRAWING_ENGINES, ALLOWED_SAMPLERS } from './drawing-catalog.js';

const STATE_LABELS = { queued: '排队中', running: '生成中', done: '已完成', failed: '未完成', cancelled: '已停止' };

export function setupDrawingComparison({ host, button, getBaseRecipe, applyRecipeToDraft, onTell, onSaved }) {
  const panel = document.createElement('section');
  panel.className = 'cw-compare-panel';
  panel.hidden = true;
  panel.setAttribute('aria-label', '绘图对照实验');
  panel.innerHTML = `
    <div class="cw-compare-head">
      <div>
        <h4>绘图对照实验</h4>
        <p class="cw-drawing-caption cw-compare-note">锁定同一种子对比单个参数，满意后手动保存。</p>
      </div>
      <div class="cw-compare-head-actions"></div>
    </div>
    <div class="cw-compare-controls">
      <label>对比变量
        <select class="cw-compare-axis">
          <option value="cfg">对比 CFG（引导强度）</option>
          <option value="sampler">对比采样器</option>
          <option value="engine">对比模型档位</option>
          <option value="lora">对比 LoRA 挂载</option>
        </select>
      </label>
      <label>方案数量
        <select class="cw-compare-count">
          <option value="2" selected>2 个方案</option>
          <option value="3">3 个方案</option>
          <option value="4">4 个方案</option>
        </select>
      </label>
      <div class="cw-compare-zoom-wrap">
        <label>同步缩放 <input type="range" class="cw-compare-zoom" min="1" max="3" step="0.1" value="1"></label>
        <span class="cw-compare-zoom-val">1.0×</span>
      </div>
    </div>
    <div class="cw-compare-variants"></div>
    <div class="cw-compare-plan-preview"></div>
    <div class="cw-compare-actions"></div>
    <div class="cw-compare-grid"></div>
  `;
  host.append(panel);

  const headActions = panel.querySelector('.cw-compare-head-actions');
  const axisEl = panel.querySelector('.cw-compare-axis');
  const countEl = panel.querySelector('.cw-compare-count');
  const zoomEl = panel.querySelector('.cw-compare-zoom');
  const zoomValEl = panel.querySelector('.cw-compare-zoom-val');
  const variantsHost = panel.querySelector('.cw-compare-variants');
  const previewHost = panel.querySelector('.cw-compare-plan-preview');
  const actionsHost = panel.querySelector('.cw-compare-actions');
  const gridHost = panel.querySelector('.cw-compare-grid');

  let activeExp = null;
  let draftVariants = [];
  let draftRandomSeed = null;
  let lastPlan = null;
  let planSeq = 0;
  let baseSyncTimer = null;
  let zoom = 1, panX = 0, panY = 0;

  function generateRandomSeed() {
    if (globalThis.crypto?.getRandomValues) {
      const buf = new Uint32Array(1);
      globalThis.crypto.getRandomValues(buf);
      return (buf[0] % 2147483647) + 1;
    }
    return Math.floor(Math.random() * 2147483647) + 1;
  }

  function parseManualSeed(raw) {
    if (raw === '' || raw === undefined || raw === null) return null;
    const n = Number(raw);
    return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : null;
  }

  function buildEffectiveBaseRecipe() {
    const base = getBaseRecipe();
    const manual = parseManualSeed(base.seed);
    if (manual !== null) {
      return { ...base, seed: manual };
    }
    if (draftRandomSeed === null) {
      draftRandomSeed = generateRandomSeed();
    }
    return { ...base, seed: draftRandomSeed };
  }

  function applySyncTransform() {
    zoomValEl.textContent = `${zoom.toFixed(1)}×`;
    for (const img of gridHost.querySelectorAll('.cw-compare-stage img')) {
      img.style.transform = `translate(${panX}px, ${panY}px) scale(${zoom})`;
    }
  }

  zoomEl.addEventListener('input', () => {
    zoom = Number(zoomEl.value) || 1;
    if (zoom <= 1) { panX = 0; panY = 0; }
    applySyncTransform();
  });

  const resetZoomBtn = button('复位缩放', 'rotate', () => {
    zoom = 1; panX = 0; panY = 0; zoomEl.value = '1';
    applySyncTransform();
  });
  const closeBtn = button('收起对照', 'x', () => { panel.hidden = true; });
  headActions.append(resetZoomBtn, closeBtn);

  function buildDefaultVariants(axis, count) {
    const base = getBaseRecipe();
    const list = [{ label: '方案 A（基准）', overrides: {} }];
    if (axis === 'cfg') {
      const baseCfg = Number(base.cfg) || 4;
      const cands = [Math.max(1, Number((baseCfg - 0.8).toFixed(1))), Number((baseCfg + 0.8).toFixed(1)), Number((baseCfg + 1.6).toFixed(1))];
      for (let i = 1; i < count; i++) {
        const val = cands[i - 1] ?? 4.5;
        list.push({ label: `方案 ${String.fromCharCode(65 + i)}（CFG ${val}）`, overrides: { cfg: val } });
      }
    } else if (axis === 'sampler') {
      const others = ALLOWED_SAMPLERS.filter(s => s !== base.sampler);
      for (let i = 1; i < count; i++) {
        const s = others[i - 1] || 'euler';
        list.push({ label: `方案 ${String.fromCharCode(65 + i)}（${s}）`, overrides: { sampler: s } });
      }
    } else if (axis === 'engine') {
      const others = Object.keys(DRAWING_ENGINES).filter(e => e !== base.engine);
      for (let i = 1; i < count; i++) {
        const eng = others[i - 1] || 'anima-aesthetic';
        list.push({ label: `方案 ${String.fromCharCode(65 + i)}（${DRAWING_ENGINES[eng]?.label || eng}）`, overrides: { engine: eng } });
      }
    } else if (axis === 'lora') {
      list.push({ label: '方案 B（关闭 LoRA）', overrides: { loras: [] } });
      if (count >= 3 && base.loras?.length) {
        list.push({ label: '方案 C（LoRA 降权 0.65）', overrides: { loras: base.loras.map(l => ({ ...l, strength: 0.65 })) } });
      }
      if (count >= 4 && base.loras?.length) {
        list.push({ label: '方案 D（LoRA 提权 0.95）', overrides: { loras: base.loras.map(l => ({ ...l, strength: 0.95 })) } });
      }
      while (list.length < count) {
        const idx = list.length;
        list.push({ label: `方案 ${String.fromCharCode(65 + idx)}`, overrides: { steps: Math.min(45, (Number(base.steps) || 28) + idx * 4) } });
      }
    }
    return list;
  }

  function renderVariantEditors() {
    const axis = axisEl.value;
    const base = getBaseRecipe();
    variantsHost.replaceChildren();
    draftVariants.forEach((v, idx) => {
      const row = document.createElement('div');
      row.className = 'cw-compare-variant-row';
      const title = document.createElement('strong');
      title.textContent = v.label;
      row.append(title);
      if (idx > 0) {
        if (axis === 'cfg') {
          const inp = document.createElement('input');
          inp.type = 'number'; inp.min = '1'; inp.max = '9'; inp.step = '0.1';
          inp.value = String(v.overrides.cfg ?? base.cfg ?? 4);
          inp.addEventListener('change', () => { v.overrides = { cfg: Number(inp.value) || 4 }; v.label = `方案 ${String.fromCharCode(65 + idx)}（CFG ${v.overrides.cfg}）`; title.textContent = v.label; void refreshPlanPreview(); });
          row.append(inp);
        } else if (axis === 'sampler') {
          const sel = document.createElement('select');
          for (const s of ALLOWED_SAMPLERS) sel.add(new Option(s, s));
          sel.value = v.overrides.sampler || base.sampler;
          sel.addEventListener('change', () => { v.overrides = { sampler: sel.value }; v.label = `方案 ${String.fromCharCode(65 + idx)}（${sel.value}）`; title.textContent = v.label; void refreshPlanPreview(); });
          row.append(sel);
        } else if (axis === 'engine') {
          const sel = document.createElement('select');
          for (const [eid, spec] of Object.entries(DRAWING_ENGINES)) sel.add(new Option(spec.label, eid));
          sel.value = v.overrides.engine || base.engine;
          sel.addEventListener('change', () => { v.overrides = { engine: sel.value }; v.label = `方案 ${String.fromCharCode(65 + idx)}（${DRAWING_ENGINES[sel.value]?.label || sel.value}）`; title.textContent = v.label; void refreshPlanPreview(); });
          row.append(sel);
        }
      } else {
        const tag = document.createElement('span');
        tag.className = 'cw-drawing-caption';
        tag.textContent = '基准（沿用当前表单）';
        row.append(tag);
      }
      variantsHost.append(row);
    });
  }

  async function refreshPlanPreview() {
    const seq = ++planSeq;
    const baseRecipe = buildEffectiveBaseRecipe();
    if (!String(baseRecipe.prompt || '').trim()) {
      lastPlan = null;
      previewHost.replaceChildren();
      previewHost.textContent = '请先填写或生成正向提示词后再预览对照方案。';
      return null;
    }
    try {
      const plan = await bridge('/api/drawing/compare/plan', { baseRecipe, variants: draftVariants });
      if (seq !== planSeq) return null;
      lastPlan = plan;
      if (parseManualSeed(getBaseRecipe().seed) === null && Number.isFinite(Number(plan.seed))) {
        draftRandomSeed = Number(plan.seed);
      }
      previewHost.replaceChildren();
      const head = document.createElement('p');
      head.className = 'cw-drawing-caption';
      head.textContent = `预计任务数：${plan.taskCount} 组 · ${plan.seedNote}`;
      const ul = document.createElement('ul');
      ul.className = 'cw-compare-diff-list';
      for (const s of plan.slots) {
        const li = document.createElement('li');
        const diffText = s.diffs.map(d => d.label).join('；');
        const naText = s.inapplicable.length ? ` ｜ ${s.inapplicable.map(n => n.label).join('；')}` : '';
        li.textContent = `${s.label}：${diffText}${naText}`;
        ul.append(li);
      }
      previewHost.append(head, ul);
      return plan;
    } catch (err) {
      if (seq !== planSeq) return null;
      lastPlan = null;
      previewHost.replaceChildren();
      previewHost.textContent = err.message;
      return null;
    }
  }

  const startBtn = button('开始对照生成', 'image', async () => {
    const baseRecipe = buildEffectiveBaseRecipe();
    if (!String(baseRecipe.prompt || '').trim()) return onTell('请先填写正向提示词。', true);
    startBtn.disabled = true;
    try {
      const started = await bridge('/api/drawing/compare/start', { baseRecipe, variants: draftVariants });
      renderExperiment(started);
      onTell(`已启动 ${started.taskCount} 组对照实验（共享种子 ${started.seed}，单显卡串行，不重复写词）。`);
    } catch (err) {
      onTell(err.message, true);
    } finally {
      startBtn.disabled = Boolean(activeExp?.status === 'running');
    }
  }, 'cw-primary');

  const rerollSeedBtn = button('重新随机种子', 'rotate', () => {
    if (activeExp?.status === 'running') return;
    if (parseManualSeed(getBaseRecipe().seed) !== null) {
      onTell('当前工作台已填写固定种子；如需随机种子，请清空工作台种子输入栏。');
      return;
    }
    draftRandomSeed = generateRandomSeed();
    void refreshPlanPreview();
  });

  const cancelBtn = button('停止剩余方案', 'square', async () => {
    if (!activeExp) return;
    cancelBtn.disabled = true;
    try {
      const updated = await bridge('/api/drawing/compare/cancel', { id: activeExp.id });
      renderExperiment(updated);
      onTell('已请求停止对照实验。');
    } catch (err) {
      onTell(err.message, true);
    } finally {
      cancelBtn.disabled = false;
    }
  });
  cancelBtn.hidden = true;
  actionsHost.append(startBtn, rerollSeedBtn, cancelBtn);

  const cardNodes = new Map();
  let renderedExpId = '';

  function buildSlotCard(exp, slot, running) {
      const card = document.createElement('article');
      card.className = 'cw-compare-card';
      card.dataset.status = slot.status;

      const head = document.createElement('div');
      head.className = 'cw-compare-card-head';
      const title = document.createElement('strong');
      title.textContent = slot.label;
      const pill = document.createElement('span');
      pill.className = 'cw-mm-pill';
      pill.textContent = STATE_LABELS[slot.status] || slot.status;
      head.append(title, pill);

      const stage = document.createElement('div');
      stage.className = 'cw-compare-stage';
      if (slot.result?.url) {
        const img = document.createElement('img');
        img.src = withBridgeToken(slot.result.url);
        img.alt = slot.label;
        img.crossOrigin = 'anonymous';
        img.draggable = false;
        img.style.transform = `translate(${panX}px, ${panY}px) scale(${zoom})`;
        let dragging = false, sx = 0, sy = 0, ox = 0, oy = 0;
        stage.addEventListener('pointerdown', ev => {
          if (zoom <= 1) return;
          dragging = true; sx = ev.clientX; sy = ev.clientY; ox = panX; oy = panY;
          stage.setPointerCapture(ev.pointerId);
        });
        stage.addEventListener('pointermove', ev => {
          if (!dragging) return;
          panX = ox + (ev.clientX - sx);
          panY = oy + (ev.clientY - sy);
          applySyncTransform();
        });
        const stopDrag = () => { dragging = false; };
        stage.addEventListener('pointerup', stopDrag);
        stage.addEventListener('pointercancel', stopDrag);
        stage.append(img);
      } else {
        const ph = document.createElement('p');
        ph.className = 'cw-drawing-caption';
        ph.textContent = slot.error || slot.phase || '等待生成…';
        stage.append(ph);
      }

      const meta = document.createElement('p');
      meta.className = 'cw-drawing-caption';
      meta.textContent = [
        `${slot.width}×${slot.height}`,
        `种子 ${slot.seed}`,
        slot.elapsedMs ? `${(slot.elapsedMs / 1000).toFixed(1)} 秒` : '',
        ...(slot.diffs || []).map(d => d.label),
      ].filter(Boolean).join(' · ');

      const naLines = (slot.inapplicable || []).length
        ? (() => {
          const p = document.createElement('p');
          p.className = 'cw-drawing-caption cw-compare-na';
          p.textContent = slot.inapplicable.map(n => n.label).join('；');
          return p;
        })()
        : null;

      const acts = document.createElement('div');
      acts.className = 'cw-inline-actions';
      if (['failed', 'cancelled'].includes(slot.status) && !running) {
        acts.append(button('重试此格', 'rotate', async () => {
          try {
            const updated = await bridge('/api/drawing/compare/retry-slot', { id: exp.id, slotIndex: slot.index });
            renderExperiment(updated);
          } catch (err) { onTell(err.message, true); }
        }));
      }
      if (slot.status === 'done') {
        acts.append(button('写回草稿参数', 'sliders', () => {
          applyRecipeToDraft(slot.recipe);
          onTell(`已将「${slot.label}」的参数写回草稿。`);
        }));
        const saveBtn = button(slot.saved ? '已入素材库' : '确认保存入库', 'save', async () => {
          saveBtn.disabled = true;
          try {
            const updated = await bridge('/api/drawing/compare/save-slot', { id: exp.id, slotIndex: slot.index });
            renderExperiment(updated);
            onSaved?.(updated);
            onTell(`已确认保存「${slot.label}」至素材库。`);
          } catch (err) {
            onTell(err.message, true);
            saveBtn.disabled = false;
          }
        }, slot.saved ? '' : 'cw-primary');
        saveBtn.disabled = Boolean(slot.saved);
        acts.append(saveBtn);
      }

      card.append(head, stage, meta);
      if (naLines) card.append(naLines);
      card.append(acts);
      return card;
  }

  function renderExperiment(exp) {
    activeExp = exp;
    if (!exp) {
      renderedExpId = '';
      cardNodes.clear();
      gridHost.replaceChildren();
      cancelBtn.hidden = true;
      return;
    }
    const running = exp.status === 'running';
    startBtn.disabled = running;
    rerollSeedBtn.disabled = running;
    cancelBtn.hidden = !running;
    if (renderedExpId !== exp.id) {
      renderedExpId = exp.id;
      cardNodes.clear();
      gridHost.replaceChildren();
    }
    const slots = exp.slots || [];
    for (const slot of slots) {
      const sig = JSON.stringify([slot.status, slot.phase, slot.error, slot.result?.url || '', Boolean(slot.saved), slot.elapsedMs || 0, running]);
      const existing = cardNodes.get(slot.index);
      if (existing && existing.sig === sig && existing.node.isConnected) continue;
      const nextNode = buildSlotCard(exp, slot, running);
      if (existing?.node?.isConnected) existing.node.replaceWith(nextNode);
      else gridHost.append(nextNode);
      cardNodes.set(slot.index, { sig, node: nextNode });
    }
  }

  axisEl.addEventListener('change', () => {
    draftVariants = buildDefaultVariants(axisEl.value, Number(countEl.value) || 2);
    renderVariantEditors();
    void refreshPlanPreview();
  });
  countEl.addEventListener('change', () => {
    draftVariants = buildDefaultVariants(axisEl.value, Number(countEl.value) || 2);
    renderVariantEditors();
    void refreshPlanPreview();
  });

  subscribe('drawing-compare', incoming => {
    if (!activeExp || incoming?.id === activeExp.id) renderExperiment(incoming);
  });

  function openFromDraft() {
    const wasHidden = panel.hidden;
    panel.hidden = false;
    if (!activeExp || activeExp.status !== 'running') {
      if (wasHidden || !draftVariants.length) {
        draftRandomSeed = null;
        lastPlan = null;
        draftVariants = buildDefaultVariants(axisEl.value, Number(countEl.value) || 2);
        renderVariantEditors();
      }
      void refreshPlanPreview();
    }
    panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function notifyBaseChanged() {
    if (panel.hidden || activeExp?.status === 'running') return;
    clearTimeout(baseSyncTimer);
    baseSyncTimer = setTimeout(() => {
      baseSyncTimer = null;
      if (!panel.hidden && activeExp?.status !== 'running') void refreshPlanPreview();
    }, 90);
  }

  return { panel, openFromDraft, notifyBaseChanged, getEffectiveBaseRecipe: buildEffectiveBaseRecipe, refreshPlanPreview };
}
