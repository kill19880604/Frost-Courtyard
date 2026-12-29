import { DRAWING_ENGINES } from './drawing-catalog.js';

// These are the two chat workflows. The standalone workbench has its own engine IDs.
export const CHAT_IMAGES = {
    preview: { file: 'anima-preview.json', engine: 'anima-turbo', name: '快速', detail: 'Anima-Turbo · 10 步' },
    quality: { file: 'anima-quality.json', engine: 'anima-aesthetic', name: '精画', detail: 'Anima-Aesthetic · 32 步' },
};

export function chatImageMode(file) {
    return Object.keys(CHAT_IMAGES).find(key => CHAT_IMAGES[key].file === file);
}

export function recipeEngineId({ engine, workflow, mode }) {
    if (Object.hasOwn(DRAWING_ENGINES, engine)) return engine;
    if (Object.hasOwn(DRAWING_ENGINES, workflow)) return workflow;
    if (engine) return;
    return CHAT_IMAGES[workflow ? chatImageMode(workflow) : mode]?.engine;
}

export function recipeEngineName(recipe) {
    return DRAWING_ENGINES[recipeEngineId(recipe)]?.label || recipe.engine || recipe.workflow || '未记录';
}
