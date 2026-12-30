import {reserveFixturePort} from './test-loopback-ports.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createGateway } from '../../gateway/server.mjs';
import { configureAgentRequest } from '../../../extensions/courtyard-workspace/agent-protocol.js';
import { isDeepSeekImageModel } from '../../../SillyTavern/public/scripts/vision-input.js';
import { readQQHistoryImage, saveQQImages } from '../incoming-media.mjs';

const photo = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aGikAAAAASUVORK5CYII=';
const url = 'data:image/png;base64,' + photo;

test('Work bridge sends the actual user image along with text as Responses content parts', async t => {
  let sent;
  const store = { data: { localKey: 'vision-fixture' }, async api(route, options) {
    assert.equal(route, '/responses'); sent = JSON.parse(options.body);
    return new Response('data: ' + JSON.stringify({ type: 'response.completed', response: { status: 'completed', output: [{ content: [{ text: '测试回执' }] }] } }) + '\n\n');
  } };
  const { server } = await createGateway({ port: await reserveFixturePort(), store });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const reply = await fetch(`http://127.0.0.1:${server.address().port}/v1/chat/completions`, {
    method: 'POST', headers: { Authorization: 'Bearer vision-fixture', 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'gpt-6.2-sol', messages: [{ role: 'user', name: '甲', content: [{ type: 'text', text: '图上有什么？' }, { type: 'image_url', image_url: { url } }] }] }),
  });
  assert.equal(reply.status, 200);
  assert.equal((await reply.json()).choices[0].message.content, '测试回执');
  assert.deepEqual(sent.input, [{ role: 'user', content: [{ type: 'input_text', text: '[甲]\n' }, { type: 'input_text', text: '图上有什么？' }, { type: 'input_image', image_url: url, detail: 'auto' }] }]);
});

test('incoming-media saves OneBot v11 get_image base64 payloads and reads scoped QQ history images', async t => {
  const data = await mkdtemp(path.join(os.tmpdir(), 'qq-image-input-'));
  t.after(() => rm(data, { recursive: true, force: true }));
  const bindingId = 'a1b2c3d4e5f60718293a';
  const bot = {
    async call(action, params) {
      assert.equal(action, 'get_image');
      assert.equal(params.file, 'sample-image-ref.png');
      return { data: { base64: `base64://${photo}` } };
    },
  };
  const saved = await saveQQImages({
    data,
    job: { account: '10001', binding: { id: bindingId } },
    images: [{ file: 'sample-image-ref.png' }],
    bot,
    signal: new AbortController().signal,
  });
  assert.equal(saved.length, 1);
  assert.equal(saved[0].type, 'image');
  assert.equal(saved[0].vision_input, true);
  const name = saved[0].url.split('/').at(-1);
  const loaded = await readQQHistoryImage(data, '10001', bindingId, name);
  assert.equal(loaded.mime, 'image/png');
  assert.equal(loaded.image.toString('base64'), photo);
  assert.equal(await readQQHistoryImage(data, '10001', bindingId, '../escape.png'), null);
});

test('image analysis can reply directly, while flash models are distinguished from text-only DeepSeek', () => {
  const tools = ['tavern_plan', 'tavern_image'].map(name => ({ type: 'function', function: { name } }));
  const body = { chat_completion_source: 'custom', tools, messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url } }] }] };
  configureAgentRequest(body, { plan: null, attempts: {} }, []);
  assert.equal(body.tool_choice, 'auto');
  assert.deepEqual(body.tools.map(tool => tool.function.name), ['tavern_plan']);
  assert(isDeepSeekImageModel('deepseek-flash')); assert(!isDeepSeekImageModel('deepseek-v4-pro'));
});
