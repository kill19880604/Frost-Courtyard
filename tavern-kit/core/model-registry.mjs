import { CONTRACT_API_MAJOR, createContractError, ERROR_CODES } from './contracts.mjs';

const GiB = 1024 ** 3;
export const VOICE_VRAM_ADMISSION_BYTES = Math.round(1.5 * GiB);

/**
 * Single authoritative registry for shared model assets and 5 drawing models / 6 tiers (fixes P12).
 * Eliminates filename duplication across drawing-catalog.js, workflow.mjs, and workspace/models.mjs.
 */
export const SHARED_ASSETS = Object.freeze({
  mossInt8: {
    assetId: 'mossInt8',
    label: '主模型 (MossYume INT8)',
    relativePath: 'diffusion_models/MossYume_v01_int8_convrot.safetensors',
    bytes: 5413698934,
    source: 'modelscope',
    license: 'upstream-model',
    sharedBy: ['mossyume'],
  },
  mossEncoder: {
    assetId: 'mossEncoder',
    label: '文本编码器 (Qwen3.5-9B BF16)',
    relativePath: 'text_encoders/qwen3.5_9b_bf16.safetensors',
    bytes: 19306312328,
    source: 'modelscope',
    license: 'apache-2.0',
    sharedBy: ['mossyume'],
  },
  mossVae: {
    assetId: 'mossVae',
    label: 'VAE (Flux.2)',
    relativePath: 'vae/flux2-vae.safetensors',
    bytes: 336211292,
    source: 'modelscope',
    license: 'upstream-model',
    sharedBy: ['mossyume'],
  },
  anima38b: {
    assetId: 'anima38b',
    label: '主模型 (Anima 3.8B v1.1)',
    relativePath: 'diffusion_models/Anima-3.8B-v1.1.safetensors',
    bytes: 8809227318,
    source: 'modelscope',
    license: 'upstream-model',
    sharedBy: ['anima-3.8b'],
  },
  anima38bEncoder: {
    assetId: 'anima38bEncoder',
    label: '语义编码器 (Qwen3.5-4B)',
    relativePath: 'text_encoders/qwen35_4b.safetensors',
    bytes: 4779016600,
    source: 'modelscope',
    license: 'apache-2.0',
    sharedBy: ['anima-3.8b'],
  },
  animaAesthetic: {
    assetId: 'animaAesthetic',
    label: '精画主模型 (Anima-Aesthetic)',
    relativePath: 'diffusion_models/anima-aesthetic-v1.1.safetensors',
    bytes: 0,
    source: 'local',
    license: 'upstream-model',
    sharedBy: ['anima-aesthetic'],
  },
  animaTurbo: {
    assetId: 'animaTurbo',
    label: '快速主模型 (Anima-Turbo)',
    relativePath: 'diffusion_models/anima-turbo-v1.1.safetensors',
    bytes: 0,
    source: 'local',
    license: 'upstream-model',
    sharedBy: ['anima-turbo'],
  },
  animaEncoder: {
    assetId: 'animaEncoder',
    label: '文本编码器 (Qwen3-0.6B)',
    relativePath: 'text_encoders/qwen_3_06b_base.safetensors',
    bytes: 0,
    source: 'local',
    license: 'apache-2.0',
    sharedBy: ['anima-3.8b', 'anima-aesthetic', 'anima-turbo'],
  },
  krea2TurboInt8: {
    assetId: 'krea2TurboInt8',
    label: '主模型 (Krea 2 Turbo INT8)',
    relativePath: 'diffusion_models/krea2_turbo_int8_convrot.safetensors',
    bytes: 13492686496,
    source: 'modelscope',
    license: 'upstream-model',
    sharedBy: ['krea2-turbo'],
  },
  krea2RawInt8: {
    assetId: 'krea2RawInt8',
    label: '主模型 (Krea 2 Raw INT8)',
    relativePath: 'diffusion_models/krea2_raw_int8_convrot.safetensors',
    bytes: 13492686496,
    source: 'modelscope',
    license: 'upstream-model',
    sharedBy: ['krea2-raw'],
  },
  krea2Encoder: {
    assetId: 'krea2Encoder',
    label: '视觉文本编码器 (Qwen3-VL-4B)',
    relativePath: 'text_encoders/qwen3vl_4b_fp8_scaled.safetensors',
    bytes: 5242467968,
    source: 'modelscope',
    license: 'apache-2.0',
    sharedBy: ['krea2-turbo', 'krea2-raw'],
  },
  krea2Vae: {
    assetId: 'krea2Vae',
    label: 'VAE (Qwen-Image 共用)',
    relativePath: 'vae/qwen_image_vae.safetensors',
    bytes: 253806246,
    source: 'modelscope',
    license: 'apache-2.0',
    sharedBy: ['anima-3.8b', 'anima-aesthetic', 'anima-turbo', 'krea2-turbo', 'krea2-raw'],
  },
});

export const BUILTIN_DRAWING_PROFILES = Object.freeze([
  {
    profileId: 'mossyume',
    modelId: 'mossyume-5b',
    preferredFreeBytes: 6 * GiB,
    engineId: 'comfyui',
    apiMajor: CONTRACT_API_MAJOR,
    name: 'MossYume 5B · 精绘主力',
    note: '半厚涂概念绘景首选，8GB 显存 CPU 编码稳定出图',
    vramMinGB: 8,
    vramAdmissionBytes: Math.round(2.5 * GiB),
    bundleAsset: '',
    channels: ['workbench'],
    memoryPolicy: { encoderDevice: 'cpu', ditOffload: 'dynamic-vram' },
    requiredAssets: ['mossInt8', 'mossEncoder', 'mossVae'],
    defaults: { steps: 30, cfg: 4, sampler: 'er_sde', scheduler: 'beta' },
    capabilities: ['negative_prompt', 'lora', 'seed', 'reference_search'],
  },
  {
    profileId: 'anima-3.8b',
    modelId: 'anima-3.8b',
    preferredFreeBytes: 6 * GiB,
    engineId: 'comfyui',
    apiMajor: CONTRACT_API_MAJOR,
    name: 'Anima 3.8B v1.1 · 多角色结构',
    note: '52 层 DiT + Qwen3.5-4B，多角色与复杂构图稳健',
    vramMinGB: 8,
    vramAdmissionBytes: Math.round(2.5 * GiB),
    bundleAsset: '',
    channels: ['workbench'],
    memoryPolicy: { encoderDevice: 'cpu', ditOffload: 'dynamic-vram' },
    requiredAssets: ['anima38b', 'anima38bEncoder', 'krea2Vae'],
    defaults: { steps: 32, cfg: 4, sampler: 'er_sde', scheduler: 'beta' },
    capabilities: ['negative_prompt', 'lora', 'seed', 'reference_search'],
  },
  {
    profileId: 'anima-aesthetic',
    preferredFreeBytes: 5.5 * GiB,
    modelId: 'anima-2b',
    engineId: 'comfyui',
    apiMajor: CONTRACT_API_MAJOR,
    name: 'Anima 2B 精画 · 聊天与 QQ 高质配图',
    note: '32 步 CFG 4 精画，聊天/QQ 共用轻快引擎',
    vramMinGB: 6,
    vramAdmissionBytes: Math.round(2.0 * GiB),
    bundleAsset: '',
    channels: ['workbench', 'chat', 'qq'],
    memoryPolicy: { encoderDevice: 'cpu', ditOffload: 'lowvram' },
    requiredAssets: ['animaAesthetic', 'animaEncoder', 'krea2Vae'],
    defaults: { steps: 32, cfg: 4, sampler: 'er_sde', scheduler: 'beta' },
    capabilities: ['negative_prompt', 'lora', 'seed'],
  },
  {
    profileId: 'anima-turbo',
    preferredFreeBytes: 5.5 * GiB,
    modelId: 'anima-2b',
    engineId: 'comfyui',
    apiMajor: CONTRACT_API_MAJOR,
    name: 'Anima 2B 快速 · 10 步极速配图',
    note: '10 步 CFG 1 极速出图，默认聊天/QQ 实时配图档',
    vramMinGB: 6,
    vramAdmissionBytes: Math.round(2.0 * GiB),
    bundleAsset: '',
    channels: ['workbench', 'chat', 'qq'],
    memoryPolicy: { encoderDevice: 'cpu', ditOffload: 'lowvram' },
    requiredAssets: ['animaTurbo', 'animaEncoder', 'krea2Vae'],
    defaults: { steps: 10, cfg: 1, sampler: 'euler', scheduler: 'simple' },
    capabilities: ['lora', 'seed'],
  },
  {
    profileId: 'krea2-turbo',
    preferredFreeBytes: 6.25 * GiB,
    modelId: 'krea2-turbo',
    engineId: 'comfyui',
    apiMajor: CONTRACT_API_MAJOR,
    name: 'Krea 2 Turbo · 白垩光 8 步长文',
    note: '12.9B INT8 动态内存卸载，适配 560 套白垩光母题长文',
    vramMinGB: 8,
    vramAdmissionBytes: Math.round(2.5 * GiB),
    bundleAsset: 'krea2',
    channels: ['workbench'],
    memoryPolicy: { encoderDevice: 'cpu', ditOffload: 'dynamic-vram' },
    requiredAssets: ['krea2TurboInt8', 'krea2Encoder', 'krea2Vae'],
    defaults: { steps: 8, cfg: 1, sampler: 'euler', scheduler: 'simple' },
    capabilities: ['k2_longform', 'lora', 'seed'],
  },
  {
    profileId: 'krea2-raw',
    preferredFreeBytes: 6.25 * GiB,
    modelId: 'krea2-raw',
    engineId: 'comfyui',
    apiMajor: CONTRACT_API_MAJOR,
    name: 'Krea 2 Raw · 未蒸馏精绘基座',
    note: '12.9B INT8 完整基座，支持 28 步 + CFG 4.0 负向精细调节',
    vramMinGB: 8,
    vramAdmissionBytes: Math.round(2.5 * GiB),
    bundleAsset: 'krea2Raw',
    channels: ['workbench'],
    memoryPolicy: { encoderDevice: 'cpu', ditOffload: 'dynamic-vram' },
    requiredAssets: ['krea2RawInt8', 'krea2Encoder', 'krea2Vae'],
    defaults: { steps: 28, cfg: 4, sampler: 'euler', scheduler: 'simple' },
    capabilities: ['k2_longform', 'negative_prompt', 'lora', 'seed'],
  },
]);

export function createModelRegistry() {
  const assets = new Map(Object.entries(SHARED_ASSETS).map(([k, v]) => [k, { ...v, sharedBy: [...v.sharedBy] }]));
  const profiles = new Map(BUILTIN_DRAWING_PROFILES.map(p => [p.profileId, { ...p }]));

  function registerAsset(asset) {
    if (!asset?.assetId || !asset?.relativePath) {
      throw createContractError(ERROR_CODES.CONFLICT, '资产清单缺少 assetId 或 relativePath。', { statusCode: 400 });
    }
    if (assets.has(asset.assetId)) return assets.get(asset.assetId);
    const entry = {
      assetId: String(asset.assetId),
      label: String(asset.label || asset.assetId),
      relativePath: String(asset.relativePath),
      bytes: Number(asset.bytes) || 0,
      sha256: String(asset.sha256 || ''),
      source: String(asset.source || 'local'),
      license: String(asset.license || 'custom'),
      sharedBy: [],
    };
    assets.set(entry.assetId, entry);
    return entry;
  }

  function registerProfile(profile) {
    if (!profile?.profileId || !profile?.modelId || !Array.isArray(profile.requiredAssets)) {
      throw createContractError(ERROR_CODES.CONFLICT, '模型预设缺少 profileId / modelId / requiredAssets。', { statusCode: 400 });
    }
    if (profile.apiMajor !== undefined && profile.apiMajor !== CONTRACT_API_MAJOR) {
      throw createContractError(ERROR_CODES.UNSUPPORTED, `模型预设主版本不兼容：v${profile.apiMajor}`, { statusCode: 409 });
    }
    for (const assetId of profile.requiredAssets) {
      if (!assets.has(assetId)) {
        throw createContractError(ERROR_CODES.CONFLICT, `模型预设 ${profile.profileId} 引用了未登记的共享资产：${assetId}`, { statusCode: 400 });
      }
    }
    const previous = profiles.get(profile.profileId) || null;
    const next = {
      ...profile,
      apiMajor: CONTRACT_API_MAJOR,
      channels: Array.isArray(profile.channels) ? [...profile.channels] : ['workbench'],
      requiredAssets: [...profile.requiredAssets],
    };
    profiles.set(next.profileId, next);
    for (const assetId of next.requiredAssets) {
      const a = assets.get(assetId);
      if (!a.sharedBy.includes(next.profileId)) a.sharedBy.push(next.profileId);
    }
    return { profile: next, rollback: () => {
      if (previous) profiles.set(next.profileId, previous);
      else profiles.delete(next.profileId);
      for (const a of assets.values()) {
        a.sharedBy = a.sharedBy.filter(id => id !== next.profileId || Boolean(previous));
      }
    } };
  }

  function canDeleteAsset(assetId) {
    const a = assets.get(assetId);
    if (!a) return { allowed: false, referencedBy: [] };
    const activeRefs = a.sharedBy.filter(pid => profiles.has(pid));
    return { allowed: activeRefs.length === 0, referencedBy: activeRefs };
  }

  function toOverviewGroups() {
    // Group Anima 2B aesthetic + turbo into a single UI card for backward-compatible 5-group display while preserving 6 profiles.
    const groupedIds = [
      { id: 'mossyume', profileIds: ['mossyume'], name: 'MossYume 5B · 精绘主力', note: '半厚涂概念绘景首选，8GB 显存 CPU 编码稳定出图', vramMinGB: 8, bundleAsset: '' },
      { id: 'anima-3.8b', profileIds: ['anima-3.8b'], name: 'Anima 3.8B v1.1 · 多角色结构', note: '52 层 DiT + Qwen3.5-4B，多角色与复杂构图稳健', vramMinGB: 8, bundleAsset: '' },
      { id: 'anima-2b', profileIds: ['anima-aesthetic', 'anima-turbo'], name: 'Anima 2B · 聊天与 QQ 实时配图', note: 'Aesthetic 精画 + Turbo 10 步极速，负责聊天/QQ 2B 配图', vramMinGB: 6, bundleAsset: '' },
      { id: 'krea2-turbo', profileIds: ['krea2-turbo'], name: 'Krea 2 Turbo · 白垩光 8 步长文', note: '12.9B INT8 动态内存卸载，适配 560 套白垩光母题长文', vramMinGB: 8, bundleAsset: 'krea2' },
      { id: 'krea2-raw', profileIds: ['krea2-raw'], name: 'Krea 2 Raw · 未蒸馏精绘基座', note: '12.9B INT8 完整基座，支持 28 步 + CFG 4.0 负向精细调节', vramMinGB: 8, bundleAsset: 'krea2Raw' },
    ];
    const covered = new Set(groupedIds.flatMap(g => g.profileIds));
    for (const p of profiles.values()) {
      if (!covered.has(p.profileId)) {
        groupedIds.push({
          id: p.profileId,
          profileIds: [p.profileId],
          name: p.name || p.profileId,
          note: p.note || '',
          vramMinGB: p.vramMinGB || 8,
          bundleAsset: p.bundleAsset || '',
        });
      }
    }
    return groupedIds.map(g => {
      const seen = new Set();
      const files = [];
      const capSet = new Set();
      const channelSet = new Set();
      for (const pid of g.profileIds) {
        const p = profiles.get(pid);
        if (!p) continue;
        for (const cap of p.capabilities || []) capSet.add(cap);
        for (const ch of p.channels || []) channelSet.add(ch);
        for (const aid of p.requiredAssets) {
          if (seen.has(aid)) continue;
          seen.add(aid);
          const a = assets.get(aid);
          if (!a) continue;
          files.push({
            id: a.assetId,
            label: a.label,
            rel: a.relativePath,
            expectedBytes: a.bytes,
            asset: a.source === 'modelscope' ? a.assetId : '',
            sharedBy: [...(a.sharedBy || [])],
          });
        }
      }
      return {
        id: g.id,
        profileIds: [...g.profileIds],
        name: g.name,
        note: g.note,
        vramMinGB: g.vramMinGB,
        bundleAsset: g.bundleAsset,
        capabilities: [...capSet],
        channels: [...channelSet],
        files,
      };
    });
  }

  return {
    registerAsset,
    registerProfile,
    canDeleteAsset,
    getAsset: id => assets.get(id) || null,
    getProfile: id => profiles.get(id) || null,
    listProfiles: () => [...profiles.values()],
    listAssets: () => [...assets.values()],
    toOverviewGroups,
  };
}

export const DEFAULT_MODEL_REGISTRY = createModelRegistry();

// Hard admission limits and best-effort targets are intentionally independent.
export function gpuBudget(engine, profileId, registry = DEFAULT_MODEL_REGISTRY) {
  if (engine === 'voice') return { requiredFreeBytes: VOICE_VRAM_ADMISSION_BYTES, preferredFreeBytes: 3 * GiB };
  const requiredFreeBytes = drawingVramAdmissionBytes(profileId, registry);
  const profile = registry.getProfile(profileId);
  const preferredFreeBytes = profile?.preferredFreeBytes ?? registry.getProfile(profile?.baseEngine)?.preferredFreeBytes ?? requiredFreeBytes;
  return { requiredFreeBytes, preferredFreeBytes: Math.max(requiredFreeBytes, preferredFreeBytes) };
}

export function drawingVramAdmissionBytes(profileId, registry = DEFAULT_MODEL_REGISTRY) {
  const id = String(profileId || '').trim();
  const profile = registry?.getProfile?.(id);
  if (profile && Number.isFinite(profile.vramAdmissionBytes) && profile.vramAdmissionBytes > 0) {
    return profile.vramAdmissionBytes;
  }
  if (profile?.baseEngine) {
    const inherited = registry.getProfile(profile.baseEngine)?.vramAdmissionBytes;
    if (Number.isFinite(inherited) && inherited > 0) return inherited;
  }
  if (profile && Number.isFinite(profile.vramMinGB) && profile.vramMinGB > 0) {
    return Math.round((profile.vramMinGB <= 6 ? 2.0 : 2.5) * GiB);
  }
  return Math.round(2.0 * GiB);
}
