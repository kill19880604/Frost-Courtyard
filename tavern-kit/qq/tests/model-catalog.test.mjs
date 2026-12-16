import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agySelection, groupModels, modelChoice, portraitProvider } from '../../../extensions/courtyard-workspace/model-catalog.js';

const ads = [
  { modelId: 'gemini-4-neon-xhigh', name: 'Gemini 4 Neon (XHigh)' },
  { modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
  { modelId: 'gemini-4-neon-low' },
  { modelId: 'gemini-4-neon-medium' },
  { modelId: 'gemini-4-carbon-medium', name: 'Gemini 4 Carbon (Medium)' },
  { id: 'gemini-4-carbon-high' },
  { modelId: 'gemini-pro-orchestrator', name: 'Orchestrator (Carbon)' },
  { modelId: 'claude-opus-5-5-medium', name: 'Claude Opus 5.5 (Medium)' },
];
const groups = groupModels([...ads, ads[0]]);

test('ACP groups advertised variants by family, retaining versions and meaningful parentheses', () => {
  assert.equal(groups.size, 4);
  assert.equal(groups.get('claude-opus-5-5').name, 'Claude Opus 5.5');
  assert.equal(groups.get('gemini-pro-orchestrator').name, 'Orchestrator (Carbon)');
  assert.deepEqual(agySelection('gemini-4-neon', undefined, groups), {
    base: 'gemini-4-neon', name: 'Gemini 4 Neon', effort: 'high', modelId: 'gemini-4-neon-high',
    levels: ['low', 'medium', 'high', 'xhigh'],
  });
});

test('ACP menu and stored ids round trip without synthesizing variants', () => {
  for (const { modelId, id } of ads) {
    const model = modelId ?? id;
    const saved = agySelection(model, 'auto', groups);
    assert.equal(saved.modelId, model);
    assert.equal(modelChoice('agy', model), 'agy|' + saved.base);
    assert.equal(agySelection(saved.base, saved.effort, groups).modelId, model);
  }
  assert.equal(agySelection('gemini-4-carbon', 'xhigh', groups).modelId, 'gemini-4-carbon-high');
  assert.deepEqual(agySelection('gemini-pro-orchestrator', 'high', groups).levels, ['auto']);
  assert.equal(agySelection('legacy-model-low', undefined, new Map()).modelId, 'legacy-model-low');
  assert.equal(modelChoice('custom', 'gpt-model-high'), 'custom|gpt-model-high');
});

test('portrait follows the actual model provider even through Antigravity or a custom connection', () => {
  assert.equal(portraitProvider('agy', 'gemini-pro-orchestrator'), 'gemini');
  assert.equal(portraitProvider('agy', 'claude-opus-5-5-medium'), 'claude');
  assert.equal(portraitProvider('custom', 'gpt-5'), 'openai');
  assert.equal(portraitProvider('custom', 'anthropic/claude'), 'claude');
  assert.equal(portraitProvider('deepseek', 'deepseek-flash'), 'deepseek');
});
