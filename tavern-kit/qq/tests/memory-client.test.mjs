import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

let serial = 0;
const directory = new URL('../../../SillyTavern/data/default-user/extensions/courtyard-workspace/', import.meta.url);
async function harness(onRead = () => {}) {
  let selected = 'a'; const prompts = new Map(), requested = [];
  const context = { eventTypes: { CHAT_CHANGED: 'change' }, eventSource: { on() {} }, setExtensionPrompt: (key, value) => prompts.set(key, value), getTokenCountAsync: async text => Math.ceil(text.length / 4) };
  globalThis.__memoryTest = { getContext: () => context, subscribe() {}, captureOrigin() {}, async bridge(route) {
    const scope = new URL('http://localhost' + route).searchParams.get('scope'); requested.push(scope); onRead(() => { selected = 'b'; });
    return { revision: 1, facts: scope.includes('"a"') ? [{ text: '只属于 A 的事实' }] : [] };
  } };
  const source = fs.readFileSync(new URL('memory.js', directory), 'utf8').replace(/^import [^\n]+\n/gm, '');
  const prelude = 'const { getContext, subscribe, bridge, captureOrigin } = globalThis.__memoryTest;\n';
  const module = await import('data:text/javascript;base64,' + Buffer.from(prelude + source + '\n//' + serial++).toString('base64'));
  module.initializeMemory(() => JSON.stringify(['qq', '123456', selected]));
  return { module, context, prompts, requested, select: value => { selected = value; } };
}
test('the actual memory interceptor reserves tokens and clears facts when switching QQ bindings', async () => {
  const h = await harness(); const remaining = await h.module.applyFixedMemory(1000);
  assert(remaining < 1000); assert.match(h.prompts.get('courtyard_fixed_memory'), /只属于 A/);
  h.select('b'); await h.module.applyFixedMemory(1000);
  assert.equal(h.prompts.get('courtyard_fixed_memory'), ''); assert.equal(h.requested.length, 2);
});
test('a late memory response cannot be inserted into the next conversation', async () => {
  const h = await harness(change => change());
  await assert.rejects(h.module.applyFixedMemory(1000), /会话已切换/);
  assert.equal(h.prompts.get('courtyard_fixed_memory'), '');
});
test('oversized pinned memory stops before overwriting the model prompt', async () => {
  const h = await harness(); h.context.getTokenCountAsync = async () => 10000;
  await assert.rejects(h.module.applyFixedMemory(1000), /占用过多/); assert.equal(h.prompts.get('courtyard_fixed_memory'), '');
});
test('repeating an image restores user dimensions and seed even when generation fails', async () => {
  const source = fs.readFileSync(new URL('media-results.js', directory), 'utf8');
  const start = source.indexOf('export async function withImageRecipe'), end = source.indexOf('\nexport ', start + 10);
  const sd = { width: 832, height: 1216, seed: -1 }, context = { extensionSettings: { sd } };
  const make = new Function('getContext', source.slice(start, end).replace('export ', '') + '\nreturn withImageRecipe;');
  const run = make(() => context);
  await assert.rejects(run({ width: 512, height: 768, seed: 42 }, async () => { assert.deepEqual(sd, { width: 512, height: 768, seed: 42 }); throw Error('cancel'); }), /cancel/);
  assert.deepEqual(sd, { width: 832, height: 1216, seed: -1 });
});
