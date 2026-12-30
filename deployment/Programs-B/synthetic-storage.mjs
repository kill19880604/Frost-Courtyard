// Only create a *new* labelled QA root beneath a real Cache/S0-QA. No private settings, QQ credentials, models or engines are read.
import {deflateSync} from 'node:zlib';import path from 'node:path';import fs from 'node:fs';import {execFileSync} from 'node:child_process';import {need,ordinary,sha,hfile,readJson,writeJson,pathsEqual} from './files.mjs';
const template={repository:'https://github.com/SillyTavern/SillyTavern.git',commit:'06bde939fb1e9c4c8d8641d810f0a916b5bce127',blob:'d955c80ba50a56ef94a79fbee3961324fab74036',sha256:'5843420bce5cee985d5f1712b0e968b8739b54de77be6ce0093ee412c275b56b'};
const tag='.frost-b-synthetic',receipt='.frost-b-fixture-source.json',conf='Data/Settings/WebConfig/config.yaml',rule=/^browserLaunch:[^\r\n]*\r?\n(?:[ \t]+#[^\r\n]*\r?\n|[ \t]*\r?\n)*[ \t]+enabled:\s*(?:true|false)\s*$/m;
// A native QA profile does not need a Git checkout or a live ST process to
// become initialized. Only fresh data is created; no account, model or secret is copied.
const nativeProfile='default-user',nativeSeed='native-synthetic-profile-v1';
const seedSettings=channel=>({firstRun:false,username:'Frost QA '+channel,user_avatar:'fixture.png',power_user:{personas:{'fixture.png':'Frost QA '+channel},persona_descriptions:{'fixture.png':{description:'Synthetic account for offline acceptance.',position:0,depth:0,role:0}}}});
const nativeMapping=()=>['Web','QQ'].flatMap(channel=>{
 const base=(channel==='Web'?'Data/Settings/Web/':'Data/QQ/Runtime/')+nativeProfile;
 return [['characters','Data/Characters/'+channel+'/characters'],['User Avatars','Data/Characters/'+channel+'/User Avatars'],['chats','Data/Conversations/'+channel+'/chats'],['groups','Data/Conversations/'+channel+'/groups'],['group chats','Data/Conversations/'+channel+'/group chats'],['worlds','Data/Memories/'+channel+'/worlds'],['vectors','Data/Memories/'+channel+'/vectors'],['user/images','Library/Images/'+channel],['user/files','Library/Audio/'+channel]].map(([name,target])=>[base+'/'+name,target]);
});
function isNativeFixture(root){return path.basename(path.dirname(root)).toLowerCase()==='s0-qa'&&path.basename(path.dirname(path.dirname(root))).toLowerCase()==='cache'&&/^Frost-B-Fixture-[a-zA-Z0-9_-]{1,55}$/.test(path.basename(root));}
const genesis=()=>sha(Buffer.from(JSON.stringify([nativeSeed,seedSettings('Web'),seedSettings('QQ'),nativeMapping()])));
// Tiny self-generated solid PNGs and a silent WAV are functional media fixtures, not user assets.
function fixturePng(card){
 const chunk=(name,data)=>{const id=Buffer.from(name),b=Buffer.alloc(12+data.length);b.writeUInt32BE(data.length);id.copy(b,4);data.copy(b,8);let crc=0xffffffff;for(const octet of Buffer.concat([id,data])){crc^=octet;for(let k=0;k<8;k++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}b.writeUInt32BE((crc^0xffffffff)>>>0,b.length-4);return b;};
 const head=Buffer.alloc(13);head.writeUInt32BE(1);head.writeUInt32BE(1,4);head[8]=8;head[9]=6;
 const chunks=[Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',head)];
 if(card)chunks.push(chunk('tEXt',Buffer.from('chara\0'+Buffer.from(JSON.stringify(card)).toString('base64'),'latin1')));
 return Buffer.concat([...chunks,chunk('IDAT',deflateSync(Buffer.from([0,85,105,170,255]))),chunk('IEND',Buffer.alloc(0))]);
}
function silentWav(){const data=Buffer.alloc(44+1600);data.write('RIFF');data.writeUInt32LE(data.length-8,4);data.write('WAVEfmt ',8);data.writeUInt32LE(16,16);data.writeUInt16LE(1,20);data.writeUInt16LE(1,22);data.writeUInt32LE(8000,24);data.writeUInt32LE(16000,28);data.writeUInt16LE(2,32);data.writeUInt16LE(16,34);data.write('data',36);data.writeUInt32LE(1600,40);return data;}
export function seedNativeUISamples(target){
 const root=path.resolve(target);need(verifySyntheticStorage(root).desktopTopology==='native-no-st','Only the native synthetic fixture may receive test data');
 const name='Fixture Guide',world='Fixture Lighthouse',chat='First visit',png=fixturePng(),wave=silentWav(),when='2026-01-01T00:00:00.000Z';
 const card={spec:'chara_card_v2',spec_version:'2.0',data:{name,description:'An offline guide generated for acceptance.',personality:'Calm.',scenario:'A paper lighthouse.',first_mes:'Welcome to the synthetic lighthouse.',mes_example:'',creator_notes:'Synthetic fixture.',system_prompt:'',post_history_instructions:'',alternate_greetings:[],tags:['synthetic'],creator:'Fixture tool',character_version:'1',extensions:{world}}};
 const bytes={},doc=v=>Buffer.from(JSON.stringify(v,null,2)+'\n');
 for(const c of ['Web','QQ']){
  const username='Frost QA '+c;bytes['Data/Characters/'+c+'/characters/'+name+'.png']=fixturePng(card);
  bytes['Data/Characters/'+c+'/User Avatars/fixture.png']=png;
  const history=[{user_name:username,character_name:name,create_date:when,chat_metadata:{}},{name:username,is_user:true,is_system:false,send_date:when,mes:'Is the fixture ready?'},{name,is_user:false,is_system:false,send_date:when,mes:'The synthetic fixture is ready.'}];
  bytes['Data/Conversations/'+c+'/chats/'+name+'/'+chat+'.jsonl']=Buffer.from(history.map(x=>JSON.stringify(x)).join('\n')+'\n');
 }
 bytes['Library/Images/Web/lighthouse.png']=png;bytes['Library/Audio/Web/silence.wav']=wave;
 bytes['Data/Settings/Bridge/workspace.json']=doc({version:1,media:[{channel:'web',type:'image',url:'/user/images/lighthouse.png',title:'Fixture Lighthouse Image',tags:['synthetic'],origin:{name,chatId:chat},created:1767225600000},{channel:'web',type:'audio',url:'/user/files/silence.wav',title:'Fixture Silent Audio',tags:['synthetic'],origin:{name,chatId:chat},created:1767225600000}],removedMedia:{}});
 bytes['Data/Settings/Bridge/desktop-prefs.json']=doc({closeToTray:false});
 const mark=path.join(root,'.frost-native-ui-seed.json');need(!fs.existsSync(mark),'An existing seed is not overwritten');
 for(const n of Object.keys(bytes)){
   const parts=n.split('/'),file=path.join(root,...parts);need(!fs.existsSync(file),'Existing synthetic content is not overwritten');
   let parent=root;for(const k of parts.slice(0,-1)){parent=path.join(parent,k);if(fs.existsSync(parent))ordinary(parent,true);}
 }
 for(const [n,b] of Object.entries(bytes)){const x=path.join(root,n);fs.mkdirSync(path.dirname(x),{recursive:true});ordinary(path.dirname(x),true);fs.writeFileSync(x,b,{flag:'wx',flush:true});ordinary(x);need(hfile(x)===sha(b),'Synthetic data changed during creation');}
 const files=Object.fromEntries(Object.entries(bytes).map(([n,b])=>[n,sha(b)]));
 const result={schema:1,kind:'native-offline-ui-seed',files,source:'generated non-personal fixture',role:name,world,history:chat,externalEffects:false};writeJson(mark,result);return{...result,indexSha256:hfile(mark)};
}
export function createNativeSyntheticStorage(target){
 const root=path.resolve(target);ordinary(path.dirname(root),true);need(isNativeFixture(root)&&!fs.existsSync(root),'Native synthetic storage requires a new dedicated folder inside Cache/S0-QA');fs.mkdirSync(root);
 for(const d of ['Data/Settings/Bridge','Data/QQ/Store','Library','Logs','Cache','Models','Temp'])fs.mkdirSync(path.join(root,d),{recursive:true});
 fs.writeFileSync(path.join(root,tag),'FROST_SYNTHETIC_B_V2',{flag:'wx',flush:true});
 for(const [lhs,rhs] of nativeMapping()){const from=path.join(root,lhs),to=path.join(root,rhs);fs.mkdirSync(to,{recursive:true});ordinary(to,true);fs.mkdirSync(path.dirname(from),{recursive:true});ordinary(path.dirname(from),true);fs.symlinkSync(to,from,process.platform==='win32'?'junction':'dir');}
 for(const channel of ['Web','QQ']){
   const base=channel==='Web'?'Data/Settings/Web':'Data/QQ/Runtime';writeJson(path.join(root,base,nativeProfile,'settings.json'),seedSettings(channel));
   const world={entries:{0:{uid:0,key:['fixture lighthouse'],content:'This is offline synthetic fixture data.',constant:false,disable:false,position:0}}};
   writeJson(path.join(root,'Data','Memories',channel,'worlds','Fixture Lighthouse.json'),world);
 }
 writeJson(path.join(root,receipt),{schema:2,kind:'created-native-synthetic-s0',seed:nativeSeed,initialSeedSha256:genesis(),mappingCount:18,initializedWithoutST:true,noPrivateInput:true,noExternalEngine:true});
 return verifySyntheticStorage(root);
}
export function createSyntheticStorage(target,repo){
 const to=path.resolve(target),parent=path.dirname(to);ordinary(parent,true);need(path.basename(parent).toLowerCase()==='s0-qa'&&path.basename(path.dirname(parent)).toLowerCase()==='cache'&&/^Frost-B-Fixture-[a-zA-Z0-9_-]{1,55}$/.test(path.basename(to))&&!fs.existsSync(to),'Requires a new uniquely named Frost-B-Fixture-<id> directly inside Cache/S0-QA');
 const git='C:\\Program Files\\Git\\cmd\\git.exe';need(fs.existsSync(git),'Known installed Git missing');const src=path.resolve(repo);ordinary(src,true);
 const bytes=execFileSync(git,['--no-replace-objects','-C',src,'cat-file','blob',template.blob],{windowsHide:true,maxBuffer:512*1024,env:{SystemRoot:'C:\\Windows',Path:'C:\\Windows\\System32',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'NUL',GIT_OPTIONAL_LOCKS:'0',GIT_NO_REPLACE_OBJECTS:'1'}});
 need(sha(bytes)===template.sha256&&rule.test(bytes.toString('utf8')),'Upstream public config bytes differ, leave storage untouched');const yaml=bytes.toString('utf8').replace(rule,'browserLaunch:\n  enabled: false');need(/^listen:\s*false\s*$/m.test(yaml),'QA must listen only on loopback');fs.mkdirSync(to);for(const n of ['Data/Settings/WebConfig','Data/Settings/Web','Data/QQ','Data/Chats','Data/Bridge','Cache','Logs','Backups','Temp','Models'])fs.mkdirSync(path.join(to,n),{recursive:true});fs.writeFileSync(path.join(to,conf),yaml,{flag:'wx',flush:true});fs.writeFileSync(path.join(to,tag),'FROST_SYNTHETIC_B_V2',{flag:'wx',flush:true});
 writeJson(path.join(to,receipt),{schema:2,kind:'created-empty-synthetic-s0',template,configSha256:hfile(path.join(to,conf)),noPrivateInput:true,noExternalEngine:true});return verifySyntheticStorage(to);
}
export function verifySyntheticStorage(storage){const root=path.resolve(storage);ordinary(root,true);const marker=path.join(root,tag);ordinary(marker);need(fs.readFileSync(marker).equals(Buffer.from('FROST_SYNTHETIC_B_V2','ascii')),'Synthetic storage marker mismatch');const r=readJson(path.join(root,receipt));if(r.kind==='created-native-synthetic-s0'){
 need(isNativeFixture(root)&&r.schema===2&&r.seed===nativeSeed&&r.initialSeedSha256===genesis()&&r.mappingCount===18&&r.initializedWithoutST===true&&r.noPrivateInput===true&&r.noExternalEngine===true,'Native fixture genesis mismatch');
 for(const [lhs,rhs] of nativeMapping()){const link=path.join(root,lhs),target=path.join(root,rhs);ordinary(target,true);const lstat=fs.lstatSync(link);need(lstat.isSymbolicLink()&&pathsEqual(fs.realpathSync.native(link),target),'Native fixture data mapping differs: '+lhs);}
 return {storage:root,desktopTopology:'native-no-st',initialSeedSha256:r.initialSeedSha256,initializedWithoutST:true,noUserDataRead:true};
 }need(r.schema===2&&r.kind==='created-empty-synthetic-s0'&&r.template.commit===template.commit&&r.template.blob===template.blob&&r.template.sha256===template.sha256&&r.noPrivateInput===true&&r.noExternalEngine===true&&r.configSha256==='f00eb795ddc43f3f2bfa377785701d8449dd6edd9f4b156de6e5c2c584546257','Synthetic creation evidence incomplete');const c=path.join(root,conf);ordinary(c);need(hfile(c)===r.configSha256,'Check changed QA settings before candidate admission');return {storage:root,templateCommit:template.commit,configSha256:r.configSha256,noUserDataRead:true};}
