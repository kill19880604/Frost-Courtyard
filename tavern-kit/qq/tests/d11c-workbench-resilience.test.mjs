import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { createEventBus } from '../../core/event-bus.mjs';
import { drawingDrafts } from '../../drawing/drafts.mjs';
import { createDrawingService } from '../../drawing/service.mjs';

class Sink extends EventEmitter {
  constructor(block = false) { super(); this.block = block; this.frames = []; }
  write(frame) { this.frames.push(frame); return !this.block; }
  destroy() { this.destroyed = true; this.emit('close'); }
  end() { this.writableEnded = true; this.emit('close'); }
}
test('R17 blocked peer waits for drain; ticks coalesce; terminal transitions replay in sequence; fast peer never waits', () => {
  const bus = createEventBus({ instanceId: 'test', maxClientFrames: 4 });
  const fast = new Sink(), slow = new Sink(true);
  bus.addStream(slow); bus.addStream(fast);
  bus.sendFrame(slow, 'initial-snapshot');
  bus.publish('qq', { n: 1 }); bus.keepalive();
  bus.publish('qq', { n: 2 }); bus.publish('drawing', { id: 'a', status: 'running' });
  bus.publish('drawing', { id: 'a', status: 'done' }); bus.keepalive();
  assert.deepEqual(slow.frames, ['initial-snapshot']);
  assert.equal(fast.frames.length, 6);
  slow.block = false; slow.emit('drain');
  assert.equal(slow.frames.length, 4);
  assert.match(slow.frames[1], /test:2.*\n.*qq.*\n.*"n":2/s);
  assert.match(slow.frames[3], /test:4.*done/s);
  const replay = bus.replaySince('test:2');
  assert.deepEqual(replay.events.map(x => x.seq), [3,4]);
  slow.end(); assert.equal(bus.size, 1); assert.equal(slow.listenerCount('drain'), 0);
  bus.closeAll(); assert.equal(fast.listenerCount('drain'), 0);
});

test('R17 bounded backpressure disconnects only lagging subscriber; old cursor requires resync, not silent success', () => {
  const bus = createEventBus({ instanceId: 's', maxReplay: 2, maxClientFrames: 2, maxClientBytes: 200 });
  const slow = new Sink(true), fast = new Sink();
  bus.addStream(slow); bus.addStream(fast);
  for (let i=0;i<8;i++) bus.publish('history', { id:i, status:'done' });
  assert.equal(slow.frames.length, 1); assert.equal(slow.destroyed, true);
  assert.equal(slow.listenerCount('drain'), 0); assert.equal(fast.frames.length, 8);
  assert.equal(bus.replaySince('s:1').resyncRequired, true);
  const late = new Sink(true); bus.addStream(late);
  bus.sendFrame(late,'first'); bus.sendFrame(late,'x'.repeat(256));
  assert.equal(late.destroyed, true); assert.equal(bus.size,1);
  bus.closeAll();
});

test('R18 two normal drafts survive beside malformed names, headers or metadata; read-only scan preserves all bytes', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'frost-d11c-'));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  const store = drawingDrafts(dir);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aGikAAAAASUVORK5CYII=', 'base64');
  const ids = [randomUUID(), randomUUID()];
  for (const id of ids) await store.write({id,status:'done',result:{saved:false},recipe:{width:1,height:1,engine:'anima-aesthetic'},previewOutput:{filename:'fixture.png'}},png);
  fs.writeFileSync(path.join(dir,'foreign.draft'),'old');
  fs.writeFileSync(path.join(dir, randomUUID()+'.draft'), Buffer.from([255]));
  const malformedId=randomUUID(); await store.write({id:malformedId},png);
  const before=new Map(fs.readdirSync(dir).map(n=>[n,fs.readFileSync(path.join(dir,n))]));
  assert.deepEqual(store.list().map(x=>x.id).sort(), ids.toSorted());
  assert.equal(store.warnings().length,3);
  const restored = createDrawingService({draftDir:dir, root:dir, source:dir, publish(){},addMedia(){},fetcher(){throw Error('not expected to infer');}});
  assert.deepEqual(restored.drafts().map(x=>x.id).sort(),ids.toSorted());
  assert.equal(restored.draftWarnings().length,3);
  for(const [n,bytes] of before) assert.deepEqual(fs.readFileSync(path.join(dir,n)),bytes);
  fs.renameSync(dir,dir+'-moved');
  try { assert.throws(()=>store.list(), {code:'ENOENT'}); }
  finally { fs.renameSync(dir+'-moved',dir); }
});
