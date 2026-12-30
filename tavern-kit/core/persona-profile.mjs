// Account-scoped, narrow persona changes to the existing ST profile. No model/QQ/network dependency.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

const own = (object,key) => Object.hasOwn(object,key);
const obj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const avatarName = value => typeof value === 'string' && value.length > 0 && value.length <= 255 && !/[/\\:\x00-\x1f]/.test(value) && !/[<>\"|?*]|[. ]$/.test(value) && !['.','..','__proto__','constructor','prototype'].includes(value);
const fields = Object.freeze({description:'persona_description', position:'persona_description_position', depth:'persona_description_depth', role:'persona_description_role', title:null});
const defaults = Object.freeze({description:'', title:'', position:0, depth:2, role:0});
const epochKey = 'courtyardPersonaEpoch';
export class PersonaProfileError extends Error {
    constructor(status, code) { super(code); this.status = status; }
}
const fail = (status, code) => { throw new PersonaProfileError(status, code); };
function read(file) {
    let data;
    try {
        data = JSON.parse(fs.readFileSync(file,'utf8'), (_,v) => {
            if (typeof v === 'number' && (!Number.isFinite(v) || (Number.isInteger(v) && !Number.isSafeInteger(v)))) fail(422,'unsupported-settings-number');
            return v;
        });
    } catch (error) {
        if (error instanceof PersonaProfileError) throw error;
        fail(422,'unreadable-settings');
    }
    if (!obj(data)) fail(422,'invalid-settings');
    return data;
}
function maps(data) {
    const pu = data.power_user;
    if (!obj(pu) || !obj(pu.personas) || !obj(pu.persona_descriptions)) fail(422,'invalid-persona-settings');
    return pu;
}
function epoch(data) {
    const value = data[epochKey];
    if (value === undefined) return '';
    if (typeof value !== 'string' || !uuid.test(value)) fail(422,'invalid-persona-epoch');
    return value;
}
function revision(data, account) {
    const pu=maps(data);
    const body = [account,epoch(data),data.user_avatar,data.username,pu.personas,pu.persona_descriptions,pu.default_persona,pu.persona_allow_multi_connections,pu.persona_auto_lock,
        ...Object.values(fields).filter(Boolean).map(key=>pu[key]),pu.persona_description_lorebook];
    return createHash('sha256').update(JSON.stringify(body)).digest('hex');
}
function scope(account,input) {
    if (!account || !obj(input) || input.account !== account || input.version !== 1) fail(403,'profile-scope');
}
function isAvatarFile(dir,id) {
    if (!avatarName(id)) return false;
    try { const st=fs.lstatSync(path.join(dir,id)); return st.isFile() && !st.isSymbolicLink() && st.nlink===1 && samePath(fs.realpathSync.native(path.join(dir,id)),path.resolve(dir,id)); } catch { return false; }
}
function record(data,dir,id) {
    const pu=maps(data);
    const raw=pu.persona_descriptions[id];
    if (raw !== undefined && !obj(raw)) return null;
    if (typeof pu.personas[id] !== 'string') return null;
    return {id,name:pu.personas[id],avatarAvailable:isAvatarFile(dir,id),
        // These are the values used by the old selection and prompt compiler. Do not manufacture unknown data.
        values:Object.fromEntries(Object.entries(defaults).map(([k,v])=>[k,raw?.[k] ?? v])),
        lorebook:typeof raw?.lorebook==='string' ? raw.lorebook : null,
        connectionCount:Array.isArray(raw?.connections) ? raw.connections.length : null,
        connections:Array.isArray(raw?.connections)?raw.connections.filter(validRelation).map(c=>({type:c.type,id:c.id})):[],
        // Used by the client to detect local in-flight legacy edits (not returned as editable fields).
        sourceFingerprint:createHash('sha256').update(JSON.stringify([pu.personas[id],raw??null])).digest('hex'),
    };
}
function snapshot(data,account,avatarsDir) {
    const pu=maps(data);
    const items=Object.keys(pu.personas).filter(avatarName).map(id=>record(data,avatarsDir,id)).filter(Boolean);
    return {version:1,account,revision:revision(data,account),epoch:epoch(data),activeId:data.user_avatar??null,
        defaultId:pu.default_persona??null,multiConnections:pu.persona_allow_multi_connections===true,autoLock:pu.persona_auto_lock===true,items};
}
export function readPersonas({file,avatarsDir,account,input}) {
    scope(account,input);
    return snapshot(read(file),account,avatarsDir);
}
function cleanText(value, max, allowLines) {
    if (typeof value !== 'string' || [...value].length > max || (allowLines ? /\u0000/.test(value) : /[\p{Cc}\p{Zl}\p{Zp}]/u.test(value))) fail(400,'invalid-persona-field');
    return value;
}
function validatePatch(raw) {
    if (!obj(raw) || Object.keys(raw).some(k=>!own(fields,k))) fail(400,'invalid-persona-patch');
    const out = {};
    for (const [key,v] of Object.entries(raw)) {
        if (key==='description') out[key]=cleanText(v,100000,true);
        if (key==='title') out[key]=cleanText(v,512,false);
        if (key==='position' && [0,2,3,4,9].includes(v)) out[key]=v;
        if (key==='role' && [0,1,2].includes(v)) out[key]=v;
        if (key==='depth' && Number.isInteger(v) && v>=0 && v<=9999) out[key]=v;
        if (!own(out,key)) fail(400,'invalid-persona-field');
    }
    return out;
}
function createName(value) {
    const name=cleanText(value,128,false).trim();
    if (!name) fail(400,'name-required');
    return name;
}
export function writePersona({file,avatarsDir,defaultAvatar,account,input,write}) {
    scope(account,input);
    if (typeof write!=='function') throw new Error('atomic writer required');
    if (!['edit','create'].includes(input.action) || !uuid.test(input.requestId??'') || typeof input.revision!=='string' ||
        !/^[0-9a-f]{64}$/.test(input.revision)) fail(400,'invalid-persona-request');
    const data=read(file), pu=maps(data), patch=validatePatch(input.patch);
    const creating=input.action==='create';
    const id=creating ? 'cw-persona-'+input.requestId+'.png' : input.avatarId;
    if (!avatarName(id)) fail(400,'invalid-avatar-id');
    const name=creating ? createName(input.name) : null;
    if (!creating && (!own(pu.personas,id) || typeof pu.personas[id]!=='string' || (own(pu.persona_descriptions,id) && !obj(pu.persona_descriptions[id])))) fail(404,'persona-unavailable');
    const descriptor=pu.persona_descriptions[id];
    const same=creating
        ? pu.personas[id]===name && obj(descriptor) && Object.entries({...defaults,...patch}).every(([k,v])=>descriptor[k]===v) && isAvatarFile(avatarsDir,id)
        : obj(descriptor) && Object.entries(patch).every(([k,v])=>descriptor[k]===v)
          && (data.user_avatar!==id || Object.entries(patch).every(([k,v])=>!fields[k] || pu[fields[k]]===v));
    if (input.revision!==revision(data,account)) {
        // A lost response may be replayed only if no different scoped action superseded it.
        if (same && epoch(data)===input.requestId) return {...snapshot(data,account,avatarsDir),savedId:id,state:'already-saved'};
        fail(409,'profile-changed');
    }
    if (same) return {...snapshot(data,account,avatarsDir),savedId:id,state:'already-saved'};
    if (creating && (own(pu.personas,id)||own(pu.persona_descriptions,id))) fail(409,'persona-id-in-use');
    if (!creating && !isAvatarFile(avatarsDir,id)) fail(409,'avatar-unavailable');
    if (!creating && Object.keys(patch).length===0) fail(400,'empty-patch');
    let createdPath;
    if (creating) {
        // Preserve the original and existing avatars; retry may adopt only our own exact stock bytes.
        const dest=path.join(avatarsDir,id), source=fs.readFileSync(defaultAvatar);
        try { fs.writeFileSync(dest,source,{flag:'wx'}); createdPath=dest; }
        catch (error) {
            if (error.code!=='EEXIST') throw error;
            if (!isAvatarFile(avatarsDir,id) || !fs.readFileSync(dest).equals(source)) fail(409,'avatar-id-in-use');
        }
        pu.personas[id]=name;
        pu.persona_descriptions[id]={...defaults,lorebook:'',connections:[],...patch};
    } else {
        pu.persona_descriptions[id]={...(descriptor??defaults),...patch};
        if (data.user_avatar===id) for (const [key,v] of Object.entries(patch)) if (fields[key]) pu[fields[key]]=v;
    }
    data[epochKey]=input.requestId;
    try { write(file,JSON.stringify(data,null,4),'utf8'); }
    catch (error) {
        // No deleting unknown state. Remove only our new avatar if we can prove settings did not commit.
        if (createdPath) {
            try {
                const disk=read(file);
                if (!own(maps(disk).personas,id) && !own(maps(disk).persona_descriptions,id) &&
                    isAvatarFile(avatarsDir,id) && fs.readFileSync(createdPath).equals(fs.readFileSync(defaultAvatar))) fs.unlinkSync(createdPath);
            } catch { /* uncertain: preserve the only new copy */ }
        }
        throw error;
    }
    return {...snapshot(data,account,avatarsDir),savedId:id,state:'saved'};
}
// Older ST saves transmit an entire profile snapshot. After a D2 write, an old browser or worker
// must not erase it using a stale snapshot. Same-tab writers share the client queue.
export function guardLegacyPersonaSave({file,payload,expectedEpoch}) {
    if (!obj(payload)) fail(400,'invalid-settings');
    if (!fs.existsSync(file)) return payload; // ST initialization path
    const previous=JSON.parse(fs.readFileSync(file,'utf8')), current=epoch(previous);
    if (current && expectedEpoch!==current) fail(409,'persona-epoch-changed');
    if (current) {
        // The old snapshot serializer omits unknown top-level settings. Do not erase
        // them after introducing this scoped writer. Known fields retain old replace semantics.
        const known=new Set(['firstRun','accountStorage','currentVersion','username','active_character','active_group','user_avatar','amount_gen','max_context','main_api','world_info_settings','textgenerationwebui_settings','swipes','horde_settings','power_user','extension_settings','tags','tag_map','nai_settings','kai_settings','oai_settings','background','proxies','selected_proxy',epochKey]);
        return {...Object.fromEntries(Object.entries(previous).filter(([key])=>!known.has(key))),...payload,[epochKey]:current};
    }
    delete payload[epochKey];
    return payload;
}

export function writePersonaPreferences({file,avatarsDir,account,input,write}){
    scope(account,input);
    const patch=input.preferences;
    if(typeof write!=='function'||!uuid.test(input.requestId??'')||!/^[a-f0-9]{64}$/.test(input.revision??'')||!obj(patch)||Object.keys(patch).sort().join(',')!=='autoLock,multiConnections'||typeof patch.autoLock!=='boolean'||typeof patch.multiConnections!=='boolean')fail(400,'invalid-persona-preferences');
    const data=read(file),pu=maps(data);if(input.revision!==revision(data,account))fail(409,'profile-changed');
    // Frozen ST power-user controls set the two original boolean fields only;
    // changing relation policy is not authority to remove existing relations.
    pu.persona_allow_multi_connections=patch.multiConnections;pu.persona_auto_lock=patch.autoLock;data[epochKey]=input.requestId;
    write(file,JSON.stringify(data,null,4),'utf8');return {...snapshot(data,account,avatarsDir),state:'saved'};
}
const samePath=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
function exactAvatar(dir,id){
    if(!avatarName(id)||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(id)||id.startsWith('.'))fail(400,'invalid-avatar-id');
    const root=fs.lstatSync(dir,{throwIfNoEntry:false}),file=path.join(dir,id),st=fs.lstatSync(file,{throwIfNoEntry:false});
    if(!root?.isDirectory()||root.isSymbolicLink()||!samePath(fs.realpathSync.native(dir),path.resolve(dir))||!st?.isFile()||st.isSymbolicLink()||st.nlink!==1||!samePath(fs.realpathSync.native(file),path.resolve(file))||st.size>12*1024*1024)fail(409,'avatar-unavailable');
    return file;
}
const digestBytes=b=>createHash('sha256').update(b).digest('hex');
function existingPersona(data,dir,id){const pu=maps(data);if(!avatarName(id)||!own(pu.personas,id)||typeof pu.personas[id]!=='string'||(own(pu.persona_descriptions,id)&&!obj(pu.persona_descriptions[id])))fail(404,'persona-unavailable');exactAvatar(dir,id);return record(data,dir,id);}
function validRelation(c){return obj(c)&&['character','group'].includes(c.type)&&typeof c.id==='string'&&c.id.length>0&&c.id.length<=255&&!/[/\\:\x00-\x1f<>\"|?*]/.test(c.id)&&!/[. ]$/.test(c.id);}
const matchesRelation=(x,y)=>x?.type===y.type&&x?.id===y.id;
function copyActive(data,pu,id,entry){
    data.user_avatar=id;data.username=entry.name;
    for(const k of Object.keys(fields))if(fields[k])pu[fields[k]]=entry.values[k];
    pu.persona_description_lorebook=entry.lorebook??'';
}
export function managePersona({file,avatarsDir,account,input,write,targets=[]}){
    scope(account,input);
    if(typeof write!=='function'||!uuid.test(input.requestId??'')||!/^[a-f0-9]{64}$/.test(input.revision??'')||!['activate','rename','set-default','clear-default','associate','detach'].includes(input.action))fail(400,'invalid-persona-request');
    const data=read(file),pu=maps(data),id=input.avatarId,entry=existingPersona(data,avatarsDir,id),target=input.target,action=input.action;
    if(input.revision!==revision(data,account)){
        fail(409,'profile-changed');
    }
    if(action==='activate')copyActive(data,pu,id,entry);
    if(action==='rename'){pu.personas[id]=createName(input.name);if(data.user_avatar===id)data.username=pu.personas[id];}
    if(action==='set-default')pu.default_persona=id;
    if(action==='clear-default'){if(pu.default_persona!==id)fail(409,'default-persona-changed');pu.default_persona=null;}
    if(action==='associate'||action==='detach'){
        if(!validRelation(target)||action==='associate'&&!targets.some(t=>matchesRelation(t,target)))fail(404,'persona-target-unavailable');
        const raw=pu.persona_descriptions[id]??{...defaults,lorebook:'',connections:[]};
        if(raw.connections!==undefined&&!Array.isArray(raw.connections))fail(422,'unknown-persona-connections');
        const previous=raw.connections??[];
        if(action==='detach'&&!previous.some(c=>matchesRelation(c,target)))fail(404,'persona-target-unavailable');
        if(action==='associate'&&pu.persona_allow_multi_connections!==true){
            const otherIds=Object.keys(pu.personas).filter(other=>other!==id&&Array.isArray(pu.persona_descriptions[other]?.connections)&&pu.persona_descriptions[other].connections.some(c=>matchesRelation(c,target)));
            if(otherIds.length&&input.confirmReplace!==true)fail(409,'persona-target-already-associated');
            for(const other of otherIds)pu.persona_descriptions[other]={...pu.persona_descriptions[other],connections:pu.persona_descriptions[other].connections.filter(c=>!matchesRelation(c,target))};
        }
        pu.persona_descriptions[id]={...raw,connections:action==='detach'?previous.filter(c=>!matchesRelation(c,target)):previous.some(c=>matchesRelation(c,target))?previous:[...previous,{type:target.type,id:target.id}]};
    }
    data[epochKey]=input.requestId;write(file,JSON.stringify(data,null,4),'utf8');
    return {...snapshot(data,account,avatarsDir),savedId:id,state:'saved'};
}
// Resolve the old chat lock > exact role/group relationship > default > active precedence
// without rewriting a different profile or silently dropping unknown legacy associations.
function scopedCandidates(data,dir,target){
 const pu=maps(data);if(!validRelation(target))fail(400,'invalid-persona-target');
 return Object.keys(pu.personas).filter(id=>Array.isArray(pu.persona_descriptions[id]?.connections)&&pu.persona_descriptions[id].connections.some(c=>matchesRelation(c,target))).map(id=>{try{return existingPersona(data,dir,id);}catch{return null;}}).filter(Boolean);
}
function checkedSelection(data,account,candidates,selection){
 if(selection===undefined||selection===null)return null;
 if(!obj(selection)||Object.keys(selection).sort().join(',')!=='avatarId,profileRevision'||!avatarName(selection.avatarId)||selection.profileRevision!==revision(data,account))fail(409,'原人设或关联已改变，请重新选择。');
 if(maps(data).persona_allow_multi_connections!==true||candidates.length<2||!candidates.some(c=>c.id===selection.avatarId))fail(403,'所选人设不是当前账号此原角色或群聊的已核多重关联。');
 return candidates.find(c=>c.id===selection.avatarId);
}
export function readPersonaContext({file,avatarsDir,account,input,target,lockedId=''}){
 scope(account,input);const data=read(file),pu=maps(data),candidates=scopedCandidates(data,avatarsDir,target);
 let validLock=false;if(target.type==='character'&&lockedId)try{existingPersona(data,avatarsDir,lockedId);validLock=true;}catch{}
 const needsChoice=!validLock&&pu.persona_allow_multi_connections===true&&candidates.length>1&&!candidates.some(c=>c.id===data.user_avatar);
 return {profileRevision:revision(data,account),needsChoice,activeId:data.user_avatar??null,candidates:needsChoice?candidates.map(c=>({id:c.id,name:c.name})):[]};
}
export function resolveScopedPersona({file,avatarsDir,account,meta={},target,selection}){
    const data=read(file),pu=maps(data);
    const valid=id=>{try{return existingPersona(data,avatarsDir,id);}catch{return null;}};
    const active=valid(data.user_avatar);if(!active)fail(404,'persona-unavailable');
    if(meta?.persona){const locked=valid(meta.persona);if(locked){if(selection!=null)fail(409,'此原单聊已锁定人设，请先明确解除原锁。');return {...locked,source:'chat'};}}
    if(validRelation(target)){
      const candidates=scopedCandidates(data,avatarsDir,target),explicit=checkedSelection(data,account,candidates,selection);if(explicit)return {...explicit,source:'explicit-relationship'};
      if(candidates.length===1||candidates.length>1&&pu.persona_allow_multi_connections!==true)return {...candidates[0],source:'relationship'};
      if(candidates.length>1){if(candidates.some(c=>c.id===active.id))return {...active,source:'relationship'};fail(409,'此原角色或群关联了多个人设，请先明确选择其中一位。');}
    }
    const def=valid(pu.default_persona);if(def)return {...def,source:'default'};
    return {...active,source:'active'};
}
export function readPersonaAvatar({file,avatarsDir,account,input}){
 scope(account,input);const data=read(file),id=input.avatarId;existingPersona(data,avatarsDir,id);
 const bytes=fs.readFileSync(exactAvatar(avatarsDir,id));let type;
 if(bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))type='image/png';
 else if(bytes[0]===255&&bytes[1]===216&&bytes[2]===255)type='image/jpeg';
 else if(bytes.subarray(0,4).toString()==='RIFF'&&bytes.subarray(8,12).toString()==='WEBP')type='image/webp';
 else if(/^GIF8[79]a$/.test(bytes.subarray(0,6).toString()))type='image/gif';
 else fail(422,'unknown-avatar-format');
 return {avatarId:id,sha256:digestBytes(bytes),mime:type,image:bytes.toString('base64')};
}
export function replacePersonaAvatar({file,avatarsDir,account,input,write,validateImage}){
 scope(account,input);const data=read(file),id=input.avatarId;existingPersona(data,avatarsDir,id);
 if(!uuid.test(input.requestId??'')||!/^[a-f0-9]{64}$/.test(input.avatarRevision??'')||input.revision!==revision(data,account))fail(409,'profile-changed');
 if(typeof input.image!=='string'||input.image.length>8*1024*1024||!input.image.length||typeof validateImage!=='function'||typeof write!=='function')fail(400,'invalid-avatar-image');
 const next=Buffer.from(input.image,'base64');if(next.toString('base64')!==input.image||next.length>6*1024*1024)fail(400,'invalid-avatar-image');
 try{validateImage(next);}catch{fail(422,'invalid-avatar-image');}
 const dest=exactAvatar(avatarsDir,id),old=fs.readFileSync(dest),before=digestBytes(old),after=digestBytes(next);
 if(after===before)return {...snapshot(data,account,avatarsDir),savedId:id,state:'already-saved',avatarRevision:after};
 if(before!==input.avatarRevision)fail(409,'avatar-changed');
 // Keep the old bytes outside the visible avatar list. Never overwrite a retained revision.
 const archive=path.join(avatarsDir,'.frost-persona-avatar-history');
 try{fs.mkdirSync(archive);}catch(e){if(e.code!=='EEXIST')throw e;}
 const ar=fs.lstatSync(archive);if(!ar.isDirectory()||ar.isSymbolicLink()||!samePath(fs.realpathSync.native(archive),archive))fail(409,'avatar-history-unavailable');
 const retained=path.join(archive,digestBytes(id)+'-'+before+'.original');
 try{let fd=fs.openSync(retained,'wx');try{fs.writeFileSync(fd,old);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
 catch(e){if(e.code!=='EEXIST')throw e;}
 const rs=fs.lstatSync(retained);if(!rs.isFile()||rs.isSymbolicLink()||rs.nlink!==1||!samePath(fs.realpathSync.native(retained),retained)||!fs.readFileSync(retained).equals(old))fail(409,'avatar-history-unavailable');
 if(digestBytes(fs.readFileSync(exactAvatar(avatarsDir,id)))!==before)fail(409,'avatar-changed');
 write(dest,next);if(digestBytes(fs.readFileSync(exactAvatar(avatarsDir,id)))!==after)fail(500,'avatar-write-unconfirmed');
 return {...snapshot(data,account,avatarsDir),savedId:id,state:'saved',avatarRevision:after};
}


export function resolveExplicitGroupPersona({file,avatarsDir,account,target,selection}){
    if(target?.type!=='group'||!validRelation(target))fail(400,'invalid-group-persona-scope');
    const data=read(file),pu=maps(data);
    const candidates=scopedCandidates(data,avatarsDir,target),explicit=checkedSelection(data,account,candidates,selection);if(explicit)return explicit;
    if(!candidates.length)return null;
    if(candidates.length===1||pu.persona_allow_multi_connections!==true)return candidates[0];
    const chosen=candidates.find(c=>c.id===data.user_avatar);if(!chosen)fail(409,'此原角色或群关联了多个人设，请先明确选择其中一位。');return chosen;
}
