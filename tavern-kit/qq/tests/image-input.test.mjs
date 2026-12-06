import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createGateway } from '../../gateway/server.mjs';
import { configureAgentRequest } from '../../../SillyTavern/data/default-user/extensions/courtyard-workspace/agent-protocol.js';
import { isDeepSeekImageModel } from '../../../SillyTavern/public/scripts/vision-input.js';
import { createIncomingImageRegistry } from '../llbot-local-fork/local-qq-component/incoming-images.mjs';
import { toOneBotEvent } from '../llbot-local-fork/local-qq-component/onebot-codec.mjs';

const photo = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aGikAAAAASUVORK5CYII=';
const url = 'data:image/png;base64,' + photo;

test('Work bridge sends the actual user image along with text as Responses content parts', async t => {
  let sent;
  const store = { data: { localKey: 'vision-fixture' }, async api(route, options) {
    assert.equal(route, '/responses'); sent = JSON.parse(options.body);
    return new Response('data: ' + JSON.stringify({ type: 'response.completed', response: { status: 'completed', output: [{ content: [{ text: '测试回执' }] }] } }) + '\n\n');
  } };
  const { server } = await createGateway({ port: 0, store });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const reply = await fetch(`http://127.0.0.1:${server.address().port}/v1/chat/completions`, {
    method: 'POST', headers: { Authorization: 'Bearer vision-fixture', 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'gpt-6.2-sol', messages: [{ role: 'user', name: '甲', content: [{ type: 'text', text: '图上有什么？' }, { type: 'image_url', image_url: { url } }] }] }),
  });
  assert.equal(reply.status, 200);
  assert.equal((await reply.json()).choices[0].message.content, '测试回执');
  assert.deepEqual(sent.input, [{ role: 'user', content: [{ type: 'input_text', text: '[甲]\n' }, { type: 'input_text', text: '图上有什么？' }, { type: 'input_image', image_url: url, detail: 'auto' }] }]);
});

test('the local QQ driver exposes a picture reference and reads the corresponding SDK attachment', async () => {
  const images = createIncomingImageRegistry(), peer = { type: 'private', userId: '20001' };
  const event = toOneBotEvent({ peer, messageId: '30001', sender: { userId: peer.userId },
    elements: [{ type: 'unknown', data: { elementId: '40001', picElement: {} } }] }, { uin: '10001' }, images.remember);
  const ref = event.message[0].data.file;
  assert.equal(event.message[0].type, 'image'); assert.match(ref, /^[a-f0-9-]{36}$/);
  const client = { async downloadAttachment(target, message, element, destination) {
    assert.deepEqual([target, message, element], [peer, '30001', '40001']);
    await writeFile(destination, Buffer.from(photo, 'base64'));
  } };
  assert.deepEqual(await images.read(ref, client), { base64: photo });
  images.clear();
  await assert.rejects(images.read(ref, client), /重新发送/);
});

test('image analysis can reply directly, while flash models are distinguished from text-only DeepSeek', () => {
  const tools = ['tavern_plan', 'tavern_image'].map(name => ({ type: 'function', function: { name } }));
  const body = { chat_completion_source: 'custom', tools, messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url } }] }] };
  configureAgentRequest(body, { plan: null, attempts: {} }, []);
  assert.equal(body.tool_choice, 'auto');
  assert.deepEqual(body.tools.map(tool => tool.function.name), ['tavern_plan']);
  assert(isDeepSeekImageModel('deepseek-flash')); assert(!isDeepSeekImageModel('deepseek-v4-pro'));
});
