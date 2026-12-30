import {bindFixtureLoopback} from './test-loopback-ports.mjs';
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import http from 'node:http';import {randomBytes,createHash} from 'node:crypto';
import {createFixture,startFixture} from './native-workspace-fixture.mjs';
import {createModelsAndProvidersRoutes} from '../../workspace/models.mjs';
import {createNativeVoiceProfileBackplane,createNativeVoiceProfileLink,createNativeVoiceProfileRoutes,validateNativeVoiceWav} from '../../adapters/native-voice-profile-link.mjs';
import {silentFixture} from '../../native-workspace/tools.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex'),json=v=>Buffer.from(JSON.stringify(v));
function enroll(f){
 const root=f.program,releaseId=path.basename(root),marker={...JSON.parse(fs.readFileSync(path.join(root,'frost-install-v2.json'))),desktopTopology:'native-no-st'},execution={schema:2,releaseId,engines:{voice:{state:'disabled'},'qq-worker-server':{state:'disabled'},'qq-worker-browser':{state:'disabled'}}},book={schema:2,releaseId,profile:'synthetic',desktopTopology:'native-no-st',sourceDigest:'b'.repeat(64),contentDigest:'c'.repeat(64),distributionDigest:marker.distributionDigest,installSha256:hash(json(marker)),executionSha256:hash(json(execution))};
 const state={schema:2,known:{[releaseId]:{bookSha256:hash(json(book)),sourceDigest:book.sourceDigest,contentDigest:book.contentDigest,storageRoot:f.storage}}};
 for(const [p,v] of [[path.join(root,'frost-install-v2.json'),marker],[path.join(root,'frost-execution-v2.json'),execution],[path.join(root,'.frost-program-v2.json'),book],[path.join(path.dirname(path.dirname(root)),'managed-state-v2.json'),state]])fs.writeFileSync(p,json(v));
}
test('native authentic same-run voice management shares the original profile store, preserves exact offline audio, refuses fake applied state and protected deletion',async t=>{
 const f=createFixture({write:true});t.after(()=>f.cleanup());enroll(f);
 let engineCalls=0;const fakeVoice=http.createServer((q,r)=>{engineCalls++;r.writeHead(500).end();});await bindFixtureLoopback(fakeVoice);t.after(()=>fakeVoice.close());
 const manager=()=>createModelsAndProvidersRoutes({root:f.program,source:f.web,dataDir:path.join(f.storage,'Data','Settings','Bridge'),voiceUrl:'http://127.0.0.1:'+fakeVoice.address().port,json(){}});
 let models=manager();const grant={runId:'isolated-voice-qa',token:randomBytes(32).toString('hex')};
 const backplane=createNativeVoiceProfileBackplane({grant,synthetic:true,invoke:(op,b)=>models.nativeVoiceProfiles(op,b,{synthetic:true})});
 const host=http.createServer((req,res)=>{if(req.url==='/_native-backend/v1/health'){res.end(json({appIdentity:'frost-native-bridge',protocol:1,runId:grant.runId,synthetic:true}));return;}void backplane.handle(req,res).then(ok=>{if(!ok)res.writeHead(404).end();});});await bindFixtureLoopback(host);t.after(()=>{host.closeAllConnections();host.close();});
 const url='http://127.0.0.1:'+host.address().port,headers={'Content-Type':'application/json','X-Frost-Native-Backend':grant.token,'X-Frost-Native-Run':grant.runId};
 const link=createNativeVoiceProfileLink({grant,port:host.address().port,synthetic:true}),op=createNativeVoiceProfileRoutes(link),voice='voice-profile-',request=(name,b={},h=headers)=>fetch(url+'/_native-backend/v1/voice-profile/'+name,{method:'POST',headers:h,body:JSON.stringify(b)});
 const wav=silentFixture(),storeRoot=path.join(f.storage,'Library','References','Voice'),file=path.join(storeRoot,'profiles.json'),samples=path.join(storeRoot,'samples'),baseline=f.snapshot();
 assert.equal((await request('list',{}, {'Content-Type':'application/json'})).status,403);assert.equal((await request('list',{}, {...headers,Origin:url})).status,403);
 assert.deepEqual((await op(voice+'list',{})).profiles,[]);
 const bad=Buffer.concat([Buffer.from('RIFF'),Buffer.alloc(2048)]).toString('base64');
 assert.equal((await request('add',{name:'bad',text:'bad',audio:bad,activate:false})).status,422);assert.equal(fs.readdirSync(samples).length,0);
 assert.equal(validateNativeVoiceWav(wav).duration,.125);
 const a=await op(voice+'add',{name:'isolated A',text:'synthetic A',audio:wav.toString('base64'),activate:true}),idA=a.profiles[0].id;
 assert.equal(a.desiredId,idA);assert.equal(a.appliedId,'');assert.equal(a.pending,true);assert.equal(a.activated,false);assert.equal(a.synced,false);assert.equal(a.protectedIds.length,0);
 const b=await op(voice+'add',{name:'isolated B',text:'synthetic B',audio:wav.toString('base64'),activate:false}),idB=b.profiles.find(x=>x.name==='isolated B').id;
 assert.deepEqual(Buffer.from((await op(voice+'audio',{id:idA})).base64,'base64'),wav);assert.equal((await op(voice+'audio',{id:idB})).sha256,hash(wav));
 const notAdmitted=await request('activate',{id:idB,allowOffline:false});assert.equal(notAdmitted.status,409);
 const pending=await op(voice+'activate',{id:idB,allowOffline:true});assert.equal(pending.desiredId,idB);assert.equal(pending.appliedId,'');assert.equal(pending.pending,true);
 const overview=await models.nativeModelOverview({synthetic:true});assert.equal(overview.voice.profiles.desiredId,idB);assert.equal(overview.voice.profiles.profiles.some(x=>'file' in x),false);assert.equal(!!overview.drawing&&!!overview.hardware,true);
 models=manager();assert.equal((await op(voice+'list')).desiredId,idB);
 const raw=JSON.parse(fs.readFileSync(file)),originalA=raw.profiles.find(x=>x.id===idA),originalB=raw.profiles.find(x=>x.id===idB);assert.equal('file' in pending.profiles[0],false);
 // Simulate a previously acknowledged old profile; no actual model is touched.
 fs.writeFileSync(file,JSON.stringify({...raw,appliedId:idA,activeId:idA,protectedIds:[idA]}));
 const diskBefore=fs.readFileSync(file);assert.equal((await request('delete',{id:idA})).status,409);assert.deepEqual(fs.readFileSync(file),diskBefore);assert.deepEqual(fs.readFileSync(path.join(samples,originalA.file)),wav);
 const deleted=await op(voice+'delete',{id:idB});assert.equal(deleted.profiles.length,1);assert.equal(deleted.appliedId,idA);assert.equal(fs.existsSync(path.join(samples,originalB.file)),false);assert.equal(fs.existsSync(path.join(samples,originalA.file)),true);
 const decoy=path.join(f.storage,'unrelated-synthetic.wav'),aFile=path.join(samples,originalA.file);fs.renameSync(aFile,decoy);fs.linkSync(decoy,aFile);
 assert.equal((await request('audio',{id:idA})).status,409);assert.deepEqual(fs.readFileSync(decoy),wav);
 const blocked=await models.nativeModelOverview({synthetic:true});assert.equal(blocked.voice.profiles.unavailable,true);assert.ok(blocked.voice.profileError);assert.equal(!!blocked.drawing&&!!blocked.hardware,true);
 assert.equal(engineCalls,0);assert.deepEqual(f.snapshot(),baseline);
});
test('native voice text exact solo/group revision, full >500 chars, explicit 3000 cap and stale negatives, no writes or providers',async t=>{
 const f=createFixture({write:true});let svc;t.after(async()=>{await svc?.stop();f.cleanup();});const original=path.join(f.chats,'actor-a','原历史.jsonl'),line='甲'.repeat(2999)+'🐉尾巴超出',msg={name:'synthetic',is_user:false,mes:line};fs.appendFileSync(original,JSON.stringify(msg)+'\n');const baseline=f.snapshot();
 svc=await startFixture(f);const h={Origin:svc.origin,'Content-Type':'application/json'},raw=(r,b={})=>fetch(svc.origin+'/native-api/'+r,{method:'POST',headers:h,body:JSON.stringify({version:1,account:'default-user',...b})});
 const session=await raw('session',{ticket:svc.ticket});h.Cookie=session.headers.get('set-cookie').split(';')[0];h['X-Frost-Native-Session']=(await session.json()).proof;
 async function get(r,b){const x=await raw(r,b),v=await x.json();assert.equal(x.status,200,JSON.stringify(v));return v.data;}
 await get('bootstrap');const roleId='actor-a.png',historyId='原历史.jsonl',r=await get('history-window',{roleId,historyId,limit:24});assert.equal(r.rows.at(-1).mes.length,500);
 const text=await get('voice-message-text',{roleId,historyId,revision:r.revision,line:43});assert.equal(text.text,'甲'.repeat(2999));assert.equal(text.originalLength,line.length);assert.equal(text.truncated,true);assert.equal(text.line,43);
 const g=await get('group-read',{groupId:'group-fixture'}),hist=await get('group-window',{groupId:g.id,groupRevision:g.revision,historyId:'group-fixture.jsonl'});
 const exact=await get('voice-message-text',{groupId:g.id,groupRevision:g.revision,historyId:'group-fixture.jsonl',revision:hist.revision,line:1});assert.equal(exact.text,'群原文件，禁止写');assert.equal(exact.truncated,false);
 for(const input of [{roleId,historyId,revision:'0'.repeat(64),line:43},{groupId:g.id,groupRevision:'0'.repeat(64),historyId:'group-fixture.jsonl',revision:hist.revision,line:1}])assert.equal((await raw('voice-message-text',input)).status,409);
 assert.equal((await raw('voice-message-text',{groupId:g.id,groupRevision:g.revision,roleId,historyId,revision:r.revision,line:43})).status,400);assert.equal((await raw('voice-message-text',{roleId,historyId,revision:r.revision,line:0})).status,400);
 assert.deepEqual(f.snapshot(),baseline);assert.equal(svc.providerRequests.length,0);
});

test('hold release before fake microphone permission resolves never starts a later recorder or submits a blob',async t=>{
 const {createSpeechRecognizer}=await import('../../../extensions/courtyard-workspace/speech-input.js');
 const originals=Object.fromEntries(['navigator','MediaRecorder','fetch'].map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]));
 t.after(()=>{for(const [key,descriptor] of Object.entries(originals)){if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];}});
 let grant,permissionCalls=0,constructed=0,started=0,trackStops=0,fetches=0,ended=0,finals=0;
 const stream={getTracks:()=>[track],getAudioTracks:()=>[track]},track={stop(){trackStops++;},addEventListener(){}};
 Object.defineProperty(globalThis,'navigator',{configurable:true,value:{mediaDevices:{getUserMedia(){permissionCalls++;return new Promise(r=>{grant=r;});}}}});
 Object.defineProperty(globalThis,'MediaRecorder',{configurable:true,value:class {constructor(){constructed++;this.state='inactive';}start(){started++;this.state='recording';}stop(){this.state='inactive';this.onstop?.();}}});
 Object.defineProperty(globalThis,'fetch',{configurable:true,value:async()=>{fetches++;throw Error('fake test must not fetch');}});
 const recognizer=createSpeechRecognizer({customEndpoint:'http://127.0.0.1:7/transcribe'});
 const pending=recognizer.start({onFinal:()=>finals++,onEnd:()=>ended++,onError:e=>assert.fail(e.message)});
 assert.equal(permissionCalls,1);recognizer.stop({discard:false});grant(stream);await pending;
 assert.deepEqual({constructed,started,trackStops,fetches,ended,finals},{constructed:0,started:0,trackStops:1,fetches:0,ended:1,finals:0});
});

test('native model overview neither follows a foreign voice junction nor hides unrelated model sections; original legacy method remains separate',async t=>{
 const f=createFixture({write:true});t.after(()=>f.cleanup());enroll(f);
 const intended=path.join(f.storage,'Library','References','Voice'),decoy=path.join(f.storage,'voice-decoy-synthetic');fs.mkdirSync(path.dirname(intended),{recursive:true});fs.mkdirSync(path.join(decoy,'samples'),{recursive:true});fs.symlinkSync(decoy,intended,process.platform==='win32'?'junction':'dir');
 const bytes=json({profiles:[{id:'decoy-fixture',name:'合成无关资料',text:'不是此音色库',file:'decoy.wav',createdAt:1}],activeId:''});fs.writeFileSync(path.join(decoy,'profiles.json'),bytes);
 const routes=createModelsAndProvidersRoutes({root:f.program,source:f.web,dataDir:path.join(f.storage,'Data','Settings','Bridge'),json(){}});
 assert.throws(()=>routes.nativeVoiceProfiles('list',{}, {synthetic:true}),{statusCode:409});
 assert.equal(routes.probeVoiceReadiness().profiles.profiles[0].id,'decoy-fixture'); // legacy helper, not exposed on native route
 const v=await routes.nativeModelOverview({synthetic:true});assert.equal(v.voice.profiles.unavailable,true);assert.ok(v.voice.profileError);assert.equal(JSON.stringify(v).includes('decoy-fixture'),false);assert.ok(v.hardware&&v.drawing&&Array.isArray(v.chatProviders));assert.deepEqual(fs.readFileSync(path.join(decoy,'profiles.json')),bytes);
});
