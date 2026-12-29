import { bindingModelGroups } from '../../../extensions/courtyard-workspace/model-catalog.js';
import { CHAT_IMAGES, chatImageMode, recipeEngineName, recipeEngineId } from '../../../extensions/courtyard-workspace/media-profiles.js';
import { DRAWING_ENGINES, ALLOWED_SAMPLERS, ALLOWED_SCHEDULERS } from '../../drawing/workflow.mjs';
import { onebotName, qqStatus } from '../../../extensions/courtyard-workspace/qq-provider.js';
import { voiceName } from '../../voice/profile.mjs';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { drawingRequest, completeDrawing } from '../../../extensions/courtyard-workspace/drawing-model.js';
import { createAgyService } from '../../agy/service.mjs';
import { AgyAcpClient } from '../../agy/acp-client.mjs';
import { drawingDrafts } from '../../drawing/drafts.mjs';
import { createDrawingService } from '../../drawing/service.mjs';
import { historyJournal } from '../history-journal.mjs';
import { syncWorkerSecrets } from '../runtime.mjs';
import { createSendPacer } from '../queue.mjs';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aGikAAAAASUVORK5CYII=', 'base64');
function temporary(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'courtyard-review-'));
  t.after(() => { assert.equal(path.dirname(dir), path.resolve(os.tmpdir())); fs.rmSync(dir, { recursive:true, force:true }); });
  return dir;
}

test('24–29 scoped AGY tools, memory, search, attachments and concurrent session reuse', async t => {
  const root = temporary(t);
  const created = [], received = [], scopes = [], calls = [];
  let token, scope, action;
  const client = {
    alive:true, closeSession:async()=>{}, close(){},
    async createSession(opts) {
      created.push(opts);
      await wait(8);
      const env = Object.fromEntries(opts.mcpServers[0].env.map(v => [v.name,v.value]));
      token = env.TAVERN_TOOL_SESSION;
      scope = env.TAVERN_MCP_SCOPE;
      return { sessionId:randomUUID() };
    },
    async prompt(id, blocks) { received.push(blocks); if (action) await action(); return {text:'收到'}; }
  };
  const agent = {
    catalog:()=>({policy:'tool policy'}),
    invoke:async (context, tool) => { calls.push(tool); return {}; },
    report:()=>({artifacts:[{type:'image',url:'/user/images/a.png'},{type:'audio',url:'/user/files/b.wav'}]}),
  };
  const service = createAgyService({
    root, source:root, data:root, client, getAgent:()=>agent, qqContext:job=>({ config:{webSearch:job.binding.webSearch} }),
    workspaceStore:{memory(s){scopes.push(s);return {facts:[]};},async setMemory(s){scopes.push(s);return {revision:1};}},
    quota:{config:{defaultModel:'fixture',groupEnabled:true},refresh:async()=>{},evaluate:()=>({allowed:true}),snapshot:()=>({})},
    json:(res,status,body)=>{res.body=body;},
  });
  t.after(()=>service.close());
  async function post(route, body) {
    const res={};
    await service.handleHttp({method:'POST'},res,{pathname:'/api/agy/'+route},body,{signal:new AbortController().signal});
    return res.body;
  }
  const job = { account:'10001',kind:'private',text:'私聊',binding:{id:'p1', webSearch:false} };
  const search = () => post('tool',{session:token,name:'tavern_search',args:{query:'test',url:null,requiresLogin:false},id:'a'});
  action=async()=>{
    for(const op of ['list','save','recall']) {
      await assert.rejects(post('memory',{session:token,scope:'another',action:op}),/本轮会话/);
      await post('memory',{session:token,scope,action:op,includeOwner:'1',facts:[]});
    }
    await assert.rejects(search(),/关闭联网/);
  };
  const results=await Promise.all([service.runQQJob(job),service.runQQJob(job)]);
  assert.equal(created.length,1);
  assert.deepEqual([...new Set(scopes)],[JSON.stringify(['qq','10001','p1'])]);
  assert.deepEqual(results[0].output.map(x=>x.type),['text','image','audio']);
  await assert.rejects(search(),/已结束/);
  scopes.length=0;
  for (const [kind,id] of [['private','p2'],['group','g1']]) {
    await service.runQQJob({...job,kind,binding:{...job.binding,id}});
  }
  assert.deepEqual([...new Set(scopes)],['["qq","10001","p2"]','["qq","10001","g1"]']);
  action=search;
  const image={mimeType:'image/png',data:png.toString('base64')};
  const body={sessionKey:'web:one',stream:false,text:'图片',webSearch:true,images:[image],history:'already said'};
  await post('chat',body);
  assert.deepEqual(calls,['tavern_search']);
  assert.doesNotMatch(created.at(-1).systemPromptAppend,/already said/);
  assert.match(received.at(-1)[0].text,/<untrusted_data kind="recent_history" nonce="[0-9a-f]+">[\s\S]*already said/);
  assert.deepEqual(received.at(-1)[1],{type:'image',...image});
  await assert.rejects(post('chat',{...body,images:[{...image,mimeType:'image/jpeg'}]}),/无效/);
  await assert.rejects(post('chat',{...body,sessionKey:'qq:10001:p1'}),/无效/);
});

test('drawing follows the confirmed ACP variant and isolates the temporary session from chat and tools', async t => {
  const root = temporary(t), sessions = [], closed = [], received = [];
  const modelId = 'gemini-4-neon-xhigh';
  let denied = false, fail = false;
  const service = createAgyService({
    root, source: root, data: root,
    client: {
      async createSession(options) { sessions.push(options); return { sessionId: 'draft-' + sessions.length }; },
      async prompt(id, blocks) {
        received.push(blocks);
        if (fail) throw Error('draft failed');
        return { text: 'scene', thought: 'ignored', artifacts: ['ignored'] };
      },
      async closeSession(id) { closed.push(id); }, close() {},
    },
    quota: { config: {}, refresh: async () => {}, evaluate: id => ({ allowed: id === modelId && !denied, summary: 'quota' }), snapshot: () => ({}) },
    json: (res, status, body) => { res.body = body; },
  });
  t.after(() => service.close());
  async function post(body, signal = new AbortController().signal) {
    const res = {};
    await service.handleHttp({ method: 'POST' }, res, { pathname: '/api/agy/drawing' }, body, { signal });
    return res.body;
  }
  const data = png.toString('base64');
  const body = drawingRequest(modelId, 'generate prompt', [
    { role: 'assistant', content: 'previous suggestion' },
    { role: 'user', content: [{ type: 'text', text: 'use this' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,' + data } }] },
  ]);
  assert.deepEqual(await post(body), { text: 'scene', modelId });
  assert.equal(sessions[0].modelId, modelId);
  assert.equal(sessions[0].thoughtLevel, 'xhigh');
  assert.equal(sessions[0].systemPromptAppend, 'generate prompt');
  assert.equal(sessions[0].permissionPolicy, 'deny_all');
  assert.deepEqual(sessions[0].mcpServers, []);
  assert.match(received[0][0].text, /previous suggestion[\s\S]*use this[\s\S]*参考图 1/);
  assert.deepEqual(received[0][1], { type: 'image', mimeType: 'image/png', data });
  await assert.rejects(post({ ...body, images: [{ data, mimeType: 'image/jpeg' }] }), /无效/);
  await assert.rejects(post(body, AbortSignal.abort()), { name: 'AbortError' });
  fail = true;
  await assert.rejects(post(body), /draft failed/);
  denied = true;
  await assert.rejects(post(body), { statusCode: 429 });
  assert.deepEqual(closed, ['draft-1', 'draft-2']);
  assert.equal(sessions.length, 2);
});

test('drawing dispatch never falls back to a different model on ACP failure', async t => {
  const ctx = { extensionSettings: { courtyardWorkspace: { agyModel: 'claude-sonnet-5-5-low' } } };
  const request = { systemPrompt: 'rules', prompt: [{ role: 'user', content: 'landscape' }] };
  const responses = [Response.json({ text: 'first' }), Response.json({ error: 'unavailable' }, { status: 503 })];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.ok(url.endsWith('/api/agy/drawing'));
    assert.deepEqual(JSON.parse(options.body), {
      systemPrompt: 'rules', modelId: 'claude-sonnet-5-5-low', effort: 'low', text: 'landscape', images: [],
    });
    return responses.shift();
  });
  assert.equal(await completeDrawing(ctx, request), 'first');
  await assert.rejects(completeDrawing(ctx, request), /unavailable/);
  assert.equal(responses.length, 0);
});

test('28 rejected model and effort selection are not silently accepted', async () => {
  const acp=new AgyAcpClient({});
  acp.availableModels=[{modelId:'demo-high'}];
  acp.request=async()=>{throw Error('rejected');};
  await assert.rejects(acp.setModel('s','demo-high'),/rejected/);
  acp.request=async(method,args)=>{if (args.configId==='thought_level') throw Error('effort unsupported');};
  await assert.rejects(acp.setModel('s','demo-high','low'),/effort unsupported/);
});

test('30 rename failure preserves journal, recovery applies the same records only once', async t => {
  const dir=temporary(t), file=path.join(dir,'a.json');
  const cache={read:f=>fs.existsSync(f)?JSON.parse(fs.readFileSync(f)):[],invalidate(){}};
  fs.mkdirSync(file);
  const queue=historyJournal(dir,cache,()=>{});
  queue.write(file,[{jobId:'one'}]);
  await assert.rejects(queue.flush(),/历史未写入/);
  assert(fs.existsSync(file+'.pending'));
  fs.rmdirSync(file);
  const replay=historyJournal(dir,cache,()=>{});
  assert.equal(replay.read(file)[0].jobId,'one');
  replay.write(file,[{jobId:'one'},{jobId:'two'}]);
  await replay.flush();
  assert.equal(fs.existsSync(file+'.pending'),false);
  assert.deepEqual(cache.read(file).map(r=>r.jobId),['one','two']);
});

test('31 two previews survive restart, can be saved or discarded separately without ComfyUI',async t=>{
  const root=temporary(t), dir=path.join(root,'drafts'), store=drawingDrafts(dir);
  const media=[];
  const ids=[randomUUID(),randomUUID()];
  for(const id of ids) await store.write({id,status:'done',result:{saved:false},recipe:{engine:'mossyume',width:1,height:1},previewOutput:{filename:id+'.png'}},png);
  const svc=createDrawingService({root,source:root,draftDir:dir,publish(){},addMedia:async row=>media.push(row),fetcher:async()=>{throw Error('must be offline');}});
  assert.equal(svc.drafts().length,2);
  assert.equal(svc.protectedFiles().preview.length,2);
  assert.deepEqual(await svc.draft(ids[0]),png);
  await Promise.all([svc.save(ids[0]),svc.save(ids[0])]);
  assert.equal(media.length,1);
  assert.equal(store.list().length,1);
  svc.discard(ids[1]);
  assert.equal(store.list().length,0);
});

test('37 segment pause is independent from the group rate limiter',()=>{
  const pacer=createSendPacer({now:()=>1000,rand:()=>0.5});
  const group={kind:'group',target:'g'};
  assert.deepEqual([10,100,200,280].map(n=>pacer.nextSegmentDelay({type:'text',text:'文'.repeat(n)},group)),[1100,2000,3000,3000]);
  pacer.recordSent(group);
  assert.equal(pacer.nextBeforeSendDelay(group),3200);
});

test('38 each task receives only the active key of the selected provider', t=>{
  const dir=temporary(t), dest=path.join(dir,'worker');
  fs.writeFileSync(path.join(dir,'secrets.json'),JSON.stringify({api_key_custom:'work',api_key_deepseek:[{active:false,value:'inactive'},{active:true,value:'fixture'}],api_key_openai:'unused'}));
  for(const [source,expected] of [['custom',{api_key_custom:'work'}],['deepseek',{api_key_deepseek:[{active:true,value:'fixture'}]}],['unknown',{}]]) {
    syncWorkerSecrets(dir,dest,{},[{source}]);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dest,'secrets.json'))),expected);
  }
});

test('11 drawing migration preserves custom values across two runs',async () => {
  const { migrateDrawingSettings }=await import('../../../extensions/courtyard-workspace/drawing-migration.js');
  const settings={engine:'mossyume',negativePrompt:'Avoid blurry, low-quality - my own',hiresDenoise:0.35,refineSteps:12,scheduler:'simple'};
  const copy=structuredClone(settings);
  const engines={mossyume:{negativePrompt:'default'}};
  assert.equal(migrateDrawingSettings(settings,engines),true);
  assert.equal(migrateDrawingSettings(settings,engines),false);
  assert.deepEqual(settings,{...copy,pipelineRev:7});
});

test('18 many messages use one snapshot and retain the last edit', async t => {
  const dir=temporary(t), file=path.join(dir,'batch.json');
  let writes=0;
  const queue=historyJournal(dir,{read:()=>[],invalidate(){writes++;}},()=>{});
  for(let i=0;i<12;i++)queue.write(file,[...queue.read(file),{jobId:i}]);
  assert.equal(queue.read(file).length,12);
  assert(fs.existsSync(file+'.pending'));
  await queue.flush();
  assert.equal(writes,1);
  assert.equal(JSON.parse(fs.readFileSync(file)).length,12);
});

test('each workbench engine has a restorable recipe and supported parameter defaults', () => {
  for (const [engine, spec] of Object.entries(DRAWING_ENGINES)) {
    assert.equal(recipeEngineId({ workflow: engine }), engine);
    assert.equal(recipeEngineName({ engine, mode: 'preview' }), spec.label);
    assert.ok(ALLOWED_SAMPLERS.includes(spec.sampler) && ALLOWED_SCHEDULERS.includes(spec.scheduler));
  }
  for (const [mode, preset] of Object.entries(CHAT_IMAGES)) {
    assert.equal(chatImageMode(preset.file), mode);
    assert.equal(recipeEngineId({ workflow: preset.file }), preset.engine);
    assert.equal(recipeEngineId({ mode }), preset.engine);
  }
  assert.equal(recipeEngineName({ workflow: 'future.json', mode: 'preview' }), 'future.json');
  assert.equal(recipeEngineName({ engine: 'future', mode: 'quality' }), 'future');
});

test('voice profile supplies both synthesis modes without exposing reference audio', () => {
  const profile = JSON.parse(fs.readFileSync(new URL('../../voice/profile.json', import.meta.url), 'utf8'));
  assert.ok(voiceName && voiceName === profile.name);
  for (const id of ['gpt', 'sovits']) {
    assert.ok(profile[id].bytes > 0 && !path.isAbsolute(profile[id].file));
  }
  for (const id of ['preview', 'quality']) {
    assert.ok(profile.presets[id].steps > 0 && Number.isFinite(profile.presets[id].cfg));
  }
  assert.equal(profile.reference, undefined);
});

test('QQ state labels follow provider and transport independently', () => {
  assert.equal(onebotName({provider: 'llbot'}), 'LLBot');
  assert.match(qqStatus({backend: {mode:'napcat', transport:'forward'}}), /NapCatQQ 正向/);
  assert.match(qqStatus({backend: {mode:'external', provider:'future', transport:'reverse'}}), /外部 OneBot 反向/);
  assert.equal(qqStatus({backend:{mode:'local'}}), 'QQ 未连接');
});

test('renaming a vendor group does not remove ACP models from QQ and presets', () => {
  const options = ['agy|gemini-demo','agy|claude-demo','custom|work','deepseek|demo','unrelated|other'].map(value =>
    ({ value, textContent: value, parentElement: { label: value.split('|')[1] } }));
  assert.deepEqual(bindingModelGroups(options).flatMap(([, entries]) => entries.map(([, value]) => value)),
    options.slice(0, 4).map(option => option.value));
});
