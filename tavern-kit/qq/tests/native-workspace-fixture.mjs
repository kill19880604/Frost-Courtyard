import {bindFixtureLoopback,reserveFixturePort} from './test-loopback-ports.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {randomBytes,createHash} from 'node:crypto';
import {crc32,deflateSync} from 'node:zlib';
import {fileURLToPath} from 'node:url';
import readline from 'node:readline';
import {withSessionLock} from '../../core/session-repository.mjs';
import {seedNativeK2} from './native-k2-fixture.mjs';
const source=fileURLToPath(new URL('../../../',import.meta.url));
const hash=b=>createHash('sha256').update(b).digest('hex');
const tok=()=>randomBytes(32).toString('hex');
function chunk(type,body){const b=Buffer.alloc(body.length+12);b.writeUInt32BE(body.length);b.write(type,4);body.copy(b,8);b.writeUInt32BE(crc32(b.subarray(4,-4)),b.length-4);return b;}
function png(data){
    const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(1,0);ihdr.writeUInt32BE(1,4);ihdr[8]=8;ihdr[9]=6;
    const metadata=Buffer.from('ccv3\0'+Buffer.from(JSON.stringify({spec:'chara_card_v3',spec_version:'3.0',data})).toString('base64'),'latin1');
    return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ihdr),chunk('IDAT',deflateSync(Buffer.from([0,180,100,200,255]))),chunk('tEXt',metadata),chunk('IEND',Buffer.alloc(0))]);
}
function copy(root,n){const dst=path.join(root,n);fs.mkdirSync(path.dirname(dst),{recursive:true});fs.copyFileSync(path.join(source,n),dst);}
function makeLink(target,link){fs.mkdirSync(target,{recursive:true});fs.symlinkSync(target,link,process.platform==='win32'?'junction':'dir');}
export function createFixture({write=false,owned=false,worldAdvanced=false,firstRun=false,k2=false,stt=false}={}){
    const base=fs.mkdtempSync(path.join(os.tmpdir(),'cw-native-synthetic-'));
    const program=path.join(base,'Programs','Frost Courtyard QA','versions','native-fixture'),storage=path.join(base,'storage');
    fs.mkdirSync(program,{recursive:true});fs.mkdirSync(storage);
    fs.writeFileSync(path.join(storage,'.frost-b-synthetic'),'FROST_SYNTHETIC_B_V2');
    fs.writeFileSync(path.join(program,'frost-install-v2.json'),JSON.stringify({schema:2,mode:'managed',profile:'synthetic',releaseId:'native-fixture',distributionDigest:'a'.repeat(64),storageRoot:storage}));
    const runtime=['tavern-kit/native-workspace/server.mjs','tavern-kit/native-workspace/repository.mjs','tavern-kit/native-workspace/session-writes.mjs','tavern-kit/core/s0-role-data-roots.mjs','tavern-kit/config/paths.mjs','tavern-kit/config/managed-layout.mjs','tavern-kit/core/history-window.mjs','tavern-kit/core/session-repository.mjs','tavern-kit/core/worldbook-repository.mjs','tavern-kit/core/persona-profile.mjs','tavern-kit/characters/card.mjs','extensions/courtyard-workspace/native-workspace/index.html','extensions/courtyard-workspace/native-workspace/main.js','extensions/courtyard-workspace/native-workspace/style.css','extensions/courtyard-workspace/desktop-shell.js','extensions/courtyard-workspace/modal.js','extensions/courtyard-workspace/icons.js','extensions/courtyard-workspace/provider-theme.css'];
    runtime.push('tavern-kit/core/role-world-bindings.mjs','tavern-kit/native-workspace/library-actions.mjs','tavern-kit/native-workspace/media-library.mjs','tavern-kit/workspace/media-query.mjs','tavern-kit/characters/role-vault.mjs','tavern-kit/characters/card-transfer-routes.mjs','tavern-kit/core/worldbook-service.mjs','extensions/courtyard-workspace/native-workspace/media-panel.js','extensions/courtyard-workspace/native-workspace/library-panel.js','extensions/courtyard-workspace/neko-emblem.png');
    if(write)runtime.push('tavern-kit/native-workspace/fixture-turns.mjs','tavern-kit/adapters/native-prompt-boundary.mjs','tavern-kit/core/prompt-compiler.mjs','tavern-kit/core/conversation.mjs','tavern-kit/core/contracts.mjs','tavern-kit/core/chat-provider.mjs','tavern-kit/adapters/openai-compatible-provider.mjs','tavern-kit/adapters/tool-stream.mjs','tavern-kit/adapters/frozen-lore-1_19/index.mjs','tavern-kit/adapters/frozen-lore-1_19/scan.mjs','tavern-kit/adapters/dialogue-examples.mjs','tavern-kit/core/worldbook-bindings.mjs');
    // Follow only explicit relative source imports from the curated runtime roots (no real Data, external packages or ST).
    runtime.push('extensions/courtyard-workspace/native-workspace/chat-image-panel.js','extensions/courtyard-workspace/native-workspace/connection-admin-panel.js','extensions/courtyard-workspace/native-workspace/qq-panel.js','extensions/courtyard-workspace/native-workspace/tools-panel.js','extensions/courtyard-workspace/native-workspace/tools.css','extensions/courtyard-workspace/native-workspace/history-panel.js','extensions/courtyard-workspace/native-workspace/settings-panel.js','extensions/courtyard-workspace/native-workspace/settings-tab-drag.js','extensions/courtyard-workspace/native-workspace/settings.css');
    runtime.push('extensions/courtyard-workspace/native-workspace/native-material.js','extensions/courtyard-workspace/native-workspace/native-material.css','extensions/courtyard-workspace/liquid-controls.js','extensions/courtyard-workspace/provider-emblem.js','extensions/courtyard-workspace/emblem-motion.js','extensions/courtyard-workspace/emblem-optics.webp','extensions/courtyard-workspace/vendor/liquid-glass.js','extensions/courtyard-workspace/worldbook-keywords.js','extensions/courtyard-workspace/native-workspace/world-binding-panel.js');
    runtime.push('extensions/courtyard-workspace/native-workspace/native-commands.js','extensions/courtyard-workspace/command-palette.js','extensions/courtyard-workspace/command-filter.js','extensions/courtyard-workspace/layers.js','extensions/courtyard-workspace/motion.js','extensions/courtyard-workspace/native-workspace/native-surface-motion.js','extensions/courtyard-workspace/native-workspace/native-surface-motion.css','extensions/courtyard-workspace/glass-optics.js','extensions/courtyard-workspace/glass-optics-worker.js');
    for(const name of ['openai','gemini','deepseek','claude'])runtime.push('extensions/courtyard-workspace/portraits/'+name+'.webp');
    runtime.push('extensions/courtyard-workspace/native-workspace/presets-panel.js');
    runtime.push('extensions/courtyard-workspace/conversation-commands.js','extensions/courtyard-workspace/native-conversation-command.js');
    runtime.push('extensions/courtyard-workspace/native-workspace/chat-header-panel.js','extensions/courtyard-workspace/model-catalog.js');
    if(owned)runtime.push('extensions/courtyard-workspace/native-chat-drawing-command.js','extensions/courtyard-workspace/image-requests.js','extensions/courtyard-workspace/media-profiles.js','extensions/courtyard-workspace/drawing-catalog.js');
    runtime.push('extensions/courtyard-workspace/native-workspace/world-management-panel.js','extensions/courtyard-workspace/first-run.js','extensions/courtyard-workspace/native-workspace/first-run.css');
    runtime.push('extensions/courtyard-workspace/native-workspace/native-appearance.js','extensions/courtyard-workspace/native-workspace/native-appearance.css');
    runtime.push('extensions/courtyard-workspace/native-workspace/k2-panel.js','extensions/courtyard-workspace/native-workspace/k2-panel.css','extensions/courtyard-workspace/drawing-k2-view.js');
    runtime.push('extensions/courtyard-workspace/native-workspace/lora-management-panel.js','extensions/courtyard-workspace/native-workspace/lora-management.css','extensions/courtyard-workspace/drawing-lora-panel-core.js','extensions/courtyard-workspace/drawing-read-state.js');
    runtime.push('extensions/courtyard-workspace/native-workspace/drawing-archive-panel.js');
    runtime.push('extensions/courtyard-workspace/drawing-catalog.js','extensions/courtyard-workspace/drawing-motifs.js','extensions/courtyard-workspace/drawing-conflicts.js','extensions/courtyard-workspace/drawing-migration.js');
    runtime.push('extensions/courtyard-workspace/drawing-preferences.js');
    runtime.push('extensions/courtyard-workspace/native-workspace/drawing-review-panel.js','extensions/courtyard-workspace/native-workspace/drawing-discussion-panel.js');
    runtime.push('extensions/courtyard-workspace/drawing-reference-manual.js');
    runtime.push('extensions/courtyard-workspace/native-workspace/drawing-reference.css');
    runtime.push(...['speech-input.js','voice-requests.js','request-intent.js','native-workspace/voice-panel.js','native-workspace/voice-panel.css','native-workspace/comparison-panel.js','native-workspace/memory-docs-panel.js','native-workspace/maintenance-panel.js','native-workspace/maintenance-panel.css','task-runtime-panel.js','model-manager-panel.js','space-cleanup-panel.js','diagnostics-render.js','list-rows.js'].map(n=>'extensions/courtyard-workspace/'+n));
    runtime.push('extensions/courtyard-workspace/native-workspace/native-speech-input.js','extensions/courtyard-workspace/native-workspace/native-speech-capture-worklet.js');
    runtime.push(...['bundle.css','glass-backdrop.svg','role-vault.css','native-workspace/frost-shell.js','native-workspace/frost-shell.css',
      'native-workspace/frost-chat-presentation.js','native-workspace/frost-chat.css','native-workspace/frost-history-manager.js',
      'native-workspace/frost-markdown.js','native-workspace/notification-message.mp3','native-workspace/vendor/showdown.min.js','native-workspace/vendor/purify.es.mjs',
      'native-workspace/frost-management-presentation.js','native-workspace/frost-management-presentation.css'].map(n=>'extensions/courtyard-workspace/'+n));
    const closure=new Set(runtime);for(const n of closure){
       if(!/^(?:tavern-kit|extensions\/courtyard-workspace)\//.test(n)||n.includes('..'))throw Error('fixture runtime outside source');
       copy(program,n);
       if(!(n.startsWith('tavern-kit/')&&n.endsWith('.mjs')||/^extensions\/courtyard-workspace\/(?:drawing-[^/]+|bridge-client|model-catalog|search-core|endpoints)\.js$/.test(n)))continue;const code=fs.readFileSync(path.join(source,n),'utf8');
       for(const m of code.matchAll(/(?:from\s*|import\s*\(\s*|import\s+)['"](\.{1,2}\/[^'"\r\n]+\.(?:mjs|js))['"]/g)){
          if(n==='tavern-kit/native-workspace/server.mjs'&&((!write||owned)&&m[1]==='./fixture-turns.mjs'||!owned&&m[1]==='./owned-turns.mjs'))continue;
          const dep=path.posix.normalize(path.posix.join(path.posix.dirname(n),m[1]));if(!dep.startsWith('tavern-kit/')&&!dep.startsWith('extensions/courtyard-workspace/'))throw Error('fixture import outside approved code roots: '+dep);closure.add(dep);
       }
    }
    if(owned){
       for(const leaf of ['package.json','tiktoken.cjs','tiktoken_bg.cjs','tiktoken_bg.wasm'])copy(program,'tavern-kit/node_modules/tiktoken/'+leaf);
       for(const leaf of ['package.json','dist/index.mjs'])copy(program,'tavern-kit/node_modules/image-size/'+leaf);
       const zod='tavern-kit/node_modules/zod';fs.cpSync(path.join(source,zod),path.join(program,zod),{recursive:true,errorOnExist:true,force:false});
    }
    const pngjs='tavern-kit/node_modules/pngjs';fs.cpSync(path.join(source,pngjs),path.join(program,pngjs),{recursive:true,errorOnExist:true,force:false});
    const web=path.join(storage,'Data','Settings','Web','default-user');fs.mkdirSync(web,{recursive:true});
    const roles=path.join(storage,'Data','Characters','Web','characters'),chats=path.join(storage,'Data','Conversations','Web','chats'),worlds=path.join(storage,'Data','Memories','Web','worlds'),avatars=path.join(storage,'Data','Characters','Web','User Avatars');
    for(const [target,name] of [[roles,'characters'],[chats,'chats'],[worlds,'worlds'],[avatars,'User Avatars']])makeLink(target,path.join(web,name));
    const data={username:'合成主人',user_avatar:'fixture.png',firstRun:false,power_user:{personas:{'fixture.png':'合成主人'},persona_descriptions:{'fixture.png':{description:'真实原位合成人设',title:'我的标题',position:0,depth:2,role:0,lorebook:'',connections:[]}}}};
    if(firstRun){data.firstRun=true;data.username='';data.power_user.personas={};data.onboardingFixtureUnknown={retained:true};}
    if(worldAdvanced){data.tags=[{id:'tag-fixture',name:'合成标签'}];data.tag_map={'actor-a.png':['tag-fixture']};}
    if(owned)data.oai_settings={chat_completion_source:'custom',custom_model:'gpt-6.2-sol',openai_max_context:8192,openai_max_tokens:512,reasoning_effort:'high'};
    fs.writeFileSync(path.join(web,'settings.json'),JSON.stringify(data,null,2));
    fs.writeFileSync(path.join(roles,'actor-a.png'),png({name:'同名角色',description:'角色 A 原位描述',personality:'克制',scenario:'合成场景',first_mes:'合成开场 A',alternate_greetings:['第二开场'],extensions:{world:'A 世界书'},character_book:{entries:[{id:0,keys:['fixture'],content:'原嵌入'}]}}));
    fs.writeFileSync(path.join(roles,'actor-b.png'),png({name:'同名角色',description:'角色 B 不应串入',first_mes:'合成开场 B',extensions:{}}));
    fs.writeFileSync(path.join(avatars,'fixture.png'),png({name:'未用的合成头像元信息'}));
    fs.writeFileSync(path.join(worlds,'A 世界书.json'),JSON.stringify({entries:{0:{uid:0,comment:'原条目',content:'真实原位世界书标记',key:['示例'],keysecondary:[],disable:false}}}));
    for(const id of ['actor-a','actor-b'])fs.mkdirSync(path.join(chats,id));
    const makeHistory=(id,count,prefix)=>{
        const records=[{user_name:'合成主人',character_name:'同名角色',chat_metadata:{}}];
        for(let i=1;i<=count;i++)records.push({name:i%2?'合成主人':'同名角色',is_user:!!(i%2),mes:prefix+' '+i});
        fs.writeFileSync(path.join(chats,id,'原历史.jsonl'),records.map(r=>JSON.stringify(r)).join('\n')+'\n');
    };
    makeHistory('actor-a',42,'A 原位消息');makeHistory('actor-b',4,'B 原位消息');
    const files=[path.join(web,'settings.json'),path.join(roles,'actor-a.png'),path.join(roles,'actor-b.png'),path.join(avatars,'fixture.png'),path.join(worlds,'A 世界书.json'),path.join(chats,'actor-a','原历史.jsonl'),path.join(chats,'actor-b','原历史.jsonl')];
    let groupFile=null;
    if(write){
        const imgDir=path.join(storage,'Library','Images','Web'),audDir=path.join(storage,'Library','Audio','Web'),idx=path.join(storage,'Data','Settings','Bridge','workspace.json');
        fs.mkdirSync(path.join(web,'user'),{recursive:true});makeLink(imgDir,path.join(web,'user','images'));makeLink(audDir,path.join(web,'user','files'));fs.mkdirSync(path.dirname(idx),{recursive:true});
        const audio=Buffer.alloc(44+16000);audio.write('RIFF');audio.writeUInt32LE(audio.length-8,4);audio.write('WAVEfmt ',8);audio.writeUInt32LE(16,16);audio.writeUInt16LE(1,20);audio.writeUInt16LE(1,22);audio.writeUInt32LE(8000,24);audio.writeUInt32LE(16000,28);audio.writeUInt16LE(2,32);audio.writeUInt16LE(16,34);audio.write('data',36);audio.writeUInt32LE(16000,40);
        fs.writeFileSync(path.join(audDir,'静音样本.wav'),audio);fs.writeFileSync(path.join(imgDir,'合成封面.png'),png({name:'素材样本'}));
        fs.writeFileSync(idx,JSON.stringify({media:[{type:'image',channel:'web',url:'/user/images/合成封面.png',title:'合成封面',created:1,tags:['雪']},{type:'audio',channel:'web',url:'/user/files/静音样本.wav',title:'静音样本',created:2}]}));
        fs.writeFileSync(path.join(roles,'native-fixture.png'),png({name:'雪',description:'冰原角色',mes_example:'<START>\n合成主人: 你好\n雪: 你好',first_mes:'合成独立开场',extensions:{world:'Lore'}}));
        fs.writeFileSync(path.join(worlds,'Lore.json'),JSON.stringify({entries:{1:{uid:1,constant:true,order:100,position:0,content:'冰原世界',key:[],keysecondary:[]}}}));
        fs.mkdirSync(path.join(chats,'native-fixture'));
        const groupDir=path.join(storage,'Data','Conversations','Web','group chats'),groups=path.join(storage,'Data','Conversations','Web','groups');
        makeLink(groupDir,path.join(web,'group chats'));makeLink(groups,path.join(web,'groups'));
        groupFile=path.join(groupDir,'group-fixture.jsonl');
        fs.writeFileSync(groupFile,'{"chat_metadata":{"integrity":"group-fixture"}}\n{"name":"群","is_user":false,"mes":"群原文件，禁止写"}');
        fs.writeFileSync(path.join(groups,'group-fixture.json'),JSON.stringify({id:'group-fixture',name:'群',members:['actor-a.png'],chats:['group-fixture'],chat_id:'group-fixture'}));
        files.push(path.join(roles,'native-fixture.png'),path.join(worlds,'Lore.json'),groupFile,path.join(groups,'group-fixture.json'));
    }
    if(k2)files.push(...seedNativeK2(storage).paths);
    const snapshot=()=>Object.fromEntries(files.map((f,i)=>[String(i),hash(fs.readFileSync(f))]));
    return {base,program,storage,web,roles,chats,worlds,files,snapshot,write,owned,stt,groupFile,cleanup:()=>{const checked=path.resolve(base);if(!checked.startsWith(path.resolve(os.tmpdir())+path.sep)||!path.basename(checked).startsWith('cw-native-synthetic-'))throw Error('fixture cleanup guard');fs.rmSync(checked,{recursive:true,force:true});}};
}
const freePort=reserveFixturePort;
async function fixtureProvider(){
    const requests=[];
    const frame=(delta={},finish_reason=null)=>'data: '+JSON.stringify({choices:[{index:0,delta,finish_reason}]})+'\n\n';
    const server=http.createServer(async(req,res)=>{
        if(req.url!=='/v1/chat/completions'||req.method!=='POST'){res.statusCode=404;return res.end();}
        let input='';for await(const chunk of req)input+=chunk;const body=JSON.parse(input);requests.push(body);
        const last=body.messages.at(-1).content,text=typeof last==='string'?last:last.filter(x=>x.type==='text').map(x=>x.text).join(' ');res.setHeader('Content-Type','text/event-stream');
        
        if(typeof body.messages[0]?.content==='string'&&body.messages[0].content.includes('霜庭绘图工作台的画面顾问')){
            const report='本机合成建议：保留角色站位，使用一盏柔和侧光。'+(text.includes('第二轮')?'第二轮补充：冷色窗光。':'')+'\n【画面方案】安静图书馆内的合成人物，柔和侧窗光，前中后景层次清楚。';
            if(text.includes('停止讨论')){res.write(frame({content:'合成'}));await new Promise(resolve=>setTimeout(resolve,1200));if(res.destroyed)return;}
            res.end(frame({content:report})+frame({},'stop')+'data: [DONE]\n\n');return;
        }
        let drawingRequest=null;try{const j=JSON.parse(text);if(typeof j?.画面需求==='string'&&typeof j?.当前工作流==='string')drawingRequest=j;}catch{}
        if(drawingRequest){
            const report='[REFERENCES] {"sources":[],"characters":[]}\nA quiet library at dusk, a single silver firefly illuminating a jade figurine, cool layered paper and warm reflected light.';
            if(drawingRequest.画面需求.includes('停止写词')){res.write(frame({content:report.slice(0,12)}));await new Promise(resolve=>setTimeout(resolve,1500));if(res.destroyed)return;res.end(frame({content:report.slice(12)})+frame({},'stop')+'data: [DONE]\n\n');}
            else res.end(frame({content:report})+frame({},'stop')+'data: [DONE]\n\n');return;
        }
if(body.messages[0]?.content?.includes('会话档案整理器')){res.end(frame({content:'合成已确认的本会话摘要。'})+frame({},'stop')+'data: [DONE]\n\n');return;}
        res.write(frame({content:'合成'}));
        if(text.includes('断流'))return res.end();
        if(text.includes('停止'))await new Promise(resolve=>setTimeout(resolve,1200));
        else await new Promise(resolve=>setTimeout(resolve,100));
        if(res.destroyed)return;
        res.end(frame({content:'回复：'+text})+frame({},'stop')+'data: [DONE]\n\n');
    });
    await bindFixtureLoopback(server);
    return {port:server.address().port,requests,stop:()=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve));}};
}
export async function startFixture(fixture){
    const provider=fixture.write?await fixtureProvider():null;
    const ticket=tok(),probe=tok(),shutdown=tok(),port=await freePort(),runId='fixture-'+tok().slice(0,12),origin='http://127.0.0.1:'+port;
    const child=spawn(process.execPath,[path.join(fixture.program,'tavern-kit','native-workspace','server.mjs')],{cwd:fixture.program,env:{...process.env,FROST_NATIVE_WORKSPACE:'1',FROST_NATIVE_STT_FIXTURE:fixture.stt?'windows-system-synthetic':'',...(fixture.write?{FROST_NATIVE_WRITE:'1',[fixture.owned?'FROST_NATIVE_OWNED_TEST_PROVIDER_PORT':'FROST_NATIVE_FIXTURE_PROVIDER_PORT']:String(provider.port)}:{}),FROST_MANAGED_PROFILE:'synthetic',FROST_MANAGED_STORAGE:fixture.storage,FROST_MANAGED_INSTALL:'1',FROST_DISTRIBUTION_SHA256:'a'.repeat(64),FROST_NATIVE_BOOT_TOKEN:ticket,FROST_NATIVE_PROBE_TOKEN:probe,TAVERN_SHUTDOWN_TOKEN:shutdown,TAVERN_WEB_PORT:String(port),TAVERN_RUN_ID:runId},stdio:['ignore','pipe','pipe'],windowsHide:true});
    let stderr='';child.stderr.on('data',b=>stderr+=b);child.stdout.resume();
    const until=Date.now()+10000;let ready=false;
    while(Date.now()<until){if(child.exitCode!==null){await provider?.stop();throw Error('native child exited '+stderr);}
        try{const r=await fetch(origin+'/health');const data=await r.json();if(data.proof===probe&&data.mode===(fixture.write?'native-write-fixture':'native-readonly')&&data.runId===runId){ready=true;break;}}catch{}
        await new Promise(resolve=>setTimeout(resolve,40));}
    if(!ready){child.kill();await provider?.stop();throw Error('native fixture did not become ready '+stderr);}
    return {origin,ticket,probe,shutdown,runId,child,providerRequests:provider?.requests??[],stop:async()=>{
        if(child.exitCode!==null||child.signalCode!==null){await provider?.stop();return;}
        await fetch(origin+'/api/courtyard/shutdown',{method:'POST',headers:{'X-Tavern-Shutdown-Token':shutdown},body:'{}'}).catch(()=>{});
        await Promise.race([new Promise(resolve=>child.once('exit',resolve)),new Promise(resolve=>setTimeout(resolve,3000))]);
        if(child.exitCode===null&&child.signalCode===null){await new Promise(resolve=>{child.once('exit',resolve);child.kill();});}
        await provider?.stop();
    }};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
    const fixture=createFixture({write:process.argv.includes('--write')||process.argv.includes('--owned'),owned:process.argv.includes('--owned'),worldAdvanced:process.argv.includes('--world-advanced'),firstRun:process.argv.includes('--first-run'),k2:process.argv.includes('--k2'),stt:process.argv.includes('--stt')});let service=await startFixture(fixture);
    function info(){return {origin:service.origin,ticket:service.ticket,runId:service.runId,hashes:fixture.snapshot(),providerCalls:service.providerRequests.length,withoutST:!fs.existsSync(path.join(fixture.program,'SillyTavern'))&&!fs.existsSync(path.join(fixture.program,'node_modules'))};}
    console.log(JSON.stringify(info()));
    const lines=readline.createInterface({input:process.stdin,terminal:false});
    for await(const line of lines){
        if(line==='restart'){await service.stop();service=await startFixture(fixture);console.log(JSON.stringify(info()));}
        else if(line==='writer-wire'){const all=service.providerRequests.map(b=>{const c=b.messages.at(-1)?.content,text=typeof c==='string'?c:c?.filter(x=>x.type==='text').map(x=>x.text).join(' ');let input;try{input=JSON.parse(text);}catch{return null;}return typeof input?.画面需求==='string'?{model:b.model,effort:b.reasoning_effort,imageCount:Array.isArray(c)?c.filter(x=>x.type==='image_url').length:0,description:input.画面需求}:null;}).filter(Boolean);console.log(JSON.stringify(all));}
        else if(line==='snapshot')console.log(JSON.stringify(info()));
        else if(line==='advance-a'&&fixture.write){const f=path.join(fixture.chats,'actor-a','原历史.jsonl');withSessionLock(f,()=>fs.appendFileSync(f,JSON.stringify({name:'另一个合成窗口',is_user:false,is_system:false,mes:'另一窗口新记录'})+'\n'));console.log(JSON.stringify(info()));}
        else if(line==='stop')break;
    }
    await service.stop();fixture.cleanup();
}
