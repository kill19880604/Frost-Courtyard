// Offline attribution probe for the inherited role-card workflow, not a new write route.
// No parameters and no HTTP listener. Every synthetic card/chat lives under this
// process's freshly created temp root; the only image input is a public app icon.
import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
const source=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const temp=fs.realpathSync(os.tmpdir()),root=fs.mkdtempSync(path.join(temp,'fc-actor-compat-'));
const ensured=fs.realpathSync(root);
assert.equal(path.dirname(ensured).toLowerCase(),temp.toLowerCase());assert.ok(path.basename(ensured).startsWith('fc-actor-compat-')&&!fs.lstatSync(root).isSymbolicLink());
const sha=b=>createHash('sha256').update(b).digest('hex');
const observations={contacts:'none',source:'actual ST character route and registered filename validation; isolated synthetic user; no network',cases:{}};
try{
 const wasm=fs.realpathSync(path.join(source,'SillyTavern/node_modules/@jsquash/png/codec/pkg/squoosh_png_bg.wasm'));
 globalThis.fetch=async input=>{const url=new URL(input?.url||String(input));if(url.protocol==='file:'&&fs.realpathSync(fileURLToPath(url))===wasm)return new Response(fs.readFileSync(wasm),{headers:{'content-type':'application/wasm'}});throw Error('No network in this fixture');};
 const cfg=path.join(root,'cfg.yaml');fs.writeFileSync(cfg,'performance:\n  useDiskCache: false\nbackups:\n  chat:\n    enabled: false\n');
 const {setConfigFilePath}=await import('../SillyTavern/src/util.js');setConfigFilePath(cfg);
 const {router}=await import('../SillyTavern/src/endpoints/characters.js');
 const {write}=await import('../SillyTavern/src/character-card-parser.js');
 const {getUserDirectories}=await import('../SillyTavern/src/users.js');
 // Match the same authenticated account-directory constructor the ST server uses.
 // No production global or default-data path is involved in this isolated process.
 globalThis.DATA_ROOT=root;
 const png=fs.readFileSync(path.join(source,'SillyTavern/public/img/apple-icon-57x57.png'));
 function area(name){
   assert.ok(/^[a-z]+$/.test(name));const p=path.join(root,name);fs.mkdirSync(p);
   const dirs=getUserDirectories(name);assert.equal(path.resolve(dirs.root),p);
   for(const d of Object.values(dirs)){assert.ok(path.resolve(d).startsWith(p+path.sep)||path.resolve(d)===p);fs.mkdirSync(d,{recursive:true});}
   return dirs;
 }
 function seed(d,name,body){
   const f=path.join(d.characters,name+'.png'),dir=path.join(d.chats,name);
   fs.writeFileSync(f,write(png,JSON.stringify({spec:'chara_card_v2',spec_version:'2.0',name,data:{name,description:'fixture',first_mes:'fixture',personality:'',scenario:'',mes_example:'',tags:[],extensions:{}},fixtureField:{keep:true}})));
   fs.mkdirSync(dir);const bytes=Buffer.from('{"chat_metadata":{"vendor":42}}\r\n'+JSON.stringify({name,mes:body})+'\r\n');
   fs.writeFileSync(path.join(dir,'history.jsonl'),bytes);fs.mkdirSync(path.join(dir,'extras'));fs.writeFileSync(path.join(dir,'extras','nested.txt'),'synthetic nested item');return {f,dir,digest:sha(bytes)};
 }
 async function local(d,op,body){
   const r=router.stack.find(x=>x.route?.path==='/'+op).route.stack;
   const req={body,query:{},originalUrl:'/api/characters/'+op,user:{directories:d,profile:{handle:path.basename(d.root)}}};
   const res={statusCode:200,value:null,send(v){this.value=v;return this},sendStatus(n){this.statusCode=n;return this},status(n){this.statusCode=n;return this}};
   // Exercise normal registered middleware in order, without requests or auth changes.
   for(let i=0;i<r.length;i++){let next=false;await r[i].handle(req,res,()=>{next=true;});if(i<r.length-1&&!next)break;}
   return res;
 }
 const d=area('normal'),a=seed(d,'A','original');
 let r=await local(d,'rename',{avatar_url:'A.png',new_name:'B'});
 assert.equal(r.statusCode,200,'Ordinary authenticated account can rename a complete role');
 {
   const b=path.join(d.chats,'B');
   assert.ok(fs.existsSync(path.join(d.characters,'B.png'))&&!fs.existsSync(a.f));
   assert.equal(sha(fs.readFileSync(path.join(b,'history.jsonl'))),a.digest);
   assert.ok(fs.existsSync(path.join(b,'extras','nested.txt'))&&!fs.existsSync(a.dir));
   observations.cases.rename='old card removed, destination card written; old history directory and nested entries moved, exact JSONL unchanged';
 }
 for(const [name,include] of [['keep',false],['drop',true]]){
   const d=area(name),a=seed(d,'F','original');fs.writeFileSync(path.join(d.thumbnailsAvatar,'F.png'),png);
   const unrelated=path.join(d.groups,'fixture.json');fs.writeFileSync(unrelated,JSON.stringify({members:['F.png'],chats:[]}));
   r=await local(d,'delete',{avatar_url:'F.png',delete_chats:include});
   assert.equal(r.statusCode,200,'Original account can delete a card with the intended chat-history option');
   {
     assert.ok(!fs.existsSync(a.f)&&!fs.existsSync(path.join(d.thumbnailsAvatar,'F.png')));
     assert.equal(fs.existsSync(a.dir),!include);assert.ok(fs.existsSync(unrelated));
     if(!include)assert.equal(sha(fs.readFileSync(path.join(a.dir,'history.jsonl'))),a.digest);
     observations.cases[name]={chatDirectoryKept:fs.existsSync(a.dir),newArchives:fs.readdirSync(d.backups).length,backendGroupMembership:JSON.parse(fs.readFileSync(unrelated,'utf8')).members};
   }
 }
 // Natural transition: a user may keep B's history on deleting B's card,
 // later rename A to B. Do not assume those two sets of chats can be merged.
 const x=area('reuse'),old=seed(x,'One','first actor'),kept=seed(x,'Prior','retained different history');
 const k=await local(x,'delete',{avatar_url:'Prior.png',delete_chats:false});
 assert.equal(k.statusCode,200,'The retained prior history fixture must actually have been created by delete');
 {const oldCard=fs.readFileSync(old.f),beforeEntries=fs.readdirSync(x.characters).sort();const n=await local(x,'rename',{avatar_url:'One.png',new_name:'Prior'});
    const active=path.join(x.chats,'Prior','history.jsonl'),oldFile=path.join(old.dir,'history.jsonl');
    observations.cases.reusedName={status:n.statusCode,oldCardVisible:fs.existsSync(old.f),originalRecordsStillOnDisk:fs.existsSync(oldFile)&&sha(fs.readFileSync(oldFile))===old.digest,priorRecordsIntact:fs.existsSync(active)&&sha(fs.readFileSync(active))===kept.digest};
    assert.equal(n.statusCode,409,'A retained directory must never be adopted by a different renamed card');assert.equal(n.value.code,'ACTOR_TARGET_OCCUPIED');
    assert.deepEqual(fs.readdirSync(x.characters).sort(),beforeEntries);assert.deepEqual(fs.readFileSync(old.f),oldCard);assert.equal(sha(fs.readFileSync(oldFile)),old.digest);assert.equal(sha(fs.readFileSync(active)),kept.digest);
 }
 const h=area('occupied'),left=seed(h,'Left','left'),right=seed(h,'Right','right'),leftCard=fs.readFileSync(left.f),rightCard=fs.readFileSync(right.f);
 const occupied=await local(h,'rename',{avatar_url:'Left.png',new_name:'Right'});
 assert.equal(occupied.statusCode,409);assert.equal(occupied.value.code,'ACTOR_TARGET_OCCUPIED');assert.deepEqual(fs.readdirSync(h.characters).sort(),['Left.png','Right.png']);
 assert.deepEqual(fs.readFileSync(left.f),leftCard);assert.deepEqual(fs.readFileSync(right.f),rightCard);
 assert.equal(sha(fs.readFileSync(path.join(left.dir,'history.jsonl'))),left.digest);assert.equal(sha(fs.readFileSync(path.join(right.dir,'history.jsonl'))),right.digest);
 observations.cases.existingCard='409; both card bytes and both chat roots unchanged; no suffixed third card created';
 const uncertain=area('unclear'),src=seed(uncertain,'Source','keep'),srcBytes=fs.readFileSync(src.f);
 const empty=path.join(uncertain.chats,'Empty');fs.mkdirSync(empty);
 const collision=await local(uncertain,'rename',{avatar_url:'Source.png',new_name:'Empty'});
 assert.equal(collision.statusCode,409);assert.equal(collision.value.code,'ACTOR_TARGET_OCCUPIED');assert.deepEqual(fs.readdirSync(empty),[]);assert.deepEqual(fs.readFileSync(src.f),srcBytes);
 const active=path.join(src.dir,'.frost-write.lock');fs.mkdirSync(active);
 const busy=await local(uncertain,'rename',{avatar_url:'Source.png',new_name:'New'});
 assert.equal(busy.statusCode,409);assert.equal(busy.value.code,'ACTOR_RENAME_UNCERTAIN');assert.ok(!fs.existsSync(path.join(uncertain.characters,'New.png'))&&!fs.existsSync(path.join(uncertain.chats,'New')));
 assert.deepEqual(fs.readFileSync(src.f),srcBytes);assert.equal(sha(fs.readFileSync(path.join(src.dir,'history.jsonl'))),src.digest);
 observations.cases.emptyOrUncertain='even empty retained destination or an existing chat write lock yields 409 before publication';
 // Exercise the S0 Web profile on its published role/chat/world mapping. The
 // route still receives its authenticated logical directory names; a rename must
 // operate on their fixed physical targets without replacing the junctions.
 const storage=path.join(root,'native-layout');fs.mkdirSync(storage);globalThis.DATA_ROOT=path.join(storage,'Data','Settings','Web');
 const managed=getUserDirectories('default-user');fs.mkdirSync(managed.root,{recursive:true});
 for(const [key,category] of [['characters','Characters'],['chats','Conversations'],['worlds','Memories']]){
   const to=path.join(storage,'Data',category,'Web',path.basename(managed[key]));fs.mkdirSync(to,{recursive:true});
   fs.symlinkSync(to,managed[key],process.platform==='win32'?'junction':'dir');
   assert.equal(fs.realpathSync.native(managed[key]),to);
 }
 const x2=seed(managed,'S0Before','preserve on physical path');const target=path.join(storage,'Data','Conversations','Web','chats');const s=await local(managed,'rename',{avatar_url:'S0Before.png',new_name:'S0After'});
 assert.equal(s.statusCode,200);assert.ok(!fs.existsSync(x2.f));for(const k of ['characters','chats','worlds'])assert.ok(fs.lstatSync(managed[k]).isSymbolicLink());
 assert.equal(sha(fs.readFileSync(path.join(target,'S0After','history.jsonl'))),x2.digest);assert.ok(fs.existsSync(path.join(target,'S0After','extras','nested.txt')));
 observations.cases.s0Web='original authenticated logical paths retain three exact junctions, physical card and nested chat history renamed without changing JSONL bytes';
 console.log(JSON.stringify(observations,null,2));
}finally{
 const verified=fs.realpathSync(root);if(verified.toLowerCase()!==ensured.toLowerCase()||path.dirname(verified).toLowerCase()!==temp.toLowerCase())throw Error('Temp root changed; no cleanup');
 fs.rmSync(verified,{recursive:true,force:true});
}
