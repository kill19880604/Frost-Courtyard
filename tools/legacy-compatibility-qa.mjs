// Router/parsers only: S0 -> reviewed Native -> S0 compatibility on a new synthetic S0 tree.
// This intentionally does NOT start any real desktop shell, Bridge, Gateway, QQ, AGY or provider.
// Usage: node legacy-compatibility-qa.mjs ABSOLUTE_RECOVERED_S0_ROOT ABSOLUTE_REVIEWED_NATIVE_SOURCE
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import net from 'node:net';import tls from 'node:tls';import http from 'node:http';import https from 'node:https';import dgram from 'node:dgram';import childProcess from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import http2 from 'node:http2';import dns from 'node:dns';import workers from 'node:worker_threads';import cluster from 'node:cluster';
import {createHash,randomUUID} from 'node:crypto';import {crc32,deflateSync} from 'node:zlib';
import {pathToFileURL,fileURLToPath} from 'node:url';

const eq=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const sha=b=>createHash('sha256').update(b).digest('hex');
const stamp='2026-01-01T00:00:00.000Z',account='default-user',fixtureName='neutral fixture';
const physical=p=>fs.realpathSync.native(p);
const sub=(r,p)=>path.resolve(p).startsWith(path.resolve(r)+path.sep);
function plainDir(p){const s=fs.lstatSync(p);assert.ok(s.isDirectory()&&!s.isSymbolicLink());assert.ok(eq(physical(p),path.resolve(p)));return p;}
function inputRoot(p){assert.ok(typeof p==='string'&&path.isAbsolute(p),'Require explicit absolute code roots');return plainDir(path.resolve(p));}
function code(root,relative){assert.ok(/^[A-Za-z0-9_@.\/-]+$/.test(relative)&&!relative.split('/').includes('..'));const p=path.join(root,relative);assert.ok(sub(root,p)&&fs.lstatSync(p).isFile()&&eq(physical(p),p),'Reviewed input file must be ordinary and within code root');return p;}
const readModule=(root,relative)=>import(pathToFileURL(code(root,relative)).href);
const legacy=inputRoot(process.argv[2]),current=inputRoot(process.argv[3]);assert.ok(!eq(legacy,current),'Independent code roots required');
code(legacy,'frost-layout-v1');code(current,'tavern-kit/native-workspace/repository.mjs');
const temp=physical(os.tmpdir()),base=fs.mkdtempSync(path.join(temp,'frost-s0-compat-'));
plainDir(base);assert.ok(eq(path.dirname(base),temp)&&path.basename(base).startsWith('frost-s0-compat-'));
const storage=path.join(base,'storage');fs.mkdirSync(storage);
const webRoot=path.join(storage,'Data','Settings','Web'),web=path.join(webRoot,account),qq=path.join(storage,'Data','QQ','Runtime',account),store=path.join(storage,'Data','QQ','Store');
const environment=Object.fromEntries(['HOME','USERPROFILE','LOCALAPPDATA','APPDATA','CODEX_HOME','TAVERN_DATA_DIR','TAVERN_WEB_DATA_DIR'].map(k=>[k,process.env[k]]));
const blocked=[];
function stop(label){return function(..._args){blocked.push(label);throw Error('External/child network prohibited in compatibility fixture: '+label);};}
function deny(object,key,label){if(typeof object?.[key]==='function'){const guard=stop(label);object[key]=guard;assert.equal(object[key],guard,'Failed to install '+label);}}
const summary={schema:1,mode:'router-parser-only',synthetic:true,node:process.version,networkOrProcessAttempts:[],checks:{},limits:['No complete desktop EXE, model provider, AGY, Work, actual QQ login/send or GPU was started.','No real user documents or credentials were read.','Node builtin API guards are retained until process exit; not an OS sandbox or full legacy desktop launch.']};
try{
 for(const k of Object.keys(environment)){const p=path.join(base,'empty-profile',k);fs.mkdirSync(p,{recursive:true});process.env[k]=p;}
 process.env.TAVERN_DATA_DIR=path.join(base,'unused-standalone-data');process.env.TAVERN_WEB_DATA_DIR=webRoot;
 process.chdir(base);globalThis.DATA_ROOT=webRoot;
 deny(net.Socket.prototype,'connect','socket.connect');deny(net.Server.prototype,'listen','server.listen');deny(net,'connect','net.connect');deny(net,'createConnection','net.createConnection');
 deny(tls,'connect','tls.connect');deny(http,'request','http.request');deny(http,'get','http.get');deny(https,'request','https.request');deny(https,'get','https.get');deny(dgram,'createSocket','dgram.createSocket');
 for(const k of ['spawn','spawnSync','exec','execSync','execFile','execFileSync','fork'])deny(childProcess,k,'child_process.'+k);
 for(const k of ['connect','createServer','createSecureServer'])deny(http2,k,'http2.'+k);
 for(const k of ['lookup','lookupService','resolve','resolve4','resolve6','resolveAny','resolveCaa','resolveCname','resolveMx','resolveNaptr','resolveNs','resolvePtr','resolveSoa','resolveSrv','resolveTlsa','resolveTxt','reverse','setServers']){deny(dns,k,'dns.'+k);deny(dns.promises,k,'dns.promises.'+k);deny(dns.Resolver?.prototype,k,'dns.Resolver.'+k);deny(dns.promises.Resolver?.prototype,k,'dns.promises.Resolver.'+k);}
 deny(workers,'Worker','worker_threads.Worker');deny(cluster,'fork','cluster.fork');deny(globalThis,'WebSocket','WebSocket');deny(globalThis,'EventSource','EventSource');
 syncBuiltinESMExports();
 // Fail before business imports if the previously unguarded named APIs are not actually blocked.
 for(const [label,fn] of [['http2.connect',()=>http2.connect('http://127.0.0.1:9')],['dns.lookup',()=>dns.lookup('localhost')],['dns.promises.resolve6',()=>dns.promises.resolve6('localhost')],['worker_threads.Worker',()=>new workers.Worker('not-an-approved-worker-path')]])assert.throws(fn,e=>String(e.message).endsWith(label));
 assert.deepEqual(blocked,['http2.connect','dns.lookup','dns.promises.resolve6','worker_threads.Worker']);summary.guardSelfChecks=blocked.splice(0);
 process.on('exit',()=>{if(blocked.length)process.exitCode=1;});
 // Old ST imports Wasm image-codec support but no actual processing/network is requested.
 const wasm=code(legacy,'SillyTavern/node_modules/@jsquash/png/codec/pkg/squoosh_png_bg.wasm');
 globalThis.fetch=async input=>{const u=new URL(input?.url||String(input));if(u.protocol==='file:'&&eq(physical(fileURLToPath(u)),wasm))return new Response(fs.readFileSync(wasm),{headers:{'Content-Type':'application/wasm'}});blocked.push('fetch');throw Error('Only approved local package Wasm is readable');};
 const cfg=path.join(base,'config.yaml');fs.writeFileSync(cfg,'performance:\n  useDiskCache: false\nbackups:\n  chat:\n    enabled: false\n    checkIntegrity: true\n    throttleInterval: 1\n');
 const {setConfigFilePath}=await readModule(legacy,'SillyTavern/src/util.js');setConfigFilePath(cfg);
 const {getUserDirectories}=await readModule(legacy,'SillyTavern/src/users.js');
 const {router:oldChat,getChatData}=await readModule(legacy,'SillyTavern/src/endpoints/chats.js');
 const {router:oldGroup}=await readModule(legacy,'SillyTavern/src/endpoints/groups.js');
 const oldCard=await readModule(legacy,'SillyTavern/src/character-card-parser.js');
 const oldCharacter=await readModule(legacy,'SillyTavern/src/endpoints/characters.js');
 const dirs=getUserDirectories(account);assert.ok(eq(dirs.root,web));
 for(const channel of ['Web','QQ']){
   const profile=channel==='Web'?web:qq;fs.mkdirSync(profile,{recursive:true});
   const mappings=[['characters','Data/Characters/'+channel+'/characters'],['User Avatars','Data/Characters/'+channel+'/User Avatars'],['chats','Data/Conversations/'+channel+'/chats'],['groups','Data/Conversations/'+channel+'/groups'],['group chats','Data/Conversations/'+channel+'/group chats'],['worlds','Data/Memories/'+channel+'/worlds'],['vectors','Data/Memories/'+channel+'/vectors'],['user/images','Library/Images/'+channel],['user/files','Library/Audio/'+channel]];
   for(const [rel,targetRel] of mappings){
      const target=path.join(storage,targetRel),link=path.join(profile,rel);
      assert.ok(sub(storage,target)&&sub(profile,link));fs.mkdirSync(target,{recursive:true});fs.mkdirSync(path.dirname(link),{recursive:true});
      fs.symlinkSync(target,link,process.platform==='win32'?'junction':'dir');
      assert.ok(fs.lstatSync(link).isSymbolicLink()&&eq(physical(link),target));
   }
 }
 for(const d of Object.values(dirs)){assert.ok(eq(d,web)||sub(web,d));if(!fs.existsSync(d))fs.mkdirSync(d,{recursive:true});}
 const contract=JSON.parse(fs.readFileSync(code(current,'deployment/Operations/layout-v1.contract.json'),'utf8')).directories;
 // All eighteen original Web/QQ business links, not a relocated clone directory.
 for(const channel of ['Web','QQ']){const profile=channel==='Web'?web:qq;for(const rel of ['characters','User Avatars','chats','groups','group chats','worlds','vectors','user/images','user/files']){
   const link=path.join(profile,rel),logical=path.relative(storage,link).replaceAll('\\','/'),target=contract[logical];
   assert.ok(typeof target==='string'&&fs.lstatSync(link).isSymbolicLink()&&eq(physical(link),path.join(storage,target)),'Original S0 data contract must match');
 }}
 summary.checks.s0={webAndQQExactBusinessLinks:18,profile:account};
 async function local(router,route,body){
   const matches=router.stack.filter(x=>x.route?.path===route&&x.route.methods.post);assert.equal(matches.length,1,'Expected exact existing router registration '+route);
   const req={method:'POST',body:structuredClone(body),query:{},originalUrl:'/fixture'+route,user:{directories:dirs,profile:{handle:account}}};
   const res={statusCode:200,value:undefined,sent:false,status(n){this.statusCode=n;return this;},send(v){this.sent=true;this.value=v;return this;},json(v){return this.send(v);},sendStatus(n){this.statusCode=n;this.sent=true;return this;}};
   for(const layer of matches[0].route.stack){let next=false;await layer.handle(req,res,err=>{if(err)throw err;next=true;});if(!next)break;}
   assert.equal(res.statusCode,200,'Old router '+route+' failed');assert.ok(res.sent,'No old route terminal response '+route);return res.value;
 }
 function chunk(tag,bytes){const r=Buffer.alloc(bytes.length+12);r.writeUInt32BE(bytes.length);r.write(tag,4);bytes.copy(r,8);r.writeUInt32BE(crc32(r.subarray(4,-4)),r.length-4);return r;}
 function basicPng(){const h=Buffer.alloc(13);h.writeUInt32BE(1,0);h.writeUInt32BE(1,4);h[8]=8;h[9]=6;return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',h),chunk('IDAT',deflateSync(Buffer.from([0,120,90,150,255]))),chunk('IEND',Buffer.alloc(0))]);}
 const png=basicPng();
 const cards={};
 for(const [id,name,desc] of [['role-a','甲','甲的旧角色说明'],['role-b','乙','乙的独立角色说明']]){
   const card={spec:'chara_card_v2',spec_version:'2.0',name,description:desc,personality:'中性',scenario:'合成',first_mes:'原始开场',mes_example:'',tags:[],data:{name,description:desc,personality:'中性',scenario:'合成',first_mes:'原始开场',mes_example:'',creator_notes:'测试',character_book:{name:'内嵌',entries:[]},alternate_greetings:[],tags:[],extensions:{fictional_vendor:{number:42}}},fictional_vendor_card:{keep:['unknown',42]}};
   const file=path.join(dirs.characters,id+'.png');fs.writeFileSync(file,oldCard.write(png,JSON.stringify(card)));const parsed=JSON.parse(await oldCard.parse(file));assert.deepEqual(parsed.fictional_vendor_card,card.fictional_vendor_card);assert.deepEqual(parsed.data.extensions.fictional_vendor,card.data.extensions.fictional_vendor);cards[id]={file,hash:sha(fs.readFileSync(file)),parsed};
   fs.mkdirSync(path.join(dirs.chats,id));
 }
 fs.writeFileSync(path.join(dirs.avatars,'fixture.png'),png);
 const settings={username:fixtureName,firstRun:false,user_avatar:'fixture.png',power_user:{personas:{'fixture.png':fixtureName},persona_descriptions:{'fixture.png':{description:'合成用户'}}}};
 const settingsFile=path.join(web,'settings.json');fs.writeFileSync(settingsFile,JSON.stringify(settings));
 const actor=await local(oldCharacter.router,'/get',{avatar_url:'role-a.png'});assert.equal(actor.data.name,'甲');
 const oldRows=[{user_name:fixtureName,character_name:'甲',chat_metadata:{integrity:'legacy-solo-integrity-v1',vendor:{unknown:['原字段',42]},scenario:'原位'}},
   {name:fixtureName,is_user:true,is_system:false,send_date:stamp,mes:'旧单聊用户原文',extra:{vendor:{keep:true}},unknown_payload:{nonexistent_future_field:1}},
   {name:'甲',is_user:false,is_system:false,send_date:stamp,mes:'旧单聊角色原文',extra:{opaque:['旧',7]},future_field:{preserve:true}}];
 assert.deepEqual(await local(oldChat,'/save',{avatar_url:'role-a.png',file_name:'old-solo',chat:oldRows}),{ok:true});
 assert.deepEqual(await local(oldChat,'/get',{avatar_url:'role-a.png',file_name:'old-solo'}),oldRows);
 const soloFile=path.join(physical(dirs.chats),'role-a','old-solo.jsonl'),soloBefore=fs.readFileSync(soloFile);
 assert.deepEqual(getChatData(soloFile),oldRows);assert.ok(!fs.existsSync(path.join(dirs.chats,'role-b','old-solo.jsonl')));
 const created=await local(oldGroup,'/create',{name:'合成原群',members:['role-a.png','role-b.png'],chat_id:'old-group',chats:['old-group'],disabled_members:[]});
 assert.ok(/^\d+$/.test(created.id));
 const groupMeta={...created,fictional_vendor_group:{opaque:'group metadata retained',flag:true}};
 assert.deepEqual(await local(oldGroup,'/edit',groupMeta),{ok:true});
 const groupRows=[{chat_metadata:{integrity:'legacy-group-integrity-v1',vendor_group:['opaque',42]},user_name:fixtureName,character_name:'Group'},
   {name:fixtureName,is_user:true,is_system:false,send_date:stamp,mes:'旧群用户原文',extra:{group_vendor:1}},
   {name:'乙',is_user:false,is_system:false,send_date:stamp,mes:'乙的旧群发言',original_avatar:'role-b.png',extra:{opaque:'B'}},
   {name:'甲',is_user:false,is_system:false,send_date:stamp,mes:'甲的旧群发言',original_avatar:'role-a.png',extra:{opaque:'A'}}];
 assert.deepEqual(await local(oldChat,'/group/save',{id:'old-group',chat:groupRows}),{ok:true});
 assert.deepEqual(await local(oldChat,'/group/get',{id:'old-group'}),groupRows);
 assert.deepEqual((await local(oldGroup,'/all',{})).find(g=>g.id===created.id).fictional_vendor_group,groupMeta.fictional_vendor_group);
 const groupFile=path.join(physical(dirs.groupChats),'old-group.jsonl'),groupIdx=path.join(physical(dirs.groups),created.id+'.json'),groupBefore=fs.readFileSync(groupFile),groupMetaBefore=fs.readFileSync(groupIdx),settingsBefore=fs.readFileSync(settingsFile);
 const {createNativeReadonlyRepository}=await readModule(current,'tavern-kit/native-workspace/repository.mjs');
 const {prepareNativeGroupTurn,commitNativeGroupTurn}=await readModule(current,'tavern-kit/native-workspace/session-writes.mjs');
 const {assertNativeWebGroup}=await readModule(current,'tavern-kit/native-workspace/group-boundary.mjs');
 const {openHistoryWindow}=await readModule(current,'tavern-kit/core/history-window.mjs');
 const repo=createNativeReadonlyRepository({managed:true,managedProfile:'synthetic',storageRoot:storage,webDataDir:web,workspaceFile:path.join(storage,'Data','Settings','Bridge','workspace.json')},{writeEnabled:true});
 const boot=repo.bootstrap();assert.equal(boot.account,account);assert.equal(boot.roles.length,2);
 assert.equal(repo.role('role-a.png').name,'甲');assert.equal(repo.role('role-a.png').description,'甲的旧角色说明');assert.equal(repo.role('role-b.png').description,'乙的独立角色说明');
 assert.deepEqual(repo.historyList('role-a.png').map(h=>h.id),['old-solo.jsonl']);assert.equal(repo.historyList('role-b.png').length,0);
 const soloPage=await repo.historyWindow('role-a.png','old-solo.jsonl',{limit:2});assert.equal(soloPage.revision,sha(soloBefore));assert.deepEqual(soloPage.rows.map(r=>r.mes),oldRows.slice(1).map(r=>r.mes));
 const args={roleId:'role-a.png',historyId:'old-solo.jsonl',revision:soloPage.revision,requestId:randomUUID(),userText:'Native合成续写用户',assistantText:'Native合成续写答复',createdAt:stamp,modelId:'synthetic-not-called'};
 const prepared=repo.writes.prepareTurn(args);assert.equal(prepared.file,soloFile);assert.deepEqual(prepared.snapshot.rows,oldRows);assert.deepEqual(prepared.history,oldRows.slice(1).map(row=>({role:row.is_user?'user':'assistant',content:row.mes})));
 assert.deepEqual(fs.readFileSync(soloFile),soloBefore);
 const committed=repo.writes.appendTurn(args);assert.equal(committed.replayed,false);
 const soloAfter=fs.readFileSync(soloFile);assert.deepEqual(soloAfter.subarray(0,soloBefore.length),soloBefore);
 assert.equal(repo.writes.appendTurn(args).replayed,true);assert.deepEqual(fs.readFileSync(soloFile),soloAfter);
 assert.throws(()=>repo.writes.appendTurn({...args,requestId:randomUUID(),userText:'stale'}),/原会话/);assert.deepEqual(fs.readFileSync(soloFile),soloAfter);
 const oldAfter=await local(oldChat,'/get',{avatar_url:'role-a.png',file_name:'old-solo'});assert.deepEqual(oldAfter.slice(0,oldRows.length),oldRows);assert.deepEqual(oldAfter.slice(-2).map(x=>x.mes),[args.userText,args.assistantText]);assert.equal(oldAfter.at(-1).extra.frost_native_request.id,args.requestId);
 const oldContinuation=[...oldAfter,{name:fixtureName,is_user:true,is_system:false,send_date:stamp,mes:'回滚旧酒馆继续保存',extra:{legacy_after_native:true}}];
 assert.deepEqual(await local(oldChat,'/save',{avatar_url:'role-a.png',file_name:'old-solo',chat:oldContinuation}),{ok:true});
 assert.deepEqual(await local(oldChat,'/get',{avatar_url:'role-a.png',file_name:'old-solo'}),oldContinuation);assert.deepEqual(fs.readFileSync(soloFile).subarray(0,soloAfter.length),soloAfter);
 const nativeReload=await repo.historyWindow('role-a.png','old-solo.jsonl',{limit:8});assert.deepEqual(nativeReload.rows.map(r=>r.mes),oldContinuation.slice(1).map(r=>r.mes));
 summary.checks.solo={oldRouterWritesAndReads:true,newReaderSameHashBefore:true,oldRows:oldRows.length,afterNativeRows:oldAfter.length,afterRollbackWriteRows:oldContinuation.length,oldPrefixIdentical:true,unknownFieldsAndIntegrityPreserved:true,nativeReplayAndStaleRevision:true,oldRouterContinuesWritingAfterNativeAndNativeReadsAgain:true};
 const group=assertNativeWebGroup(web,{groupId:created.id,conversationId:'old-group',roleId:'role-a.png'});assert.equal(group.file,groupFile);assert.deepEqual(group.group.fictional_vendor_group,groupMeta.fictional_vendor_group);
 const gh=await openHistoryWindow(group.file,{limit:3});assert.equal(gh.revision,sha(groupBefore));assert.deepEqual(gh.rows.map(x=>x.mes),groupRows.slice(1).map(r=>r.mes));
 const gargs={groupId:created.id,historyId:'old-group.jsonl',groupRevision:group.revision,roleId:'role-a.png',roleName:'甲',revision:gh.revision,requestId:randomUUID(),userText:'Native群用户',assistantText:'Native群甲回答',createdAt:stamp,modelId:'synthetic-not-called'};
 const gp=prepareNativeGroupTurn(web,gargs);assert.deepEqual(gp.snapshot.rows,groupRows);assert.deepEqual(gp.history.map(h=>h.role),['user','user','assistant']);assert.ok(gp.history[1].content.includes('乙')&&gp.history[1].content.includes('role-b.png'));
 assert.throws(()=>prepareNativeGroupTurn(web,{...gargs,roleId:'not-member.png'}),e=>e.statusCode===403);
 assert.deepEqual(fs.readFileSync(groupFile),groupBefore);
 const gc=commitNativeGroupTurn(web,gargs);assert.equal(gc.replayed,false);
 const groupAfter=fs.readFileSync(groupFile);assert.deepEqual(groupAfter.subarray(0,groupBefore.length),groupBefore);assert.equal(commitNativeGroupTurn(web,gargs).replayed,true);
 const oldGroupAfter=await local(oldChat,'/group/get',{id:'old-group'});assert.deepEqual(oldGroupAfter.slice(0,groupRows.length),groupRows);assert.deepEqual(oldGroupAfter.slice(-2).map(x=>x.mes),[gargs.userText,gargs.assistantText]);assert.equal(oldGroupAfter.at(-1).original_avatar,'role-a.png');
 assert.deepEqual(oldGroupAfter.at(-1).extra.frost_native_group,{groupId:created.id,roleId:'role-a.png'});
 assert.deepEqual(fs.readFileSync(groupIdx),groupMetaBefore);assert.deepEqual(fs.readFileSync(settingsFile),settingsBefore);
 for(const c of Object.values(cards)){assert.equal(sha(fs.readFileSync(c.file)),c.hash);}
 summary.checks.cards={oldParserWritten:2,oldRoleRouterRead:true,newNativeRead:true,originalCardHashesUnchanged:true,settingsBytesUnchanged:true};
 const oldGroupContinuation=[...oldGroupAfter,{name:'乙',is_user:false,is_system:false,send_date:stamp,mes:'回滚旧群乙继续保存',original_avatar:'role-b.png',extra:{legacy_after_native:true}}];
 assert.deepEqual(await local(oldChat,'/group/save',{id:'old-group',chat:oldGroupContinuation}),{ok:true});
 assert.deepEqual(await local(oldChat,'/group/get',{id:'old-group'}),oldGroupContinuation);assert.deepEqual(fs.readFileSync(groupFile).subarray(0,groupAfter.length),groupAfter);assert.deepEqual(fs.readFileSync(groupIdx),groupMetaBefore);
 const groupReload=await openHistoryWindow(group.file,{limit:8});assert.deepEqual(groupReload.rows.map(r=>r.mes),oldGroupContinuation.slice(1).map(r=>r.mes));
 summary.checks.group={oldRouterCreatedAndEditedIndex:true,oldRouterWritesAndReads:true,newMemberBoundaryAndOldSpeakerRecognized:true,oldRows:groupRows.length,afterNativeRows:oldGroupAfter.length,afterRollbackWriteRows:oldGroupContinuation.length,oldPrefixAndIndexIdentical:true,oldRouterReadsNewMemberReceipt:true,wrongMemberDenied:true,oldRouterContinuesWritingAfterNativeAndNativeReadsAgain:true};
 // Pure QQ journal/cache and explicit legacy association; no OneBot socket or QQ server imported.
 fs.mkdirSync(store,{recursive:true});
 const oldCore=await readModule(legacy,'tavern-kit/qq/core.mjs'),newCore=await readModule(current,'tavern-kit/qq/core.mjs');
 const oldCacheMod=await readModule(legacy,'tavern-kit/qq/history.mjs'),newCacheMod=await readModule(current,'tavern-kit/qq/history.mjs');
 const oldJ=await readModule(legacy,'tavern-kit/qq/history-journal.mjs'),newJ=await readModule(current,'tavern-kit/qq/history-journal.mjs');
 const oldPrefs=await readModule(legacy,'tavern-kit/qq/reply-preferences.mjs'),newPrefs=await readModule(current,'tavern-kit/qq/reply-preferences.mjs');
 const {buildNativeQQHistory}=await readModule(current,'tavern-kit/qq/native-history.mjs');
 const owner='10001',other='10002';
 for(const [kind,target] of [['private','20001'],['group','30001']]){
    const oldId=oldCore.bindingId(kind,target);assert.equal(newCore.bindingId(kind,target),oldId);
    const file=path.join(store,owner+'-'+oldId+'.json'),oldCache=oldCacheMod.createHistoryCache(),journal=oldJ.historyJournal(store,oldCache,()=>{});
    const user=(id,text)=>({role:'user',jobId:id,text:kind==='group'?'中性成员（QQ 20001）：'+text:text,unknown_vendor:{keep:true},time:stamp});
    const rows=[user('old-job','旧QQ用户'),{role:'assistant',jobId:'old-job',output:[{type:'text',text:'旧QQ回复'}],unknown_output:{keep:42},time:stamp},user('current-job','当前边界')];
    for(let i=0;i<rows.length;i++)journal.write(file,rows.slice(0,i+1),i);await journal.flush();assert.deepEqual(oldCache.read(file),rows);
    const state={bindings:[{id:oldId,kind,target,character:'role-a.png'}],jobs:[],replyPreferences:{accounts:{}}};newCore.assignLegacyBindingOwners(state,fs.readdirSync(store));
    const scoped=newCore.bindingId(kind,target,owner);assert.notEqual(scoped,oldId);assert.equal(newCore.accountBinding(state,owner,scoped).id,oldId);assert.equal(newCore.accountBinding(state,other,oldId),null);
    const nc=newCacheMod.createHistoryCache(),newRows=nc.read(file);assert.deepEqual(newRows,rows);
    const projected=buildNativeQQHistory({rows:newRows,job:{id:'current-job',kind},scope:{channel:'qq',accountId:owner,conversationId:oldId,roleId:'role-a.png',actorId:target},dataRoot:qq,storageRoot:storage});
    assert.deepEqual(projected.history,[{role:'user',content:rows[0].text},{role:'assistant',content:'旧QQ回复'}]);
    const nj=newJ.historyJournal(store,nc,()=>{}),after=[...newRows,{role:'assistant',jobId:'current-job',output:[{type:'text',text:'Native合成QQ历史续写'}],nativeFixture:true,time:stamp}];
    nj.write(file,after,after.length-1);await nj.flush();oldCache.invalidate(file);assert.deepEqual(oldCache.read(file),after);
    assert.deepEqual(oldCache.read(file).slice(0,rows.length),rows);assert.ok(!fs.existsSync(path.join(store,other+'-'+oldId+'.json')));
    const originalPath=physical(file),beforeRollback=sha(fs.readFileSync(file));
    const oldSavedPreferences=oldPrefs.saveReplyPreference(oldPrefs.rememberReplyAccount(null,owner),owner,false,{kind,target,enabled:false});
    state.replyPreferences=oldSavedPreferences;
    const oldCurrent=oldPrefs.readReplyPreferences(state.replyPreferences,owner),newCurrent=newPrefs.readReplyPreferences(state.replyPreferences,owner);
    assert.deepEqual(newCurrent,oldCurrent);assert.equal(oldCurrent.account,owner);assert.equal(oldCurrent.revision,1);assert.equal(newCore.accountBinding(state,owner,scoped).id,oldId);assert.equal(newCore.accountBinding(state,other,oldId),null);
    const rollbackUser={...user('rollback-job','回滚旧QQ继续记录'),legacy_after_native:{keep:'old writer'}};
    const rollbackRows=[...after,rollbackUser];journal.write(file,rollbackRows,rollbackRows.length-1);await journal.flush();assert.deepEqual(oldCache.read(file),rollbackRows);
    assert.equal(physical(file),originalPath);assert.notEqual(sha(fs.readFileSync(file)),beforeRollback);assert.ok(!fs.existsSync(path.join(store,owner+'-'+scoped+'.json'))&&!fs.existsSync(path.join(store,other+'-'+oldId+'.json'))&&!fs.existsSync(file+'.pending'));
    nc.invalidate(file);const newAfterRollback=nj.read(file);assert.deepEqual(newAfterRollback,rollbackRows);assert.deepEqual(newAfterRollback.slice(0,after.length),after);
    assert.deepEqual(newPrefs.readReplyPreferences(state.replyPreferences,owner),oldCurrent);assert.equal(newCore.accountBinding(state,owner,scoped).id,oldId);
    const reread=buildNativeQQHistory({rows:newAfterRollback,job:{id:'rollback-job',kind},scope:{channel:'qq',accountId:owner,conversationId:oldId,roleId:'role-a.png',actorId:target},dataRoot:qq,storageRoot:storage});
    assert.deepEqual(reread.history,[{role:'user',content:rows[0].text},{role:'assistant',content:'旧QQ回复'},{role:'user',content:rows[2].text},{role:'assistant',content:'Native合成QQ历史续写'}]);
    summary.checks['qq-'+kind]={oldJournalWrittenRows:rows.length,afterNativeJournalRows:after.length,afterRollbackOldJournalRows:rollbackRows.length,nativePureProjection:true,legacyIdRetained:true,sameOriginalCanonicalPath:true,explicitAccountScopedId:true,oldAndNewAccountPreferenceRevision:oldCurrent.revision,wrongAccountDenied:true,newJournalOldCacheRead:true,oldFieldsPreserved:true,oldJournalWritesAgainAfterNativeAndNativeReadsAgain:true};
 }
 assert.deepEqual(blocked,[],'No network or process attempts expected');
 summary.networkOrProcessAttempts=blocked;summary.result='passed';console.log(JSON.stringify(summary,null,2));
}finally{
 // This is a standalone QA process. Do not restore egress/process APIs or ambient account roots after checking them.
 process.chdir(temp);
 assert.ok(eq(physical(base),base)&&eq(path.dirname(base),temp)&&path.basename(base).startsWith('frost-s0-compat-'));
 // Remove only our exact test root. All linked targets were created within this root.
 fs.rmSync(base,{recursive:true,force:true});
}

