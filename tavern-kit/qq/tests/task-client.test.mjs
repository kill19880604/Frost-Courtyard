import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

function harness() {
  const events = new Map(), finishes = [], updates = [];
  const types = { GENERATION_STARTED: 'start', GENERATION_ENDED: 'end', GENERATION_STOPPED: 'stop', STREAM_TOKEN_RECEIVED: 'stream', CHARACTER_MESSAGE_RENDERED: 'render' };
  const context = { eventTypes: types, eventSource: { on: (name, fn) => events.set(name, fn) }, stopGeneration() {} };
  const source = fs.readFileSync(new URL('../../../SillyTavern/data/default-user/extensions/courtyard-workspace/task-client.js', import.meta.url), 'utf8');
  const fn = new Function('getContext', 'startTask', source.slice(source.indexOf('export function observeGeneration')).replace('export ', '') + '\nreturn observeGeneration;');
  fn(() => context, async () => ({ update: value => updates.push(value), finish: (...args) => finishes.push(args) }))();
  return { emit: (name, ...args) => events.get(types[name])(...args), finishes, updates };
}
const flush = () => new Promise(resolve => setImmediate(resolve));
test('nested quiet searches cannot finish the outer visible text task or claim its first token', async () => {
  const h = harness(); h.emit('GENERATION_STARTED', 'normal', {}, false); h.emit('GENERATION_STARTED', 'quiet', {}, false);
  h.emit('STREAM_TOKEN_RECEIVED'); h.emit('GENERATION_ENDED'); await flush();
  assert.equal(h.finishes.length, 0); assert.equal(h.updates.length, 0);
  h.emit('STREAM_TOKEN_RECEIVED'); h.emit('CHARACTER_MESSAGE_RENDERED'); h.emit('GENERATION_ENDED'); await flush();
  assert.equal(h.finishes.length, 1); assert.equal(h.finishes[0][0], null); assert.equal(h.updates.length, 1);
});
test('a stopped request is cancelled while an empty failed response is not marked successful', async () => {
  const h = harness(); h.emit('GENERATION_STARTED', 'normal', {}, false); h.emit('GENERATION_STOPPED'); h.emit('GENERATION_ENDED'); await flush();
  assert.equal(h.finishes[0][1], true);
  h.emit('GENERATION_STARTED', 'normal', {}, false); h.emit('GENERATION_ENDED'); await flush();
  assert.match(h.finishes[1][0].message, /未返回新的回复/); assert.equal(h.finishes[1][1], false);
});

test('native tool recursion finishes every visible task when the complete chain emits one end event', async () => {
  const h = harness();
  h.emit('GENERATION_STARTED', 'normal', {}, false); h.emit('GENERATION_STARTED', 'normal', {}, false); h.emit('GENERATION_STARTED', 'normal', {}, false);
  h.emit('STREAM_TOKEN_RECEIVED'); h.emit('CHARACTER_MESSAGE_RENDERED'); h.emit('GENERATION_ENDED'); await flush();
  assert.equal(h.finishes.length, 3); assert(h.finishes.every(([error, stopped]) => error === null && stopped === false));
  h.emit('GENERATION_ENDED'); await flush(); assert.equal(h.finishes.length, 3);
});
