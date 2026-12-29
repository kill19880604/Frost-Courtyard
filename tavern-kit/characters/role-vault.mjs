import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {importCard,listCardRecords} from './card.mjs';
import {revisionOf,parseSnapshotBytes,withSessionLock} from '../core/session-repository.mjs';
import {readRoleAuxBindings,roleAuxMarkerBytes,ROLE_AUX_FILE} from '../core/role-world-bindings.mjs';

const FORMAT='frost-role-vault-v1', MAX_BYTES=32*1024*1024, MAX_FILES=2500;
export const ROLE_POINTER='.frost-role-selection.json';
const restoredAvatar=s=>typeof s==='string'&&/^role-restored-[a-f0-9]{32}\.png$/.test(s);
const fail=(code,message,status=409)=>Object.assign(Error(message),{code,status});
const refuse=(message)=>fail('ROLE_VAULT_UNCERTAIN',message);
const hash=value=>revisionOf(Buffer.from(value));
const equalPath=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const validName=s=>typeof s==='string'&&s.length>0&&s.length<=220&&!/[\\/:*?"<>|\x00-\x1f]/.test(s)&&!/[. ]$/.test(s)&&!/^(\.|\.\.|con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(s);
const name=(s,ext)=>{if(!validName(s)||s.length<=ext.length||!s.toLowerCase().endsWith(ext))throw fail('ROLE_VAULT_NAME','不安全或不受支持的资料名称。',400);return s;};
const stem=s=>s.slice(0,-4);
const absent=p=>{try{fs.lstatSync(p);return false;}catch(e){if(e.code==='ENOENT')return true;throw e;}};
function regular(p,kind='file',optional=false){
    let st;try{st=fs.lstatSync(p);}catch(e){if(optional&&e.code==='ENOENT')return null;throw refuse('资料不存在或不能读取。');}
    if(st.isSymbolicLink()||!(kind==='dir'?st.isDirectory():st.isFile())||!equalPath(fs.realpathSync.native(p),path.resolve(p)))throw refuse('资料使用重定向路径或不是普通文件，停止操作。');
    return st;
}
function dirs(d){
    for(const k of ['characters','chats','groups','groupChats','worlds']) {
        if(typeof d[k]!=='string'||!path.isAbsolute(d[k]))throw refuse('资料仓路径不完整。');
        regular(d[k],'dir');
    }
    return d;
}
function bytes(p,optional=false){
    const st=regular(p,'file',optional);if(!st)return null;
    if(st.size>MAX_BYTES)throw fail('ROLE_VAULT_LIMIT','单个文件超过整角色归档上限。',413);
    const b=fs.readFileSync(p);if(b.length!==st.size)throw refuse('资料正在改变，请稍后重新导出。');
    return b;
}
const sortedFiles=(d,ext)=>fs.readdirSync(d,{withFileTypes:true}).filter(x=>x.name.toLowerCase().endsWith(ext)).map(x=>name(x.name,ext)).sort((a,b)=>a.localeCompare(b,'en'));
const obj=b=>{try{
    const text=new TextDecoder('utf-8',{fatal:true}).decode(b);const value=JSON.parse(text.replace(/^\uFEFF/,''));
    if(!value||typeof value!=='object'||Array.isArray(value))throw Error();
    return value;
}catch{throw refuse('资料 JSON 无法确定，不会猜测或自动修复。');}};
function details(card,sidecar){
    const doc=importCard(card,{format:'png'}), sideDoc=sidecar?importCard(sidecar,{format:'json'}):null;
    const cards=[...listCardRecords(doc),...(sideDoc?listCardRecords(sideDoc):[])];
    const worlds=new Set();let display='',recognized=doc.editable&&(!sideDoc||sideDoc.editable),activeHint=null;
    const first=cards[0]?.card;if(typeof first?.chat==='string'&&validName(first.chat))activeHint=first.chat;
    for(const record of cards){
        if(!record?.card){recognized=false;continue;}
        if(!['legacy','v2','v3'].includes(record.version))recognized=false;
        const x=record.card.data??record.card;
        if(!display&&typeof x.name==='string')display=x.name;
        const world=x.extensions?.world??record.card.extensions?.world;
        if(world!==undefined&&world!==null&&world!==''){
            if(typeof world!=='string'||!validName(world)||!validName(world+'.json'))throw refuse('角色世界书绑定名称无法可靠解析。');
            worlds.add(world+'.json');
        }
    }
    if(!display)throw refuse('没有可辨认的角色名称。');
    return {display,recognized,activeHint,worlds:[...worlds].sort()};
}
function attachments(rows,set){
    for(const row of rows){
        for(const v of [row.original_avatar,row.force_avatar,...(Array.isArray(row.extra?.media)?row.extra.media.map(x=>x?.url):[])])
            if(typeof v==='string'){if(v.length>4096||(!set.has(v)&&set.size>=20000))throw fail('ROLE_VAULT_LIMIT','历史附件引用超过归档上限。',413);set.add(v);}
    }
}
const manifest=(actor,refs,files)=>({format:FORMAT,actor,refs,files:files.map(({kind,name,bytes,sha256})=>({kind,name,bytes,sha256}))});
export function exportRoleVault(d,avatar){
    dirs(d);name(avatar,'.png');const base=stem(avatar);
    const observed=new Map(), listings=[], files=[], refs={worlds:[],auxiliaryWorlds:[],groups:[],attachments:[],sharedAssets:'reference-only'};
    let size=0;
    const observe=(p,optional=false)=>{const b=bytes(p,optional);observed.set(p,b===null?null:revisionOf(b));return b;};
    const ls=(p,ext,optional=false)=>{const st=regular(p,'dir',optional);const names=st?sortedFiles(p,ext):[];listings.push({p,ext,optional,names,exists:!!st});return names;};
    function add(kind,n,b){if(!b)return;size+=b.length;if(size>MAX_BYTES||files.length>=MAX_FILES)throw fail('ROLE_VAULT_LIMIT','整角色资料超过 32 MiB 或 2500 个文件，未生成不完整归档。',413);
        files.push({kind,name:n,bytes:b.length,sha256:revisionOf(b),data:b.toString('base64')});}
    const card=observe(path.join(d.characters,avatar));
    const sidecar=observe(path.join(d.characters,base+'.json'),true);
    const detail=details(card,sidecar);add('card-png',avatar,card);add('card-json',base+'.json',sidecar);
    const auxiliary=readRoleAuxBindings(d,avatar);refs.auxiliaryWorlds=[...auxiliary.additional];
    const boundWorlds=[...new Set([...detail.worlds,...refs.auxiliaryWorlds.map(x=>x+'.json')])].sort();
    for(const w of boundWorlds){const b=observe(path.join(d.worlds,w),true);refs.worlds.push({name:w,present:!!b});if(b){obj(b);add('world',w,b);}}
    const own=path.join(d.chats,base),media=new Set(),ownChatNames=ls(own,'.jsonl',true);
    for(const f of ownChatNames){const b=observe(path.join(own,f));attachments(parseSnapshotBytes(b).rows,media);add('chat',f,b);}
    const priorPointer=restoredAvatar(avatar)?observe(path.join(own,ROLE_POINTER),true):null;
    const pointer=priorPointer?parsePointer(priorPointer,avatar):null;
    const groups=[],owners=new Map();
    for(const f of ls(d.groups,'.json')){
        const b=observe(path.join(d.groups,f)), g=obj(b);
        if(String(g.id)!==f.slice(0,-5)||!Array.isArray(g.members))throw refuse('有群组身份无法可靠读取；为避免误判共享关系，停止归档。');
        const members=g.members;
        const ids=Array.isArray(g.chats)?g.chats.map(String):[String(g.chat_id??g.id??'')];
        if(ids.some(x=>!validName(x)||!validName(x+'.jsonl')))throw refuse('有群会话标识无法可靠读取；为避免误判共享关系，停止归档。');
        const belongs=members.includes(avatar),legacy=!belongs&&members.includes(detail.display);
        groups.push({name:f,b,g,ids,belongs,legacy,sole:belongs&&members.length===1});
        for(const id of ids)owners.set(id,(owners.get(id)||0)+1);
    }
    for(const g of groups.filter(x=>x.belongs||x.legacy)){
        add('group-index',g.name,g.b);
        const sessions=[];
        for(const id of g.ids){
            const f=id+'.jsonl';
            if(g.sole&&owners.get(id)===1){
                const b=observe(path.join(d.groupChats,f),true);
                if(b){attachments(parseSnapshotBytes(b).rows,media);add('group-chat',f,b);}
                sessions.push({name:f,archived:!!b,shared:false});
            }else sessions.push({name:f,archived:false,shared:true});
        }
        refs.groups.push({name:g.name,kind:g.legacy?'legacy-name-reference':g.sole?'owned-reference':'shared-reference',sessions});
    }
    refs.attachments=[...media].sort();
    if(readRoleAuxBindings(d,avatar).revision!==auxiliary.revision)throw refuse('角色的额外世界书绑定在归档期间发生变化。');
    for(const [p,revision] of observed){const now=bytes(p,true);if((now===null?null:revisionOf(now))!==revision)throw refuse('读取期间资料发生变化，已取消归档。');}
    for(const l of listings){const now=regular(l.p,'dir',l.optional);if(!!now!==l.exists||JSON.stringify(now?sortedFiles(l.p,l.ext):[])!==JSON.stringify(l.names))throw refuse('读取期间资料列表发生变化，已取消归档。');}
    const preferred=pointer?.activeChat??detail.activeHint;
    const activeChat=ownChatNames.includes(preferred+'.jsonl')?preferred:(ownChatNames[0]?.slice(0,-6)??null);
    const actor={avatar,display:detail.display,recognized:detail.recognized,activeChat};
    const result={...manifest(actor,refs,files),files,digest:hash(JSON.stringify(manifest(actor,refs,files)))};
    if(Buffer.byteLength(JSON.stringify(result))>48*1024*1024)throw fail('ROLE_VAULT_LIMIT','编码后的完整归档超过 48 MiB，未生成不完整归档。',413);
    return result;
}
function verifyArchive(v){
    if(!v||v.format!==FORMAT||!v.actor||!Array.isArray(v.files)||v.files.length<1||v.files.length>MAX_FILES||typeof v.digest!=='string')throw fail('ROLE_VAULT_FORMAT','无效的整角色归档。',400);
    if(Buffer.byteLength(JSON.stringify(v))>48*1024*1024)throw fail('ROLE_VAULT_LIMIT','编码后的归档超过 48 MiB。',413);
    name(v.actor.avatar,'.png');
    if(!v.refs||!Array.isArray(v.refs.worlds)||!Array.isArray(v.refs.groups)||!Array.isArray(v.refs.attachments)||v.refs.worlds.length>MAX_FILES||v.refs.groups.length>MAX_FILES||v.refs.attachments.length>20000)throw refuse('归档关系清单缺失。');
    const entries=new Map();let size=0;
    const ext={'card-png':'.png','card-json':'.json',chat:'.jsonl',world:'.json','group-index':'.json','group-chat':'.jsonl'};
    for(const f of v.files){
        if(!f||!Object.hasOwn(ext,f.kind)||typeof f.data!=='string'||!Number.isSafeInteger(f.bytes)||f.bytes<0||f.data.length>Math.ceil(MAX_BYTES/3)*4||f.data.length%4!==0||!/^[A-Za-z0-9+/]*={0,2}$/.test(f.data))throw refuse('归档包含无效文件条目。');
        name(f.name,ext[f.kind]);const key=f.kind+':'+f.name.toLowerCase();
        if(entries.has(key))throw refuse('归档有相同文件名，未猜测覆盖顺序。');
        const b=Buffer.from(f.data,'base64');size+=b.length;
        if(size>MAX_BYTES||b.length!==f.bytes||b.toString('base64')!==f.data||revisionOf(b)!==f.sha256)throw refuse('归档文件大小或 SHA-256 校验失败。');
        if(['chat','group-chat'].includes(f.kind))parseSnapshotBytes(b);
        if(['world','group-index'].includes(f.kind))obj(b);
        entries.set(key,{...f,buffer:b});
    }
    if(hash(JSON.stringify(manifest(v.actor,v.refs,v.files)))!==v.digest)throw refuse('角色归档完整性清单校验失败。');
    const card=[...entries.values()].filter(x=>x.kind==='card-png'), sidecar=[...entries.values()].filter(x=>x.kind==='card-json');
    if(card.length!==1||card[0].name!==v.actor.avatar||sidecar.length>1||sidecar.length&&sidecar[0].name!==stem(v.actor.avatar)+'.json')throw refuse('人物文件与原头像身份不一致。');
    const detail=details(card[0].buffer,sidecar[0]?.buffer);
    if(detail.display!==v.actor.display||detail.recognized!==v.actor.recognized)throw refuse('归档角色信息不一致。');
    const worlds=[...entries.values()].filter(x=>x.kind==='world');
    const auxiliary=v.refs.auxiliaryWorlds??[];
    if(!Array.isArray(auxiliary)||auxiliary.some(x=>!validName(x)||!validName(x+'.json'))||new Set(auxiliary).size!==auxiliary.length)throw refuse('额外世界书关系无效。');
    const allWorlds=[...new Set([...detail.worlds,...auxiliary.map(x=>x+'.json')])].sort();
    const worldRefs=v.refs.worlds.map(x=>{name(x.name,'.json');if(typeof x.present!=='boolean')throw refuse('世界书关系无效。');return x.name;}).sort();
    if(JSON.stringify(worldRefs)!==JSON.stringify(allWorlds)||v.refs.worlds.some(x=>x.present!==worlds.some(w=>w.name===x.name))||worlds.some(w=>!allWorlds.includes(w.name)))throw refuse('归档世界书绑定与角色卡不一致。');
    const chatNames=[...entries.values()].filter(x=>x.kind==='chat').map(x=>x.name);
    const hint=Object.hasOwn(v.actor,'activeChat')?v.actor.activeChat:detail.activeHint;
    if(Object.hasOwn(v.actor,'activeChat')&&hint!==null&&(!validName(hint)||!chatNames.includes(hint+'.jsonl')))throw refuse('归档活动会话不属于该角色。');
    const activeChat=typeof hint==='string'&&chatNames.includes(hint+'.jsonl')?hint:(chatNames[0]?.slice(0,-6)??null);
    return {actor:v.actor,refs:v.refs,digest:v.digest,detail,files:[...entries.values()],card:card[0],sidecar:sidecar[0],activeChat};
}
function worldConfig(settings){
    const w=settings.world_info_settings?.world_info??settings.world_info??{};
    if(typeof w==='string')return {globalSelect:w?[w]:[]}; // older ST persisted one global book
    if(Array.isArray(w)&&w.every(x=>typeof x==='string'))return {globalSelect:w};
    if(!w||typeof w!=='object'||Array.isArray(w)||(w.charLore!==undefined&&!Array.isArray(w.charLore)))throw refuse('全局世界书关系不能可靠识别。');
    return w;
}
function referencingWorld(d,w){
    for(const f of sortedFiles(d.characters,'.png')){
        try{const b=bytes(path.join(d.characters,f)), side=bytes(path.join(d.characters,stem(f)+'.json'),true);if(details(b,side).worlds.includes(w)||readRoleAuxBindings(d,f).additional.includes(w.slice(0,-5)))return true;}
        catch{return true;}
    }
    if(d.root){
        const s=bytes(path.join(d.root,'settings.json'),true);
        if(s){const cfg=worldConfig(obj(s)),world=w.slice(0,-5),names=cfg.globalSelect??[];
            if(Array.isArray(names)&&names.includes(world))return true;}
    }
    return false;
}
const newNonce=()=>randomUUID().replaceAll('-','');
function planFor(d,v,nonce){
    dirs(d);
    if(typeof nonce!=='string'||!/^[a-f0-9]{32}$/.test(nonce))throw fail('ROLE_VAULT_PLAN','恢复计划标识错误。',400);
    const target='role-restored-'+nonce,avatar=target+'.png';
    const blockers=[],worlds=[],counts={chat:0,groups:0,groupSnapshots:0,files:v.files.length};
    if(!absent(path.join(d.characters,avatar))||!absent(path.join(d.characters,target+'.json'))||!absent(path.join(d.chats,target)))blockers.push('新身份已有角色卡或聊天目录；请重新准备恢复计划，不覆盖原资料。');
    if(!v.detail.recognized)blockers.push('归档角色卡有未知格式，只允许原样保存或导出。');
    // Auxiliary bindings use the new actor-owned repository, never shared settings.
    for(const ref of v.refs.worlds){
        const row=v.files.find(x=>x.kind==='world'&&x.name===ref.name);
        if(!row){blockers.push('归档缺少绑定世界书：'+ref.name);worlds.push({name:ref.name,action:'missing-in-archive'});continue;}
        const existing=bytes(path.join(d.worlds,ref.name),true);
        if(existing){
            if(revisionOf(existing)===row.sha256)worlds.push({name:ref.name,action:'reuse-identical'});
            else {worlds.push({name:ref.name,action:'conflict'});blockers.push('现有同名世界书内容不同：'+ref.name);}
        }else if(referencingWorld(d,ref.name)){
            worlds.push({name:ref.name,action:'blocked-shared-reference'});blockers.push('其他角色或全局配置也引用这份缺失的世界书：'+ref.name);
        }else worlds.push({name:ref.name,action:'create-exclusive'});
    }
    counts.chat=v.files.filter(x=>x.kind==='chat').length;counts.groups=v.files.filter(x=>x.kind==='group-index').length;counts.groupSnapshots=v.files.filter(x=>x.kind==='group-chat').length;
    const info={nonce,targetAvatar:avatar,sourceAvatar:v.actor.avatar,display:v.actor.display,digest:v.digest,counts,worlds,blockers,
        warnings:['角色卡、单角聊天与归档中的未知字段保留原始字节；新头像文件名是独立身份，显示名保持原名。','群组索引及独占群聊天快照只保存在归档中，不修改现有群或自动合并其他成员。','额外世界书绑定将写入新身份自己的版本化仓，不改全局设置。已存在同名但内容不同的书仍阻断恢复。','附件和旧头像引用按历史原样记录；共享媒体不导入或覆盖，不保证另一台设备上的共享资源仍可见。']};
    return {...info,planSha:hash(JSON.stringify(info)),canRestore:blockers.length===0};
}
export function previewRoleRestore(d,archive){return planFor(d,verifyArchive(archive),newNonce());}
function inode(p){const st=fs.lstatSync(p,{bigint:true});return {dev:st.dev,ino:st.ino};}
const sameInode=(a,b)=>a.dev===b.dev&&a.ino===b.ino;
function publish(target,b,owned){
    const stage=path.join(path.dirname(target),'.frost-role-'+randomUUID()+'.pending');let opened=false;
    try{
        const fd=fs.openSync(stage,'wx');opened=true;
        try{fs.writeFileSync(fd,b);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
        fs.linkSync(stage,target);owned.push({target,identity:inode(target),sha:revisionOf(b)});
        if(revisionOf(bytes(target))!==revisionOf(b))throw refuse('新文件发布后校验失败。');
    }finally{if(opened)try{fs.unlinkSync(stage);}catch{/* only our stage; target retained, no other deletions */}}
}
export function restoreRoleVault(d,archive,nonce,expectedPlan,hook=()=>{}){
    const v=verifyArchive(archive);
    if(typeof expectedPlan!=='string'||!/^[a-f0-9]{64}$/.test(expectedPlan))throw fail('ROLE_VAULT_PLAN','先预览并确认完整恢复计划。',400);
    dirs(d);const charLock=path.join(d.characters,'role-vault'),worldLock=path.join(d.worlds,'role-vault'),chatLock=path.join(d.chats,'role-vault');
    return withSessionLock(charLock,()=>withSessionLock(worldLock,()=>withSessionLock(chatLock,()=>{
        const plan=planFor(d,v,nonce);
        if(!plan.canRestore||plan.planSha!==expectedPlan)throw fail('ROLE_VAULT_PLAN_CHANGED','资料已变化或有冲突，请重新预览；没有覆盖现有资料。');
        const base=stem(plan.targetAvatar),targetDir=path.join(d.chats,base),owned=[];let directory=null;
        try{
            fs.mkdirSync(targetDir);directory=inode(targetDir);
            for(const row of v.files.filter(x=>x.kind==='chat')){publish(path.join(targetDir,row.name),row.buffer,owned);hook('chat',row.name);}
            if(v.sidecar){publish(path.join(d.characters,base+'.json'),v.sidecar.buffer,owned);hook('sidecar',v.sidecar.name);}
            for(const w of plan.worlds){
                const row=v.files.find(x=>x.kind==='world'&&x.name===w.name),dest=path.join(d.worlds,w.name);
                if(w.action==='create-exclusive'){if(referencingWorld(d,w.name))throw refuse('世界书关系已变化。');publish(dest,row.buffer,owned);hook('world',w.name);}
                else if(w.action==='reuse-identical'&&revisionOf(bytes(dest))!==row.sha256)throw refuse('共享世界书发生变化。');
            }
            const aux=roleAuxMarkerBytes(d,plan.targetAvatar,v.refs.auxiliaryWorlds??[],v.digest);
            publish(path.join(targetDir,ROLE_AUX_FILE),aux,owned);
            const pointer={version:1,avatar:plan.targetAvatar,sourceAvatar:v.actor.avatar,archiveDigest:v.digest,activeChat:v.activeChat};
            publish(path.join(targetDir,ROLE_POINTER),Buffer.from(JSON.stringify(pointer)),owned);
            hook('before-card',plan.targetAvatar);
            // Only the card publication makes this independent role visible in
            // native character listing. All targets were exclusively created.
            publish(path.join(d.characters,plan.targetAvatar),v.card.buffer,owned);
            return {ok:true,avatar:plan.targetAvatar,sourceAvatar:v.actor.avatar,display:v.actor.display,archiveDigest:v.digest,
                restored:owned.map(x=>({kind:path.basename(x.target)===ROLE_POINTER?'active-selection':path.basename(x.target)===ROLE_AUX_FILE?'auxiliary-world-binding':x.target.startsWith(targetDir+path.sep)?'chat':x.target.startsWith(d.worlds+path.sep)?'world':'card',name:path.basename(x.target),sha256:x.sha})),
                warnings:plan.warnings};
        }catch(error){
            let review=false;
            for(const f of owned.reverse())try{
                if(f.target.startsWith(d.worlds+path.sep)&&referencingWorld(d,path.basename(f.target)))review=true;
                else if(sameInode(inode(f.target),f.identity)&&revisionOf(bytes(f.target))===f.sha)fs.unlinkSync(f.target);else review=true;
            }catch{review=true;}
            if(directory)try{if(sameInode(inode(targetDir),directory))fs.rmdirSync(targetDir);else review=true;}catch{review=true;}
            if(review)throw fail('ROLE_VAULT_REVIEW','恢复中断且有外部变化。原资料未覆盖；保留无法确认的独立新目录，请核对。');
            throw fail('ROLE_VAULT_RESTORE_FAILED','恢复没有完成；本次独立新增文件已撤回，原角色和聊天未改。');
        }
    })));
}

function parsePointer(b,avatar){
    const state=obj(b);
    if(state.version!==1||state.avatar!==avatar||!validName(state.sourceAvatar)||!state.sourceAvatar.toLowerCase().endsWith('.png')
        ||typeof state.archiveDigest!=='string'||!/^[a-f0-9]{64}$/.test(state.archiveDigest)
        ||(state.activeChat!==null&&!validName(state.activeChat)))throw refuse('独立恢复角色的活动会话资料无法可靠读取。');
    return state;
}
function pointerPath(d,avatar){
    if(!restoredAvatar(avatar))return null;
    return path.join(d.chats,stem(avatar),ROLE_POINTER);
}
// Only server-created restored identities opt into this compatibility pointer.
// Old ordinary characters and explicitly edited cards continue their old flow.
export function readRoleVaultSelection(d,avatar){
    const p=pointerPath(d,avatar);if(!p)return null;
    const raw=bytes(p,true);if(!raw)return null;
    const state=parsePointer(raw,avatar),dir=path.dirname(p),names=sortedFiles(dir,'.jsonl');
    const active=state.activeChat&&names.includes(state.activeChat+'.jsonl')?state.activeChat:(names[0]?.slice(0,-6)??null);
    return {avatar,activeChat:active,revision:revisionOf(raw),sourceAvatar:state.sourceAvatar};
}
export function saveRoleVaultSelection(d,avatar,chatId,revision){
    const p=pointerPath(d,avatar);
    if(!p||!validName(chatId)||!validName(chatId+'.jsonl')||typeof revision!=='string'||!/^[a-f0-9]{64}$/.test(revision))throw fail('ROLE_VAULT_SELECTION','活动会话选择资料不完整。',400);
    regular(path.join(d.characters,avatar));regular(path.dirname(p),'dir');
    return withSessionLock(p,()=>{
        const raw=bytes(p),state=parsePointer(raw,avatar);
        const chat=bytes(path.join(path.dirname(p),chatId+'.jsonl'));parseSnapshotBytes(chat);
        if(revisionOf(raw)!==revision)throw fail('ROLE_VAULT_SELECTION_CHANGED','活动会话已被另一编辑者更新，请重新打开角色。');
        if(state.activeChat===chatId)return {ok:true,avatar,activeChat:chatId,revision};
        const next=Buffer.from(JSON.stringify({...state,activeChat:chatId}));
        const tmp=p+'.'+randomUUID()+'.pending';let owned=false;
        try{const fd=fs.openSync(tmp,'wx');owned=true;try{fs.writeFileSync(fd,next);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
            if(revisionOf(bytes(p))!==revision)throw fail('ROLE_VAULT_SELECTION_CHANGED','活动会话已变化。');
            fs.renameSync(tmp,p);owned=false;
        }finally{if(owned)try{fs.unlinkSync(tmp);}catch{/* exclusive stage only */}}
        return {ok:true,avatar,activeChat:chatId,revision:revisionOf(next)};
    });
}
