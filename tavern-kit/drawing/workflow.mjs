import { randomInt } from 'node:crypto';

import {
  ANIMA_ENCODER, ANIMA_VAE, DRAWING_ENGINES, DRAWING_DEFAULTS, ALLOWED_SAMPLERS,
  ALLOWED_SCHEDULERS
} from '../../extensions/courtyard-workspace/drawing-catalog.js';
export * from '../../extensions/courtyard-workspace/drawing-catalog.js';

export const referenceId = id => typeof id === 'string' && /^[a-f0-9]{64}\.(?:png|jpg|webp)$/.test(id);

function safeModelPath(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 180 &&
    !name.split(/[\\/]/).some(part => !part || part === '.' || part === '..' || /[. ]$|[:\0]/.test(part));
}

export function compatibleMossModel(name) {
  if (!safeModelPath(name)) return false;
  const file = name.split(/[\\/]/).at(-1);
  return /^(?:mossyume|moss[_ -]?image)(?:[_ .-][a-z0-9_. -]+)?\.safetensors$/i.test(file) &&
    !/(?:^|[_ .-])lora(?:[_ .-]|$)/i.test(file);
}

export function compatibleMossEncoder(name) {
  if (!safeModelPath(name)) return false;
  const file = name.split(/[\\/]/).at(-1);
  return /^qwen3\.?5[_ -]?9b.*\.safetensors$/i.test(file);
}

export function compatibleMossVae(name) {
  if (!safeModelPath(name)) return false;
  const file = name.split(/[\\/]/).at(-1);
  return /^flux2[_ -]?vae.*\.safetensors$/i.test(file);
}

export function compatibleAnima38BModel(name) {
  if (!safeModelPath(name)) return false;
  const file = name.split(/[\\/]/).at(-1);
  return /^anima[_ .-]?3\.?8b(?:[_ .-][a-z0-9_. -]+)?\.safetensors$/i.test(file) &&
    !/(?:^|[_ .-])(?:adapter|lora)(?:[_ .-]|$)/i.test(file);
}

export function compatibleAnima38BEncoder(name) {
  if (!safeModelPath(name)) return false;
  const file = name.split(/[\\/]/).at(-1);
  return /^qwen3\.?5[_ -]?4b.*\.safetensors$|^qwen35[_ -]?4b.*\.safetensors$/i.test(file);
}

export function compatibleAnimaModel(name) {
  if (!safeModelPath(name)) return false;
  const file = name.split(/[\\/]/).at(-1);
  return /^anima(?:[_ .-][a-z0-9_. -]+)?\.safetensors$/i.test(file) &&
    !/3\.?8b/i.test(file);
}

export function compatibleKrea2Model(name) {
  if (!safeModelPath(name)) return false;
  const file = name.split(/[\\/]/).at(-1);
  return /^krea[_ -]?2(?:[_ .-][a-z0-9_. -]+)?\.safetensors$/i.test(file) &&
    !/(?:^|[_ .-])(?:lora|style_reference|darkbrush|dotmatrix|kidsdrawing|neondrip|rainywindow|retroanime|softwatercolor|sunsetblur|vintagetarot)(?:[_ .-]|$)/i.test(file);
}

// Only the basename describes the checkpoint. Folders can contain other model names.
export function krea2Variant(name) {
  const file = name.split(/[\\/]/).at(-1);
  const turbo = /(?:^|[_. -])turbo(?=$|[_. -]|\d)/i.test(file);
  const raw = /(?:^|[_. -])raw(?=$|[_. -]|\d)/i.test(file);
  if (turbo && raw) return 'ambiguous';
  return turbo ? 'krea2-turbo' : raw ? 'krea2-raw' : null;
}

export function compatibleKrea2Encoder(name) {
  if (!safeModelPath(name)) return false;
  const file = name.split(/[\\/]/).at(-1);
  return /^qwen3[_ -]?vl[_ -]?4b.*\.safetensors$/i.test(file);
}

export function compatibleKrea2Vae(name) {
  if (!safeModelPath(name)) return false;
  const file = name.split(/[\\/]/).at(-1);
  return /^qwen[_ -]?image[_ -]?vae.*\.safetensors$/i.test(file);
}

function normalizeLoras(value) {
  const rawList = Array.isArray(value.loras)
    ? value.loras
    : (typeof value.lora === 'string' && value.lora.trim()
      ? [{ name: value.lora.trim(), strength: value.strength ?? 0.8, trigger: value.loraTrigger || '' }]
      : []);
  if (rawList.length > 3) throw Error('单次最多串联 3 个 LoRA，避免过度压制画风。');
  const seen = new Set();
  const out = [];
  for (const row of rawList) {
    const name = typeof row?.name === 'string' ? row.name.trim() : '';
    if (!name) continue;
    if (!safeModelPath(name) || !name.toLowerCase().endsWith('.safetensors')) throw Error('LoRA 文件名无效：' + name);
    const strength = Number(row.strength ?? 0.8);
    if (!Number.isFinite(strength) || strength < 0 || strength > 2) throw Error('LoRA 强度范围为 0–2。');
    if (strength <= 0 || seen.has(name)) continue;
    seen.add(name);
    const trigger = typeof row?.trigger === 'string' ? row.trigger.trim().slice(0, 200) : '';
    out.push({ name, strength, ...(trigger ? { trigger } : {}) });
  }
  return out;
}

export function injectLoraTriggers(prompt, loras = [], family = 'moss') {
  const text = String(prompt || '').trim();
  if (!text || !Array.isArray(loras) || !loras.length) return text;
  const lower = text.toLowerCase();
  const missing = [];
  const seen = new Set();
  for (const item of loras) {
    const rawTrigger = typeof item?.trigger === 'string' ? item.trigger.trim() : '';
    if (!rawTrigger) continue;
    const parts = rawTrigger.split(/[,，]/).map(s => s.trim()).filter(Boolean);
    for (const part of parts) {
      const key = part.toLowerCase();
      if (seen.has(key) || lower.includes(key)) continue;
      seen.add(key);
      missing.push(part);
    }
  }
  if (!missing.length) return text;
  const injected = missing.join(', ');
  if (family === 'anima' || family === 'anima-3.8b') {
    const lead = /^(?:(?:score_\d+|masterpiece|best quality|safe|sensitive|nsfw|explicit|1girl|1boy|solo)\s*,\s*)+/i.exec(text);
    if (lead) return lead[0] + injected + ', ' + text.slice(lead[0].length);
  }
  return injected + ', ' + text;
}

function resolveRegistryEngineSpec(engineId, registry) {
  if (!registry || typeof registry.getProfile !== 'function') return null;
  const profile = registry.getProfile(engineId);
  if (!profile) return null;
  const baseKey = profile.baseEngine && Object.hasOwn(DRAWING_ENGINES, profile.baseEngine)
    ? profile.baseEngine
    : (Object.hasOwn(DRAWING_ENGINES, profile.profileId) ? profile.profileId : null);
  if (!baseKey) return null;
  const baseSpec = DRAWING_ENGINES[baseKey];
  const resolved = { ...baseSpec, ...(profile.defaults || {}) };
  for (const assetId of profile.requiredAssets || []) {
    const asset = registry.getAsset?.(assetId);
    const rel = String(asset?.relativePath || '');
    const file = rel.split(/[\\/]/).at(-1);
    if (!file) continue;
    if (rel.startsWith('diffusion_models/')) resolved.model = file;
    else if (rel.startsWith('text_encoders/')) resolved.encoder = file;
    else if (rel.startsWith('vae/')) resolved.vae = file;
  }
  return { engine: profile.profileId, spec: resolved, declaredModel: resolved.model };
}

export function drawingParameters(value = {}, { registry = null } = {}) {
  const registryResolved = !Object.hasOwn(DRAWING_ENGINES, value.engine) && value.engine
    ? resolveRegistryEngineSpec(value.engine, registry)
    : null;
  const engine = registryResolved
    ? registryResolved.engine
    : (Object.hasOwn(DRAWING_ENGINES, value.engine) ? value.engine : DRAWING_DEFAULTS.engine);
  const spec = registryResolved ? registryResolved.spec : DRAWING_ENGINES[engine];
  const width = Number(value.width ?? DRAWING_DEFAULTS.width);
  const height = Number(value.height ?? DRAWING_DEFAULTS.height);
  if (![width, height].every(n => Number.isInteger(n) && n >= 512 && n <= 2048 && n % 16 === 0)) {
    throw Error('宽和高须为 512–2048 之间的 16 倍数（推荐 832×1216 竖图或 1344×768 横图）。');
  }
  if (spec.family === 'anima' && width * height > 1572864) {
    throw Error('Anima 2B 档位在 8 GB 显存下请将像素控制在约 150 万以内（推荐 832×1216 或 1344×768）。');
  }
  const steps = Number(value.steps ?? spec.steps);
  if (!Number.isInteger(steps) || steps < 4 || steps > 60) throw Error('步数须为 4–60 之间的整数。');
  const cfg = Number(value.cfg ?? spec.cfg);
  if (!Number.isFinite(cfg) || cfg < 1 || cfg > 9) throw Error('CFG 范围为 1.0–9.0。');
  const sampler = ALLOWED_SAMPLERS.includes(value.sampler) ? value.sampler : spec.sampler;
  const scheduler = ALLOWED_SCHEDULERS.includes(value.scheduler) ? value.scheduler : spec.scheduler;
  const seed = value.seed === '' || value.seed == null ? randomInt(0x100000000) : Number(value.seed);
  if (!Number.isSafeInteger(seed) || seed < 0) throw Error('种子须为非负整数。');

  const model = value.model || spec.model;
  let encoder = value.encoder || spec.encoder;
  let device = ['cpu', 'default'].includes(value.device) ? value.device : spec.device;
  let vae = value.vae || spec.vae;

  const isDeclaredRegistryWeight = Boolean(registryResolved && model === registryResolved.declaredModel && safeModelPath(model));
  if (spec.family === 'moss') {
    if (!isDeclaredRegistryWeight && !compatibleMossModel(model)) throw Error('请选择兼容 MossYume / MOSS-Image 的绘图权重。');
    if (!compatibleMossEncoder(encoder)) throw Error('请选择已安装的 Qwen3.5-9B 文本编码器权重。');
    if (!compatibleMossVae(vae)) throw Error('请选择兼容 Flux.2 的 VAE 权重（flux2-vae.safetensors）。');
  } else if (spec.family === 'anima-3.8b') {
    if (!isDeclaredRegistryWeight && !compatibleAnima38BModel(model)) throw Error('请选择兼容 Anima 3.8B 的绘图权重（Anima-3.8B-v1.1.safetensors）。');
    if (!compatibleAnima38BEncoder(encoder)) throw Error('请选择已安装的 Qwen3.5-4B 文本编码器权重（qwen35_4b.safetensors）。');
    device = 'default';
    vae = ANIMA_VAE;
  } else if (spec.family === 'krea2') {
    if (!isDeclaredRegistryWeight && !compatibleKrea2Model(model)) throw Error('请选择兼容 Krea 2 的绘图权重（krea2_turbo_* 或 krea2_raw_*）。');
    const variant = krea2Variant(model);
    if (!isDeclaredRegistryWeight && variant && variant !== engine) throw Error('Krea 2 权重与当前档位不匹配，请在模型详情里重新选择。');
    if (!compatibleKrea2Encoder(encoder)) throw Error('请选择已安装的 Qwen3-VL-4B 文本编码器权重（qwen3vl_4b_*.safetensors）。');
    if (!compatibleKrea2Vae(vae)) throw Error('请选择兼容 Krea 2 的 VAE 权重（qwen_image_vae.safetensors）。');
  } else {
    if (!isDeclaredRegistryWeight && !compatibleAnimaModel(model)) throw Error('请选择兼容 Anima 2B 的绘图权重。');
    encoder = ANIMA_ENCODER;
    vae = ANIMA_VAE;
  }

  const loras = normalizeLoras(value);

  const hiresFix = value.hiresFix === true && engine !== 'anima-turbo' && engine !== 'krea2-turbo';
  const hiresScale = Number(value.hiresScale ?? DRAWING_DEFAULTS.hiresScale);
  if (hiresFix && (!Number.isFinite(hiresScale) || hiresScale < 1.1 || hiresScale > 1.6)) {
    throw Error('高清精修放大倍率范围为 1.1–1.6（8 GB 显存推荐 1.35）。');
  }
  const hiresDenoise = Number(value.hiresDenoise ?? DRAWING_DEFAULTS.hiresDenoise);
  if (hiresFix && (!Number.isFinite(hiresDenoise) || hiresDenoise < 0.15 || hiresDenoise > 0.55)) {
    throw Error('高清精修降噪强度范围为 0.15–0.55（推荐 0.28）。');
  }
  const hiresSteps = Number(value.hiresSteps ?? DRAWING_DEFAULTS.hiresSteps);
  if (hiresFix && (!Number.isInteger(hiresSteps) || hiresSteps < 4 || hiresSteps > 30)) {
    throw Error('高清精修步数范围为 4–30。');
  }

  const rawPrompt = value.prompt;
  const maxPromptChars = spec.family === 'krea2' ? 24000 : 12000;
  if (typeof rawPrompt !== 'string' || !rawPrompt.trim() || rawPrompt.length > maxPromptChars) {
    throw Error(`请输入 1–${maxPromptChars} 字的正向提示词。`);
  }
  const prompt = injectLoraTriggers(rawPrompt.trim(), loras, spec.family);
  const negativePrompt = typeof value.negativePrompt === 'string'
    ? value.negativePrompt.slice(0, 4000)
    : (cfg > 1 ? spec.negativePrompt : '');

  const references = Array.isArray(value.references)
    ? value.references
      .filter(row => row && referenceId(row.id))
      .slice(0, 6)
      .map(({ id, title, site, url }) => ({
        id,
        ...(typeof title === 'string' && title.trim() ? { title: title.trim().slice(0, 200) } : {}),
        ...(typeof site === 'string' && site.trim() ? { site: site.trim().slice(0, 40) } : {}),
        ...(typeof url === 'string' && /^https:\/\//i.test(url.trim()) ? { url: url.trim().slice(0, 500) } : {}),
      }))
    : [];

  return {
    engine, family: spec.family, width, height, steps, cfg, sampler, scheduler, seed,
    model, encoder, device, vae,
    loras,
    lora: loras[0]?.name || '',
    strength: loras[0]?.strength ?? 0.8,
    hiresFix, hiresScale, hiresDenoise, hiresSteps,
    ...(references.length ? { references } : {}),
    prompt, negativePrompt: negativePrompt.trim(),
  };
}

function attachLoras(graph, baseModelRef, loras) {
  let current = baseModelRef;
  loras.forEach((item, index) => {
    const id = 482 + index;
    graph[id] = {
      class_type: 'LoraLoaderModelOnly',
      inputs: { model: current, lora_name: item.name, strength_model: item.strength },
    };
    current = [String(id), 0];
  });
  return current;
}

function attachHiresPass(graph, { modelRef, positiveRef, negativeRef, vaeRef, decodedRef, seed, cfg, sampler, scheduler, hiresScale, hiresDenoise, hiresSteps }) {
  graph[462] = {
    class_type: 'ImageScaleBy',
    inputs: { image: decodedRef, upscale_method: 'lanczos', scale_by: hiresScale },
  };
  graph[463] = {
    class_type: 'VAEEncode',
    inputs: { pixels: ['462', 0], vae: vaeRef },
  };
  graph[464] = {
    class_type: 'KSampler',
    inputs: {
      model: modelRef, positive: positiveRef, negative: negativeRef, latent_image: ['463', 0],
      seed, steps: hiresSteps, cfg, sampler_name: sampler, scheduler, denoise: hiresDenoise,
    },
  };
  graph[465] = {
    class_type: 'VAEDecode',
    inputs: { samples: ['464', 0], vae: vaeRef },
  };
  graph[461].inputs.images = ['465', 0];
}

export function drawingWorkflow(params) {
  const {
    family, width, height, steps, cfg, sampler, scheduler, seed,
    model, encoder, device, vae, loras = [],
    hiresFix = false, hiresScale = 1.35, hiresDenoise = 0.28, hiresSteps = 14,
    prompt, negativePrompt,
  } = params;

  if (family === 'moss') {
    // Native ComfyUI MOSS-Image / MossYume 5B (INT8 ConvRot DiT + Qwen3.5-9B BF16 on CPU RAM + Flux.2 VAE)
    const graph = {
      451: { class_type: 'UNETLoader', inputs: { unet_name: model, weight_dtype: 'default' } },
      453: { class_type: 'CLIPLoader', inputs: { clip_name: encoder, type: 'moss_image', device } },
      454: { class_type: 'VAELoader', inputs: { vae_name: vae } },
      452: { class_type: 'CLIPTextEncode', inputs: { clip: ['453', 0], text: prompt } },
      459: { class_type: 'CLIPTextEncode', inputs: { clip: ['453', 0], text: cfg > 1 ? negativePrompt : '' } },
      456: { class_type: 'EmptyFlux2LatentImage', inputs: { width, height, batch_size: 1 } },
      458: {
        class_type: 'KSampler',
        inputs: {
          model: ['451', 0], positive: ['452', 0], negative: ['459', 0], latent_image: ['456', 0],
          seed, steps, cfg, sampler_name: sampler, scheduler, denoise: 1,
        },
      },
      457: { class_type: 'VAEDecode', inputs: { samples: ['458', 0], vae: ['454', 0] } },
      461: { class_type: 'PreviewImage', inputs: { images: ['457', 0] } },
    };
    const modelRef = attachLoras(graph, ['451', 0], loras);
    graph[458].inputs.model = modelRef;
    if (hiresFix) {
      attachHiresPass(graph, {
        modelRef, positiveRef: ['452', 0], negativeRef: ['459', 0], vaeRef: ['454', 0], decodedRef: ['457', 0],
        seed, cfg, sampler, scheduler, hiresScale, hiresDenoise, hiresSteps,
      });
    }
    return graph;
  }

  if (family === 'anima-3.8b') {
    // Anima 3.8B v1.1 (52-block DiT + bundled Semantic Connector v2 + Qwen3.5-4B + Qwen3-0.6B auto-offload)
    // Official workflow: positive uses Anima38BV2Prompt (expanded), negative uses native CLIPTextEncode.
    const graph = {
      451: { class_type: 'Anima38BV2Loader', inputs: { model_name: model } },
      453: { class_type: 'CLIPLoader', inputs: { clip_name: ANIMA_ENCODER, type: 'stable_diffusion', device: 'default' } },
      466: { class_type: 'AnimaQwen35Loader', inputs: { qwen35_model: encoder } },
      454: { class_type: 'VAELoader', inputs: { vae_name: vae } },
      452: {
        class_type: 'Anima38BV2Prompt',
        inputs: { model: ['451', 0], native_clip: ['453', 0], qwen35_clip: ['466', 0], prompt },
      },
      459: {
        class_type: 'CLIPTextEncode',
        inputs: { clip: ['453', 0], text: cfg > 1 ? negativePrompt : '' },
      },
      456: { class_type: 'EmptySD3LatentImage', inputs: { width, height, batch_size: 1 } },
      458: {
        class_type: 'KSampler',
        inputs: {
          model: ['451', 0], positive: ['452', 0], negative: ['459', 0], latent_image: ['456', 0],
          seed, steps, cfg, sampler_name: sampler, scheduler, denoise: 1,
        },
      },
      457: { class_type: 'VAEDecode', inputs: { samples: ['458', 0], vae: ['454', 0] } },
      461: { class_type: 'PreviewImage', inputs: { images: ['457', 0] } },
    };
    const modelRef = attachLoras(graph, ['451', 0], loras);
    graph[458].inputs.model = modelRef;
    if (hiresFix) {
      attachHiresPass(graph, {
        modelRef, positiveRef: ['452', 0], negativeRef: ['459', 0], vaeRef: ['454', 0], decodedRef: ['457', 0],
        seed, cfg, sampler, scheduler, hiresScale, hiresDenoise, hiresSteps,
      });
    }
    return graph;
  }

  if (family === 'krea2') {
    // Native ComfyUI Krea 2 (12.9B SingleStreamDiT + Qwen3-VL-4B 12-layer tap + Qwen-Image/Wan21 VAE)
    // Turbo (cfg <= 1) uses ConditioningZeroOut to skip redundant second encoding of 1500+ word prompts.
    const graph = {
      451: { class_type: 'UNETLoader', inputs: { unet_name: model, weight_dtype: 'default' } },
      453: { class_type: 'CLIPLoader', inputs: { clip_name: encoder, type: 'krea2', device } },
      454: { class_type: 'VAELoader', inputs: { vae_name: vae } },
      452: { class_type: 'CLIPTextEncode', inputs: { clip: ['453', 0], text: prompt } },
      459: cfg > 1
        ? { class_type: 'CLIPTextEncode', inputs: { clip: ['453', 0], text: negativePrompt } }
        : { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['452', 0] } },
      456: { class_type: 'EmptyLatentImage', inputs: { width, height, batch_size: 1 } },
      458: {
        class_type: 'KSampler',
        inputs: {
          model: ['451', 0], positive: ['452', 0], negative: ['459', 0], latent_image: ['456', 0],
          seed, steps, cfg, sampler_name: sampler, scheduler, denoise: 1,
        },
      },
      457: { class_type: 'VAEDecode', inputs: { samples: ['458', 0], vae: ['454', 0] } },
      461: { class_type: 'PreviewImage', inputs: { images: ['457', 0] } },
    };
    const modelRef = attachLoras(graph, ['451', 0], loras);
    graph[458].inputs.model = modelRef;
    if (hiresFix) {
      attachHiresPass(graph, {
        modelRef, positiveRef: ['452', 0], negativeRef: ['459', 0], vaeRef: ['454', 0], decodedRef: ['457', 0],
        seed, cfg, sampler, scheduler, hiresScale, hiresDenoise, hiresSteps,
      });
    }
    return graph;
  }

  // Native Anima 2B (Aesthetic v1.1 / Turbo v1.1)
  const graph = {
    451: { class_type: 'UNETLoader', inputs: { unet_name: model, weight_dtype: 'default' } },
    453: { class_type: 'CLIPLoader', inputs: { clip_name: encoder, type: 'stable_diffusion', device } },
    454: { class_type: 'VAELoader', inputs: { vae_name: vae } },
    452: { class_type: 'CLIPTextEncode', inputs: { clip: ['453', 0], text: prompt } },
    459: { class_type: 'CLIPTextEncode', inputs: { clip: ['453', 0], text: cfg > 1 ? negativePrompt : '' } },
    456: { class_type: 'EmptyLatentImage', inputs: { width, height, batch_size: 1 } },
    458: {
      class_type: 'KSampler',
      inputs: {
        model: ['451', 0], positive: ['452', 0], negative: ['459', 0], latent_image: ['456', 0],
        seed, steps, cfg, sampler_name: sampler, scheduler, denoise: 1,
      },
    },
    457: { class_type: 'VAEDecode', inputs: { samples: ['458', 0], vae: ['454', 0] } },
    461: { class_type: 'PreviewImage', inputs: { images: ['457', 0] } },
  };
  const modelRef = attachLoras(graph, ['451', 0], loras);
  graph[458].inputs.model = modelRef;
  if (hiresFix) {
    attachHiresPass(graph, {
      modelRef, positiveRef: ['452', 0], negativeRef: ['459', 0], vaeRef: ['454', 0], decodedRef: ['457', 0],
      seed, cfg, sampler, scheduler, hiresScale, hiresDenoise, hiresSteps,
    });
  }
  return graph;
}

export function pngSize(bytes) {
  if (bytes.length < 24 || !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
      bytes.toString('ascii', 12, 16) !== 'IHDR') throw Error('ComfyUI 未返回有效 PNG。');
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

/** The existing six tiers compile unchanged; alternate engines can supply another compiler. */
export const frostedWorkflowAdapter = Object.freeze({
  id: 'frost-comfy-workflows', contractMajor: 1, revision: 7,
  prepare: (recipe, registry) => drawingParameters(recipe, { registry }),
  build: drawingWorkflow,
});
