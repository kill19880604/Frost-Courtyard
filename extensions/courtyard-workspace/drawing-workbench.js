import { loadDrawingSurface } from './drawing-read-state.js';
import { migrateDrawingSettings } from './drawing-migration.js';
import { getContext } from '/scripts/extensions.js';
import { drawingModelName } from './drawing-model.js';
import { BRIDGE, bridge, subscribe, withBridgeToken } from './bridge-client.js';
import { COMFY_URL } from './endpoints.js';
import { drawingReady, drawingVision } from './connection-state.js';
import {
    countPromptWords, DRAWING_MOTIFS, getDrawingAspects, getMotif,
    recommendedAspectFor, remapAspectForEngine, splitDrawingPromptIssues,
} from './drawing-motifs.js';
import { applyConflictQuickFix } from './drawing-conflicts.js';
import { sceneFromChat, writeDrawingPrompt } from './drawing-prompts.js';
import { drawingSourceList } from './drawing-references.js';
import { setupDrawingDiscussion } from './drawing-discussion.js';
import { setupDrawingReferences } from './drawing-reference-panel.js';
import { setupK2Panels } from './drawing-k2-panel.js';
import { setupDrawingLoraPanel } from './drawing-lora-panel.js';
import { captureOrigin } from './media-results.js';
import { renderDiagnosticsPanel, runDiagnostics } from './diagnostics-ui.js';
import { setupDrawingComparison } from './drawing-comparison.js';
import { openExternalUrl } from './desktop-shell.js';
import { cwConfirm } from './modal.js';

import { DRAWING_ENGINES, DRAWING_DEFAULTS, ALLOWED_SAMPLERS, ALLOWED_SCHEDULERS } from './drawing-catalog.js';
import { recipeEngineId } from './media-profiles.js';

const descriptions = {
    mossyume: {
        summary: 'MossYume INT8 + 原版 Qwen3.5-9B BF16（CPU 编码）+ Flux.2 VAE',
        hints: {
            steps: '基准 30（建议 26–36；越高笔触越细，耗时略增）',
            cfg: '基准 4.0（建议 3.5–4.5；调高更听词，>5 易过锐生硬）',
            sampler: '基准 er_sde（半厚涂水粉肌理最佳）；euler 偏干净顺滑',
            scheduler: '基准 beta（光影与细笔触最自然）；simple 对比偏硬',
        },
        promptPlaceholder: '输入或由主模型生成 130–190 词 MossYume 半厚涂画师锚点 + 概念绘景提示词…',
    },
    'anima-3.8b': {
        summary: 'Anima 3.8B v1.1（52 层 DiT + Qwen3.5-4B）· 多角色与结构',
        hints: {
            steps: '基准 32（建议 28–40；越高材质与背景纵深越完整）',
            cfg: '基准 4.0（建议 3.5–4.5；>5 易发平涂或出白底，调低更松弛）',
            sampler: '基准 er_sde（手绘质感与层次最佳）；euler 线条更工整',
            scheduler: '基准 beta（暗部过渡与空气透视最稳）；normal 次之',
        },
        promptPlaceholder: '输入或由主模型生成 Anima 3.8B 半厚涂画师标签 + 自然语言提示词…',
    },
    'anima-aesthetic': {
        summary: 'Anima-Aesthetic v1.1',
        hints: {
            steps: '基准 32（建议 28–36；过低易糊，过高提升有限）',
            cfg: '基准 4.0（建议 3.5–4.5；过高易过曝平涂，过低偏灰）',
            sampler: '基准 er_sde（D 图同款水粉肌理）；euler 更轻快',
            scheduler: '基准 beta（光色过渡最柔和自然）',
        },
        promptPlaceholder: '输入或由主模型生成 Anima 2B 半厚涂画师标签 + 自然语言提示词…',
    },
    'anima-turbo': {
        summary: 'Anima-Turbo v1.1',
        hints: {
            steps: '基准 10（建议 8–12；蒸馏档位无需堆步数）',
            cfg: '基准 1.0（蒸馏模型固定 1.0，不读取负面提示词）',
            sampler: '基准 euler（10 步收敛最稳）',
            scheduler: '基准 simple（匹配蒸馏噪声曲线）',
        },
        promptPlaceholder: '输入或由主模型生成 Anima 快速正向提示词（CFG 1 忽略负词）…',
    },
    'krea2-turbo': {
        summary: 'Krea 2 Turbo 12.9B INT8（内存动态卸载）+ Qwen3-VL-4B（CPU 编码）+ Qwen-Image VAE',
        hints: {
            steps: '基准 8（蒸馏极速档建议 6–12；8 步即可完整收敛长文细节）',
            cfg: '基准 1.0（蒸馏模型固定 1.0，自动零化负向跳过二次编码）',
            sampler: '基准 euler（Comfy-Org 官方模板默认，最稳最快）',
            scheduler: '基准 simple（匹配 Krea 2 内置 shift=1.15 Flow Matching）',
        },
        promptPlaceholder: '用英文描述画面，省略画师与评分标签。也可选定母题后点「本地生成长文」。',
    },
    'krea2-raw': {
        summary: 'Krea 2 Raw 12.9B INT8（未蒸馏完整基座 · 内存动态卸载）+ Qwen3-VL-4B（CPU 编码）· 精绘可调',
        hints: {
            steps: '基准 28（建议 24–40；未蒸馏基座可塑性与纹理细节更丰富）',
            cfg: '基准 4.0（建议 3.0–5.0；支持完整负面提示词细调）',
            sampler: '基准 euler（官方推荐）；er_sde 笔触更具层次',
            scheduler: '基准 simple（原生 Flow Matching 曲线）；beta 过渡偏柔',
        },
        promptPlaceholder: '输入英文画面描述，或选定母题后点「本地生成长文」。最多 24,000 字符。',
    },
};

const ENGINES = Object.fromEntries(Object.entries(DRAWING_ENGINES).map(([id, spec]) => [id, { ...spec, ...descriptions[id] }]));
const active = state => state && ['queued', 'running'].includes(state.status);
const storedKeys = ['engine', 'motif', 'width', 'height', 'steps', 'cfg', 'sampler', 'scheduler', 'seed', 'device', 'encoder', 'vae', 'model', 'hiresScale', 'hiresDenoise', 'hiresSteps'];

export function setupDrawingWorkbench({ page, button, saveMediaResult }) {
    const ctx = getContext(), settings = ctx.extensionSettings.courtyardDrawing ??= {};
    if (migrateDrawingSettings(settings, ENGINES)) ctx.saveSettingsDebounced();

    page.body.classList.add('cw-drawing-body');
    page.body.innerHTML = `<form class="cw-drawing-editor" id="cw-drawing-editor" novalidate>
        <section class="cw-drawing-step cw-drawing-brief" aria-label="第一步，画面需求">
          <div class="cw-drawing-step-head"><span class="cw-drawing-step-num">1</span><label for="cw-drawing-brief">画面需求</label></div>
          <textarea id="cw-drawing-brief" name="description" rows="3" maxlength="6500" placeholder="描述主体、动作、场景和光线，也可以直接在下方填写提示词。"></textarea>
        </section>
        <section class="cw-drawing-step cw-drawing-engine-block" aria-label="第二步，模型、画幅与素材">
          <div class="cw-drawing-step-head"><span class="cw-drawing-step-num">2</span><span class="cw-drawing-section-label">模型与画幅</span></div>
          <div class="cw-drawing-engines" role="group" aria-label="模型家族"></div>
          <div class="cw-drawing-variants" role="group" aria-label="绘图档位"></div>
          <div class="cw-drawing-sizes" role="group" aria-label="推荐画幅"></div>
          <div class="cw-drawing-sizes-hd" role="group" aria-label="1.5MP 原生精绘画幅" hidden></div>
          <p class="cw-weight-warning" role="status" hidden></p>
          <div class="cw-drawing-motif-row">
            <label>画面母题<select name="motif">${DRAWING_MOTIFS.map(item =>
                `<option value="${item.id}">${item.label}</option>`).join('')}</select></label>
            <p id="cw-drawing-motif-hint" class="cw-drawing-caption"></p>
            <div class="cw-k2-motif-host"></div>
          </div>
          <details class="cw-drawing-archive">
            <summary>角色库 · 2,432<span class="cw-drawing-archive-count"></span></summary>
            <div class="cw-drawing-archive-body">
              <p class="cw-drawing-caption">写词按角色名自动命中，也可下方速搜带入。</p>
              <div class="cw-k2-char-host"></div>
              <ul class="cw-drawing-archive-list" aria-label="自建角色档案列表" hidden></ul>
            </div>
          </details>
          <details class="cw-drawing-loras">
            <summary>LoRA 挂载<span class="cw-drawing-lora-count"></span>　<span class="cw-lora-total"></span></summary>
            <div class="cw-lora-host"></div>
          </details>
          <details class="cw-drawing-ref-fold">
            <summary>参考图<span class="cw-drawing-ref-summary"></span></summary>
            <section class="cw-drawing-references" aria-label="识图参考图"></section>
          </details>
          <details class="cw-drawing-discussion"></details>
        </section>

        <section class="cw-drawing-step cw-drawing-prompt" aria-label="第三步：生成并审校提示词">
          <div class="cw-drawing-step-head"><span class="cw-drawing-step-num">3</span><span class="cw-drawing-section-label">提示词定稿</span></div>
          <div class="cw-drawing-draft-bar">
            <div class="cw-drawing-draft-actions cw-drawing-discussion-actions"></div>
            <p class="cw-drawing-caption">根据上方设定自动生成提示词。</p>
          </div>
          <div class="cw-drawing-prompt-heading">
            <label for="cw-drawing-prompt">正向提示词</label>
            <span id="cw-drawing-word-count" class="cw-drawing-word-count">0 词 · 建议 130–190 词</span>
          </div>
          <p id="cw-drawing-format" role="status" hidden></p>
          <div id="cw-drawing-conflicts" class="cw-drawing-conflicts" role="region" aria-label="提示词与意图冲突诊断" hidden></div>
          <textarea id="cw-drawing-prompt" name="prompt" rows="8" maxlength="24000" spellcheck="false" aria-describedby="cw-drawing-format"></textarea>
          <details class="cw-drawing-discussion-sources cw-drawing-draft-sources" hidden><summary>定稿资料与引用档案</summary><div></div></details>
          <details class="cw-drawing-negative">
            <summary>负面提示词 <span id="cw-negative-state"></span></summary>
            <div class="cw-drawing-negative-body">
              <textarea id="cw-drawing-negative" name="negativePrompt" rows="3" maxlength="4000" spellcheck="false" aria-label="负面提示词" aria-describedby="cw-negative-state" placeholder="填写希望排除的画面元素"></textarea>
              <div class="cw-drawing-discussion-actions cw-drawing-negative-actions"></div>
            </div>
          </details>
        </section>

        <section class="cw-drawing-step cw-drawing-sampling-step" aria-label="第四步：采样微调与底模状态">
          <details class="cw-drawing-models"><summary><span class="cw-drawing-step-num">4</span> 模型详情 <span class="cw-parameter-summary"></span></summary>
          <p id="cw-drawing-engine-note" class="cw-drawing-caption"></p>
          <fieldset class="cw-drawing-parameters">
            <div class="cw-drawing-fields">
              <label>宽度<input type="number" name="width" min="512" max="2048" step="16" required><small class="cw-field-hint" id="cw-hint-width">512–2048 的 16 倍数（甜点：竖 832 / 方 1024 / 横 1344）</small></label>
              <label>高度<input type="number" name="height" min="512" max="2048" step="16" required><small class="cw-field-hint" id="cw-hint-height">512–2048 的 16 倍数（甜点：竖 1216 / 方 1024 / 横 768）</small></label>
              <label>步数<input type="number" name="steps" min="4" max="60" step="1" required><small class="cw-field-hint" id="cw-hint-steps"></small></label>
              <label>CFG（引导强度）<input type="number" name="cfg" min="1" max="9" step="0.1" required><small class="cw-field-hint" id="cw-hint-cfg"></small></label>
              <label>采样器<select name="sampler"></select><small class="cw-field-hint" id="cw-hint-sampler"></small></label>
              <label>调度器<select name="scheduler"></select><small class="cw-field-hint" id="cw-hint-scheduler"></small></label>
              <label>种子<input type="number" name="seed" min="0" max="9007199254740991" step="1" placeholder="留空随机"><small class="cw-field-hint">留空每次随机；填固定数字可复现同构图微调</small></label>
            </div>
            <div class="cw-drawing-param-actions"></div>
            <div class="cw-drawing-hires-row">
              <label class="cw-check">
                <input type="checkbox" name="hiresFix">
                <span class="cw-check-mark" aria-hidden="true"></span>
                <span>二阶段高清精修</span>
              </label>
              <div class="cw-drawing-fields cw-drawing-hires-fields" hidden>
                <label>放大倍率<input type="number" name="hiresScale" min="1.1" max="1.6" step="0.01"><small class="cw-field-hint">基准 1.35（8G 显存建议 ≤1.4）</small></label>
                <label>精修去噪<input type="number" name="hiresDenoise" min="0.15" max="0.55" step="0.01"><small class="cw-field-hint">基准 0.28（越低越保原图，越高重绘越强）</small></label>
                <label>精修步数<input type="number" name="hiresSteps" min="4" max="30" step="1"><small class="cw-field-hint">基准 14（10–18 步细化纹理）</small></label>
              </div>
            </div>
          </fieldset>
          <h4>权重与运行设备</h4>
            <label>绘图模型<select name="model"></select></label>
            <label class="cw-drawing-encoder-row"><span class="cw-drawing-encoder-label">文本编码器</span><select name="encoder"></select></label>
            <label class="cw-drawing-device-row">编码设备<select name="device"><option value="cpu">CPU 内存编码</option><option value="default">自动</option></select></label>
            <label class="cw-drawing-vae-row"><span class="cw-drawing-vae-label">VAE</span><select name="vae"></select></label>
            <p class="cw-drawing-caption cw-drawing-krea2-only" hidden>Krea 2 12.9B INT8 走 --lowvram 内存动态卸载，Qwen3-VL-4B 默认驻留内存避免 8GB 显存抖动；共用 qwen_image_vae。</p>
            <p class="cw-drawing-caption cw-drawing-anima38b-only" hidden>Anima 3.8B 自动联动 qwen_3_06b_base 与 qwen_image_vae，编码完成后自动释放显存。</p>
            <p class="cw-drawing-caption cw-drawing-anima-only" hidden>Anima 2B 自动匹配 qwen_3_06b_base 与 qwen_image_vae。</p>
          </details>
        </section>
      </form>
      <section class="cw-drawing-result" aria-labelledby="cw-drawing-preview-title">
        <div class="cw-drawing-result-heading"><h3 id="cw-drawing-preview-title">采样预览</h3><a class="cw-button" href="${COMFY_URL}/" target="_blank" rel="noopener">在 ComfyUI 打开</a></div>
        <div class="cw-drawing-refresh"><p id="cw-drawing-connection" role="status"></p></div>
        <div class="cw-drawing-drafts" aria-label="待保存的绘图" hidden></div>
        <div class="cw-drawing-canvas"><p>生成后，采样预览会显示在这里。</p></div>
        <progress id="cw-drawing-progress" aria-label="采样进度" hidden></progress><p id="cw-drawing-status" role="status"></p>
        <div class="cw-drawing-submit"></div>
        <div class="cw-drawing-output" hidden><a class="cw-button" target="_blank" rel="noopener">打开预览</a><span></span></div>
      </section>`;

    const q = selector => page.body.querySelector(selector), form = q('form'), fields = form.elements;
    const {
        description, motif, prompt, negativePrompt, width, height, steps, cfg, sampler, scheduler, seed,
        encoder, device, vae, model, hiresFix, hiresScale, hiresDenoise, hiresSteps,
    } = fields;
    const captions = {
        "er_sde": "er_sde（半厚涂质感首选）",
        "res_multistep": "res_multistep（Anima 3.8B 备选）",
        "euler": "euler（快速 / 干净顺滑）",
        "euler_ancestral": "euler_ancestral（偏松弛）",
        "beta": "beta（精绘首选 · 笔触光影自然）",
        "simple": "simple（快速档位 / 对比略硬）"
    };
    for (const [field, options] of [[sampler, ALLOWED_SAMPLERS], [scheduler, ALLOWED_SCHEDULERS]]) {
        for (const id of options) field.add(new Option(captions[id] || id, id));
    }

    let currentEngine = Object.hasOwn(ENGINES, settings.engine) ? settings.engine : DRAWING_DEFAULTS.engine;
    let installed = {
        mossModels: null, mossEncoders: null, mossVaes: null,
        anima38bModels: null, anima38bEncoders: null, animaModels: null,
        krea2Models: null, krea2TurboModels: null, krea2RawModels: null, krea2Encoders: null, krea2Vaes: null,
        loras: null,
    };
    let archiveRecords = [];
    const pinnedArchiveIds = new Set();

    const familyLabels = { moss: 'MossYume 5B', 'anima-3.8b': 'Anima 3.8B', anima: 'Anima 2B', krea2: 'Krea 2' };
    const families = Map.groupBy(Object.keys(ENGINES), id => ENGINES[id].family);
    const variantLabels = { 'anima-aesthetic': '精画', 'anima-turbo': '快速', 'krea2-turbo': 'Turbo · 白垩光', 'krea2-raw': 'Raw · 精绘' };
    const engineButtons = Array.from(families, ([key, ids]) => {
        const name = familyLabels[key] || ENGINES[ids[0]].label;
        const family = { ids, last: ids[0] };
        family.control = button(name, '', () => {
            if (!ids.includes(currentEngine)) selectEngine(family.last, true);
        });
        family.control.dataset.family = ENGINES[ids[0]].family;
        q('.cw-drawing-engines').append(family.control);
        return family;
    });
    function renderEngines() {
        const variants = q('.cw-drawing-variants');
        for (const group of engineButtons) {
            const active = group.ids.includes(currentEngine);
            group.control.setAttribute('aria-pressed', String(active));
            if (!active) continue;
            group.last = currentEngine;
            variants.hidden = group.ids.length === 1;
            if (variants.dataset.family !== group.control.dataset.family) {
                variants.dataset.family = group.control.dataset.family;
                variants.replaceChildren(...group.ids.map(id => {
                    const control = button(variantLabels[id] || ENGINES[id].label, '', () => {
                        if (id !== currentEngine) selectEngine(id, true);
                    });
                    control.dataset.engine = id;
                    return control;
                }));
            }
            for (const child of variants.querySelectorAll('button')) child.setAttribute('aria-pressed', String(child.dataset.engine === currentEngine));
        }
    }

    const initialSpec = ENGINES[currentEngine];
    for (const [name, fallback] of Object.entries({
        motif: 'auto', width: 832, height: 1216, steps: initialSpec.steps, cfg: initialSpec.cfg,
        sampler: initialSpec.sampler, scheduler: initialSpec.scheduler, seed: '', device: initialSpec.device,
        negativePrompt: initialSpec.negativePrompt, hiresScale: 1.35, hiresDenoise: 0.28, hiresSteps: 14,
    })) {
        fields[name].value = settings[name] ?? fallback;
    }
    if (initialSpec.family === 'anima') device.value = settings.anima2bDevice ?? initialSpec.device;
    hiresFix.checked = Boolean(settings.hiresFix);
    q('.cw-drawing-hires-fields').hidden = !hiresFix.checked;

    const loraPanel = setupDrawingLoraPanel({
        host: q('.cw-lora-host'),
        button,
        getEngine: () => currentEngine,
        getBrief: () => description.value,
        getActiveChatCharacter: () => {
            const current = getContext();
            const char = current.groupId ? null : current.characters?.[current.characterId];
            return char?.avatar ? { avatar: char.avatar, name: char.name || char.avatar } : null;
        },
        onChange: () => { save(); if (prompt.value.trim()) showFormat(diagnosePrompt()); render(); },
    });
    if (Array.isArray(settings.loras) && settings.loras.length) {
        loraPanel.setSelected(settings.loras);
    } else if (settings.lora) {
        loraPanel.setSelected([{ name: settings.lora, strength: Number(settings.strength) || 0.8 }]);
    }

    function kreaModels() {
        const files = currentEngine === 'krea2-turbo' ? installed.krea2TurboModels : installed.krea2RawModels;
        return files && [...files, ...(installed.krea2CustomModels || [])];
    }

    function populateModelSelectors(recipeModel) {
        const spec = ENGINES[currentEngine];
        const isMoss = spec.family === 'moss';
        const is38b = spec.family === 'anima-3.8b';
        const isKrea2 = spec.family === 'krea2';
        const isAnima2b = spec.family === 'anima';

        for (const el of page.body.querySelectorAll('.cw-drawing-device-row')) el.hidden = !(isMoss || isKrea2 || isAnima2b);
        for (const el of page.body.querySelectorAll('.cw-drawing-vae-row')) el.hidden = !(isMoss || isKrea2);
        for (const el of page.body.querySelectorAll('.cw-drawing-krea2-only')) el.hidden = !isKrea2;
        for (const el of page.body.querySelectorAll('.cw-drawing-anima38b-only')) el.hidden = !is38b;
        for (const el of page.body.querySelectorAll('.cw-drawing-anima-only')) el.hidden = !isAnima2b;
        q('.cw-drawing-encoder-row').hidden = isAnima2b;

        const availModels = isMoss
            ? installed.mossModels
            : is38b
                ? installed.anima38bModels
                : isKrea2
                    ? kreaModels()
                    : installed.animaModels;
        const preferred = (settings.engine === currentEngine && settings.model) || spec.model;
        const installedDefault = availModels?.find(name => !installed.krea2CustomModels?.includes(name));
        const chosenModel = recipeModel || (availModels?.includes(model.value) ? model.value
            : isKrea2 && availModels && !availModels.includes(preferred) ? installedDefault || spec.model : preferred);
        const modelNames = [...new Set([...(availModels?.length ? availModels : [spec.model]), chosenModel])];
        model.replaceChildren(...modelNames.map(name => {
            const missing = availModels && !availModels.includes(name);
            const option = new Option(name + (missing ? '（未安装）' : ''), name);
            option.disabled = Boolean(missing);
            return option;
        }));
        model.value = chosenModel;

        if (isMoss || is38b || isKrea2) {
            q('.cw-drawing-encoder-label').textContent = isMoss
                ? '文本编码器（Qwen3.5-9B BF16）'
                : isKrea2
                    ? '文本编码器（Qwen3-VL-4B）'
                    : '语义编码器（Qwen3.5-4B）';
            const availEnc = isMoss ? installed.mossEncoders : isKrea2 ? installed.krea2Encoders : installed.anima38bEncoders;
            const chosenEncoder = (availEnc?.includes(encoder.value) ? encoder.value : '') ||
                (settings.engine === currentEngine && settings.encoder ? settings.encoder : '') || spec.encoder;
            const encNames = [...new Set([...(availEnc?.length ? availEnc : [spec.encoder]), chosenEncoder])];
            encoder.replaceChildren(...encNames.map(name => {
                const missing = availEnc && !availEnc.includes(name);
                const option = new Option(name + (missing ? '（未安装）' : ''), name);
                option.disabled = Boolean(missing);
                return option;
            }));
            encoder.value = chosenEncoder;
        }

        if (isMoss || isKrea2) {
            q('.cw-drawing-vae-label').textContent = isMoss ? 'VAE（Flux.2）' : 'VAE（Qwen-Image）';
            const availVaes = isMoss ? installed.mossVaes : installed.krea2Vaes;
            const chosenVae = (availVaes?.includes(vae.value) ? vae.value : '') ||
                (settings.engine === currentEngine && settings.vae ? settings.vae : '') || spec.vae;
            const vaeNames = [...new Set([...(availVaes?.length ? availVaes : [spec.vae]), chosenVae])];
            vae.replaceChildren(...vaeNames.map(name => {
                const missing = availVaes && !availVaes.includes(name);
                const option = new Option(name + (missing ? '（未安装）' : ''), name);
                option.disabled = Boolean(missing);
                return option;
            }));
            vae.value = chosenVae;
        }
    }

    function updateWordCount() {
        const badge = q('#cw-drawing-word-count');
        const wc = countPromptWords(prompt.value);
        const guideMap = {
            mossyume: { text: '建议 130–190 词', cap: 190 },
            'anima-3.8b': { text: '建议 110–175 词（上限 190）', cap: 190 },
            'anima-aesthetic': { text: '建议 90–155 词（上限 185）', cap: 185 },
            'anima-turbo': { text: '建议 65–125 词（上限 155）', cap: 155 },
            'krea2-turbo': { text: '支持白垩光长文（220–2,400 词）', cap: 2600 },
            'krea2-raw': { text: '支持白垩光长文（240–2,400 词）', cap: 2600 },
        };
        const guide = guideMap[currentEngine] || guideMap.mossyume;
        badge.textContent = `${wc} 词 · ${guide.text}`;
        badge.dataset.over = String(wc > guide.cap);
    }

    let k2Panels = null;
    let sizes = [];
    let renderedSizeFamily = '';

    function renderSizeControls() {
        const baseTrack = q('.cw-drawing-sizes');
        const hdTrack = q('.cw-drawing-sizes-hd');
        const fam = ENGINES[currentEngine].family;
        if (renderedSizeFamily === fam && sizes.length) return;
        renderedSizeFamily = fam;
        const presets = getDrawingAspects(currentEngine);
        const basePresets = presets.filter(item => item.tier !== 'hd');
        const hdPresets = presets.filter(item => item.tier === 'hd');
        const nextSizes = [];

        const syncTrack = (track, list) => {
            if (!track) return;
            track.hidden = !list.length;
            if (!list.length) {
                for (const old of track.querySelectorAll(':scope > button')) old.setAttribute('aria-pressed', 'false');
                return;
            }
            const existing = [...track.querySelectorAll(':scope > button')];
            const reuse = existing.length === list.length;
            const btns = list.map((item, idx) => {
                let btn;
                if (reuse) {
                    btn = existing[idx];
                    let span = btn.querySelector(':scope > span');
                    if (!span) {
                        span = document.createElement('span');
                        btn.prepend(span);
                    }
                    span.textContent = item.shortLabel || item.label;
                } else {
                    btn = button(item.shortLabel || item.label, '', () => {
                        const w = Number(btn.dataset.w), h = Number(btn.dataset.h);
                        if (!w || !h) return;
                        width.value = w;
                        height.value = h;
                        save();
                        if (prompt.value.trim()) showFormat(diagnosePrompt());
                        compareApi?.notifyBaseChanged?.();
                        render();
                    });
                }
                btn.dataset.w = String(item.width);
                btn.dataset.h = String(item.height);
                btn.dataset.tier = item.tier || 'base';
                btn.title = item.label;
                nextSizes.push({ control: btn, w: item.width, h: item.height });
                return btn;
            });
            if (!reuse) track.replaceChildren(...btns);
        };

        syncTrack(baseTrack, basePresets);
        syncTrack(hdTrack, hdPresets);
        sizes = nextSizes;
    }

    function updateDimensionHints() {
        const fam = ENGINES[currentEngine].family;
        const wHint = q('#cw-hint-width');
        const hHint = q('#cw-hint-height');
        if (!wHint || !hHint) return;
        if (fam === 'krea2') {
            wHint.textContent = 'Krea 2 推荐 32 倍数原生 1K 桶（竖 832 / 方 1024 / 横 1376）';
            hHint.textContent = 'Krea 2 推荐 32 倍数原生 1K 桶（竖 1248 / 方 1024 / 横 768）';
        } else if (fam === 'moss') {
            wHint.textContent = '16 倍数 · 1 MP 竖 832 / 方 1024 / 横 1344；1.5 MP 精绘 1056 / 1408';
            hHint.textContent = '16 倍数 · 1 MP 竖 1216 / 方 1024 / 横 768；1.5 MP 精绘 1408 / 1056';
        } else if (fam === 'anima-3.8b') {
            wHint.textContent = '16 倍数 · 1 MP 甜点（竖 832 / 方 1024 / 横 1344）';
            hHint.textContent = '16 倍数 · 1 MP 甜点（竖 1216 / 方 1024 / 横 768）';
        } else {
            wHint.textContent = '16 倍数 · 8 GB 显存上限约 157 万像素（竖 832 / 方 1024 / 横 1344）';
            hHint.textContent = '16 倍数 · 8 GB 显存上限约 157 万像素（竖 1216 / 方 1024 / 横 768）';
        }
    }

    function selectEngine(id, applyDefaults = false, recipeModel) {
        if (!Object.hasOwn(ENGINES, id)) return;
        currentEngine = id;
        const spec = ENGINES[id];
        if (applyDefaults) {
            steps.value = spec.steps;
            cfg.value = spec.cfg;
            sampler.value = spec.sampler;
            scheduler.value = spec.scheduler;
            device.value = spec.family === 'anima' ? settings.anima2bDevice ?? spec.device : spec.device;
            model.value = spec.model;
            encoder.value = spec.encoder;
            vae.value = spec.vae;
            negativePrompt.value = settings.negativeByEngine?.[id] ?? spec.negativePrompt;
            const remapped = remapAspectForEngine(+width.value, +height.value, id);
            if (remapped) {
                width.value = remapped.width;
                height.value = remapped.height;
            }
        }
        q('#cw-drawing-engine-note').textContent = [spec.summary || spec.label, spec.steps + ' 步', 'CFG ' + spec.cfg, spec.sampler + ' + ' + spec.scheduler].join(' · ');
        if (spec.hints) {
            for (const [k, text] of Object.entries(spec.hints)) {
                const el = q('#cw-hint-' + k);
                if (el) el.textContent = text;
            }
        }
        updateDimensionHints();
        prompt.maxLength = spec.family === 'krea2' ? 24000 : 12000;
        prompt.placeholder = spec.promptPlaceholder;
        renderEngines();
        renderSizeControls();
        model.dataset.recipe = recipeModel || '';
        populateModelSelectors(recipeModel);
        updateConnection();
        loraPanel.setEngine(currentEngine);
        k2Panels?.setEngine(currentEngine);
        updateWordCount();
        if (prompt.value.trim()) showFormat(diagnosePrompt());
        compareApi?.notifyBaseChanged?.();
        save();
        render();
    }

    let job, writing, assembling = false, submitting = false, stopping = false, saving = false, origin, shownFrame, sceneContext = '';
    let delivered, draftLettering = null, hasBlockingIssue = false, lastUsedArchive = [], currentConflicts = [];
    const format = q('#cw-drawing-format'), conflictBox = q('#cw-drawing-conflicts'), status = q('#cw-drawing-status'), progress = q('progress');
    const sourcesPanel = q('.cw-drawing-draft-sources');
    const canvas = q('.cw-drawing-canvas'), preview = document.createElement('img');
    preview.hidden = true;
    const output = q('.cw-drawing-output');
    const archiveList = q('.cw-drawing-archive-list'), archiveCount = q('.cw-drawing-archive-count');

    const saveImage = button('确认保存', '', async () => {
        if (!job?.id) return;
        saving = true; render();
        try { show(await bridge('/api/drawing/save', { id: job.id }, AbortSignal.timeout(30000))); }
        catch (error) { page.tell(error.message, true); }
        finally { saving = false; render(); }
    }, 'cw-primary cw-ripple-target');
    const strip = q('.cw-drawing-drafts');
    const draftWarnings = document.createElement('p');
    draftWarnings.hidden = true; draftWarnings.className = 'cw-drawing-draft-warnings'; draftWarnings.setAttribute('role', 'status');
    strip.after(draftWarnings);
    let draftRequest = 0, archiveRequest = 0, surfaceEpoch = 0;
    async function refreshDrafts() {
        const seq = ++draftRequest;
        const data = await bridge('/api/drawing/drafts?details=1');
        if (seq !== draftRequest) return;
        const entries = Array.isArray(data) ? data : data.items;
        const warnings = Array.isArray(data?.warnings) ? data.warnings.length : 0;
        draftWarnings.textContent = warnings ? '另有 ' + warnings + ' 份草稿无法读取，原件已保留。' : '';
        draftWarnings.hidden = !warnings;
        strip.hidden = !entries.length;
        strip.replaceChildren(...entries.map(item => {
            const tile = document.createElement('button');
            tile.type = 'button';
            tile.setAttribute('aria-pressed', String(item.id === job?.id));
            tile.title = '待保存 · ' + item.engine + ' · 种子 ' + item.seed;
            const thumb = new Image();
            thumb.alt = tile.title;
            thumb.crossOrigin = 'anonymous';
            thumb.referrerPolicy = 'origin';
            thumb.loading = 'lazy';
            thumb.src = withBridgeToken(item.result.url);
            tile.append(thumb);
            tile.onclick = () => {
                if (saving || submitting || active(job)) return;
                show(item);
                for (const control of strip.children) control.setAttribute('aria-pressed', String(control === tile));
            };
            return tile;
        }));
    }
    function clearResult() {
        job = undefined;
        preview.remove();
        output.hidden = true;
        status.textContent = '';
        render();
    }
    const discard = button('舍弃草稿', 'trash', async () => {
        if (!job?.id || saving) return;
        const ok = await cwConfirm({
            title: '舍弃绘图草稿',
            message: '舍弃这张尚未保存的绘图？此操作不可撤销。',
            confirmText: '舍弃草稿',
            danger: true,
        });
        if (!ok || !job?.id || saving) return;
        const id = job.id;
        try {
            await bridge('/api/drawing/discard', { id });
            if (job?.id === id) clearResult();
            await refreshDrafts();
        } catch (error) { page.tell(error.message, true); }
    });
    output.prepend(saveImage, discard);

    const draft = button('主模型写提示词', 'wand-sparkles', () => write(), 'cw-ripple-target');
    const assembleBtn = button('本地生成长文', 'sparkles', () => void assembleK2(k2Panels?.getAssembleDensity() || 'full'), 'cw-ripple-target');
    const clear = button('清空', 'x', () => {
        setPrompt('');
        page.tell('');
        if (!active(job) && !job?.result) status.textContent = '';
        render();
        prompt.focus();
    });
    clear.setAttribute('aria-label', '清空提示词');
    const resetNegative = button('恢复默认质量负词', 'rotate', () => {
        negativePrompt.value = ENGINES[currentEngine].negativePrompt ?? '';
        delete settings.negativeByEngine?.[currentEngine];
        save(); render();
    });
    q('.cw-drawing-negative-actions').append(resetNegative);

    const resetParams = button('恢复当前引擎基准参数', 'rotate', () => {
        const spec = ENGINES[currentEngine];
        steps.value = spec.steps;
        cfg.value = spec.cfg;
        sampler.value = spec.sampler;
        scheduler.value = spec.scheduler;
        hiresScale.value = 1.35;
        hiresDenoise.value = 0.28;
        hiresSteps.value = 14;
        save(); render();
        page.tell(`已恢复 ${spec.label} 的实测基准参数（${spec.steps} 步 / CFG ${spec.cfg} / ${spec.sampler} + ${spec.scheduler}）。`);
    });
    q('.cw-drawing-param-actions').append(resetParams);

    const generate = button('确认生成', 'image', null, 'cw-primary cw-ripple-target');
    generate.type = 'submit';
    generate.setAttribute('form', form.id);

    const stop = button('停止生成', 'square', async () => {
        if (!job?.id) return;
        stopping = true; render();
        try { await bridge('/api/drawing/cancel', { id: job.id }); }
        catch (error) { page.tell(error.message, true); }
        finally { stopping = false; render(); }
    });

    renderSizeControls();

    q('.cw-drawing-draft-actions').append(draft, assembleBtn);
    q('.cw-drawing-prompt-heading').append(clear);
    const compareApi = setupDrawingComparison({
        host: q('.cw-drawing-result'),
        button,
        getBaseRecipe: () => {
            const spec = ENGINES[currentEngine];
            const isMoss = spec.family === 'moss', is38b = spec.family === 'anima-3.8b', isKrea2 = spec.family === 'krea2';
            return {
                engine: currentEngine,
                width: +width.value || 832,
                height: +height.value || 1216,
                steps: +steps.value || spec.steps,
                cfg: +cfg.value || spec.cfg,
                sampler: sampler.value || spec.sampler,
                scheduler: scheduler.value || spec.scheduler,
                seed: seed.value,
                model: model.value || spec.model,
                encoder: (isMoss || is38b || isKrea2) ? encoder.value : spec.encoder,
                device: is38b ? 'default' : device.value,
                vae: (isMoss || isKrea2) ? vae.value : spec.vae,
                loras: loraPanel.selected().map(({ name, strength, trigger }) => ({ name, strength, trigger: trigger || '' })),
                hiresFix: Boolean(hiresFix.checked) && currentEngine !== 'anima-turbo' && currentEngine !== 'krea2-turbo',
                hiresScale: +hiresScale.value || 1.35,
                hiresDenoise: +hiresDenoise.value || 0.28,
                hiresSteps: +hiresSteps.value || 14,
                prompt: prompt.value,
                negativePrompt: negativePrompt.value,
                references: references.selectedList(),
                origin,
            };
        },
        applyRecipeToDraft: recipe => {
            if (!recipe) return;
            if (recipe.engine && Object.hasOwn(ENGINES, recipe.engine)) selectEngine(recipe.engine, false);
            if (recipe.steps) steps.value = recipe.steps;
            if (recipe.cfg) cfg.value = recipe.cfg;
            if (recipe.sampler) sampler.value = recipe.sampler;
            if (recipe.scheduler) scheduler.value = recipe.scheduler;
            if (recipe.seed !== undefined) seed.value = recipe.seed;
            if (Array.isArray(recipe.loras)) loraPanel.setSelected(recipe.loras);
            save();
            render();
        },
        onTell: (msg, err) => page.tell(msg, err),
        onSaved: () => void refreshDrafts().catch(() => {}),
    });
    const compareBtn = button('加入对照', 'sliders', () => compareApi.openFromDraft());
    const submitHint = document.createElement('p');
    submitHint.className = 'cw-drawing-submit-hint cw-drawing-caption';
    submitHint.hidden = true;
    q('.cw-drawing-submit').before(submitHint);
    q('.cw-drawing-submit').append(generate, compareBtn, stop);
    const openComfyLink = page.body.querySelector('.cw-drawing-result-heading a');
    openComfyLink?.addEventListener('click', async event => {
        event.preventDefault();
        if (installed.connected !== true) {
            page.tell('正在唤醒本机 ComfyUI，就绪后自动在浏览器打开…');
            try {
                const ensured = await bridge('/api/services/ensure', { serviceId: 'comfyui', timeoutMs: 90000 }, AbortSignal.timeout(95000));
                if (ensured?.ok === false) throw Error(ensured.error || 'ComfyUI 未能启动');
                void check({ wake: false });
            } catch (err) {
                page.tell('无法打开 ComfyUI：' + err.message, true);
                return;
            }
        }
        await openExternalUrl(`${COMFY_URL}/`);
    });
    const refreshBtn = button('检查绘图', 'rotate', () => check());
    refreshBtn.title = '重新读取 ComfyUI 节点和本地模型';
    const drawingDiagBox = document.createElement('div');
    drawingDiagBox.hidden = true;
    const drawingDiagnose = button('诊断原因', 'sliders', async () => {
        drawingDiagnose.disabled = true;
        drawingDiagnose.setAttribute('aria-busy', 'true');
        try {
            const res = await runDiagnostics({ symptom: 'drawing' });
            renderDiagnosticsPanel({
                container: drawingDiagBox,
                result: res,
                button,
                handlers: { check_drawing: () => check({ wake: true }) },
                onError: msg => page.tell(msg, true),
            });
        } catch (error) {
            page.tell(error.message, true);
        } finally {
            drawingDiagnose.disabled = false;
            drawingDiagnose.removeAttribute('aria-busy');
        }
    }, 'cw-diag-btn');
    const refreshActions = document.createElement('div');
    refreshActions.className = 'cw-drawing-refresh-actions';
    refreshActions.append(refreshBtn, drawingDiagnose);
    q('.cw-drawing-refresh').append(refreshActions);
    q('.cw-drawing-refresh').after(drawingDiagBox);

    const references = setupDrawingReferences({
        panel: q('.cw-drawing-references'), button, brief: () => description.value.trim(),
        changed: () => render(),
    });
    async function assembleK2(density = 'full') {
        if (assembling || discussion.busy || writing || submitting || active(job) || references.busy) return;
        const selectedMotif = k2Panels?.getSelectedMotif();
        if (!selectedMotif) {
            const browser = page.body.querySelector('.cw-k2-motif-browser');
            if (browser) browser.open = true;
            return page.tell('请先在「白垩光母题图鉴」选择一个母题。', true);
        }
        assembling = true;
        render();
        try {
            const w = Number(width.value) || 832, h = Number(height.value) || 1216;
            const aspect = w > h ? 'landscape' : w < h ? 'portrait' : 'square';
            const pinnedK2 = k2Panels.getPinnedCharacters();
            const customArchive = matchedArchiveCharacters().filter(row => !pinnedK2.some(k => k.id === row.id));
            const res = await bridge('/api/drawing/k2/assemble', {
                motifId: selectedMotif.id,
                characterIds: pinnedK2.map(c => c.id),
                customCharacters: customArchive,
                outfitId: k2Panels.getSelectedOutfit()?.id || '',
                customText: description.value.trim(),
                aspect,
                density,
            });
            const split = diagnosePrompt(res.prompt, {
                hasCustomMotif: true,
                archiveCharacters: [...pinnedK2, ...customArchive],
            });
            setPrompt(res.prompt, null, split, [], false, [...pinnedK2, ...customArchive]);
            status.dataset.error = 'false';
            const chineseTip = res.hasChineseNote ? ' · 检测到需求栏含中文剧情，如需融合请点「主模型写提示词」' : '';
            page.tell(`本地长文已生成 · 「${selectedMotif.zh}」 · ${res.wordCount} 词${chineseTip}`);
            if (!page.root.hidden) {
                prompt.focus();
                prompt.setSelectionRange(0, 0);
                prompt.scrollTop = 0;
            }
        } catch (error) {
            page.tell(error.message, true);
        } finally {
            assembling = false;
            render();
        }
    }

    k2Panels = setupK2Panels({
        motifHost: q('.cw-k2-motif-host'),
        charHost: q('.cw-k2-char-host'),
        button,
        getEngine: () => currentEngine,
        onAssemble: density => void assembleK2(density),
        onChange: () => {
            if (k2Panels.getSelectedMotif() && motif.value !== 'auto') motif.value = 'auto';
            if (prompt.value.trim()) showFormat(diagnosePrompt());
            render();
        },
        onRecommendAspect: aspect => {
            const target = recommendedAspectFor(currentEngine, aspect);
            width.value = target.width;
            height.value = target.height;
            save();
            if (prompt.value.trim()) showFormat(diagnosePrompt());
            compareApi?.notifyBaseChanged?.();
            render();
        },
    });
    const discussion = setupDrawingDiscussion({
        panel: q('.cw-drawing-discussion'), button, brief: description,
        locked: () => writing || submitting || active(job) || references.busy, apply: write, changed: render, readReference: references.readForModel,
        getBackground: () => sceneContext,
    });

    function save() {
        settings.engine = currentEngine;
        for (const key of storedKeys) if (key !== 'engine' && fields[key]) settings[key] = fields[key].value;
        settings.hiresFix = Boolean(hiresFix.checked);
        settings.negativePrompt = negativePrompt.value;
        if (negativePrompt.value !== ENGINES[currentEngine].negativePrompt) {
            (settings.negativeByEngine ??= {})[currentEngine] = negativePrompt.value;
        } else delete settings.negativeByEngine?.[currentEngine];
        settings.loras = loraPanel.selected();
        ctx.saveSettingsDebounced();
    }

    function updateCanvasAspect() {
        const w = Number(width.value) || 832, h = Number(height.value) || 1216;
        canvas.dataset.orientation = w === h ? 'square' : w > h ? 'landscape' : 'portrait';
    }

    function matchedArchiveCharacters() {
        const text = [description.value, sceneContext].filter(Boolean).join(' ').toLowerCase();
        return archiveRecords.filter(row => {
            if (pinnedArchiveIds.has(row.id)) return true;
            const names = [row.name, row.englishName, row.japaneseName].filter(Boolean).map(v => v.toLowerCase());
            return names.some(name => name.length >= 2 && text.includes(name));
        }).slice(0, 4);
    }

    function renderArchive() {
        archiveCount.textContent = archiveRecords.length ? ` · 含自建 ${archiveRecords.length} 位` : '';
        archiveList.hidden = !archiveRecords.length;
        if (!archiveRecords.length) {
            archiveList.replaceChildren();
            return;
        }
        archiveList.replaceChildren(...archiveRecords.map(row => {
            const item = document.createElement('li');
            item.className = 'cw-drawing-archive-row';
            const checkWrap = document.createElement('label');
            checkWrap.className = 'cw-check';
            const box = document.createElement('input');
            box.type = 'checkbox';
            box.checked = pinnedArchiveIds.has(row.id);
            box.addEventListener('change', () => {
                if (box.checked) pinnedArchiveIds.add(row.id);
                else pinnedArchiveIds.delete(row.id);
                render();
            });
            const mark = document.createElement('span');
            mark.className = 'cw-check-mark';
            mark.setAttribute('aria-hidden', 'true');
            const title = document.createElement('strong');
            title.textContent = row.name + (row.work ? ` · ${row.work}` : '');
            checkWrap.append(box, mark, title);
            const meta = document.createElement('p');
            meta.className = 'cw-drawing-caption';
            const summary = [row.slots?.hairEyes, row.slots?.accessories, row.slots?.upper].filter(Boolean).join(' / ');
            meta.textContent = summary || row.englishName || row.booruTag || '已核实 6 槽视觉档案';
            const del = button('删除', 'trash', async () => {
                try {
                    await bridge('/api/drawing/characters/delete', { id: row.id });
                    pinnedArchiveIds.delete(row.id);
                    await loadArchive();
                } catch (error) { page.tell(error.message, true); }
            });
            item.append(checkWrap, meta, del);
            return item;
        }));
    }

    async function loadArchive({ report = false } = {}) {
        const seq = ++archiveRequest;
        try {
            const data = await bridge('/api/drawing/characters');
            if (seq !== archiveRequest) return;
            archiveRecords = Array.isArray(data.characters) ? data.characters : [];
            renderArchive();
        } catch (error) { if (report && seq === archiveRequest) throw error; }
    }

    function render() {
        const running = submitting || active(job);
        const draftBusy = assembling || discussion.busy || writing || running || references.busy;
        const isKrea2 = ENGINES[currentEngine].family === 'krea2';
        const isTurbo = currentEngine === 'anima-turbo' || currentEngine === 'krea2-turbo';
        draft.disabled = draftBusy || !description.value.trim();
        assembleBtn.hidden = !isKrea2;
        assembleBtn.disabled = draftBusy;
        const missing = isKrea2 && model.selectedOptions[0]?.disabled;
        const warning = q('.cw-weight-warning');
        warning.hidden = !missing;
        warning.textContent = missing ? '当前档位缺少匹配权重，请在模型详情中选择兼容权重或切换档位。' : '';
        q('#cw-negative-state').textContent = +cfg.value > 1 ? '· 已启用' : '· CFG ≤ 1，不参与采样';
        q('.cw-parameter-summary').textContent = steps.value + ' 步 · CFG ' + cfg.value;
        generate.disabled = draftBusy || saving || !prompt.value.trim() || hasBlockingIssue || Boolean(missing);
        const disableReason = missing
            ? '当前档位缺少对应权重，请先在模型详情选择可用权重。'
            : hasBlockingIssue
                ? '提示词存在阻断项，请先按上方提示修正后再生成。'
                : !prompt.value.trim()
                    ? '先在左侧填写提示词或由主模型生成，即可开始绘图。'
                    : (draftBusy || saving)
                        ? '正在处理当前任务，请稍候…'
                        : '';
        submitHint.textContent = disableReason;
        submitHint.hidden = !disableReason;
        const hiresTag = hiresFix.checked && !isTurbo ? ' + 高清精修' : '';
        generate.querySelector('span').textContent = `确认生成 · ${ENGINES[currentEngine].label}${hiresTag}`;
        q('.cw-drawing-hires-row').hidden = isTurbo;
        q('.cw-drawing-hires-fields').hidden = !hiresFix.checked || isTurbo;
        clear.hidden = !prompt.value;
        clear.disabled = writing || running;
        stop.hidden = !active(job);
        stop.disabled = stopping;
        saveImage.hidden = !job?.result || job.result.saved;
        discard.hidden = saveImage.hidden;
        discard.disabled = saveImage.disabled = saving;
        saveImage.querySelector('span').textContent = saving ? '正在保存…' : '确认保存';
        generate.classList.toggle('cw-primary', saveImage.hidden);
        description.readOnly = Boolean(assembling || writing || discussion.busy);
        prompt.readOnly = Boolean(assembling || writing);
        const activeK2Motif = k2Panels.getSelectedMotif();
        q('#cw-drawing-motif-hint').textContent = activeK2Motif
            ? (isKrea2
                ? `已选「${activeK2Motif.zh}」。可在本地生成长文，或让主模型结合画面需求写词。`
                : `已选「${activeK2Motif.zh}」。写词时参考构图、光影和配色，地点以画面需求为准。`)
            : getMotif(motif.value).hint;
        const activeLorasCount = loraPanel.selected().length;
        const loraCountEl = q('.cw-drawing-lora-count');
        if (loraCountEl) loraCountEl.textContent = activeLorasCount ? ` · 已挂载 ${activeLorasCount} 枚` : '';
        const refCount = references.selectedList().length;
        const refSummaryEl = q('.cw-drawing-ref-summary');
        if (refSummaryEl) refSummaryEl.textContent = refCount ? ` · 已选 ${refCount} 张` : '';
        for (const { control, w, h } of sizes) control.setAttribute('aria-pressed', String(+width.value === w && +height.value === h));
        for (const { control } of engineButtons) control.disabled = Boolean(draftBusy);
        for (const control of q('.cw-drawing-variants').querySelectorAll('button')) control.disabled = Boolean(draftBusy);
        updateCanvasAspect();
        updateWordCount();
        references.setLocked(writing || running || discussion.busy);
        discussion.render();
    }

    function activeArchiveForConflicts() {
        const seen = new Set();
        return [...(k2Panels?.getPinnedCharacters() || []), ...matchedArchiveCharacters(), ...lastUsedArchive].filter(row => {
            const key = (row?.booruTag || row?.name || '').toLowerCase();
            if (!key || seen.has(key)) return false;
            seen.add(key);
            return true;
        }).slice(0, 4);
    }

    function diagnosePrompt(text = prompt.value, extra = {}) {
        const raw = String(text || '').trim();
        if (!raw) return { blocking: [], warnings: [], conflicts: [] };
        const selectedMotif = k2Panels?.getSelectedMotif() || null;
        return splitDrawingPromptIssues(raw, {
            engine: currentEngine,
            lettering: draftLettering || [],
            selectedOutfit: k2Panels?.getSelectedOutfit() || null,
            customMotif: selectedMotif,
            hasCustomMotif: Boolean(selectedMotif),
            userText: [description.value, sceneContext].filter(Boolean).join('\n'),
            negativePrompt: negativePrompt.value,
            activeLoras: loraPanel.selected(),
            archiveCharacters: activeArchiveForConflicts(),
            width: Number(width.value) || 0,
            height: Number(height.value) || 0,
            steps: Number(steps.value) || 0,
            cfg: Number(cfg.value) || 0,
            ...extra,
        });
    }

    function handleConflictAction(conflict, action) {
        if (action.id === 'rewrite-conflicts') {
            const notes = currentConflicts
                .filter(item => item.severity !== 'info')
                .map(item => `${item.title}：${item.detail}`)
                .join('；');
            void write({ existingPrompt: prompt.value, conflictFixNotes: notes || `${conflict.title}：${conflict.detail}` });
            return;
        }
        if (action.id === 'switch-to-mossyume') {
            selectEngine('mossyume', true);
            page.tell('已切换至 MossYume 5B，建议点击「主模型写提示词」按 MossYume 规则重新定稿。');
            return;
        }
        if (action.id === 'switch-to-non-turbo') {
            const target = currentEngine === 'krea2-turbo' ? 'krea2-raw' : 'anima-aesthetic';
            selectEngine(target, true);
            page.tell(`已切换至 ${ENGINES[target].label}（支持完整负面提示词细调）。`);
            return;
        }
        if (action.id === 'reset-engine-params') {
            const spec = ENGINES[currentEngine];
            steps.value = spec.steps;
            cfg.value = spec.cfg;
            sampler.value = spec.sampler;
            scheduler.value = spec.scheduler;
            save();
            showFormat(diagnosePrompt());
            render();
            page.tell(`已恢复 ${spec.label} 基准参数（${spec.steps} 步 / CFG ${spec.cfg}）。`);
            return;
        }
        if (action.id === 'swap-aspect') {
            const curW = Number(width.value) || 832, curH = Number(height.value) || 1216;
            const target = recommendedAspectFor(currentEngine, curH >= curW ? 'landscape' : 'portrait');
            width.value = target.width;
            height.value = target.height;
            save();
            showFormat(diagnosePrompt());
            compareApi?.notifyBaseChanged?.();
            render();
            page.tell(`已切换画幅为 ${width.value}×${height.value}。`);
            return;
        }
        if (action.id === 'lower-char-lora') {
            const next = loraPanel.selected().map(item =>
                item.kind === 'character' && Number(item.strength) > 0.72 ? { ...item, strength: 0.65 } : item);
            loraPanel.setSelected(next);
            save();
            showFormat(diagnosePrompt());
            render();
            page.tell('已将高权重角色 LoRA 临时降至 0.65，减轻原设服装锁定。');
            return;
        }
        const applied = applyConflictQuickFix({
            prompt: prompt.value,
            negativePrompt: negativePrompt.value,
            conflict,
            action,
            engine: currentEngine,
        });
        if (!applied.changed) return;
        prompt.value = applied.prompt;
        negativePrompt.value = applied.negativePrompt;
        save();
        showFormat(diagnosePrompt());
        updateWordCount();
        render();
        if (applied.summary) page.tell(applied.summary);
    }

    function renderConflicts(conflicts = []) {
        currentConflicts = Array.isArray(conflicts) ? conflicts : [];
        if (!conflictBox) return;
        conflictBox.replaceChildren();
        conflictBox.hidden = !currentConflicts.length;
        if (!currentConflicts.length) return;
        const severityLabel = { error: '阻断', warn: '冲突', info: '建议' };
        for (const conflict of currentConflicts) {
            const card = document.createElement('div');
            card.className = 'cw-drawing-conflict-item';
            card.dataset.severity = conflict.severity || 'warn';
            card.dataset.kind = conflict.kind || '';
            const head = document.createElement('div');
            head.className = 'cw-drawing-conflict-head';
            const badge = document.createElement('span');
            badge.className = 'cw-drawing-conflict-badge';
            badge.textContent = severityLabel[conflict.severity] || '提示';
            const title = document.createElement('strong');
            title.textContent = conflict.title || '提示词冲突';
            head.append(badge, title);
            const detail = document.createElement('p');
            detail.className = 'cw-drawing-conflict-detail';
            detail.textContent = conflict.detail || '';
            card.append(head, detail);
            if (Array.isArray(conflict.actions) && conflict.actions.length) {
                const bar = document.createElement('div');
                bar.className = 'cw-drawing-conflict-actions';
                for (const action of conflict.actions) {
                    const btn = button(action.label, '', () => handleConflictAction(conflict, action), 'cw-drawing-conflict-btn');
                    btn.dataset.action = action.id;
                    bar.append(btn);
                }
                card.append(bar);
            }
            conflictBox.append(card);
        }
    }

    function showFormat(input) {
        const blocking = Array.isArray(input) ? [] : (input?.blocking || []);
        const warnings = Array.isArray(input) ? input : (input?.warnings || []);
        const conflicts = Array.isArray(input) ? [] : (input?.conflicts || []);
        renderConflicts(conflicts);
        const conflictLines = new Set(conflicts.map(c => `${c.title}：${c.detail}`));
        const restBlocking = blocking.filter(msg => !conflictLines.has(msg));
        const restWarnings = warnings.filter(msg => !conflictLines.has(msg));
        const combined = [...restBlocking, ...restWarnings];
        hasBlockingIssue = blocking.length > 0;
        format.dataset.level = restBlocking.length > 0 ? 'error' : 'warn';
        format.textContent = combined.join(' ');
        format.hidden = !combined.length;
        prompt.setAttribute('aria-invalid', String(hasBlockingIssue));
    }

    function setPrompt(text, lettering = null, issues = { blocking: [], warnings: [], conflicts: [] }, sources = [], image = false, usedArchive = []) {
        prompt.value = text;
        draftLettering = lettering;
        lastUsedArchive = Array.isArray(usedArchive) ? usedArchive : [];
        showFormat(issues);
        updateWordCount();
        sourcesPanel.hidden = !(sources.length || image || usedArchive.length);
        sourcesPanel.open = false;
        const info = sourcesPanel.querySelector('div');
        info.replaceChildren();
        if (usedArchive.length) {
            const note = document.createElement('p');
            note.textContent = '已复用本地角色档案：' + usedArchive.map(item => item.name).join('、');
            info.append(note);
        }
        if (image) {
            const note = document.createElement('p');
            note.textContent = '已读取所选识图参考图';
            info.append(note);
        }
        if (sources.length) info.append(drawingSourceList(sources));
    }

    function show(value) {
        job = value;
        const sampling = value.phase === '采样' || value.phase === '高清精修';
        progress.hidden = !active(value) || !sampling;
        if (value.total) { progress.max = value.total; progress.value = value.step; }
        else progress.removeAttribute('value');
        status.dataset.error = String(value.status === 'failed');
        let info = value.error || (value.status === 'done'
            ? `${value.result.saved ? '已保存至素材库' : '待保存'} · ${value.result.width}×${value.result.height} · ${(value.elapsedMs / 1000).toFixed(1)} 秒 · 种子 ${value.seed}`
            : value.phase + (value.step && sampling ? ` · ${value.step} / ${value.total}` : '…'));
        if (sampling && active(value)) {
            if (value.stepMs > 0) info += ` · 上一步 ${(value.stepMs / 1000).toFixed(1)} 秒`;
            if (Number.isFinite(value.handoffFreeBytes)) info += ` · 切换时可用 ${(value.handoffFreeBytes / 1024 ** 3).toFixed(1)} GiB`;
        }
        if (status.textContent !== info) status.textContent = info;
        if (value.result) {
            if (value.result.saved) preview.removeAttribute('crossorigin');
            else preview.crossOrigin = 'anonymous';
            const resultUrl = value.result.saved ? value.result.url : withBridgeToken(value.result.url);
            if (preview.src !== resultUrl) preview.src = resultUrl;
            preview.alt = '绘图生成结果';
            if (!preview.isConnected) canvas.prepend(preview);
            const link = output.querySelector('a');
            link.referrerPolicy = 'origin';
            link.href = resultUrl;
            link.textContent = value.result.saved ? '打开 PNG' : '打开预览';
            output.querySelector(':scope > span').textContent = value.result.file || '';
            output.hidden = false;
            const destination = value.origin;
            if (destination?.chatId && value.result.saved && value.result.mediaUrl && delivered !== value.id) {
                delivered = value.id;
                void saveMediaResult(destination, {
                    name: destination.name, is_user: false, is_system: true, send_date: new Date().toISOString(), mes: '已保存绘图工作台配图。',
                    extra: { cw_recipe: value.result.recipe, media: [{ url: value.result.mediaUrl, type: 'image', title: '绘图工作台配图', source: 'generated' }] },
                }).catch(error => page.tell(error.message, true));
            }
        } else if (value.previewVersion && active(value) && shownFrame !== value.previewVersion) {
            shownFrame = value.previewVersion;
            preview.crossOrigin = 'anonymous'; preview.alt = 'ComfyUI 采样预览';
            preview.src = withBridgeToken(BRIDGE + '/api/drawing/preview?id=' + value.id + '&frame=' + shownFrame);
            if (!preview.isConnected) canvas.prepend(preview);
        }
        render();
    }
    preview.addEventListener('load', () => { preview.hidden = false; });

    let passiveCheckRequest, wakeCheckRequest, checkSeq = 0;
    function check(options = {}) {
        const isEvent = options && typeof options === 'object' && 'isTrusted' in options;
        const wake = isEvent ? true : options?.wake !== false;
        if (wake) {
            if (wakeCheckRequest) return wakeCheckRequest;
            const seq = ++checkSeq;
            const req = checkModels({ wake: true, seq }).finally(() => { if (wakeCheckRequest === req) wakeCheckRequest = null; });
            wakeCheckRequest = req;
            return wakeCheckRequest;
        }
        if (wakeCheckRequest) return wakeCheckRequest;
        if (passiveCheckRequest) return passiveCheckRequest;
        const seq = ++checkSeq;
        const req = checkModels({ wake: false, seq }).finally(() => { if (passiveCheckRequest === req) passiveCheckRequest = null; });
        passiveCheckRequest = req;
        return passiveCheckRequest;
    }
    async function checkModels({ wake = true, seq = checkSeq } = {}) {
        const note = q('#cw-drawing-connection');
        note.textContent = wake ? '正在检查并连接本机绘图…' : '正在检查本机绘图状态…';
        note.dataset.error = 'false';
        refreshBtn.disabled = true;
        refreshBtn.setAttribute('aria-busy', 'true');
        try {
            const url = wake ? '/api/drawing/encoders' : '/api/drawing/encoders?wake=0';
            const data = await bridge(url, undefined, AbortSignal.timeout(wake ? 95000 : 12000));
            if (seq !== checkSeq) return;
            if (!wake && data?.dormant) {
                installed.connected = undefined;
                const current = getContext();
                const writer = drawingReady(current) ? '主模型 · ' + drawingModelName(current) : '主模型待连接';
                note.dataset.error = 'false';
                note.textContent = writer + ' · ComfyUI 未启动（按需唤醒）';
                return;
            }
            installed = data;
            populateModelSelectors(model.dataset.recipe);
            updateConnection();
            if (data?.connected) save();
            render();
        } catch (error) {
            if (seq !== checkSeq) return;
            installed.connected = undefined;
            const current = getContext();
            const writer = drawingReady(current) ? '主模型 · ' + drawingModelName(current) : '主模型待连接';
        const isDormant = !wake && /fetch failed|ECONNREFUSED/i.test(error.message);
            note.dataset.error = String(!isDormant);
            note.textContent = writer + ' · ' + (/Failed to fetch/i.test(error.message) ? '本机工作台未连接' : /fetch failed|ECONNREFUSED/i.test(error.message) ? (wake ? 'ComfyUI 未连接' : 'ComfyUI 未启动（按需唤醒）') : error.message);
        } finally {
            if (seq === checkSeq) {
                refreshBtn.disabled = false;
                refreshBtn.removeAttribute('aria-busy');
            }
        }
    }

    function updateConnection() {
        if (installed.connected === undefined) return;
        const current = getContext();
        const note = q('#cw-drawing-connection');
        const key = { moss: 'missingMoss', 'anima-3.8b': 'missingAnima38b', anima: 'missingAnima',
            krea2: currentEngine === 'krea2-raw' ? 'missingKrea2Raw' : 'missingKrea2Turbo' }[ENGINES[currentEngine].family];
        const missing = (installed[key] || []).filter(item =>
            !(item === ENGINES[currentEngine].model && installed.krea2CustomModels?.includes(model.value)));
        const states = [drawingReady(current) ? '主模型 · ' + drawingModelName(current) : '主模型待连接'];
        states.push(!installed.connected ? 'ComfyUI 缺少核心绘图节点'
            : missing.length ? '当前引擎缺少 ' + missing.join('、') : 'ComfyUI 已就绪');
        if (installed.staleDisk) states.push('项目文件已更新，重启后生效');
        note.dataset.error = String(!installed.connected || missing.length > 0);
        const summary = states.join(' · ');
        if (note.textContent !== summary) note.textContent = summary;
    }

    async function write({ advice, revisions, sources, existingPrompt, conflictFixNotes } = {}) {
        if (discussion.busy || writing || submitting || active(job) || references.busy) return;
        if (!advice && !conflictFixNotes && !description.value.trim()) { description.focus(); return; }
        const current = getContext();
        if (!drawingReady(current)) return page.tell('主模型未连接。打开左侧「连接」检查。', true);
        const controller = writing = new AbortController();
        render();
        page.tell(ENGINES[currentEngine].family === 'krea2' ? '主模型正在按 Krea 2 纯自然英语视觉散文规则写词…' : '主模型正在按半厚涂概念绘景规则写词…');
        try {
            const referenceImages = await references.readForModel(controller.signal);
            const matchQuery = [description.value, sceneContext].filter(Boolean).join(' ').slice(0, 320);
            const autoMatched = matchQuery
                ? await bridge('/api/drawing/characters?match=' + encodeURIComponent(matchQuery), undefined, AbortSignal.timeout(1200))
                    .then(res => Array.isArray(res?.characters) ? res.characters : []).catch(() => [])
                : [];
            const seenKeys = new Set();
            const usedArchive = [...k2Panels.getPinnedCharacters(), ...matchedArchiveCharacters(), ...autoMatched].filter(row => {
                const key = (row.booruTag || row.name || '').toLowerCase();
                if (!key || seenKeys.has(key)) return false;
                seenKeys.add(key);
                return true;
            }).slice(0, 4);
            const result = await writeDrawingPrompt(current, {
                engine: currentEngine,
                motif: motif.value,
                customMotif: k2Panels.getSelectedMotif(),
                selectedOutfit: k2Panels.getSelectedOutfit(),
                activeLoras: loraPanel.selected(),
                description: description.value,
                background: sceneContext,
                advice,
                revisions,
                sources,
                existingPrompt,
                conflictFixNotes,
                negativePrompt: negativePrompt.value,
                archiveCharacters: usedArchive,
                referenceImages,
                aspect: width.value + '×' + height.value,
                signal: controller.signal,
                search: (request, signal) => bridge('/api/search', { ...request, fallbackToChrome: request.provider !== 'exa' }, AbortSignal.any([signal, AbortSignal.timeout(185000)])),
                findImages: drawingVision(current) ? async (query, signal) => {
                    const refFold = q('.cw-drawing-ref-fold');
                    if (refFold) refFold.open = true;
                    await references.suggest(current, query, signal);
                    return references.readForModel(signal);
                } : undefined,
                onStage: message => page.tell(message),
            });
            setPrompt(result.text, result.lettering, {
                blocking: result.blockingIssues || [],
                warnings: result.warnings || [],
                conflicts: result.conflicts || [],
            }, result.sources, Boolean(result.imageCount), usedArchive);
            status.dataset.error = 'false';
            page.tell((result.blockingIssues || []).length ? '' : `提示词已生成 · ${ENGINES[currentEngine].label} · ${countPromptWords(result.text)} 词 · ${(result.elapsedMs / 1000).toFixed(1)} 秒`);
            if (!page.root.hidden) {
                prompt.focus();
                prompt.setSelectionRange(0, 0);
                prompt.scrollTop = 0;
            }
        } catch (error) {
            const msg = controller.signal.aborted
                ? (controller.signal.reason?.message || '已取消写提示词。')
                : error.message;
            page.tell(msg, true);
        }
        finally { if (writing === controller) writing = null; render(); }
    }

    for (const event of [ctx.eventTypes.CHATCOMPLETION_MODEL_CHANGED, ctx.eventTypes.CHATCOMPLETION_SOURCE_CHANGED]) {
        if (event) ctx.eventSource.on(event, () => writing?.abort(Error('主模型已切换，请重新写提示词。')));
    }

    form.addEventListener('input', event => {
        if (event.target === prompt) {
            if (!prompt.value.trim()) draftLettering = null;
            showFormat(prompt.value.trim() ? diagnosePrompt() : { blocking: [], warnings: [], conflicts: [] });
        }
        if (event.target === description) {
            loraPanel.render();
            if (prompt.value.trim()) showFormat(diagnosePrompt());
        }
        if (event.target === negativePrompt && prompt.value.trim()) {
            showFormat(diagnosePrompt());
        }
        compareApi.notifyBaseChanged();
        render();
    });
    form.addEventListener('change', event => {
        if (event.target === model) {
            delete model.dataset.recipe;
            updateConnection();
        }
        if (event.target === motif && motif.value !== 'auto') k2Panels.clearMotif();
        if (event.target === device && ENGINES[currentEngine].family === 'anima') settings.anima2bDevice = device.value;
        if (event.target === hiresFix || storedKeys.includes(event.target.name) || event.target === negativePrompt) {
            save();
            if (prompt.value.trim()) showFormat(diagnosePrompt());
        }
        compareApi.notifyBaseChanged();
        render();
    });

    form.addEventListener('submit', async event => {
        event.preventDefault();
        if (generate.disabled) return;
        const spec = ENGINES[currentEngine];
        const isMoss = spec.family === 'moss';
        const is38b = spec.family === 'anima-3.8b';
        const isKrea2 = spec.family === 'krea2';
        if (model.selectedOptions[0]?.disabled || ((isMoss || is38b || isKrea2) && encoder.selectedOptions[0]?.disabled) || ((isMoss || isKrea2) && vae.selectedOptions[0]?.disabled)) {
            return page.tell('当前引擎所需权重尚未安装完成，请先补齐或切换已就绪引擎。', true);
        }
        submitting = true; render();
        const activeLoras = loraPanel.selected();
        const payload = {
            engine: currentEngine,
            width: +width.value,
            height: +height.value,
            steps: +steps.value,
            cfg: +cfg.value,
            sampler: sampler.value,
            scheduler: scheduler.value,
            seed: seed.value,
            model: model.value,
            encoder: (isMoss || is38b || isKrea2) ? encoder.value : spec.encoder,
            device: is38b ? 'default' : device.value,
            vae: (isMoss || isKrea2) ? vae.value : spec.vae,
            loras: activeLoras.map(({ name, strength, trigger }) => ({ name, strength, trigger: trigger || '' })),
            hiresFix: Boolean(hiresFix.checked) && currentEngine !== 'anima-turbo' && currentEngine !== 'krea2-turbo',
            hiresScale: +hiresScale.value || 1.35,
            hiresDenoise: +hiresDenoise.value || 0.28,
            hiresSteps: +hiresSteps.value || 14,
            prompt: prompt.value,
            negativePrompt: negativePrompt.value,
            references: references.selectedList(),
            origin,
        };
        preview.removeAttribute('src'); preview.hidden = output.hidden = true; shownFrame = undefined;
        page.tell('');
        try {
            show(await bridge('/api/drawing/start', payload));
            show(await bridge('/api/drawing/status?id=' + job.id));
        } catch (error) { page.tell(error.message, true); }
        finally { submitting = false; render(); }
    });

    subscribe('drawing', value => {
        if (value.id === job?.id) {
            if (value.status === 'discarded') clearResult();
            else show(value);
        }
        if (value.status === 'discarded' || value.result) void refreshDrafts().catch(error => page.tell(error.message, true));
    });
    document.addEventListener('cw:connection-changed', () => {
        writing?.abort(Error('主模型已切换，请重新写提示词。'));
        updateConnection();
    });
    const { eventSource, eventTypes } = getContext();
    eventSource.on(eventTypes.ONLINE_STATUS_CHANGED, updateConnection);
    document.addEventListener('cw:comfy-ready', () => {
        if (!page.root.hidden && installed.connected !== true) void check({ wake: false });
    });
    document.addEventListener('cw:bridge-connected', async () => {
        if (!page.root.hidden) void check({ wake: false });
        const id = job?.id, epoch = surfaceEpoch;
        if (!active(job) || page.root.hidden) return;
        try {
            const current = await bridge('/api/drawing/status?id=' + encodeURIComponent(id));
            if (epoch === surfaceEpoch && job?.id === id && active(job) && !page.root.hidden) show(current);
        } catch (error) {
            if (epoch === surfaceEpoch && job?.id === id && active(job) && !page.root.hidden) page.tell('暂未取回绘图状态，保留当前作业：' + error.message, true);
        }
    });

    const copySeed = button('固定结果种子', 'rotate', () => { if (job?.result) { seed.value = job.seed; save(); } });
    output.append(copySeed);

    selectEngine(currentEngine, false);
    render();

    const loadNotes = new Map();
    function clearLoadNote(key) { loadNotes.get(key)?.remove(); loadNotes.delete(key); }
    async function loadSection(key, title, anchor, run, epoch) {
        try { await run(); if (epoch === surfaceEpoch) clearLoadNote(key); }
        catch (error) {
            if (epoch !== surfaceEpoch || page.root.hidden) return;
            clearLoadNote(key);
            const note = document.createElement('div'); note.className = 'cw-drawing-load-error';
            note.setAttribute('role', 'status'); note.dataset.section = key;
            const reason = document.createElement('span');
            reason.textContent = title + '暂时未能读取：' + (error?.message || error);
            const retry = button('重试', 'rotate', async () => {
                retry.disabled = true; await loadSection(key, title, anchor, run, epoch);
            });
            note.append(reason, retry); anchor.after(note); loadNotes.set(key, note);
        }
    }
    page.onLeave = () => {
        ++surfaceEpoch; ++draftRequest; ++archiveRequest; ++checkSeq;
        passiveCheckRequest = wakeCheckRequest = null; loraPanel.leave(); k2Panels.leaveMeta();
    };
    page.load = async () => {
        const epoch = ++surfaceEpoch;
        if (page.root.hidden) return;
        for (const key of loadNotes.keys()) clearLoadNote(key);
        const latest = async () => {
            if (job) return;
            const current = await bridge('/api/drawing/latest');
            if (epoch === surfaceEpoch && !page.root.hidden && !job && current && !current.result?.saved) show(current);
        };
        // Start each independent read even when another source is unavailable or slow.
        return loadDrawingSurface({directory:()=>loraPanel.load(),latest:()=>loadSection('latest','最近绘图',status,latest,epoch),
            drafts:()=>loadSection('drafts','待保存草稿',strip,refreshDrafts,epoch), health:check,
            archive:()=>loadSection('archive','角色档案',archiveList,()=>loadArchive({report:true}),epoch),k2:()=>k2Panels.loadMeta()});
    };
    page.nav.addEventListener('click', event => {
        if (event.isTrusted && page.root.hidden && !submitting && !active(job) && !writing) {
            if (origin || sceneContext) { references.reset(); discussion.reset(); }
            origin = null;
            sceneContext = '';
        }
    }, true);

    return {
        openFromChat(text) {
            const conversation = captureOrigin();
            page.nav.click();
            if (writing || submitting || active(job)) return;
            origin = conversation.chatId ? conversation : null;
            const current = getContext();
            const character = current.groupId ? null : current.characters?.[current.characterId];
            sceneContext = sceneFromChat(current.chat, character);
            references.reset();
            k2Panels.clearMotif();
            description.value = text;
            setPrompt('');
            discussion.reset();
            loraPanel.render();
            page.tell(origin ? '配图会保存到 ' + origin.name : '');
            render();
            description.focus({ preventScroll: true });
        },
        openRecipe(recipe) {
            page.nav.click();
            if (writing || submitting || active(job)) return;
            origin = captureOrigin();
            sceneContext = '';
            const targetEngine = recipeEngineId(recipe) || DRAWING_DEFAULTS.engine;
            selectEngine(targetEngine, true, recipe.model);
            references.reset(recipe.references || []);
            k2Panels.clearMotif();
            for (const key of ['width', 'height', 'steps', 'cfg', 'sampler', 'scheduler', 'seed', 'device', 'encoder', 'vae', 'negativePrompt', 'hiresScale', 'hiresDenoise', 'hiresSteps']) {
                if (recipe[key] !== undefined && fields[key]) fields[key].value = recipe[key];
            }
            hiresFix.checked = Boolean(recipe.hiresFix);
            if (Array.isArray(recipe.loras)) loraPanel.setSelected(recipe.loras);
            else if (recipe.lora) loraPanel.setSelected([{ name: recipe.lora, strength: recipe.strength ?? 0.8 }]);
            else loraPanel.setSelected([]);
            save();
            setPrompt(recipe.prompt || '');
            discussion.reset();
            const legacy = ['painterlyRefine', 'refineSteps', 'refineDenoise', 'shift', 'style'].some(key => Object.hasOwn(recipe, key))
                || (recipe.engine && !Object.hasOwn(ENGINES, recipe.engine));
            page.tell(legacy ? '旧版配方已载入兼容参数。请核对引擎和高清精修设置。' : '已载入原配方提示词与参数。');
            render();
        },
    };
}
