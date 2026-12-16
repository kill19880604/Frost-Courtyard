// Shared by the workbench and workflow builder. Keep this module free of DOM and Node APIs.
export const MOSSYUME_MODEL = 'MossYume_v01_int8_convrot.safetensors';
export const MOSS_ENCODER = 'qwen3.5_9b_bf16.safetensors';
export const MOSS_VAE = 'flux2-vae.safetensors';

export const ANIMA_38B_MODEL = 'Anima-3.8B-v1.1.safetensors';
export const ANIMA_38B_ENCODER = 'qwen35_4b.safetensors';

export const ANIMA_MODELS = {
  aesthetic: 'anima-aesthetic-v1.1.safetensors',
  turbo: 'anima-turbo-v1.1.safetensors',
};
export const ANIMA_ENCODER = 'qwen_3_06b_base.safetensors';
export const ANIMA_VAE = 'qwen_image_vae.safetensors';

export const KREA2_TURBO_MODEL = 'krea2_turbo_int8_convrot.safetensors';
export const KREA2_RAW_MODEL = 'krea2_raw_int8_convrot.safetensors';
export const KREA2_ENCODER = 'qwen3vl_4b_fp8_scaled.safetensors';
export const KREA2_VAE = ANIMA_VAE;

export const KREA2_RAW_DEFAULT_NEGATIVE =
  'deformed anatomy, malformed hands, extra fingers, duplicate figures, unintended text, watermark, signature, blurry details, jpeg artifacts';

// Anti-Western-oil, anti-flat-cel, anti-plastic-skin quality-only negative for MossYume 5B (zero R18 bans, allows glossy/vinyl/metallic outfits)
export const MOSSYUME_DEFAULT_NEGATIVE =
  'lowres, bad anatomy, bad hands, deformed hands, extra fingers, missing fingers, distorted face, western comic, western realism, heavy masculine jaw, aged face, oil painting pores, generic flat cel shading, heavy uniform black outlines, oversized moe anime eyes, airbrushed glossy plastic skin, crushed pitch-black shadows, muddy dark shadows, muddy oversaturated orange tint, lazy blurred bokeh background, 3d render, CGI, watermark, logo, signature, jpeg artifacts';

// Verified D/G painterly concept art quality-only negative for Anima 3.8B & 2B (zero R18 bans, blocks white cutout & letterbox bars, allows glossy/vinyl outfits)
export const ANIMA_DEFAULT_NEGATIVE =
  'score_1, score_2, score_3, worst quality, low quality, white background, simple background, letterboxed, pillarboxed, black borders, flat cel shading, heavy black outline, glossy plastic skin, 3d render, blurry background, bad anatomy, deformed hands, extra fingers, missing fingers, watermark, signature, jpeg artifacts';

export const DEFAULT_QUALITY_NEGATIVE = MOSSYUME_DEFAULT_NEGATIVE;

export const DRAWING_ENGINES = {
  mossyume: {
    label: 'MossYume 5B 精绘',
    family: 'moss',
    model: MOSSYUME_MODEL,
    encoder: MOSS_ENCODER,
    device: 'cpu',
    vae: MOSS_VAE,
    steps: 30,
    cfg: 4,
    sampler: 'er_sde',
    scheduler: 'beta',
    negativePrompt: MOSSYUME_DEFAULT_NEGATIVE,
  },
  'anima-3.8b': {
    label: 'Anima 3.8B 精绘',
    family: 'anima-3.8b',
    model: ANIMA_38B_MODEL,
    encoder: ANIMA_38B_ENCODER,
    nativeEncoder: ANIMA_ENCODER,
    device: 'default',
    vae: ANIMA_VAE,
    steps: 32,
    cfg: 4,
    sampler: 'er_sde',
    scheduler: 'beta',
    negativePrompt: ANIMA_DEFAULT_NEGATIVE,
  },
  'anima-aesthetic': {
    label: 'Anima 2B 精画',
    family: 'anima',
    model: ANIMA_MODELS.aesthetic,
    encoder: ANIMA_ENCODER,
    device: 'default',
    vae: ANIMA_VAE,
    steps: 32,
    cfg: 4,
    sampler: 'er_sde',
    scheduler: 'beta',
    negativePrompt: ANIMA_DEFAULT_NEGATIVE,
  },
  'anima-turbo': {
    label: 'Anima 2B 快速',
    family: 'anima',
    model: ANIMA_MODELS.turbo,
    encoder: ANIMA_ENCODER,
    device: 'default',
    vae: ANIMA_VAE,
    steps: 10,
    cfg: 1,
    sampler: 'euler',
    scheduler: 'simple',
    negativePrompt: '',
  },
  'krea2-turbo': {
    label: 'Krea 2 Turbo · 白垩光',
    family: 'krea2',
    model: KREA2_TURBO_MODEL,
    encoder: KREA2_ENCODER,
    device: 'cpu',
    vae: KREA2_VAE,
    steps: 8,
    cfg: 1,
    sampler: 'euler',
    scheduler: 'simple',
    negativePrompt: '',
  },
  'krea2-raw': {
    label: 'Krea 2 Raw · 精绘',
    family: 'krea2',
    model: KREA2_RAW_MODEL,
    encoder: KREA2_ENCODER,
    device: 'cpu',
    vae: KREA2_VAE,
    steps: 28,
    cfg: 4,
    sampler: 'euler',
    scheduler: 'simple',
    negativePrompt: KREA2_RAW_DEFAULT_NEGATIVE,
  },
};

export const DRAWING_DEFAULTS = {
  engine: 'mossyume',
  width: 832,
  height: 1216,
  ...DRAWING_ENGINES.mossyume,
  loras: [],
  hiresFix: false,
  hiresScale: 1.35,
  hiresDenoise: 0.28,
  hiresSteps: 14,
};

export const ALLOWED_SAMPLERS = ['er_sde', 'res_multistep', 'euler_ancestral', 'euler', 'dpmpp_2m', 'dpmpp_2m_sde_gpu'];
export const ALLOWED_SCHEDULERS = ['simple', 'beta', 'normal', 'sgm_uniform', 'linear_quadratic'];
