// Enumerate original same-Web-account worldbook bindings, with exact change plans.
// No QQ root, network, loose imported path or inferred prose reference.
import fs from 'node:fs';import path from 'node:path';import {createHash,randomUUID} from 'node:crypto';
import {importCard,exportCard,primaryWorldBindings,editCardPrimaryWorld} from '../characters/card.mjs';
import {ROLE_AUX_FILE,readRoleAuxBindings} from '../core/role-world-bindings.mjs';
import {rewriteNativeChatWorldBindingBytes} from './session-writes.mjs';
const fail=(status,message)=>{throw Object.assign(Error(message),{status,statusCode:status,code:'native-world-lifecycle'});};
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const obj=v=>v!==null&&typeof v==='object'&&!Array.isArray(v),has=(v,k)=>Object.hasOwn(v,k);
const sha=b=>createHash('sha256').update(b).digest('hex'),stamp=s=>[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':');
export function ordinaryWorldObject(file,directory=false,optional=false){const st=fs.lstatSync(file,{throwIfNoEntry:false,bigint:true});if(!st&&optional)return null;if(!st||st.isSymbolicLink()||!same(fs.realpathSync.native(file),path.resolve(file))||(directory?!st.isDirectory():!st.isFile()||st.nlink!==1n))fail(409,'原位世界书关系包含不可核验的文件或目录；未自动转移。');return st;}
export function stableWorldBytes(file,max=32*1024*1024){const st=ordinaryWorldObject(file);if(st.size>BigInt(max))fail(413,'世界书关系原文件超过本次安全编辑上限。');const fd=fs.openSync(file,'r');try{const b=fs.readFileSync(fd),after=fs.fstatSync(fd,{bigint:true});if(stamp(st)!==stamp(after)||stamp(st)!==stamp(fs.lstatSync(file,{bigint:true}))||BigInt(b.length)!==st.size)fail(409,'世界书关系在读取期间发生变化。');return b;}finally{fs.closeSync(fd);}}
function parse(b,strict=false){let d;try{d=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(b).replace(/^\uFEFF/,''),strict?(_,v)=>{if(typeof v==='number'&&(!Number.isFinite(v)||Number.isInteger(v)&&!Number.isSafeInteger(v)))throw Error();return v;}:undefined);}catch{fail(422,'原世界书关系资料格式无法确认，未修改。');}if(!obj(d))fail(422,'原世界书关系不是已知 JSON 对象。');return d;}
function jsonBytes(b,d){parse(b,true);const bom=b.subarray(0,3).equals(Buffer.from([239,187,191]));return Buffer.from((bom?'\uFEFF':'')+JSON.stringify(d,null,4)+'\n');}
function header(file){const st=ordinaryWorldObject(file),fd=fs.openSync(file,'r');try{const n=Number(st.size>1048576n?1048576n:st.size),buf=Buffer.alloc(n);if(n&&fs.readSync(fd,buf,0,n,0)!==n)fail(409,'原会话在关系读取时改变。');if(stamp(st)!==stamp(fs.fstatSync(fd,{bigint:true}))||stamp(st)!==stamp(fs.lstatSync(file,{bigint:true})))fail(409,'原会话在关系读取时改变。');if(!n)return null;const nl=buf.indexOf(10);if(nl<0&&st.size>BigInt(n))fail(413,'原会话头超过世界书关系读取上限。');const row=parse(nl<0?buf:buf.subarray(0,nl));const m=row.chat_metadata;if(m===undefined||m===null)return null;if(!obj(m)||m.world_info!==undefined&&m.world_info!==null&&typeof m.world_info!=='string')fail(422,'原会话头的世界书关系格式未知。');return m.world_info||'';}finally{fs.closeSync(fd);}}
export function planWorldReferences({d,profileRoot,settingsFile,oldName,newName=''}){
 ordinaryWorldObject(profileRoot,true);for(const p of ['worlds','characters','chats','groupChats'])ordinaryWorldObject(d[p],true);
 const eq=x=>typeof x==='string'&&same(x,oldName),refs=[],edits=[];let totalBytes=0;
 const add=(kind,label)=>{refs.push({kind,label});if(refs.length>4096)fail(413,'世界书的直接关系数量超过4096，本次未改变原件。');};
 const plan=(file,b,next,kind,label)=>{if(b.equals(next))return;totalBytes+=b.length;if(totalBytes>256*1024*1024)fail(413,'此次关系原件总量超过256 MiB，请分批明确改绑。');edits.push({file,b,next,kind,label});};
 const names=(xs,label,kind='settings')=>{if(!Array.isArray(xs)||xs.some(x=>typeof x!=='string'))fail(422,'旧世界书名单结构未知，未修改。');if(!xs.some(eq))return xs;add(kind,label);const hasNew=newName&&xs.some(s=>!eq(s)&&same(s,newName));let inserted=false;const out=[];for(const s of xs){if(!eq(s)){out.push(s);continue;}if(newName&&!hasNew&&!inserted){out.push(newName);inserted=true;}}return out;};
 const settingsPath=settingsFile();if(!same(path.resolve(settingsPath),path.join(profileRoot,'settings.json')))fail(403,'世界书关系不能选其他账号设置。');
 const sb=stableWorldBytes(settingsPath,32*1024*1024),settings=parse(sb),beforeSettings=refs.length;
 function config(c,label){if(c===undefined||c===null)return;if(!obj(c))fail(422,'旧世界书设置结构未知。');const w=c.world_info;if(w===undefined||w===null)return;
  if(typeof w==='string'){if(eq(w)){add('settings',label+'全局');c.world_info=newName;}return;}
  if(Array.isArray(w)){c.world_info=names(w,label+'全局');return;}
  if(!obj(w))fail(422,'旧世界书设置结构未知。');
  if(w.globalSelect!==undefined)w.globalSelect=names(w.globalSelect,label+'全局');
  if(w.charLore!==undefined){if(!Array.isArray(w.charLore)||w.charLore.some(r=>!obj(r)||typeof r.name!=='string'))fail(422,'旧角色附加世界书索引格式未知。');for(const r of w.charLore)if(r.extraBooks!==undefined)r.extraBooks=names(r.extraBooks,label+'旧角色附加 · '+r.name);}
 }
 config(settings,'旧根设置 · ');if(settings.world_info_settings!==undefined&&settings.world_info_settings!==null)config(settings.world_info_settings,'当前嵌套设置 · ');
 const p=settings.power_user;if(p!==undefined&&p!==null){if(!obj(p))fail(422,'旧人设索引结构未知。');
  if(p.persona_description_lorebook!==undefined&&p.persona_description_lorebook!==null&&typeof p.persona_description_lorebook!=='string')fail(422,'活动人设绑定格式未知。');
  if(eq(p.persona_description_lorebook)){add('settings','活动人设');p.persona_description_lorebook=newName;}
  if(p.persona_descriptions!==undefined){if(!obj(p.persona_descriptions))fail(422,'保存的人设索引格式未知。');for(const [id,v] of Object.entries(p.persona_descriptions)){if(v===null)continue;if(!obj(v))fail(422,'原人设描述格式未知。');if(v.lorebook!==undefined&&v.lorebook!==null&&typeof v.lorebook!=='string')fail(422,'保存的人设绑定格式未知。');if(eq(v.lorebook)){add('settings','人设 · '+id);v.lorebook=newName;}}}
 }
 if(refs.length!==beforeSettings){settings.courtyardPersonaEpoch=randomUUID();plan(settingsPath,sb,jsonBytes(sb,settings),'settings','原账号设置');}
 const cards=fs.readdirSync(d.characters,{withFileTypes:true}).filter(x=>x.name.toLowerCase().endsWith('.png'));if(cards.length>4096)fail(413,'角色目录超过本次可核对数量。');
 for(const e of cards){const file=path.join(d.characters,e.name),b=stableWorldBytes(file,16*1024*1024);let doc,primary;try{doc=importCard(b,{format:'png'});primary=primaryWorldBindings(doc);}catch{fail(422,'存在无法核验绑定的原角色卡：'+e.name+'。原世界书保持不变。');}
  if(primary.values.some(eq)){if(primary.conflicted||!doc.editable)fail(422,'角色卡含冲突世界书镜像：'+e.name+'，请先明确修复。');add('role-primary',e.name);plan(file,b,exportCard(editCardPrimaryWorld(doc,newName)),'role-primary',e.name);}
  const aux=readRoleAuxBindings(d,e.name);if(aux.source==='repository'&&aux.additional.some(eq)){const marker=path.join(d.chats,path.parse(e.name).name,ROLE_AUX_FILE),raw=stableWorldBytes(marker,2*1024*1024);if(sha(raw)!==aux.revision)fail(409,'角色附加世界书版本已改变。');const value=parse(raw,true);const changed=names(value.additional,'角色附加 · '+e.name,'role-aux');value.additional=changed;plan(marker,raw,jsonBytes(raw,value),'role-aux',e.name);}
 }
 let count=0;function histories(dir,kind,prefix){ordinaryWorldObject(dir,true);for(const x of fs.readdirSync(dir,{withFileTypes:true})){if(!x.name.toLowerCase().endsWith('.jsonl'))continue;if(++count>50000)fail(413,'当前账号会话目录超过本次逐项核对上限。');const f=path.join(dir,x.name),current=header(f);if(!eq(current))continue;const b=stableWorldBytes(f,16*1024*1024);add(kind,prefix+x.name);plan(f,b,rewriteNativeChatWorldBindingBytes(b,current,newName),kind,prefix+x.name);}}
 for(const x of fs.readdirSync(d.chats,{withFileTypes:true})){if(!x.isDirectory()&&!x.isSymbolicLink())continue;if(x.name.startsWith('.'))continue;histories(path.join(d.chats,x.name),'role-chat',x.name+' / ');}
 histories(d.groupChats,'group-chat','');
 // Previews include every actual file revision with a stable kind/label ordering.
 refs.sort((a,b)=>(a.kind+'\0'+a.label).localeCompare(b.kind+'\0'+b.label));edits.sort((a,b)=>(a.kind+'\0'+a.label).localeCompare(b.kind+'\0'+b.label));
 const revision=sha(JSON.stringify([oldName,refs,edits.map(x=>[x.kind,x.label,sha(x.b)])]));
 return {refs,edits,revision};
}
