// One versioned repository for role auxiliary worldbook binding names. Legacy
// settings is a read-only fallback; after explicit migration the per-role record
// is authoritative and moves with the role-owned history directory.
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {withSessionLock,revisionOf} from './session-repository.mjs';
import {WorldbookError} from './worldbook-repository.mjs';
export const ROLE_AUX_FILE='.frost-role-aux-worlds.json';
const reject=(status,code,message)=>{throw new WorldbookError(status,code,message);};
const physical=(p,k,missing=false)=>{
    let st;try{st=fs.lstatSync(p);}catch(e){if(missing&&e.code==='ENOENT')return null;throw e;}
    const equal=process.platform==='win32'?fs.realpathSync.native(p).toLowerCase()===path.resolve(p).toLowerCase():fs.realpathSync.native(p)===path.resolve(p);
    if(st.isSymbolicLink()||!equal||!(k==='dir'?st.isDirectory():st.isFile()))reject(409,'role-binding-path','角色绑定目录或文件不可靠，未改变资料。');
    return st;
};
const safe=s=>typeof s==='string'&&s.length>0&&s.length<=220&&!/[\\/:*?"<>|\x00-\x1f]/.test(s)&&!/[. ]$/.test(s)&&!/^(\.|con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(s);
const avatarName=v=>{if(!safe(v)||!v.toLowerCase().endsWith('.png')||v.length<5)reject(400,'role-binding-avatar','角色头像身份无效。');return v;};
const normalize=list=>{
    if(!Array.isArray(list)||list.length>128||list.some(x=>!safe(x)||!safe(x+'.json')))reject(400,'role-binding-list','额外世界书名单无效或超过128项。');
    const keys=new Set(),out=[];for(const x of list){const key=process.platform==='win32'?x.toLowerCase():x;if(keys.has(key))continue;keys.add(key);out.push(x);}return out;
};
const raw=(p,limit=2*1024*1024)=>{
    const st=physical(p,'file',true);if(!st)return null;if(st.size>limit)reject(409,'role-binding-size','角色绑定文件过大，停止操作。');
    const b=fs.readFileSync(p);if(b.length!==st.size)reject(409,'role-binding-changed','角色绑定正在变化，请重新读取。');return b;
};
function parse(b){
    try{const text=new TextDecoder('utf-8',{fatal:true}).decode(b);const v=JSON.parse(text.replace(/^\uFEFF/,''));if(!v||typeof v!=='object'||Array.isArray(v))throw Error();return v;}
    catch{reject(409,'role-binding-invalid','角色绑定资料不完整，未自动修复。');}
}
function location(d,avatar){avatarName(avatar);physical(d.characters,'dir');physical(d.chats,'dir');const card=path.join(d.characters,avatar);physical(card,'file');const dir=path.join(d.chats,avatar.slice(0,-4));physical(dir,'dir',true);return {card,dir,file:path.join(dir,ROLE_AUX_FILE)};}
function legacy(d,avatar){
    if(!d.root)return [];
    const b=raw(path.join(d.root,'settings.json'),32*1024*1024);if(!b)return [];
    const cfg=parse(b),w=cfg.world_info_settings?.world_info??cfg.world_info??{};
    if(typeof w==='string'||Array.isArray(w))return [];
    if(!w||typeof w!=='object'||(w.charLore!==undefined&&!Array.isArray(w.charLore)))reject(409,'role-binding-legacy','旧世界书绑定格式未知。');
    const rows=(w.charLore??[]).filter(x=>x?.name===avatar.slice(0,-4));
    if(rows.length>1)reject(409,'role-binding-legacy-duplicate','旧角色额外世界书有多条记录，不能猜测。');
    return normalize(rows[0]?.extraBooks??[]);
}
function decodeMarker(b){
    const v=parse(b);
    if(v.version!==1||typeof v.identity!=='string'||!/^[a-f0-9-]{36}$/.test(v.identity)||!safe(v.createdFor)||typeof v.baseRevision!=='string'||!/^[a-f0-9]{64}$/.test(v.baseRevision))reject(409,'role-binding-record','角色绑定记录无效。');
    const names=normalize(v.additional);if(JSON.stringify(names)!==JSON.stringify(v.additional))reject(409,'role-binding-record','角色绑定存在重复名称。');
    return v;
}
export function readRoleAuxBindings(d,avatar){
    const p=location(d,avatar),b=raw(p.file);
    if(b){const v=decodeMarker(b);return {version:1,avatar,source:'repository',additional:v.additional,revision:revisionOf(b),identity:v.identity};}
    const list=legacy(d,avatar);return {version:1,avatar,source:'legacy',additional:list,revision:revisionOf(JSON.stringify(['legacy',avatar,list])),identity:null};
}
function checkBooks(d,names){
    physical(d.worlds,'dir');
    for(const n of names){const book=path.join(d.worlds,n+'.json'),b=raw(book,32*1024*1024);
        if(!b)reject(409,'role-binding-world-missing','世界书不存在：'+n);
        const parsed=parse(b);if(!parsed.entries||typeof parsed.entries!=='object'||Array.isArray(parsed.entries))reject(409,'role-binding-world-invalid','世界书格式不可靠：'+n);}
}
export function roleAuxMarkerBytes(d,avatar,additional,baseRevision){
    avatarName(avatar);const names=normalize(additional);checkBooks(d,names);
    if(!/^[a-f0-9]{64}$/.test(baseRevision))reject(400,'role-binding-base','原绑定数据摘要无效。');
    return Buffer.from(JSON.stringify({version:1,identity:randomUUID(),createdFor:avatar,baseRevision,additional:names}));
}
export function withRoleAuxWorldLock(d,fn){physical(d.worlds,'dir');return withSessionLock(path.join(d.worlds,'.frost-role-bindings'),fn);}
function atomic(p,b,exclusive){
    const tmp=path.join(path.dirname(p),'.frost-aux-'+randomUUID()+'.pending');let owned=false;
    try{
        const fd=fs.openSync(tmp,'wx');owned=true;try{fs.writeFileSync(fd,b);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
        if(exclusive)fs.linkSync(tmp,p);else{fs.renameSync(tmp,p);owned=false;}
    }finally{if(owned)fs.unlinkSync(tmp);}
}
export function writeRoleAuxBindings(d,avatar,expected,additional){
    const names=normalize(additional);
    if(typeof expected!=='string'||!/^[a-f0-9]{64}$/.test(expected))reject(400,'role-binding-revision','没有读取角色绑定版本。');
    return withRoleAuxWorldLock(d,()=>{
        const p=location(d,avatar),seen=readRoleAuxBindings(d,avatar);
        if(seen.revision!==expected)reject(409,'role-binding-changed','角色额外世界书已更新，请重新打开。');
        checkBooks(d,names);
        if(seen.source==='repository'&&JSON.stringify(names)===JSON.stringify(seen.additional))return {...seen,ok:true};
        // Migration is explicit even for an empty list. That empty record is
        // authoritative and must not fall back to old settings on reread.
        let createdDir=false;
        try{
            if(!physical(p.dir,'dir',true)){fs.mkdirSync(p.dir);createdDir=true;}
            const previous=raw(p.file),again=readRoleAuxBindings(d,avatar);
            if(again.revision!==expected)reject(409,'role-binding-changed','角色额外世界书在写入前改变。');
            const next=previous?Buffer.from(JSON.stringify({...decodeMarker(previous),additional:names})):roleAuxMarkerBytes(d,avatar,names,expected);
            atomic(p.file,next,!previous);
            physical(p.card,'file');
            return {...readRoleAuxBindings(d,avatar),ok:true};
        }catch(error){if(createdDir)try{fs.rmdirSync(p.dir);}catch{/* keep any independent writer's files */}throw error;}
    });
}
// Called ONLY within the worldbook repository's already-acquired world lock.
// Deleting an owned auxiliary book through the old world rename/delete path
// must not silently detach any role. Legacy links retain old handling.
export function assertNoOwnedRoleAuxReference(d,worldName){
    if(!safe(worldName))reject(400,'role-binding-world','世界书名称无效。');
    const users=[];
    for(const entry of fs.readdirSync(d.characters,{withFileTypes:true})){
        if(!entry.isFile()||!entry.name.toLowerCase().endsWith('.png'))continue;
        const state=readRoleAuxBindings(d,entry.name);
        if(state.source==='repository'&&state.additional.includes(worldName))users.push(entry.name);
    }
    if(users.length)reject(409,'role-binding-world-in-use','这份世界书仍绑定 '+users.length+' 个角色（'+users.slice(0,4).join('、')+'）。先通过角色附加世界书明确解绑或改绑；原文件和原关系不动。');
}
