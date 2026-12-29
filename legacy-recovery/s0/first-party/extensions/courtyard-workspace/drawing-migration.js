export function migrateDrawingSettings(settings, ENGINES) {
    if (!settings.pipelineRev || settings.pipelineRev < 7) {
        const prevMossDefault1 = 'generic flat cel shading, heavy uniform black outlines, oversized moe anime eyes, airbrushed glossy plastic skin, shiny vinyl fabric, crushed pitch-black shadows, muddy oversaturated orange tint, lazy blurred bokeh background, 3d render, CGI, bad anatomy, deformed hands, extra fingers, missing fingers, distorted face, watermark, logo, signature, jpeg artifacts';
        const prevMossDefault2 = 'western comic, western realism, heavy masculine jaw, aged face, oil painting pores, generic flat cel shading, heavy uniform black outlines, oversized moe anime eyes, airbrushed glossy plastic skin, shiny vinyl fabric, crushed pitch-black shadows, muddy dark shadows, muddy oversaturated orange tint, lazy blurred bokeh background, 3d render, CGI, bad anatomy, deformed hands, extra fingers, missing fingers, distorted face, watermark, logo, signature, jpeg artifacts';
        const prevMossDefault3 = 'lowres, bad anatomy, bad hands, deformed hands, extra fingers, missing fingers, distorted face, western comic, western realism, heavy masculine jaw, aged face, oil painting pores, generic flat cel shading, heavy uniform black outlines, oversized moe anime eyes, airbrushed glossy plastic skin, shiny vinyl fabric, crushed pitch-black shadows, muddy dark shadows, muddy oversaturated orange tint, lazy blurred bokeh background, 3d render, CGI, watermark, logo, signature, jpeg artifacts';
        const prevAnimaDefault1 = 'score_1, score_2, score_3, flat cel shading, heavy black outline, glossy plastic skin, shiny vinyl, 3d render, blurry background, bad anatomy, deformed hands, extra fingers, missing fingers, watermark, signature, jpeg artifacts';
        const prevAnimaDefault2 = 'score_1, score_2, score_3, worst quality, low quality, white background, simple background, letterboxed, pillarboxed, black borders, flat cel shading, heavy black outline, glossy plastic skin, shiny vinyl, 3d render, blurry background, bad anatomy, deformed hands, extra fingers, missing fingers, watermark, signature, jpeg artifacts';
        if (!Object.hasOwn(ENGINES, settings.engine)) {
            if (settings.engine) settings.previousPipeline ??= structuredClone(settings);
            settings.engine = 'mossyume';
            const spec = ENGINES.mossyume;
            settings.model = spec.model;
            settings.encoder = spec.encoder;
            settings.vae = spec.vae;
            settings.device = spec.device;
            settings.steps = spec.steps;
            settings.cfg = spec.cfg;
            settings.sampler = spec.sampler;
            settings.scheduler = spec.scheduler;
            settings.negativePrompt ||= spec.negativePrompt;
        } else {
            const spec = ENGINES[settings.engine];
            const curNeg = String(settings.negativePrompt || '').trim();
            if (!curNeg ||
                (settings.engine === 'mossyume' && (curNeg === prevMossDefault1 || curNeg === prevMossDefault2 || curNeg === prevMossDefault3)) ||
                ((settings.engine === 'anima-3.8b' || settings.engine === 'anima-aesthetic') && (curNeg === prevAnimaDefault1 || curNeg === prevAnimaDefault2))) {
                settings.negativePrompt = spec.negativePrompt;
            }
            if (settings.engine === 'mossyume' && !settings.scheduler) {
                settings.scheduler = 'beta';
            }
        }
        if (settings.hiresDenoise === undefined || settings.hiresDenoise === '') settings.hiresDenoise = 0.28;
        settings.pipelineRev = 7;
        return true;
    }
    return false;
}
