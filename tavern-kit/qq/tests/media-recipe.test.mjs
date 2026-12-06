import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const sourceFile = new URL('../../../SillyTavern/public/scripts/extensions/stable-diffusion/index.js', import.meta.url);
test('Comfy metadata records the submitted workflow values instead of generic UI defaults', async () => {
  const text = fs.readFileSync(sourceFile, 'utf8'), start = text.indexOf('async function generateComfyImageCommon('), end = text.indexOf('\n/**', start);
  const graph = JSON.parse(fs.readFileSync(new URL('../../../SillyTavern/data/default-user/user/workflows/anima-preview.json', import.meta.url), 'utf8'));
  const settings = { comfy_workflow: 'anima-preview.json', seed: 1234, width: 512, height: 768, steps: 99, scale: 9 };
  const calls = [];
  const fetch = async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body) });
    return url.endsWith('/workflow') ? { ok: true, json: async () => JSON.stringify(graph) } : { ok: true, json: async () => ({ format: 'png', data: 'test-image' }) };
  };
  const make = new Function('extension_settings', 'fetch', 'getRequestHeaders', 'console', text.slice(start, end) + '\nreturn generateComfyImageCommon;');
  const generate = make({ sd: settings }, fetch, () => ({}), { log() {} });
  const result = await generate('an adult white dragon', 'blurry', new AbortController().signal, '/api/sd/comfy', ['width', 'height'], 'http://127.0.0.1:8188');
  assert.equal(result.courtyardRecipe.steps, 10); assert.equal(result.courtyardRecipe.cfg, 1);
  assert.equal(result.courtyardRecipe.seed, 1234); assert.equal(result.courtyardRecipe.width, 512);
  assert.equal(result.courtyardRecipe.height, 768); assert.equal(result.courtyardRecipe.prompt, 'an adult white dragon');
  assert.equal(JSON.parse(calls[1].body.prompt).prompt['7'].inputs.steps, 10);
});
