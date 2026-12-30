import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

// Exercise the actual send path with SillyTavern's synchronous renderer and a rejecting variant.
const source = readFileSync(new URL('../../../extensions/courtyard-workspace/agy-chat.js', import.meta.url), 'utf8')
  .replace(/^import .*;$/gm, '').replace(/^export /gm, '');
for (const rejectRender of [false, true]) {
  test('AGY committed user retry survives ' + (rejectRender ? 'renderer rejection' : 'void renderer'), async () => {
    const wire = [], saved = [];
    let bar;
    const context = {
      extensionSettings: {courtyardWorkspace:{agyModel:'fixture'}},
      characters: [{avatar:'test.png'}], characterId:0, chat:[],
      saveChat() { saved.push(structuredClone(context.chat)); },
      updateMessageBlock() { if (rejectRender) return Promise.reject(Error('test render')); },
    };
    const block = {querySelector: () => bar, append(el) { bar = el; }};
    const document = {
      dispatchEvent() {}, getElementById() {}, body: {classList:{contains:()=>false,add(){}}},
      querySelector(selector) {
        if (selector.endsWith('.mes_block')) return block;
        if (selector.endsWith('.cw-agy-retry-bar')) return bar;
      },
      createElement() { return {append(el) { this.child = el; }, remove() {bar = null;}}; },
    };
    const env = {document, window:{}, AbortController, CustomEvent, Event, TextDecoder,
      BRIDGE_URL:'', CHAT_IMAGE_PICKER_ID:'test', getContext:()=>context,
      sendMessageAsUser: text => context.chat.push({is_user:true,mes:text}), addOneMessage(){},
      isConnectionSwitching:()=>false, sameOrigin:()=>true, captureOrigin:()=>({}),
      agyEffort:()=>'', memoryScope:()=>'', searchEnabled:()=>false, bridgeHeaders:()=>({}), cancelAnimationFrame(){},
      fetch(url, opts) {
        wire.push(JSON.parse(opts.body));
        return wire.length === 1 ? Response.json({error:'中断'}, {status:409})
          : new Response('event: done\ndata: {"text":"ok"}\n\n');
      },
    };
    const send = runInNewContext(source + '\nsendViaAgy', env);
    const editor = { value:'only-once', dispatchEvent(){} };
    await send(editor.value, [], editor);
    assert.equal(saved.at(-1)[1].extra.cw_interrupted, true);
    assert.equal(editor.value, '');
    assert.equal(bar.child.textContent, '重新生成这条回复');
    const button = bar.child;
    button.onclick();
    button.onclick();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(wire.length, 2);
    assert.equal(wire[1].text, 'only-once');
    assert.equal(wire[1].history, '');
    assert.equal(bar, null);
    assert.equal(saved.at(-1).length, 2);
    assert.equal(saved.at(-1)[1].mes, 'ok');
    assert.equal(saved.at(-1)[1].extra.cw_interrupted, undefined);
  });
}
