import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { crc32, deflateSync } from 'node:zlib';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { EventEmitter } from 'node:events';
import { sceneFromChat, writeDrawingPrompt } from '../../../extensions/courtyard-workspace/drawing-prompts.js';
import {
  analyzeDrawingConflicts, applyConflictQuickFix, classifyOutfitIntent, detectRefusalResponse,
} from '../../../extensions/courtyard-workspace/drawing-conflicts.js';
import {
  DRAWING_ASPECTS, DRAWING_MOTIFS, aspectFamilyKey, countPromptWords, formatActiveLoras, formatArchiveCharacters,
  formatAspectRule, formatMotifRule, formatOutfitSelection, getDrawingAspects, recommendedAspectFor,
  remapAspectForEngine, splitDrawingPromptIssues, userHasExplicitScene, validateDrawingPrompt,
} from '../../../extensions/courtyard-workspace/drawing-motifs.js';
import {
  ANIMA_38B_ENCODER, ANIMA_38B_MODEL, ANIMA_DEFAULT_NEGATIVE, ANIMA_ENCODER, ANIMA_MODELS, ANIMA_VAE,
  DEFAULT_QUALITY_NEGATIVE, MOSSYUME_DEFAULT_NEGATIVE, MOSSYUME_MODEL, MOSS_ENCODER, MOSS_VAE,
  drawingParameters, drawingWorkflow, injectLoraTriggers, pngSize,
} from '../../drawing/workflow.mjs';
import { createLoraCatalog, readSafetensorsHeader } from '../../drawing/loras.mjs';
import { createDrawingService, nativePreview } from '../../drawing/service.mjs';
import { createCharacterArchive } from '../../drawing/characters.mjs';
import { createK2Library } from '../../drawing/k2-library.mjs';
import { createAgentService } from '../../agent/service.mjs';
import { TaskHub } from '../../tasks/hub.mjs';
import { createExecutors } from '../../agent/executors.mjs';
import { createReferenceLibrary, DRAWING_REFERENCE_DIR } from '../../drawing/references.mjs';
import { createReferenceSources } from '../../drawing/reference-sources.mjs';
import { planReferenceQuery } from '../../drawing/reference-query.mjs';
import { saveDrawingImage } from '../../drawing/save.mjs';
import { createGlobalCleanup } from '../../workspace/cleanup.mjs';
import { WorkspaceStore } from '../../workspace/store.mjs';
import { SearchBroker } from '../../search/broker.mjs';
import { readReferencePage } from '../../search/chrome-extension/reference-reader.js';

const mossYumePrompt = 'Semi-realistic anime concept art illustration of a young woman reading in a quiet wooden library, fine muted sepia ink linework, visible dry-brush gouache brushwork, subtle canvas grain, and desaturated earthy palette. Soft afternoon sunlight streams diagonally across weathered shelves and matte cloth folds, lifting cool blue-grey ambient shadows behind her shoulders while preserving crisp readable architectural depth.';

test('ArtStation search reads the artwork cover when the page also contains an account dialog', () => {
  const cover = 'https://cdna.artstation.com/p/assets/images/images/023/089/038/smaller_square/character-sheet.jpg';
  const card = {
    href: 'https://www.artstation.com/artwork/rRVov6',
    querySelector(selector) {
      if (selector === '.gallery-grid-background-image') return { src: cover, alt: 'Character Sheets', naturalWidth: 300, getAttribute: () => null };
      if (selector === '.gallery-grid-name > span') return { textContent: 'Artist' };
      if (selector === 'img') return { src: 'https://cdna.artstation.com/p/users/avatars/artist.jpg', naturalWidth: 80 };
    },
    closest: () => null,
  };
  const document = {
    body: { innerText: 'Sign In\nPassword\nCharacter Sheets' },
    querySelector: selector => selector === 'input[type="password"]' ? {} : null,
    querySelectorAll: selector => selector === 'a[href]' ? [card] : [],
  };
  const read = pathname => runInNewContext('(' + readReferencePage.toString() + ')("artstation")',
    { document, location: { pathname, search: '', hostname: 'www.artstation.com' } });
  const result = read('/search');
  assert.equal(result.login, undefined);
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].file, cover);
  assert.equal(result.results[0].artist, 'Artist');
  assert.equal(read('/users/sign_in').login, true);
});

function mainModel(model, answer, check) {
  return {
    mainApi: 'openai', getChatCompletionModel: () => model,
    async generateRawData(request) {
      check(request);
      return { choices: [{ message: { content: answer, reasoning_content: 'separate reasoning' } }] };
    },
    extractMessageFromData(data, api) {
      assert.equal(api, 'openai');
      return data.choices[0].message.content;
    },
  };
}

test('MossYume 5B uses GPT Image 2.5 semi-impasto concept art prose, 130-190 word budget, and rejects legacy FUSAL headers', async () => {
  const model = 'selected-main-model';
  const current = mainModel(model, mossYumePrompt, request => {
    assert.equal(request.api, 'openai');
    assert.deepEqual(request.prompt.map(message => message.role), ['user']);
    assert.match(request.systemPrompt, /MossYume 5B/);
    assert.match(request.systemPrompt, /GPT Image 2\.5 半厚涂概念绘景/);
    assert.match(request.systemPrompt, /130 至 185 词/);
    assert.match(request.systemPrompt, /雨夜霓虹街景/);
    assert.match(request.systemPrompt, /832×1216/);
    assert.match(request.systemPrompt, /服装冲突让位/);
    assert.equal(JSON.parse(request.prompt[0].content).画面需求, '帮我写一幅图书馆画面');
  });
  const output = await writeDrawingPrompt(current, {
    engine: 'mossyume', motif: 'rainy-neon', aspect: '832×1216', description: '帮我写一幅图书馆画面',
  });
  assert.equal(output.model, model);
  assert.equal(output.text, mossYumePrompt);
  assert.deepEqual(output.issues, []);

  assert(validateDrawingPrompt('fusal style.\n[TASK: TEXT_TO_IMAGE]\n[Subject] A woman.', { engine: 'mossyume' })
    .some(issue => issue.includes('fusal style')));
  assert(validateDrawingPrompt('这是一段中文提示词', { engine: 'mossyume' })
    .some(issue => issue.includes('英文')));
  const longPrompt = Array.from({ length: 196 }, (_, i) => 'word' + i).join(' ');
  assert.equal(countPromptWords(longPrompt), 196);
  const longIssues = splitDrawingPromptIssues(longPrompt, { engine: 'mossyume' });
  assert.deepEqual(longIssues.blocking, []);
  assert(longIssues.warnings.some(issue => issue.includes('130–190 词')));
  assert.equal(DRAWING_ASPECTS.length, 3);
  assert.deepEqual(DRAWING_ASPECTS.map(a => [a.width, a.height]), [[832, 1216], [1024, 1024], [1344, 768]]);
  assert(DRAWING_MOTIFS.length >= 8);
  assert.match(formatMotifRule('warm-bedroom', '1344×768'), /暖灯私密卧室[\s\S]*1344×768/);
});

test('drawing prompt preserves literal in-image lettering and flags missing quotes or placeholders', async () => {
  const description = '画面左边的银发女士站在旧站台，招牌写“北站”。';
  const revisions = ['招牌改成“雪桥站”。', '用暖橙色侧光。'];
  const advice = '左侧的银发女士身后有湿轨。站牌上是“雪桥站”。';
  const draft = 'A silver-haired woman stands at a quiet railway platform under warm orange side light.';
  const current = mainModel('work-selected-model', draft, ({ systemPrompt, prompt }) => {
    assert.match(systemPrompt, /用户最后明确的要求为准/);
    assert.match(systemPrompt, /"雪桥站"/);
    const data = JSON.parse(prompt[0].content);
    assert.deepEqual([data.画面需求, data.后续要求, data.已选画面方案], [description, revisions, advice]);
  });
  const result = await writeDrawingPrompt(current, { engine: 'mossyume', description, advice, revisions });
  assert.equal(result.text, draft);
  assert.deepEqual(result.lettering, ['雪桥站']);
  assert(result.issues.some(issue => issue.includes('"雪桥站"')));

  const withSign = draft + ' Beside her stands a weathered station sign reading "雪桥站".';
  assert.deepEqual(validateDrawingPrompt(withSign, { engine: 'mossyume', lettering: ['雪桥站'] }), []);
  assert(validateDrawingPrompt('A woman in canonical in-game design with official hairstyle.', { engine: 'mossyume' })
    .some(issue => issue.includes('占位泛称')));
});

const namedRequest = '想给终末地这款游戏中的 诀 这个角色画一张主视图，二次元画风，质感同官图立绘';
const searchReply = '[SEARCH]\n{"query":"明日方舟终末地 诀 官方名 原版立绘 外观","character":true}';
const descriptionSources = [
  { title: '干员情报', url: 'https://endfield.hypergryph.com/operator', snippet: '诀 // Arcane' },
  { title: '外观资料', url: 'https://example.com/arcane', snippet: 'White hair in a high ponytail, a high-cut bodysuit, dark red thigh-high stockings, and feather-like head ornaments.' },
];
const features = ['white high ponytail', 'dark red thigh-high stockings', 'feather-like head ornaments'];
const arcaneSlots = {
  identity: 'adult woman, slender build',
  hairEyes: 'white high ponytail, sharp crimson eyes',
  upper: 'high-cut dark bodysuit',
  lower: 'asymmetric coat hem',
  legsShoes: 'dark red thigh-high stockings and sleek boots',
  accessories: 'feather-like head ornaments',
};
const arcanePrompt = 'Crisp modern anime illustration of Arcane from Arknights: Endfield in a full-body front view. She has a white high ponytail, wears a high-cut bodysuit paired with dark red thigh-high stockings and feather-like head ornaments. Soft studio daylight illuminates clean cel-shaded planes and crisp folds.';
const reportedDraft = (text, sources = [1, 2]) => '[REFERENCES] ' +
  JSON.stringify({
    sources,
    characters: [{
      name: 'Arcane', englishName: 'Arcane', work: '明日方舟：终末地', englishWork: 'Arknights: Endfield',
      booruTag: 'arcane_(arknights)', features, outfit: 'high-cut bodysuit', slots: arcaneSlots,
    }],
  }) + '\n' + text;

test('named character lookup works across workbench engines and parses 6-slot character metadata', async () => {
  const phases = [], requests = [], calls = [];
  const current = mainModel('selected-model', '', () => {});
  current.generateRawData = async ({ api, systemPrompt, prompt }) => {
    requests.push({ api, systemPrompt, content: JSON.parse(prompt[0].content) });
    return { choices: [{ message: { content: requests.length === 1 ? searchReply : reportedDraft(arcanePrompt) } }] };
  };
  const result = await writeDrawingPrompt(current, {
    engine: 'mossyume', description: namedRequest, onStage: phase => phases.push(phase),
    async search(request) {
      calls.push(request);
      return { provider: 'exa', results: descriptionSources };
    },
  });
  assert.equal(calls.length, 1);
  assert.match(calls[0].query, /终末地.*诀.*外观/);
  assert.equal(calls[0].provider, 'auto');
  assert.equal(calls[0].purpose, 'character-appearance');
  assert.match(requests[0].systemPrompt, /官方英文名/);
  assert.deepEqual(requests[1].content.检索资料, descriptionSources.map((row, i) => ({ source: i + 1, ...row })));
  assert.equal(result.text, arcanePrompt);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.sources.map(row => row.url), descriptionSources.map(row => row.url));
  assert.deepEqual(result.characters[0].features, features);
  assert.deepEqual(result.characters[0].slots, arcaneSlots);
  assert.equal(result.characters[0].booruTag, 'arcane_(arknights)');
  assert.deepEqual(phases, ['正在查找官方资料与角色外观…', '主模型正在按资料写提示词…']);
});

test('local character archive supports upsert, dedupe, text matching, removal, and offline prompt injection', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tavern-char-archive-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const archiveFile = path.join(dir, 'drawing-characters.json');
  const archive = createCharacterArchive({ file: archiveFile });

  const saved = archive.upsert({
    name: '诀', englishName: 'Arcane', japaneseName: 'オクギ',
    work: '明日方舟：终末地', englishWork: 'Arknights: Endfield',
    booruTag: 'arcane_(arknights)', slots: arcaneSlots, worldHint: 'Talos-II frontier outpost',
  });
  assert.equal(archive.list().length, 1);
  const updated = archive.upsert({
    name: '诀', booruTag: 'arcane_(arknights)',
    slots: { ...arcaneSlots, accessories: 'twin feather-like head ornaments' },
  });
  assert.equal(updated.id, saved.id);
  assert.equal(archive.list().length, 1);
  assert.equal(updated.slots.accessories, 'twin feather-like head ornaments');

  const matched = archive.matchText('画一张明日方舟终末地的诀在暖灯卧室里的便服图');
  assert.equal(matched.length, 1);
  assert.equal(matched[0].englishName, 'Arcane');

  const formatted = formatArchiveCharacters(matched);
  assert.match(formatted, /本地已核实角色档案/);
  assert.match(formatted, /服装冲突让位规则/);
  assert.match(formatted, /twin feather-like head ornaments/);

  let seenSystem = '';
  const current = mainModel('selected-model', mossYumePrompt, ({ systemPrompt }) => { seenSystem = systemPrompt; });
  await writeDrawingPrompt(current, {
    engine: 'anima-3.8b',
    description: '画一张诀在卧室里的私服图',
    archiveCharacters: matched,
    search: () => assert.fail('archive hit can complete offline without search'),
  });
  assert.match(seenSystem, /本地已核实角色档案/);
  assert.match(seenSystem, /arcane_\(arknights\)/);
  assert.match(seenSystem, /@ask \\\(askzy\\\):1\.05/);
  assert.match(seenSystem, /@liduke:0\.9/);
  assert.match(seenSystem, /110 至 175/);
  assert.match(seenSystem, /Qwen3\.5-4B/);
  assert.match(seenSystem, /画风 LoRA/);
  for (const m of DRAWING_MOTIFS) {
    assert.doesNotMatch(m.materials || '', /cel shading|Crisp anime linework/i);
  }

  const reopened = createCharacterArchive({ file: archiveFile });
  assert.equal(reopened.list().length, 1);
  assert.deepEqual(reopened.remove(saved.id), { removed: 1 });
  assert.equal(reopened.list().length, 0);
});

test('user vision reference is passed as high-detail image_url and explicit offline stays offline', async () => {
  const referenceImage = 'data:image/png;base64,iVBORw0KGgo=';
  const current = mainModel('vision-main-model', reportedDraft(arcanePrompt, []), ({ systemPrompt, prompt }) => {
    assert(!systemPrompt.includes('先输出一行 [SEARCH]'));
    assert.equal(prompt[0].content[1].image_url.url, referenceImage);
    assert.equal(prompt[0].content[0].type, 'text');
  });
  const result = await writeDrawingPrompt(current, {
    engine: 'mossyume', description: '不要联网。参考我提供的角色图，画主视图。', referenceImage,
    search: () => assert.fail('offline draft must not search'),
  });
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.sources, []);
  assert.equal(result.text, arcanePrompt);
});

test('empty lookups and unsupported character answers fail cleanly instead of fabricating details', async () => {
  const current = mainModel('selected-model', searchReply, () => {});
  await assert.rejects(writeDrawingPrompt(current, {
    engine: 'mossyume', description: namedRequest, search: async () => ({ provider: 'exa', results: [] }),
  }), /没有找到相关资料/);
  const unsupported = mainModel('selected-model', '[NEED_REFERENCE]\n请提供该角色原版立绘。', () => {});
  await assert.rejects(writeDrawingPrompt(unsupported, {
    engine: 'mossyume', description: namedRequest, sources: descriptionSources,
  }), /原版立绘/);
  const incomplete = mainModel('selected-model', reportedDraft(arcanePrompt).replace(',"outfit":"high-cut bodysuit"', ''), () => {});
  await assert.rejects(writeDrawingPrompt(incomplete, {
    engine: 'mossyume', description: namedRequest, sources: descriptionSources,
  }), /全身立绘需要明确衣装/);
});

test('MossYume 5B workflow runs single-pass er_sde+beta, auto-injects LoRA triggers, and supports optional Hires Fix', () => {
  const values = drawingParameters({ prompt: mossYumePrompt, seed: '0' });
  assert.equal(values.engine, 'mossyume');
  const graph = drawingWorkflow(values);
  assert.equal(values.width, 832);
  assert.equal(values.height, 1216);
  assert.equal(graph[451].class_type, 'UNETLoader');
  assert.equal(graph[451].inputs.unet_name, MOSSYUME_MODEL);
  assert.equal(graph[453].class_type, 'CLIPLoader');
  assert.deepEqual(graph[453].inputs, { clip_name: MOSS_ENCODER, type: 'moss_image', device: 'cpu' });
  assert.equal(graph[454].inputs.vae_name, MOSS_VAE);
  assert.equal(graph[452].inputs.text, mossYumePrompt);
  assert.equal(graph[459].inputs.text, MOSSYUME_DEFAULT_NEGATIVE);
  assert.equal(DEFAULT_QUALITY_NEGATIVE, MOSSYUME_DEFAULT_NEGATIVE);
  assert.doesNotMatch(graph[459].inputs.text, /nsfw|nude|explicit|safe|censored/i);
  assert.equal(graph[456].class_type, 'EmptyFlux2LatentImage');
  assert.deepEqual(graph[456].inputs, { width: 832, height: 1216, batch_size: 1 });
  assert.deepEqual(graph[458].inputs.model, ['451', 0]);
  assert.equal(graph[458].inputs.steps, 30);
  assert.equal(graph[458].inputs.cfg, 4);
  assert.equal(graph[458].inputs.sampler_name, 'er_sde');
  assert.equal(graph[458].inputs.scheduler, 'beta');
  assert.equal(graph[491], undefined);
  assert.equal(graph[461].class_type, 'PreviewImage');
  assert.deepEqual(graph[461].inputs.images, ['457', 0]);

  // Auto LoRA trigger injection (selected = auto-active) + optional Hires Fix
  const hiresParams = drawingParameters({
    engine: 'mossyume', prompt: mossYumePrompt, width: 1344, height: 768, seed: 7,
    loras: [
      { name: 'moss/char.safetensors', strength: 0.85, trigger: '@DLSS5' },
      { name: 'moss/style.safetensors', strength: 0.55, trigger: 'remove piss filter' },
      { name: 'moss/detail.safetensors', strength: 0.4 },
    ],
    hiresFix: true, hiresScale: 1.35, hiresDenoise: 0.28, hiresSteps: 14,
  });
  assert(hiresParams.prompt.startsWith('@DLSS5, remove piss filter, '));
  assert.equal(injectLoraTriggers('safe, 1girl, solo, sunset', [{ trigger: 'shuiyue' }], 'anima'), 'safe, 1girl, solo, shuiyue, sunset');
  assert.equal(injectLoraTriggers('safe, 1girl, shuiyue, sunset', [{ trigger: 'shuiyue' }], 'anima'), 'safe, 1girl, shuiyue, sunset');

  const hiresGraph = drawingWorkflow(hiresParams);
  assert.equal(hiresGraph[491], undefined);
  assert.deepEqual(hiresGraph[456].inputs, { width: 1344, height: 768, batch_size: 1 });
  assert.deepEqual(hiresGraph[482].inputs, { model: ['451', 0], lora_name: 'moss/char.safetensors', strength_model: 0.85 });
  assert.deepEqual(hiresGraph[483].inputs, { model: ['482', 0], lora_name: 'moss/style.safetensors', strength_model: 0.55 });
  assert.deepEqual(hiresGraph[484].inputs, { model: ['483', 0], lora_name: 'moss/detail.safetensors', strength_model: 0.4 });
  assert.deepEqual(hiresGraph[458].inputs.model, ['484', 0]);
  assert.equal(hiresGraph[462].class_type, 'ImageScaleBy');
  assert.deepEqual(hiresGraph[462].inputs, { image: ['457', 0], upscale_method: 'lanczos', scale_by: 1.35 });
  assert.equal(hiresGraph[463].class_type, 'VAEEncode');
  assert.equal(hiresGraph[464].class_type, 'KSampler');
  assert.equal(hiresGraph[464].inputs.denoise, 0.28);
  assert.equal(hiresGraph[464].inputs.steps, 14);
  assert.deepEqual(hiresGraph[464].inputs.model, ['484', 0]);
  assert.equal(hiresGraph[465].class_type, 'VAEDecode');
  assert.deepEqual(hiresGraph[461].inputs.images, ['465', 0]);

  assert.throws(() => drawingParameters({
    engine: 'mossyume', prompt: mossYumePrompt,
    loras: [{ name: 'a.safetensors' }, { name: 'b.safetensors' }, { name: 'c.safetensors' }, { name: 'd.safetensors' }],
  }), /3 个/);
  assert.throws(() => drawingParameters({ engine: 'mossyume', prompt: mossYumePrompt, width: 830 }), /16 倍数/);
  for (const incompatible of ['Anima-3.8B-v1.1.safetensors', 'anima-aesthetic-v1.1.safetensors', '../MossYume_v01_int8_convrot.safetensors']) {
    assert.throws(() => drawingParameters({ engine: 'mossyume', prompt: mossYumePrompt, model: incompatible }), /兼容 MossYume/);
  }
});

test('Anima 3.8B v1.1 workflow wires Semantic Connector v2 positive, native CLIP negative, multi-LoRA, and optional Hires Fix', () => {
  const params = drawingParameters({
    engine: 'anima-3.8b', prompt: '1girl, solo, (@ask \\(askzy\\):1.05), painterly concept art.', width: 832, height: 1216, seed: 21,
    loras: [{ name: 'anima/char.safetensors', strength: 0.8 }],
    hiresFix: true,
  });
  const graph = drawingWorkflow(params);
  assert.equal(graph[451].class_type, 'Anima38BV2Loader');
  assert.deepEqual(graph[451].inputs, { model_name: ANIMA_38B_MODEL });
  assert.equal(graph[453].class_type, 'CLIPLoader');
  assert.deepEqual(graph[453].inputs, { clip_name: ANIMA_ENCODER, type: 'stable_diffusion', device: 'default' });
  assert.equal(graph[466].class_type, 'AnimaQwen35Loader');
  assert.deepEqual(graph[466].inputs, { qwen35_model: ANIMA_38B_ENCODER });
  assert.equal(graph[454].inputs.vae_name, ANIMA_VAE);
  assert.equal(graph[452].class_type, 'Anima38BV2Prompt');
  assert.deepEqual(graph[452].inputs, {
    model: ['451', 0], native_clip: ['453', 0], qwen35_clip: ['466', 0],
    prompt: '1girl, solo, (@ask \\(askzy\\):1.05), painterly concept art.',
  });
  assert.equal(graph[459].class_type, 'CLIPTextEncode');
  assert.deepEqual(graph[459].inputs, { clip: ['453', 0], text: ANIMA_DEFAULT_NEGATIVE });
  assert.doesNotMatch(graph[459].inputs.text, /nsfw|nude|explicit|safe|censored/i);
  assert.equal(graph[456].class_type, 'EmptySD3LatentImage');
  assert.equal(graph[458].inputs.steps, 32);
  assert.equal(graph[458].inputs.cfg, 4);
  assert.equal(graph[458].inputs.sampler_name, 'er_sde');
  assert.equal(graph[458].inputs.scheduler, 'beta');
  assert.deepEqual(graph[482].inputs, { model: ['451', 0], lora_name: 'anima/char.safetensors', strength_model: 0.8 });
  assert.deepEqual(graph[458].inputs.model, ['482', 0]);
  assert.equal(graph[491], undefined);
  assert.equal(graph[457].class_type, 'VAEDecode');
  assert.deepEqual(graph[462].inputs.image, ['457', 0]);
  assert.equal(graph[464].inputs.denoise, 0.28);
  assert.deepEqual(graph[461].inputs.images, ['465', 0]);

  assert.throws(() => drawingParameters({ engine: 'anima-3.8b', prompt: '1girl', model: 'anima-aesthetic-v1.1.safetensors' }), /兼容 Anima 3\.8B/);
  assert.throws(() => drawingParameters({ engine: 'anima-3.8b', prompt: '1girl', encoder: 'qwen_3_06b_base.safetensors' }), /Qwen3\.5-4B/);
});

test('unified workbench builds native Anima 2B Aesthetic (er_sde/beta) & Turbo workflows and guards 8GB pixel budget', () => {
  const aesthetic = drawingWorkflow(drawingParameters({
    engine: 'anima-aesthetic', prompt: '1girl, solo, sunset overpass.', width: 832, height: 1216, seed: 11,
  }));
  assert.equal(aesthetic[451].inputs.unet_name, ANIMA_MODELS.aesthetic);
  assert.deepEqual(aesthetic[453].inputs, { clip_name: ANIMA_ENCODER, type: 'stable_diffusion', device: 'cpu' });
  assert.equal(aesthetic[454].inputs.vae_name, ANIMA_VAE);
  assert.equal(aesthetic[456].class_type, 'EmptyLatentImage');
  assert.equal(aesthetic[458].inputs.steps, 32);
  assert.equal(aesthetic[458].inputs.cfg, 4);
  assert.equal(aesthetic[458].inputs.sampler_name, 'er_sde');
  assert.equal(aesthetic[458].inputs.scheduler, 'beta');
  assert.equal(aesthetic[459].inputs.text, ANIMA_DEFAULT_NEGATIVE);

  const turbo = drawingWorkflow(drawingParameters({
    engine: 'anima-turbo', prompt: '1girl, solo, rainy street.', width: 1344, height: 768, seed: 12,
  }));
  assert.equal(turbo[451].inputs.unet_name, ANIMA_MODELS.turbo);
  assert.equal(turbo[453].inputs.device, 'cpu');
  const replay = drawingWorkflow(drawingParameters({
    engine: 'anima-turbo', device: 'default', prompt: '1girl, solo, rainy street.', width: 1344, height: 768, seed: 12,
  }));
  assert.equal(replay[453].inputs.device, 'default');
  replay[453].inputs.device = 'cpu';
  assert.deepEqual(replay, turbo);
  assert.equal(turbo[458].inputs.steps, 10);
  assert.equal(turbo[458].inputs.cfg, 1);
  assert.equal(turbo[459].inputs.text, '');

  assert.throws(() => drawingParameters({ engine: 'anima-aesthetic', prompt: '1girl', width: 1600, height: 1600 }), /150 万/);
});

test('reference retrieval runs when requested and passes verified images to the final main model call', async () => {
  const imagePlan = '[FIND_IMAGES]\n{"query":"Arknights Endfield Arcane official design","character":"arcane_(arknights)"}';
  let calls = 0, visualCalls = 0;
  const current = mainModel('selected-model', '', () => {});
  current.generateRawData = async ({ prompt, systemPrompt }) => {
    if (calls === 1) assert.match(systemPrompt, /FIND_IMAGES/);
    if (calls === 2) {
      assert.equal(prompt[0].content.filter(part => part.type === 'image_url').length, 2);
      assert.doesNotMatch(systemPrompt, /FIND_IMAGES/);
    }
    return { choices: [{ message: { content: [searchReply, imagePlan, reportedDraft(arcanePrompt)][calls++] } }] };
  };
  const result = await writeDrawingPrompt(current, {
    engine: 'mossyume', description: namedRequest,
    search: async () => ({ provider: 'exa', results: descriptionSources }),
    async findImages(query) { visualCalls++; assert.equal(query.character, 'arcane_(arknights)'); return ['data:first', 'data:second']; },
  });
  assert.equal(visualCalls, 1);
  assert.equal(result.imageCount, 2);
  assert.deepEqual(result.issues, []);
});

test('public galleries preserve provenance, intersect booru tags, and fall back to Chrome independently', async () => {
  const calls = [], signal = AbortSignal.timeout(2000);
  const booru = 'https://danbooru.donmai.us/posts/123', pixiv = 'https://www.pixiv.net/artworks/123',
    safe = 'https://safebooru.org/index.php?page=post&s=view&id=789';
  const safeImage = 'https://safebooru.org/images/1/example.png';
  const post = { id: 123, rating: 'g', tag_string: 'arcane_(arknights) artist dark_outfit standing', file_url: 'https://cdn.donmai.us/original/a.jpg' };
  const service = createReferenceSources({
    search: {
      exa: { async search(query) { calls.push(['exa', query]); return { results: [{ url: 'https://example.net/artwork/ignored' }] }; } },
      chrome: { async search(query, signal, options) {
        calls.push(['chrome', options]);
        if (options.referenceSite === 'pixiv') return { results: [{ title: 'Role', url: pixiv, file: 'https://i.pximg.net/a.jpg' }] };
        return { results: [] };
      } },
    },
    async fetcher(url) {
      const host = new URL(url).hostname;
      if (host === 'danbooru.donmai.us') {
        assert.match(new URL(url).searchParams.get('tags'), /^arcane_\(arknights\) (?:artist|standing) rating:g$/);
        return Response.json([post, { ...post, id: 124, tag_string: 'arcane_(arknights) artist unrelated' }]);
      }
      assert.equal(host, 'safebooru.org');
      return Response.json([{ id: 789, rating: 's', tags: post.tag_string, file_url: safeImage }]);
    },
  });
  const results = await service.find({ query: 'Arcane', artist: 'artist', character: 'arcane_(arknights)', outfit: 'dark outfit', pose: 'standing' }, signal);
  assert.equal(results.find(group => group.site === 'danbooru').results.length, 1);
  assert.equal(results.find(group => group.site === 'danbooru').results[0].url, booru);
  assert.equal(results.find(group => group.site === 'safebooru').results[0].url, safe);
  assert.equal(results.find(group => group.site === 'pixiv').provider, 'Chrome');
  assert.equal(results.find(group => group.site === 'pixiv').results[0].url, pixiv);
  assert.equal(calls.filter(([provider]) => provider === 'exa').length, 2);
});

test('complex localized prompts resolve multilingual tags, Exa entity fallback, and Danbooru rating:s fallback', async () => {
  const signal = AbortSignal.timeout(2000);
  const multilingual = await planReferenceQuery({
    query: 'Jane Doe Zenless Zone Zero full body official art',
    subject: '简·杜', englishName: 'Jane Doe', japaneseName: 'ジェーン・ドゥ',
    work: '绝区零', englishWork: 'Zenless Zone Zero',
  }, {
    aliases: async () => [],
    characterTags: async key => key === 'jane_doe' ? ['jane_doe_(zenless_zone_zero)', 'jane_doe_(tf2)'] : [],
  }, signal);
  assert.deepEqual(multilingual.tags, ['jane_doe_(zenless_zone_zero)']);
  assert.equal(multilingual.pixiv, 'ジェーン・ドゥ');

  const exaCalls = [], danbooruQueries = [];
  const sources = createReferenceSources({
    search: {
      exa: {
        async search(query) {
          exaCalls.push(query);
          return {
            results: [{
              title: 'Jane Doe | Zenless Zone Zero Wiki | Fandom',
              url: 'https://zenless-zone-zero.fandom.com/wiki/Jane_Doe',
              snippet: 'Jane Doe (ジェーン・ドゥ / 简·杜) is an Agent in Zenless Zone Zero.',
            }],
          };
        },
      },
      chrome: { connected: false },
    },
    async fetcher(url) {
      const req = new URL(url);
      if (req.pathname === '/wiki_pages.json') return Response.json([]);
      if (req.pathname === '/tags.json') {
        const match = req.searchParams.get('search[name_matches]');
        return Response.json(match?.startsWith('jane_doe') ? [{ name: 'jane_doe_(zenless_zone_zero)' }] : []);
      }
      if (req.hostname === 'danbooru.donmai.us' && req.pathname === '/posts.json') {
        const tags = req.searchParams.get('tags');
        danbooruQueries.push(tags);
        if (tags.includes('rating:g')) return Response.json([]);
        return Response.json([{
          id: 98765, rating: 's', tag_string: 'jane_doe_(zenless_zone_zero) solo full_body official_art',
          tag_string_character: 'jane_doe_(zenless_zone_zero)',
          file_url: 'https://cdn.donmai.us/original/jane.jpg',
        }]);
      }
      return Response.json([]);
    },
  });
  const [group] = await sources.find({
    query: '绘制一张绝区零干员 简 的R18图片，环境是在卧室内，氛围暧昧，角色跪姿，俯视视角',
    sites: ['danbooru'], chrome: false,
  }, signal);
  assert.equal(exaCalls.length, 1);
  assert.equal(group.results.length, 1);
  assert.equal(group.results[0].url, 'https://danbooru.donmai.us/posts/98765');
  assert(danbooruQueries.some(q => q === 'jane_doe_(zenless_zone_zero) rating:g'));
  assert(danbooruQueries.some(q => q === 'jane_doe_(zenless_zone_zero) rating:s'));
});

function examplePng() {
  const chunk = (type, payload) => {
    const size = Buffer.alloc(4), name = Buffer.from(type), signature = Buffer.alloc(4);
    size.writeUInt32BE(payload.length);
    signature.writeUInt32BE(crc32(Buffer.concat([name, payload])));
    return Buffer.concat([size, name, payload, signature]);
  };
  const size = Buffer.alloc(13);
  size.writeUInt32BE(64, 0); size.writeUInt32BE(96, 4); size[8] = 8; size[9] = 2;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', size),
    chunk('IDAT', deflateSync(Buffer.alloc(96 * (64 * 3 + 1)))), chunk('IEND', Buffer.alloc(0))]);
}

test('confirmed Drawing save writes PNG to output/Drawing and registers exact recipe', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tavern-drawing-save-fixture-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const png = examplePng(), source = path.join(root, 'web'), db = path.join(root, 'workspace.json');
  const store = new WorkspaceStore(db), id = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const recipe = { engine: 'mossyume', workflow: 'moss', width: 64, height: 96, model: MOSSYUME_MODEL, seed: 42 };
  const request = { root, source, id, png, recipe, addMedia: input => store.addMedia(input) };
  const result = await saveDrawingImage(request);
  assert.equal(result.saved, true);
  assert.equal(result.file, 'Drawing/drawing-' + id + '.png');
  assert.deepEqual(await readFile(path.join(root, 'ComfyUI_windows_portable/ComfyUI/output', result.file)), png);
  assert.deepEqual(await readFile(path.join(source, result.mediaUrl.slice(1))), png);
  const published = new WorkspaceStore(db).data.media;
  assert.equal(published[0].origin.name, '绘图');
  assert.equal(published[0].recipe.model, MOSSYUME_MODEL);
  await saveDrawingImage(request);
  assert.equal(new WorkspaceStore(db).data.media.length, 1);
});

test('global cleanup scans tavern-kit/data/drawing-references and Drawing staging temp files', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tavern-cleanup-fixture-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const folders = {
    logs: path.join(root, 'logs'),
    preview: path.join(root, 'ComfyUI_windows_portable/ComfyUI/temp'),
    references: path.join(root, DRAWING_REFERENCE_DIR),
  };
  for (const folder of Object.values(folders)) await mkdir(folder, { recursive: true });
  const old = new Date('2025-01-01'), time = () => new Date('2025-02-01').getTime();
  const active = 'b'.repeat(64) + '.png', loose = 'a'.repeat(64) + '.png';
  const fixture = {
    logs: ['qq-20250101-000000.out.log', 'qq-20250102-000000.out.log', 'qq-20250103-000000.err.log', 'managed-processes.json'],
    preview: ['active.png', 'expired.png'], references: [active, loose],
  };
  for (const [group, names] of Object.entries(fixture)) for (const name of names) {
    const file = path.join(folders[group], name); await writeFile(file, name); await utimes(file, old, old);
  }
  const use = { preview: new Set(['active.png']), references: new Set([active]) };
  const cleanup = createGlobalCleanup({ root, source: path.join(root, 'web'), now: time, getProtected: () => use });
  const found = (await cleanup.scan()).files;
  assert.deepEqual(new Set(found.map(row => row.name)), new Set(['qq-20250101-000000.out.log', 'expired.png', loose]));
  use.references.add(loose);
  const result = await cleanup.remove(found.map(row => row.id));
  assert.equal(result.removed, 2);
  assert.equal(result.skipped.length, 1);
  assert.equal((await cleanup.scan()).total, 0);
});

test('verified Chrome assets stay usable through selection and survive service reloads', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tavern-drawing-reference-fixture-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const png = examplePng(), data = 'data:image/png;base64,' + png.toString('base64');
  const row = { url: 'https://danbooru.donmai.us/posts/123', file: 'https://cdn.donmai.us/original/image.png',
    preview: 'https://cdn.donmai.us/720x720/preview.png', title: 'Source', site: 'danbooru' };
  let chromeReads = 0;
  const chrome = { connected: true, access: { danbooru: true }, async search(query, signal, opts) {
    chromeReads++; assert.equal(opts.asset, true); assert.equal(opts.url, row.preview); return { image: data };
  } };
  const service = createReferenceLibrary({ root, search: { chrome }, sources: { find: async () => [{ site: 'danbooru', results: [row] }] },
    fetcher: async () => new Response('', { status: 403 }) });
  const signal = AbortSignal.timeout(2000);
  const [group] = await service.find({ query: 'Example' }, signal);
  assert.equal(group.results[0].via, 'Chrome');
  const selected = await service.select(group.results[0].key, signal);
  assert.equal(chromeReads, 1);
  assert.equal((await service.local({ data, title: 'same bytes' })).id, selected.id);
  const reopened = createReferenceLibrary({ root, search: {} });
  assert.deepEqual((await reopened.file(selected.id)).bytes, png);
  await assert.rejects(reopened.file('../image.png'), /编号无效/);
});

test('Drawing service decodes ComfyUI native preview frames and reads actual PNG dimensions', () => {
  const bytes = Buffer.from('89504e470d0a1a0a0000000d4948445200000340000004c0', 'hex');
  assert.deepEqual(pngSize(bytes), { width: 832, height: 1216 });
  assert.throws(() => pngSize(Buffer.alloc(24)), /PNG/);
  const id = 'native-job', metadata = Buffer.from(JSON.stringify({ prompt_id: id, image_type: 'image/png' }));
  const header = Buffer.alloc(8); header.writeUInt32BE(4); header.writeUInt32BE(metadata.length, 4);
  const frame = Buffer.concat([header, metadata, bytes]);
  assert.deepEqual(nativePreview(frame, id), { type: 'image/png', bytes });
  assert.equal(nativePreview(frame, 'another-job'), undefined);
});

test('both Chat/QQ Anima 2B profiles receive engine-specific motif, 6-slot outfit-yield, and adult R18 rules', async () => {
  for (const [mode, workflow, specificRule] of [
    ['preview', 'Anima-Turbo', /65 至 125[\s\S]*score_7/],
    ['quality', 'Anima-Aesthetic', /90 至 155[\s\S]*省去 score_\*/],
  ]) {
    const answer = '1girl, solo, explicit, warm bedroom. Soft amber bedside lamp highlights clean skin.';
    let calls = 0;
    const current = mainModel('current-provider-model', answer, ({ systemPrompt, prompt }) => {
      calls++;
      for (const rule of [/Gelbooru/, specificRule, /画风 LoRA/, /单母题统筹/, /服装冲突让位/, /explicit/, /(?:不要|绝不)写 safe/]) {
        assert.match(systemPrompt, rule);
      }
      const details = JSON.parse(prompt[0].content);
      assert(details.当前工作流.startsWith(workflow));
      assert.equal(details.已有正向前缀, 'masterpiece, best quality');
    });
    const draft = await writeDrawingPrompt(current, { mode, description: '画一张卧室里的成人亲密场景', prefix: 'masterpiece, best quality', aspect: '832×1216' });
    assert.equal(draft.text, answer);
    assert.equal(draft.model, 'current-provider-model');
    assert.equal(calls, 1);
  }
});

test('Chat/QQ Anima 2B executor submits main-model prompts strictly to 2B Anima workflows', async t => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'tavern-anima-draft-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const workflowDir = path.join(temp, 'SillyTavern/data/default-user/user/workflows');
  await mkdir(workflowDir, { recursive: true });
  const fixturePath = name => new URL('../../../SillyTavern/data/default-user/user/workflows/' + name, import.meta.url);
  for (const name of ['anima-preview.json', 'anima-quality.json']) await copyFile(fixturePath(name), path.join(workflowDir, name));
  const graphs = [];
  const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000340000004c0', 'hex');
  const executor = createExecutors({ root: temp, fetcher: async (url, options) => {
    const { port, pathname } = new URL(url);
    if (port === '9880' && pathname === '/unload') return Response.json({});
    assert.equal(port, '8188');
    if (pathname === '/prompt') {
      graphs.push(JSON.parse(options.body).prompt);
      return Response.json({ prompt_id: 'drawing' });
    }
    if (pathname === '/history/drawing') return Response.json({ drawing: { outputs: { 9: { images: [{ filename: 'fixture.png', type: 'output' }] } } } });
    assert.equal(pathname, '/view');
    return new Response(png);
  } });
  const context = { channel: 'web', config: { imageMode: 'preview', image: { prefix: 'safe' } } };
  for (const mode of ['preview', 'quality']) {
    const text = '1girl, solo, cafe. A woman warms her hands on a cup.';
    const result = await executor.image({ prompt: text, mode, seed: 3 }, context, { phase() {}, signal: AbortSignal.timeout(4000) });
    assert.equal(result.artifact.recipe.prompt, text);
    assert.equal(graphs.at(-1)[4].inputs.text, 'safe, ' + text);
  }
  assert.match(graphs[0][1].inputs.unet_name, /turbo/);
  assert.match(graphs[1][1].inputs.unet_name, /aesthetic/);

  const contextText = sceneFromChat(
    [{ name: '白龙姐姐', is_system: false, mes: '雨停后茶室的灯还亮着。' }],
    { name: '白龙姐姐', description: '长白发与白玫瑰发饰。', scenario: '雾气缭绕的高山霜庭茶室，木格花窗外可见远峰。' },
  );
  assert.match(contextText, /角色资料[\s\S]*白龙姐姐/);
  assert.match(contextText, /高山霜庭茶室/);
});

test('Chrome reference jobs preserve ordered protocol and standard text search shape', async () => {
  const socket = new EventEmitter(), sent = [];
  socket.readyState = 1;
  socket.send = value => sent.push(JSON.parse(value));
  const broker = new SearchBroker();
  broker.attach(socket);
  socket.emit('message', JSON.stringify({ type: 'hello', pageReader: true, referenceReader: true }));
  const requested = broker.search('参考图', undefined, { url: 'https://www.pixiv.net/tags/test/artworks', referenceSite: 'pixiv' });
  const first = sent.at(-1);
  assert.equal(first.referenceSite, 'pixiv');
  socket.emit('message', JSON.stringify({ type: 'result', id: first.id, results: [{ url: 'https://www.pixiv.net/artworks/123', file: 'https://i.pximg.net/1.png' }] }));
  assert.equal((await requested).results[0].file, 'https://i.pximg.net/1.png');
});

test('local K2-Editorial library indexes 560 motifs, 2432 characters, 113 outfits, safe thumbs, and feeds Chat/QQ 2B agent', async t => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
  const k2Dir = path.join(root, 'tavern-kit', 'data', 'k2-editorial');
  const lib = createK2Library({ dir: k2Dir });
  const info = lib.meta();
  assert.equal(info.available, true);
  assert(info.motifs >= 550);
  assert(info.characters >= 2400);
  assert(info.outfits >= 100);

  const nightMotifs = lib.searchMotifs({ q: '夜', limit: 6 });
  assert(nightMotifs.total > 0);
  const digest = lib.getMotif('k2x_still_section');
  assert(digest && digest.digest.length > 100);
  assert.doesNotMatch(digest.digest, /\bHatsune Miku\b/i);
  assert.match(formatMotifRule('auto', '832×1216', digest), /已选本地扩展母题[\s\S]*静谧切片/);

  const ganyuHits = lib.matchText('帮我画一张原神甘雨在暖灯卧室里的R18图');
  assert.equal(ganyuHits[0]?.booruTag, 'ganyu_(genshin_impact)');
  assert.match(ganyuHits[0].slots.upper, /qipao/i);
  assert.match(ganyuHits[0].slots.legsShoes, /pantyhose/i);
  assert.match(ganyuHits[0].slots.accessories, /goat horns/i);
  assert.deepEqual(lib.matchText('画一个雨夜霓虹街景里的原创黑发女孩'), []);

  const zzzHits = lib.matchText('绝区零的艾莲和简');
  assert.deepEqual(zzzHits.map(c => c.name).sort(), ['简', '艾莲'].sort());

  assert(lib.thumbFile('motif', 'k2x_still_section')?.file.endsWith('.webp'));
  assert(lib.thumbFile('char', 'k2:ganyu_(genshin_impact)')?.file.endsWith('.webp'));
  assert.equal(lib.thumbFile('motif', '../LICENSE'), null);
  assert.equal(lib.thumbFile('char', '../../settings.json'), null);

  const outfit = lib.searchOutfits({ limit: 1 }).items[0];
  assert.match(formatOutfitSelection(outfit), /已选本地换装参考/);

  let seenPrompt = '';
  const current = mainModel('selected-model', mossYumePrompt, ({ systemPrompt }) => { seenPrompt = systemPrompt; });
  await writeDrawingPrompt(current, {
    engine: 'mossyume',
    customMotif: digest,
    selectedOutfit: outfit,
    archiveCharacters: ganyuHits,
    aspect: '832×1216',
    description: '画一张甘雨穿着换装的竖图',
  });
  assert.match(seenPrompt, /已选本地扩展母题/);
  assert.match(seenPrompt, /已选本地换装参考/);
  assert.match(seenPrompt, /ganyu_\(genshin_impact\)/);

  // Verify Chat/QQ 2B Agent automatically receives matched local 2432-library characters
  const context = { key: 'k2-agent-test', channel: 'qq', state: { runs: [] }, origin: { chatId: 'qq-1', name: '原神群' }, config: { imageMode: 'quality', image: { prefix: '' } } };
  const agent = createAgentService({
    root, tasks: new TaskHub(), workspace: { async addMedia() {} }, characterArchive: { matchText: text => lib.matchText(text) },
    resolveContext: () => context,
    executors: { search: async () => ({ sources: [] }), image: async () => ({ artifact: null }), speech: async () => ({ artifact: null }) },
  });
  t.after(() => agent.close());
  const planned = await agent.invoke(context, 'tavern_plan', { steps: ['image'], goal: '给原神的甘雨画一张便服配图' }, 'plan-1');
  assert.equal(planned.image.archiveCharacters?.[0]?.booruTag, 'ganyu_(genshin_impact)');
  assert.match(planned.skills.find(s => s.name === 'tavern-image').text, /archiveCharacters/);
});

function makeFakeSafetensors(metadata = {}, tensorKeys = []) {
  const body = { __metadata__: metadata };
  for (const key of tensorKeys) body[key] = { dtype: 'BF16', shape: [1], data_offsets: [0, 2] };
  const json = Buffer.from(JSON.stringify(body), 'utf8');
  const len = Buffer.alloc(8);
  len.writeBigUInt64LE(BigInt(json.length), 0);
  return Buffer.concat([len, json, Buffer.alloc(4)]);
}

test('motif scene-override law strips cistern/apparatus when user gives explicit venue, and validator stays non-blocking on soft warnings', async () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
  const lib = createK2Library({ dir: path.join(root, 'tavern-kit', 'data', 'k2-editorial') });
  const stillSection = lib.getMotif('k2x_still_section');
  assert.equal(userHasExplicitScene('诀穿调酒师服站在暖灯酒吧吧台后面'), true);
  assert.equal(userHasExplicitScene('帮我画一张银发少女特写'), false);

  const overridden = formatMotifRule('auto', '832×1216', stillSection, '诀穿调酒师服站在暖灯酒吧吧台后面');
  assert.match(overridden, /母题场景优先律（铁律）/);
  assert.doesNotMatch(overridden, /空间与纵深/);
  assert.doesNotMatch(overridden, /cistern|valve|weir/i);

  const fullMotif = formatMotifRule('auto', '832×1216', stillSection, '帮我画一张银发少女特写');
  assert.match(fullMotif, /空间与纵深/);

  // Non-blocking validator: paraphrases satisfy character checks; soft warnings do not populate blocking[]
  const paraphrased = 'Semi-realistic anime concept art of Arcane tending a bar, her silver-white high ponytail secured with a thin red cord and a delicate crimson forehead mark between her brows.';
  const split = splitDrawingPromptIssues(paraphrased, {
    engine: 'mossyume',
    characters: [{ name: 'Arcane', features: ['narrow vermilion forehead mark', 'fine red hair cord'] }],
  });
  assert.deepEqual(split.blocking, []);
  assert.deepEqual(split.warnings, []);

  const withLegacyHeader = splitDrawingPromptIssues('fusal style.\n[Subject] A girl', { engine: 'mossyume' });
  assert.equal(withLegacyHeader.blocking.length, 1);

  const withMissingFeature = splitDrawingPromptIssues('Semi-realistic anime girl standing in a cafe.', {
    engine: 'mossyume',
    characters: [{ name: 'Arcane', features: ['twin feather ornaments'] }],
  });
  assert.deepEqual(withMissingFeature.blocking, []);
  assert.equal(withMissingFeature.warnings.length, 1);

  // Active LoRAs inject trigger guidance into prompt drafting
  let seenSystem = '';
  const current = mainModel('selected-model', paraphrased, ({ systemPrompt }) => { seenSystem = systemPrompt; });
  await writeDrawingPrompt(current, {
    engine: 'mossyume',
    description: '诀在暖灯酒吧吧台调酒',
    activeLoras: [{ name: 'moss/arcane.safetensors', alias: '诀锁脸', kind: 'character', trigger: 'arcane_endfield', strength: 0.8 }],
  });
  assert.match(seenSystem, /当前已挂载本机 LoRA/);
  assert.match(seenSystem, /arcane_endfield/);
  assert.match(formatActiveLoras([{ name: 'style.safetensors', kind: 'style', trigger: 'pastel_style', strength: 0.55 }]), /画风 LoRA/);
});

test('local LoRA catalog scans safetensors headers, guards ModelScope-only URLs, and injects bound Anima LoRA into Chat/QQ 2B', async t => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'tavern-lora-catalog-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const mDir = path.join(temp, 'ComfyUI_windows_portable/ComfyUI/models/loras/moss');
  const aDir = path.join(temp, 'ComfyUI_windows_portable/ComfyUI/models/loras/anima');
  await mkdir(mDir, { recursive: true });
  await mkdir(aDir, { recursive: true });

  const mossFile = path.join(mDir, 'arcane_moss.safetensors');
  const animaFile = path.join(aDir, 'bailong_anima.safetensors');
  await writeFile(mossFile, makeFakeSafetensors({
    'modelspec.trigger_phrase': 'arcane_endfield',
    ss_base_model_version: 'mossyume',
  }, ['shared_block_modulation.0.lora_down.weight']));
  await writeFile(animaFile, makeFakeSafetensors({
    ss_tag_frequency: JSON.stringify({ set1: { '1girl': 50, 'bailong_sister': 48, 'white_dragon_horns': 30 } }),
  }, ['net.blocks.0.cross_attn.lora_up.weight']));
  await writeFile(path.join(aDir, 'bailong_anima.png'), examplePng());

  assert(readSafetensorsHeader(mossFile)?.keys.includes('shared_block_modulation.0.lora_down.weight'));

  const catalog = createLoraCatalog({ root: temp, storeFile: path.join(temp, 'loras.json') });
  const listed = catalog.list();
  const byKey = new Map(listed.loras.map(item => [item.key, item]));
  assert.equal(byKey.get('moss/arcane_moss.safetensors').family, 'moss');
  assert.equal(byKey.get('moss/arcane_moss.safetensors').trigger, 'arcane_endfield');
  assert.equal(byKey.get('anima/bailong_anima.safetensors').family, 'anima');
  assert.equal(byKey.get('anima/bailong_anima.safetensors').hasThumb, true);
  assert.match(byKey.get('anima/bailong_anima.safetensors').trigger, /bailong_sister/);
  assert(catalog.thumbFile('anima/bailong_anima.safetensors')?.file.endsWith('.png'));

  const updated = catalog.updateMeta({ key: 'moss/arcane_moss.safetensors', alias: '诀 · 锁脸', kind: 'character', defaultStrength: 0.78 });
  assert.equal(updated.alias, '诀 · 锁脸');
  assert.equal(updated.defaultStrength, 0.78);

  // Reject non-ModelScope hosts to protect proxy traffic
  await assert.rejects(catalog.importFromModelScope({ url: 'https://civitai.com/api/download/models/123' }), /modelscope\.cn/);
  await assert.rejects(catalog.importFromModelScope({ url: 'https://huggingface.co/foo/bar/resolve/main/a.safetensors' }), /modelscope\.cn/);

  // Chat 2B binding refuses MossYume LoRA and accepts Anima LoRA
  assert.throws(() => catalog.bindChatCharacter({ avatar: 'bailong.png', name: 'moss/arcane_moss.safetensors' }), /Anima/);
  const bound = catalog.bindChatCharacter({ avatar: 'bailong.png', name: 'anima/bailong_anima.safetensors', strength: 0.8 });
  assert.equal(bound.binding.strength, 0.8);
  assert.equal(catalog.getChatBinding('bailong.png')?.key, 'anima/bailong_anima.safetensors');

  // Verify executors.image injects LoraLoaderModelOnly node 900 when role has bound Anima LoRA
  const workflowDir = path.join(temp, 'SillyTavern/data/default-user/user/workflows');
  await mkdir(workflowDir, { recursive: true });
  const fixturePath = name => new URL('../../../SillyTavern/data/default-user/user/workflows/' + name, import.meta.url);
  await copyFile(fixturePath('anima-quality.json'), path.join(workflowDir, 'anima-quality.json'));
  const submitted = [];
  const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000340000004c0', 'hex');
  const executor = createExecutors({ root: temp, loraCatalog: catalog, fetcher: async (url, options) => {
    const { port, pathname } = new URL(url);
    if (port === '9880') return Response.json({});
    if (pathname === '/prompt') { submitted.push(JSON.parse(options.body).prompt); return Response.json({ prompt_id: 'lora-run' }); }
    if (pathname === '/history/lora-run') return Response.json({ 'lora-run': { outputs: { 9: { images: [{ filename: 'out.png', type: 'output' }] } } } });
    return new Response(png);
  } });
  const chatCtx = { channel: 'web', origin: { avatar: 'bailong.png' }, config: { imageMode: 'quality', image: { prefix: '' } } };
  await executor.image({ prompt: 'bailong_sister, 1girl, solo', mode: 'quality', seed: 9 }, chatCtx, { phase() {}, signal: AbortSignal.timeout(4000) });
  assert.equal(submitted[0][900].class_type, 'LoraLoaderModelOnly');
  assert.equal(submitted[0][900].inputs.strength_model, 0.8);
  assert.deepEqual(submitted[0][7].inputs.model, ['900', 0]);

  // Verify tavern_plan exposes boundLora for that character
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
  const agent = createAgentService({
    root: repoRoot, tasks: new TaskHub(), workspace: { async addMedia() {} }, loraCatalog: catalog,
    resolveContext: () => ({ ...chatCtx, key: 'lora-agent', state: { runs: [] } }),
    executors: { search: async () => ({ sources: [] }), image: async () => ({ artifact: null }), speech: async () => ({ artifact: null }) },
  });
  t.after(() => agent.close());
  const plan = await agent.invoke({ ...chatCtx, key: 'lora-agent', state: { runs: [] } }, 'tavern_plan', { steps: ['image'], goal: '给我画一张图' }, 'p-lora');
  assert.equal(plan.image.boundLora?.name.replaceAll('\\', '/'), 'anima/bailong_anima.safetensors');
  assert.match(plan.image.boundLora?.trigger || '', /bailong_sister/);
  assert.match(plan.skills.find(s => s.name === 'tavern-image').text, /boundLora/);
});

test('Krea 2 workflow builds native ComfyUI graphs (Turbo ConditioningZeroOut & Raw CFG), allows 24k prompts, and checks encoders', async () => {
  const longPrompt = 'Editorial architectural portrait in soft white chalk light, ' + 'layered limestone corridor with delicate directional shadows and tactile linen drapery. '.repeat(200);
  assert(longPrompt.length > 14000 && longPrompt.length < 24000);

  const turboParams = drawingParameters({
    engine: 'krea2-turbo',
    prompt: longPrompt,
    hiresFix: true,
    loras: [{ name: 'krea2/krea2_softwatercolor.safetensors', strength: 1.0, trigger: 'art deco watercolor style' }],
  });
  assert.equal(turboParams.family, 'krea2');
  assert.equal(turboParams.steps, 8);
  assert.equal(turboParams.cfg, 1);
  assert.equal(turboParams.device, 'cpu');
  assert.equal(turboParams.hiresFix, false);
  assert.match(turboParams.prompt, /^art deco watercolor style,/);

  const turboGraph = drawingWorkflow(turboParams);
  assert.equal(turboGraph[451].class_type, 'UNETLoader');
  assert.equal(turboGraph[451].inputs.unet_name, 'krea2_turbo_int8_convrot.safetensors');
  assert.equal(turboGraph[453].class_type, 'CLIPLoader');
  assert.equal(turboGraph[453].inputs.type, 'krea2');
  assert.equal(turboGraph[453].inputs.device, 'cpu');
  assert.equal(turboGraph[454].inputs.vae_name, 'qwen_image_vae.safetensors');
  assert.equal(turboGraph[459].class_type, 'ConditioningZeroOut');
  assert.equal(turboGraph[456].class_type, 'EmptyLatentImage');
  assert.equal(turboGraph[482].class_type, 'LoraLoaderModelOnly');
  assert.deepEqual(turboGraph[458].inputs.model, ['482', 0]);

  const rawParams = drawingParameters({ engine: 'krea2-raw', prompt: 'An editorial still life of brushed steel and alabaster.', hiresFix: true });
  assert.equal(rawParams.steps, 28);
  assert.equal(rawParams.cfg, 4);
  assert.equal(rawParams.hiresFix, true);
  const rawGraph = drawingWorkflow(rawParams);
  assert.equal(rawGraph[459].class_type, 'CLIPTextEncode');
  assert.equal(rawGraph[464].class_type, 'KSampler');

  const enc = await kreaInventory(['krea2_turbo_int8_convrot.safetensors', 'krea2_raw_int8_convrot.safetensors']);
  assert.equal(enc.krea2NativeReady, true);
  assert.deepEqual(enc.missingKrea2Turbo, []);
  assert.deepEqual(enc.missingKrea2Raw, []);
});

function kreaInventory(files) {
  const svc = createDrawingService({
    tasks: new TaskHub(),
    publish() {},
    root: os.tmpdir(),
    source: () => 'custom',
    addMedia: async () => {},
    signal: new AbortController().signal,
    fetcher: async () => Response.json({
      UNETLoader: { input: { required: { unet_name: [files] } } },
      CLIPLoader: { input: { required: { clip_name: [['qwen3vl_4b_fp8_scaled.safetensors']], type: [['stable_diffusion', 'moss_image', 'krea2']] } } },
      VAELoader: { input: { required: { vae_name: [['qwen_image_vae.safetensors']] } } },
      LoraLoaderModelOnly: { input: { required: { lora_name: [[]] } } },
      EmptyFlux2LatentImage: {},
      EmptySD3LatentImage: {},
      ConditioningZeroOut: {},
    }),
  });
  return svc.encoders();
}

test('Krea 2 rejects cross-tier or ambiguous recipes, preserves explicit custom choices and uses CFG for negatives', () => {
  for (const [engine, other] of [['krea2-turbo', 'raw'], ['krea2-raw', 'turbo']]) {
    const options = { engine, prompt: 'A blue porcelain vase.', negativePrompt: 'watermark' };
    for (const marker of [other.toUpperCase(), other + '2', 'turbo_raw']) {
      assert.throws(() => drawingParameters({ ...options, model: 'krea2-' + marker + '.safetensors' }), /档位不匹配/);
    }
    const model = other + '/krea2_draw.safetensors';
    const params = drawingParameters({ ...options, model, cfg: 1 });
    assert.equal(drawingParameters(params).model, model);
    assert.equal(drawingWorkflow(params)[459].class_type, 'ConditioningZeroOut');
    assert.equal(drawingWorkflow(drawingParameters({ ...options, cfg: 2 }))[459].inputs.text, 'watermark');
  }
});

test('Krea 2 single-tier inventory reports the missing tier separately from custom checkpoints', async () => {
  for (const [tier, other] of [['Turbo', 'Raw'], ['Raw', 'Turbo']]) {
    const weight = other + '/krea2_' + tier + '.safetensors';
    const custom = 'krea2_custom.safetensors';
    const inventory = await kreaInventory([weight, custom, 'krea2_turbo_raw.safetensors']);
    assert.deepEqual(inventory['krea2' + tier + 'Models'], [weight]);
    assert.deepEqual(inventory['krea2' + other + 'Models'], []);
    assert.deepEqual(inventory.krea2CustomModels, [custom]);
    assert.deepEqual(inventory['missingKrea2' + tier], []);
    assert.equal(inventory['missingKrea2' + other].length, 1);
  }
});

test('K2-Editorial long-form assembler, Krea 2 prompt rules, validator, and krea2 LoRA catalog work end-to-end', async t => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
  const lib = createK2Library({ dir: path.join(root, 'tavern-kit', 'data', 'k2-editorial') });
  const chars = lib.searchCharacters({ q: '甘雨', limit: 1 }).items;
  const outfits = lib.searchOutfits({ limit: 1 }).items;
  assert(chars.length >= 1 && outfits.length >= 1);

  const assembledFull = lib.assembleK2Prompt({
    motifId: 'k2x_still_section',
    characterIds: [chars[0].id],
    outfitId: outfits[0].id,
    aspect: 'landscape',
    density: 'full',
  });
  assert(assembledFull.wordCount >= 400, `expected long K2 prompt, got ${assembledFull.wordCount} words`);
  assert.doesNotMatch(assembledFull.prompt, /\bHatsune Miku\b/i);
  assert.match(assembledFull.prompt, /16:9 horizontal/i);
  assert.match(assembledFull.prompt, /pure imagery only/i);

  const assembledCompact = lib.assembleK2Prompt({
    motifId: 'k2x_still_section',
    characterIds: [chars[0].id],
    density: 'compact',
  });
  assert(assembledCompact.wordCount < assembledFull.wordCount);

  // Krea 2 validator accepts 1,200-word natural prose without 190-word warning, and warns on @artist / score_ pollution
  const cleanSplit = splitDrawingPromptIssues(assembledFull.prompt, { engine: 'krea2-turbo', hasCustomMotif: true });
  assert.deepEqual(cleanSplit.blocking, []);
  assert.equal(cleanSplit.warnings.some(w => /130–190/.test(w)), false);

  const pollutedSplit = splitDrawingPromptIssues('score_7, @ask (askzy), (masterpiece:1.2), 1girl standing in sunlight.', { engine: 'krea2-turbo' });
  assert.deepEqual(pollutedSplit.blocking, []);
  assert.equal(pollutedSplit.warnings.some(w => /Krea 2 特化提醒/.test(w)), true);

  // Krea 2 prompt drafting uses Krea 2 natural prose rules rather than D-image @ask/@lm7 anchors
  let seenSystem = '';
  const current = mainModel('selected-model', 'A luminous architectural photograph of a young woman standing in chalk-white gallery light.', ({ systemPrompt }) => { seenSystem = systemPrompt; });
  await writeDrawingPrompt(current, {
    engine: 'krea2-turbo',
    description: '银发少女站在白垩光美术馆长廊中',
    customMotif: lib.getMotif('k2x_still_section'),
  });
  assert.match(seenSystem, /Krea 2 Turbo/);
  assert.match(seenSystem, /Krea 2 白垩光母题原生展开/);

  // LoRA catalog recognizes krea2 family and official style trigger words
  const temp = await mkdtemp(path.join(os.tmpdir(), 'tavern-krea2-lora-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const kDir = path.join(temp, 'ComfyUI_windows_portable/ComfyUI/models/loras/krea2');
  await mkdir(kDir, { recursive: true });
  await writeFile(path.join(kDir, 'krea2_softwatercolor.safetensors'), makeFakeSafetensors({}, ['layerwise_blocks.0.attn.wq.lora_down.weight']));
  const catalog = createLoraCatalog({ root: temp, storeFile: path.join(temp, 'loras.json') });
  const item = catalog.list().loras.find(row => row.key === 'krea2/krea2_softwatercolor.safetensors');
  assert.equal(item.family, 'krea2');
  assert.equal(item.kind, 'style');
  assert.equal(item.trigger, 'art deco watercolor style');
  assert.equal(item.defaultStrength, 1);
});

test('Drawing conflict engine covers R18, outfit swap, style guardrail (preserving tuned D-style), Krea 2 syntax, multi-char, scene, params, and aspect', async t => {
  const sampleArchive = [{
    name: '甘雨',
    englishName: 'Ganyu',
    booruTag: 'ganyu_(genshin_impact)',
    slots: {
      identity: '1girl, horns, blue hair, slender',
      hairEyes: 'long light blue hair, magenta eyes, black goat horns',
      upper: 'black bodysuit, white apron dress, detached white sleeves',
      lower: 'short split skirt, red waist rope',
      legsShoes: 'black pantyhose, gold-trimmed white heels',
      accessories: 'gold neck bell, red hair ornament, thigh strap, gloves',
    },
  }];

  // 1. Tuned D-style semi-impasto baseline: normal SFW/canon prompt MUST produce zero conflicts
  const normalDStyle = '@ask, @lm7, @liduke, semi-impasto painterly illustration, soft colored lineart, dry-brush gouache texture, 1girl, ganyu_(genshin_impact), long light blue hair, magenta eyes, black goat horns, black bodysuit, white apron dress, warm sunlit courtyard.';
  const normalReport = analyzeDrawingConflicts({
    prompt: normalDStyle,
    negativePrompt: MOSSYUME_DEFAULT_NEGATIVE,
    userText: '画甘雨在庭院里喝茶',
    engine: 'mossyume',
    archiveCharacters: sampleArchive,
    width: 832, height: 1216, steps: 30, cfg: 4.0,
  });
  assert.equal(normalReport.intent.mode, 'canon');
  assert.deepEqual(normalReport.blocking, []);
  assert.deepEqual(normalReport.conflicts, []);

  // 2. D-style guardrail catches accidental style drift & restores semi-impasto anchors on 1 click
  const drifted = analyzeDrawingConflicts({
    prompt: '1girl, 3d render, flat cel shading, glossy plastic skin, standing in a garden.',
    negativePrompt: MOSSYUME_DEFAULT_NEGATIVE,
    userText: '画一个少女站在花园里',
    engine: 'mossyume',
  });
  const driftConflict = drifted.conflicts.find(c => c.id === 'style-guard-drift');
  assert(driftConflict, 'expected D-style drift guardrail warning');
  const restored = applyConflictQuickFix({ prompt: '1girl, 3d render, flat cel shading, glossy plastic skin, standing in a garden.', conflict: driftConflict, action: driftConflict.actions[0] });
  assert.equal(restored.changed, true);
  assert.doesNotMatch(restored.prompt, /3d render|flat cel shading|glossy plastic skin/i);
  assert.match(restored.prompt, /@ask, @lm7, @liduke, semi-impasto/i);

  // 3. Explicit alt-style request suppresses D-style guardrail and flags negative prompt clash instead
  const altStyle = analyzeDrawingConflicts({
    prompt: '1girl, flat cel shading, anime screenshot, bright park.',
    negativePrompt: MOSSYUME_DEFAULT_NEGATIVE,
    userText: '改成平涂赛璐璐画风，不要半厚涂',
    engine: 'mossyume',
  });
  assert.equal(altStyle.conflicts.some(c => c.id === 'style-guard-drift'), false);
  const altNegClash = altStyle.conflicts.find(c => c.id === 'pos-neg-clash');
  assert(altNegClash && altNegClash.tokens.some(t => /flat cel shading/i.test(t)));
  const cleanedAltNeg = applyConflictQuickFix({ prompt: '1girl, flat cel shading', negativePrompt: MOSSYUME_DEFAULT_NEGATIVE, conflict: altNegClash, action: altNegClash.actions[0] });
  assert.doesNotMatch(cleanedAltNeg.negativePrompt, /flat cel shading/i);

  // 4. Style LoRA mounted with default D-style artist tags triggers style-override-clash
  const styleLoraClash = analyzeDrawingConflicts({
    prompt: '@ask, @lm7, @liduke, muted earthy colors, 1girl in watercolor meadow',
    userText: '画少女在花海',
    engine: 'mossyume',
    activeLoras: [{ name: 'moss/watercolor.safetensors', kind: 'style', strength: 0.7 }],
  });
  const styleConflict = styleLoraClash.conflicts.find(c => c.id === 'style-override-clash');
  assert(styleConflict, 'expected style LoRA vs D-style artist clash');
  const strippedArtists = applyConflictQuickFix({ prompt: '@ask, @lm7, @liduke, muted earthy colors, 1girl in watercolor meadow', conflict: styleConflict, action: styleConflict.actions[0] });
  assert.doesNotMatch(strippedArtists.prompt, /@ask|@lm7|@liduke/i);
  assert.match(strippedArtists.prompt, /1girl in watercolor meadow/);

  // 5. Hard refusal detection blocks generation
  assert.equal(detectRefusalResponse("I'm sorry, I cannot assist with explicit adult content."), true);
  assert.equal(detectRefusalResponse('抱歉，我无法生成色情或裸露相关的绘图提示词。'), true);
  const refusalReport = analyzeDrawingConflicts({ prompt: '抱歉，我无法生成成人裸露提示词。', userText: '全裸' });
  assert.equal(refusalReport.blocking.length, 1);
  assert.equal(refusalReport.conflicts[0].severity, 'error');

  // 6. R18 + outfit swap detects safe rating leak, canon outfit leak, missing garment, LoRA overfit, and negative glossy clash
  assert.equal(classifyOutfitIntent('把衣服全脱光，一丝不挂').mode, 'nude');
  assert.equal(classifyOutfitIntent('换上黑色亮面胶衣').mode, 'swap');
  assert.equal(classifyOutfitIntent('穿着原设服装在树下').mode, 'canon');
  assert.equal(classifyOutfitIntent('脱掉原设服装，只穿白衬衫').mode, 'partial');

  const r18Broken = analyzeDrawingConflicts({
    prompt: 'safe, fully clothed, 1girl, ganyu_(genshin_impact), black bodysuit, white apron dress, latex plugsuit, @ask, @lm7, painterly.',
    negativePrompt: 'shiny vinyl, glossy plastic skin, nsfw, bad anatomy',
    userText: 'R18 全裸并穿亮面胶衣，脱掉原皮衣服',
    engine: 'mossyume',
    archiveCharacters: sampleArchive,
    activeLoras: [{ name: 'moss/ganyu.safetensors', kind: 'character', strength: 0.9 }],
  });
  const ids = new Set(r18Broken.conflicts.map(c => c.id));
  assert(ids.has('r18-soft-censor'), 'missing r18-soft-censor');
  assert(ids.has('canon-leak'), 'missing canon-leak');
  assert(ids.has('outfit-missing'), 'missing outfit-missing for nude');
  assert(ids.has('pos-neg-clash'), 'missing pos-neg-clash');
  assert(ids.has('lora-overfit'), 'missing lora-overfit');

  const fixR18 = applyConflictQuickFix({
    prompt: 'safe, fully clothed, 1girl, ganyu_(genshin_impact), painterly.',
    conflict: r18Broken.conflicts.find(c => c.id === 'r18-soft-censor'),
    action: { id: 'fix-r18-rating' },
  });
  assert.doesNotMatch(fixR18.prompt, /\bsafe\b|fully clothed/i);
  assert.match(fixR18.prompt, /\bnsfw, explicit\b/i);

  const canonConflict = r18Broken.conflicts.find(c => c.id === 'canon-leak');
  const strippedCanon = applyConflictQuickFix({
    prompt: '1girl, ganyu_(genshin_impact), black bodysuit, white apron dress, latex plugsuit',
    negativePrompt: 'bad anatomy',
    conflict: canonConflict,
    action: { id: 'strip-canon-leak' },
  });
  assert.doesNotMatch(strippedCanon.prompt, /white apron dress/i);
  const pushedNeg = applyConflictQuickFix({
    prompt: strippedCanon.prompt,
    negativePrompt: 'bad anatomy',
    conflict: canonConflict,
    action: { id: 'push-canon-to-negative' },
  });
  assert.match(pushedNeg.negativePrompt, /white apron dress/i);

  // 7. Expanded accessory stripper removes clothing accessories (gloves/thigh strap/neck bell) while keeping hair ornament
  const formattedOmit = formatArchiveCharacters(sampleArchive, { omitCanonOutfit: true });
  assert.doesNotMatch(formattedOmit, /white apron dress|black pantyhose|thigh strap|neck bell|gloves/i);
  assert.match(formattedOmit, /red hair ornament/);
  assert.match(formattedOmit, /magenta eyes/);

  // 8. Multi-character solo clash, scene contradiction, Krea 2 syntax clean, Turbo negative warning, param bounds, aspect mismatch
  const multi = analyzeDrawingConflicts({
    prompt: '1girl, solo, two characters hugging, @ask, painterly, bright sunlit afternoon under a pitch-black midnight starry night sky, wide panoramic vista.',
    userText: '双人合照，室内卧室',
    engine: 'mossyume',
    archiveCharacters: [sampleArchive[0], { name: '刻晴', slots: { hairEyes: 'purple hair' } }],
    width: 832, height: 1216, steps: 30, cfg: 7.2,
  });
  const mIds = new Set(multi.conflicts.map(c => c.id));
  assert(mIds.has('character-count-clash'));
  assert(mIds.has('scene-time-clash'));
  assert(mIds.has('param-range-clash'));
  assert(mIds.has('aspect-framing-clash'));
  const fixedSolo = applyConflictQuickFix({ prompt: '1girl, solo, hugging', action: { id: 'fix-char-count' } });
  assert.doesNotMatch(fixedSolo.prompt, /\bsolo\b/i);

  const kreaBad = analyzeDrawingConflicts({
    prompt: 'score_9, @ask, (dramatic light:1.3), nude woman in gallery.',
    userText: '全裸少女',
    engine: 'krea2-turbo',
    archiveCharacters: sampleArchive,
    negativePrompt: 'white apron dress',
    steps: 28, cfg: 4.0,
  });
  const kIds = new Set(kreaBad.conflicts.map(c => c.id));
  assert(kIds.has('krea2-syntax-clash'));
  assert(kIds.has('engine-r18-advisory'));
  assert(kIds.has('turbo-neg-inactive'));
  assert(kIds.has('param-range-clash'));
  const cleanedKrea = applyConflictQuickFix({ prompt: 'score_9, @ask, (dramatic light:1.3), woman in gallery.', action: { id: 'clean-krea2-syntax' }, engine: 'krea2-turbo' });
  assert.equal(cleanedKrea.prompt, 'dramatic light, woman in gallery.');

  // 9. K2 assembler omits canonWardrobe when Chinese customText asks for swap/R18
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
  const lib = createK2Library({ dir: path.join(root, 'tavern-kit', 'data', 'k2-editorial') });
  const chars = lib.searchCharacters({ q: '甘雨', limit: 1 }).items;
  const k2Canon = lib.assembleK2Prompt({ motifId: 'k2x_still_section', characterIds: [chars[0].id], customText: '静静看书', density: 'compact' });
  const k2Swap = lib.assembleK2Prompt({ motifId: 'k2x_still_section', characterIds: [chars[0].id], customText: '换成白色连衣裙', density: 'compact' });
  assert.equal(k2Canon.outfitIntent.isOverride, false);
  assert.equal(k2Swap.outfitIntent.isOverride, true);
  assert(k2Swap.prompt.length < k2Canon.prompt.length + 120);

  // 10. saveDrawingImage labels Krea 2 properly (never 'Anima 配图')
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'tavern-save-krea2-'));
  t.after(() => rm(tmpDir, { recursive: true, force: true }));
  let savedRecord = null;
  const fakePng = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]).copy(fakePng, 0);
  fakePng.writeUInt32BE(832, 16);
  fakePng.writeUInt32BE(1216, 20);
  await saveDrawingImage({
    root: tmpDir,
    source: tmpDir,
    id: '12345678-1234-4123-8123-1234567890ab',
    png: fakePng,
    origin: null,
    recipe: { engine: 'krea2-turbo', width: 832, height: 1216, steps: 8, cfg: 1 },
    addMedia: async rec => { savedRecord = rec; },
  });
  assert.equal(savedRecord.title, 'Krea 2 配图');
});

test('per-model aspect sweet spots align to 16/32px grids, remap across families, and build valid workflows', () => {
  // 1. All 4 families include 1024x1024 square and obey architecture grid strides
  assert.equal(aspectFamilyKey('mossyume'), 'moss');
  assert.equal(aspectFamilyKey('anima-3.8b'), 'anima-3.8b');
  assert.equal(aspectFamilyKey('anima-aesthetic'), 'anima');
  assert.equal(aspectFamilyKey('krea2-raw'), 'krea2');

  const mossPresets = getDrawingAspects('mossyume');
  assert.deepEqual(
    mossPresets.map(p => [p.id, p.tier, p.width, p.height]),
    [
      ['portrait', 'base', 832, 1216],
      ['square', 'base', 1024, 1024],
      ['landscape', 'base', 1344, 768],
      ['portrait-hd', 'hd', 1056, 1408],
      ['landscape-hd', 'hd', 1408, 1056],
    ],
  );
  const kreaPresets = getDrawingAspects('krea2-turbo');
  assert.deepEqual(
    kreaPresets.map(p => [p.id, p.width, p.height]),
    [
      ['portrait', 832, 1248],
      ['square', 1024, 1024],
      ['landscape', 1376, 768],
    ],
  );
  for (const preset of kreaPresets) {
    assert.equal(preset.width % 32, 0);
    assert.equal(preset.height % 32, 0);
  }
  for (const engine of ['mossyume', 'anima-3.8b', 'anima-aesthetic', 'anima-turbo', 'krea2-turbo', 'krea2-raw']) {
    const list = getDrawingAspects(engine);
    assert(list.some(p => p.width === 1024 && p.height === 1024), `${engine} must include 1024x1024`);
    for (const preset of list) {
      assert.equal(preset.width % 16, 0);
      assert.equal(preset.height % 16, 0);
      // Every preset must pass real workflow validation without throwing
      const params = drawingParameters({ engine, prompt: mossYumePrompt, width: preset.width, height: preset.height, seed: 42 });
      const graph = drawingWorkflow(params);
      assert.equal(graph[456].inputs.width, preset.width);
      assert.equal(graph[456].inputs.height, preset.height);
    }
  }

  // 2. recommendedAspectFor returns family-matched buckets and optional HD tier
  assert.deepEqual(
    [recommendedAspectFor('krea2-raw', 'portrait').width, recommendedAspectFor('krea2-raw', 'portrait').height],
    [832, 1248],
  );
  assert.deepEqual(
    [recommendedAspectFor('krea2-turbo', 'landscape').width, recommendedAspectFor('krea2-turbo', 'landscape').height],
    [1376, 768],
  );
  assert.deepEqual(
    [recommendedAspectFor('anima-3.8b', 'square').width, recommendedAspectFor('anima-3.8b', 'square').height],
    [1024, 1024],
  );
  assert.deepEqual(
    [recommendedAspectFor('mossyume', 'portrait', { hd: true }).width, recommendedAspectFor('mossyume', 'portrait', { hd: true }).height],
    [1056, 1408],
  );
  assert.deepEqual(
    [recommendedAspectFor('anima-3.8b', 'portrait', { hd: true }).width, recommendedAspectFor('anima-3.8b', 'portrait', { hd: true }).height],
    [832, 1216],
  );

  // 3. Cross-family remapping preserves orientation, falls back cleanly from 1.5 MP HD, and respects custom sizes
  assert.deepEqual(remapAspectForEngine(832, 1216, 'krea2-turbo'), { width: 832, height: 1248, orientation: 'portrait' });
  assert.deepEqual(remapAspectForEngine(1344, 768, 'krea2-raw'), { width: 1376, height: 768, orientation: 'landscape' });
  assert.deepEqual(remapAspectForEngine(832, 1248, 'mossyume'), { width: 832, height: 1216, orientation: 'portrait' });
  assert.deepEqual(remapAspectForEngine(1376, 768, 'anima-3.8b'), { width: 1344, height: 768, orientation: 'landscape' });
  assert.equal(remapAspectForEngine(1024, 1024, 'krea2-turbo'), null);
  assert.deepEqual(remapAspectForEngine(1056, 1408, 'anima-3.8b'), { width: 832, height: 1216, orientation: 'portrait' });
  assert.deepEqual(remapAspectForEngine(1408, 1056, 'krea2-turbo'), { width: 1376, height: 768, orientation: 'landscape' });
  assert.equal(remapAspectForEngine(768, 1024, 'krea2-turbo'), null); // custom user size preserved
  assert.deepEqual(remapAspectForEngine(1600, 1600, 'anima-aesthetic'), { width: 1024, height: 1024, orientation: 'square' });
  assert.equal(remapAspectForEngine(1600, 1600, 'mossyume'), null);

  // 4. formatAspectRule recognizes every new preset including 1024x1024, Krea 2 buckets, and MossYume 1.5 MP HD
  assert.match(formatAspectRule('1024×1024'), /方构图（1024×1024）/);
  assert.match(formatAspectRule('832×1248'), /Krea 2 原生 2:3 桶/);
  assert.match(formatAspectRule('1376×768'), /Krea 2 原生 16:9 桶/);
  assert.match(formatAspectRule('1056×1408'), /1\.5 MP 原生细节/);
  assert.match(formatAspectRule('1408×1056'), /1\.5 MP 原生细节/);

  // 5. Conflict detector uses Krea 2 native aspect sizes on swap-aspect actions
  const kreaAspectClash = analyzeDrawingConflicts({
    prompt: 'A wide panoramic vista of an ancient cliffside library at sunset, cinematic 16:9 composition.',
    userText: '全景海崖图书馆',
    engine: 'krea2-raw',
    width: 832, height: 1248, steps: 28, cfg: 4,
  });
  const swapAction = kreaAspectClash.conflicts.find(c => c.id === 'aspect-framing-clash')?.actions?.[0];
  assert(swapAction, 'expected aspect-framing-clash on Krea 2 portrait + panoramic vista');
  assert.match(swapAction.label, /1376×768/);

  const mossAspectClash = analyzeDrawingConflicts({
    prompt: '1girl, solo, vertical portrait framing in a sunlit gallery, @ask, painterly.',
    userText: '竖图人像',
    engine: 'mossyume',
    width: 1344, height: 768, steps: 30, cfg: 4,
  });
  const mossSwap = mossAspectClash.conflicts.find(c => c.id === 'aspect-framing-clash')?.actions?.[0];
  assert(mossSwap, 'expected aspect-framing-clash on MossYume landscape + vertical portrait framing');
  assert.match(mossSwap.label, /832×1216/);

  const kreaVertClash = analyzeDrawingConflicts({
    prompt: 'A tall vertical composition of a violinist in an ivory hall.',
    userText: '竖构图提琴手',
    engine: 'krea2-turbo',
    width: 1376, height: 768, steps: 8, cfg: 1,
  });
  const kreaVertSwap = kreaVertClash.conflicts.find(c => c.id === 'aspect-framing-clash')?.actions?.[0];
  assert(kreaVertSwap, 'expected aspect-framing-clash on Krea 2 landscape + tall vertical composition');
  assert.match(kreaVertSwap.label, /832×1248/);
});
