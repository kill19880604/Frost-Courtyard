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
    const body = [account,epoch(data),data.user_avatar,data.username,pu.personas,pu.persona_descriptions,pu.default_persona,
        ...Object.values(fields).filter(Boolean).map(key=>pu[key]),pu.persona_description_lorebook];
    return createHash('sha256').update(JSON.stringify(body)).digest('hex');
}
function scope(account,input) {
    if (!account || !obj(input) || input.account !== account || input.version !== 1) fail(403,'profile-scope');
}
function isAvatarFile(dir,id) {
    if (!avatarName(id)) return false;
    try { const st=fs.lstatSync(path.join(dir,id)); return st.isFile() && !st.isSymbolicLink(); } catch { return false; }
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
        // Used by the client to detect local in-flight legacy edits (not returned as editable fields).
        sourceFingerprint:createHash('sha256').update(JSON.stringify([pu.personas[id],raw??null])).digest('hex'),
    };
}
function snapshot(data,account,avatarsDir) {
    const pu=maps(data);
    const items=Object.keys(pu.personas).filter(avatarName).map(id=>record(data,avatarsDir,id)).filter(Boolean);
    return {version:1,account,revision:revision(data,account),epoch:epoch(data),activeId:data.user_avatar??null,
        defaultId:pu.default_persona??null,items};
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
