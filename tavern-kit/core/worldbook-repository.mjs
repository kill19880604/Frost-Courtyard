// Frozen ST world-info storage contract, independent from its runtime and dependencies.
import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {withSessionLock} from './session-repository.mjs';
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const own=(o,k)=>Object.hasOwn(o,k);
const hash=b=>createHash('sha256').update(b).digest('hex');
const maxBytes=32*1024*1024;
export const WORLD_REVISION_HEADER='X-Frost-World-Revision';
export class WorldbookError extends Error {
    constructor(status,code,message){super(message);this.status=status;this.statusCode=status;this.code=code;}
}
const bad=(status,code,msg)=>{throw new WorldbookError(status,code,msg);};
const mismatch=()=>bad(409,'world-changed','世界书已被其他窗口更新；未覆盖原记录，请保留草稿并重新读取。');
function fileFor(directory,name){
    if(typeof directory!=='string'||!path.isAbsolute(directory)||typeof name!=='string'||!name||name.length>240||
        /[/\\:\x00-\x1f<>|"?*]/.test(name)||/[. ]$/.test(name)||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name))
        bad(400,'invalid-world-name','世界书名称无效。');
    return path.join(directory,name+'.json');
}
function bytesOf(file){
    try{
        const st=fs.lstatSync(file);
        if(!st.isFile()||st.isSymbolicLink())bad(422,'non-file-world','世界书不是普通文件；不会接管链接。');
        if(st.size>maxBytes)bad(413,'world-too-large','世界书超过安全读取大小。');
        const b=fs.readFileSync(file);if(b.length>maxBytes)bad(413,'world-too-large','世界书超过安全读取大小。');
        return b;
    }catch(error){if(error.code==='ENOENT')return null;throw error;}
}
function parse(bytes){
    if(!bytes)return null;
    const raw=bytes.toString('utf8');if(!Buffer.from(raw).equals(bytes))bad(422,'world-invalid','世界书编码无效。');
    let value;try{value=JSON.parse(raw.replace(/^\uFEFF/,''));}catch{bad(422,'world-invalid','世界书 JSON 无效，不改写原件。');}
    if(!object(value)||!object(value.entries))bad(422,'world-invalid','未知世界书结构，保留原件。');
    return {raw,value,revision:hash(bytes),start:raw.charCodeAt(0)===0xfeff?1:0};
}
function ws(raw,i){while(i<raw.length&&/[\x20\t\r\n]/.test(raw[i]))i++;return i;}
function strEnd(raw,i){for(let j=i+1;j<raw.length;j++){if(raw[j]==='\\'){j++;continue;}if(raw[j]==='"')return j+1;}bad(422,'world-invalid','字符串不完整。');}
function valEnd(raw,i){if(raw[i]==='"')return strEnd(raw,i);if(raw[i]==='{'||raw[i]==='['){let depth=0;
    for(let j=i;j<raw.length;j++){if(raw[j]==='"'){j=strEnd(raw,j)-1;continue;}if(raw[j]==='{'||raw[j]==='[')depth++;else if(raw[j]==='}'||raw[j]===']'){if(--depth===0)return j+1;}}
}else{while(i<raw.length&&!/[\x20\t\r\n,}\]]/.test(raw[i]))i++;return i;}bad(422,'world-invalid','JSON 不完整。');}
function ranges(raw,offset){
    let i=ws(raw,offset),opening=raw[i],isObj=opening==='{',closing=isObj?'}':']';
    if(!isObj&&opening!=='[')bad(422,'world-unsupported','目标不是可编辑的 JSON 对象。');
    const members=[];i=ws(raw,i+1);
    while(raw[i]!==closing){
        const anchor=i;let key=null;
        if(isObj){if(raw[i]!=='"')bad(422,'world-invalid','属性无效。');const end=strEnd(raw,i);key=JSON.parse(raw.slice(i,end));i=ws(raw,end);
            if(raw[i]!==':')bad(422,'world-invalid','属性无效。');i=ws(raw,i+1);}
        const start=i,finish=valEnd(raw,start);members.push({key,anchor,start,finish});i=ws(raw,finish);
        if(raw[i]===',')i=ws(raw,i+1);else if(raw[i]!==closing)bad(422,'world-invalid','对象无效。');
    }
    return {members,close:i,isObj};
}
function unique(obj,key){
    const hits=obj.members.filter(m=>m.key===key);
    if(hits.length>1)bad(422,'world-ambiguous','目标字段存在重复键，保留原件。');
    return hits[0];
}
function patchObject(raw,span,changes,ops){
    if(!span.isObj)bad(422,'world-unsupported','目标不是对象。');
    const additions=[];
    for(const [key,v] of Object.entries(changes)){
        const m=unique(span,key),text=JSON.stringify(v);
        if(m)ops.push([m.start,m.finish,text]);else additions.push(JSON.stringify(key)+':'+text);
    }
    if(additions.length)ops.push([span.close,span.close,(span.members.length?',':'')+additions.join(',')]);
}
function applyOps(raw,ops){for(const [start,end,text] of ops.sort((a,b)=>b[0]-a[0]))raw=raw.slice(0,start)+text+raw.slice(end);return raw;}
const validId=id=>Number.isSafeInteger(id)&&id>=0&&id<1000000;
const validText=(v,max)=>typeof v==='string'&&v.length<=max&&!v.includes('\0');
const validKeys=v=>Array.isArray(v)&&v.length<=1024&&v.every(x=>validText(x,8192));
const bool=v=>typeof v==='boolean',integer=(v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max,optionalInt=(v,max)=>v===null||integer(v,0,max),optionalBool=v=>v===null||bool(v);
export const generationTriggers=Object.freeze(['normal','continue','impersonate','swipe','regenerate','quiet']);
const filterList=v=>Array.isArray(v)&&v.length<=1024&&v.every(x=>validText(x,255)&&x.length)&&new Set(v).size===v.length;
const validFilter=v=>v===null||object(v)&&Object.keys(v).every(k=>['isExclude','names','tags'].includes(k))&&bool(v.isExclude)&&filterList(v.names)&&filterList(v.tags);
const basicFields={comment:v=>validText(v,4096),content:v=>validText(v,500000),key:validKeys,keysecondary:validKeys,disable:bool};
// Only controls in the existing frozen evaluator are exposed. Their historic
// property values are left alone until this exact field is explicitly changed.
const advancedFields={constant:bool,vectorized:bool,selective:bool,selectiveLogic:v=>integer(v,0,3),order:v=>integer(v,-1000000,1000000),position:v=>integer(v,0,7),depth:v=>integer(v,0,10000),role:v=>integer(v,0,2),ignoreBudget:bool,excludeRecursion:bool,preventRecursion:bool,delayUntilRecursion:v=>bool(v)||integer(v,0,10000),probability:v=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=100,useProbability:bool,scanDepth:v=>optionalInt(v,10000),sticky:v=>optionalInt(v,100000),cooldown:v=>optionalInt(v,100000),delay:v=>optionalInt(v,100000),
 caseSensitive:optionalBool,matchWholeWords:optionalBool,useGroupScoring:optionalBool,group:v=>validText(v,4096),groupOverride:bool,groupWeight:v=>integer(v,1,10000),outletName:v=>validText(v,1024),automationId:v=>validText(v,1024),addMemo:bool,
 matchPersonaDescription:bool,matchCharacterDescription:bool,matchCharacterPersonality:bool,matchCharacterDepthPrompt:bool,matchScenario:bool,matchCreatorNotes:bool,characterFilter:validFilter,triggers:v=>Array.isArray(v)&&v.length<=generationTriggers.length&&v.every(x=>generationTriggers.includes(x))&&new Set(v).size===v.length};
const fields={...basicFields,...advancedFields};
function validatePatch(patch){
    if(!object(patch)||Object.keys(patch).some(k=>!own(fields,k)||!fields[k](patch[k])))bad(400,'invalid-world-patch','只能修改标题、正文、关键词、启用状态与已支持的触发/注入参数。');
    return patch;
}
// Exact frozen newWorldInfoEntryTemplate from ST. Every advanced value has the native default.
const entryTemplate=Object.freeze({key:[],keysecondary:[],comment:'',content:'',constant:false,vectorized:false,selective:true,selectiveLogic:0,addMemo:false,order:100,position:0,disable:false,ignoreBudget:false,excludeRecursion:false,preventRecursion:false,matchPersonaDescription:false,matchCharacterDescription:false,matchCharacterPersonality:false,matchCharacterDepthPrompt:false,matchScenario:false,matchCreatorNotes:false,delayUntilRecursion:0,probability:100,useProbability:true,depth:4,outletName:'',group:'',groupOverride:false,groupWeight:100,scanDepth:null,caseSensitive:null,matchWholeWords:null,useGroupScoring:null,automationId:'',role:0,sticky:null,cooldown:null,delay:null,triggers:[]});
export function worldbookTemplate(){return structuredClone(entryTemplate);}
function indexDoc(doc){
    const root=ranges(doc.raw,doc.start), m=unique(root,'entries');
    if(!m)bad(422,'world-invalid','没有条目对象。');
    const entries=ranges(doc.raw,m.start);
    if(!entries.isObj)bad(422,'world-invalid','没有条目对象。');
    return {root,entries};
}
function view(doc){
    const {entries}=indexDoc(doc);
    const counts=new Map();
    for(const x of entries.members)counts.set(x.key,(counts.get(x.key)||0)+1);
    const rows=entries.members.map(m=>{
        const raw=JSON.parse(doc.raw.slice(m.start,m.finish)),id=Number(m.key);
        let editable=object(raw)&&validId(id)&&String(id)===m.key&&raw.uid===id&&counts.get(m.key)===1;
        const defaults={comment:'',content:'',key:[],keysecondary:[],disable:false};
        const values={},advancedValues={},advancedUnavailable=[];
        if(object(raw))for(const [key,v] of Object.entries(defaults)){
            const value=raw[key]??v;values[key]=basicFields[key](value)?value:v;
            if(!basicFields[key](value))editable=false;
        }
        if(object(raw))for(const [key,valid] of Object.entries(advancedFields)){const v=own(raw,key)?raw[key]:key==='characterFilter'?null:entryTemplate[key];if(valid(v))advancedValues[key]=v;else advancedUnavailable.push(key);}
        if(editable){try{const r=ranges(doc.raw,m.start);for(const k of ['uid',...Object.keys(basicFields)])unique(r,k);for(const k of Object.keys(advancedFields))try{unique(r,k);}catch{advancedUnavailable.push(k);}}catch{editable=false;}}
        return {id:m.key,editable,values,advancedValues,advancedUnavailable:[...new Set(advancedUnavailable)],advanced:object(raw)?{constant:raw.constant===true,vectorized:raw.vectorized===true,order:typeof raw.order==='number'?raw.order:null,groupWeight:typeof raw.groupWeight==='number'?raw.groupWeight:null}:null};
    });
    const used=new Set(rows.map(row=>Number(row.id)));
    if(Array.isArray(doc.value.originalData?.entries))for(const item of doc.value.originalData.entries)if(object(item)){if(validId(item.id))used.add(item.id);if(validId(item.uid))used.add(item.uid);}
    let nextId=0;while(used.has(nextId)&&nextId<1000000)nextId++;
    return {revision:doc.revision,entries:rows,nextId:validId(nextId)?nextId:null};
}
function mirrorOps(doc,root,id,patch,creating,ops){
    const original=unique(root,'originalData');
    if(!original||doc.value.originalData==null)return;
    if(!object(doc.value.originalData)||!Array.isArray(doc.value.originalData.entries))
        bad(422,'world-unsupported','原始角色世界书结构未知，无法安全同步。');
    const span=ranges(doc.raw,original.start), origEntries=unique(span,'entries'), arr=ranges(doc.raw,origEntries.start);
    if(arr.isObj)bad(422,'world-unsupported','原始角色世界书条目结构未知。');
    const hits=arr.members.filter(m=>{
        const entry=JSON.parse(doc.raw.slice(m.start,m.finish));return object(entry)&&(entry.uid===id||entry.id===id);
    });
    if(hits.length>1)bad(422,'world-ambiguous','原始角色世界书有重复 ID，不覆盖。');
    const topMap={key:'keys',keysecondary:'secondary_keys',comment:'comment',content:'content',disable:'enabled',constant:'constant',selective:'selective',selectiveLogic:'selectiveLogic',order:'insertion_order',characterFilter:'character_filter'};
    const extMap={selectiveLogic:'selectiveLogic',position:'position',depth:'depth',role:'role',ignoreBudget:'ignore_budget',excludeRecursion:'exclude_recursion',preventRecursion:'prevent_recursion',delayUntilRecursion:'delay_until_recursion',probability:'probability',useProbability:'useProbability',scanDepth:'scan_depth',sticky:'sticky',cooldown:'cooldown',delay:'delay',
      vectorized:'vectorized',caseSensitive:'case_sensitive',matchWholeWords:'match_whole_words',useGroupScoring:'use_group_scoring',group:'group',groupOverride:'group_override',groupWeight:'group_weight',outletName:'outlet_name',automationId:'automation_id',triggers:'triggers',matchPersonaDescription:'match_persona_description',matchCharacterDescription:'match_character_description',matchCharacterPersonality:'match_character_personality',matchCharacterDepthPrompt:'match_character_depth_prompt',matchScenario:'match_scenario',matchCreatorNotes:'match_creator_notes'};
    const top={},ext={};for(const [k,v] of Object.entries(patch)){if(own(topMap,k))top[topMap[k]]=k==='disable'?!v:v;if(own(extMap,k))ext[extMap[k]]=v;}
    if(own(patch,'position'))top.position=patch.position===0?'before_char':'after_char';
    if(creating){
        if(hits.length)bad(409,'world-id-in-use','旧镜像已经占用该条目 ID。');
        const entry={id,uid:id,keys:[],secondary_keys:[],comment:'',content:'',enabled:true,constant:false,selective:true,insertion_order:100,position:'before_char',...top,extensions:{position:0,...ext}};
        ops.push([arr.close,arr.close,(arr.members.length?',':'')+JSON.stringify(entry)]);
    }else if(hits.length===1){
        const m=hits[0], entry=JSON.parse(doc.raw.slice(m.start,m.finish));
        if((own(entry,'uid')&&entry.uid!==id)||(own(entry,'id')&&entry.id!==id))
            bad(422,'world-ambiguous','原始条目 ID 不一致，不覆盖。');
        const span=ranges(doc.raw,m.start);if(Object.keys(ext).length){const e=unique(span,'extensions');if(e){if(!object(entry.extensions))bad(422,'world-unsupported','旧镜像扩展不是可编辑对象。');patchObject(doc.raw,ranges(doc.raw,e.start),ext,ops);}else top.extensions=ext;}
        patchObject(doc.raw,span,top,ops);
    }
}
function mutate(doc,input){
    const {root,entries}=indexDoc(doc), patch=validatePatch(input.patch),ops=[];
    const id=input.id;
    if(!validId(id))bad(400,'invalid-entry-id','条目 ID 无效。');
    const m=unique(entries,String(id));
    if(input.action==='edit'){
        if(!m)bad(404,'entry-missing','原条目已不存在。');
        const row=view(doc).entries.find(e=>e.id===String(id));
        if(!row?.editable)bad(422,'world-unsupported','该旧条目无法无损编辑，请使用兼容管理。');
        if(row.advancedUnavailable.some(k=>own(patch,k)))bad(422,'world-unsupported','目标高级字段格式未知或重复；未覆盖原值。');
        patchObject(doc.raw,ranges(doc.raw,m.start),patch,ops);
        mirrorOps(doc,root,id,patch,false,ops);
    }else if(input.action==='create'){
        if(m)bad(409,'world-id-in-use','该条目 ID 已存在。');
        const entry={uid:id,...worldbookTemplate(),...patch};
        patchObject(doc.raw,entries,{[id]:entry},ops);
        mirrorOps(doc,root,id,patch,true,ops);
    }else bad(400,'invalid-world-action','未知世界书操作。');
    return Buffer.from(applyOps(doc.raw,ops));
}
// Clone/delete exact raw members including unfamiliar properties and large numeric spellings.
function removeMember(span,m,ops){const i=span.members.indexOf(m),next=span.members[i+1],prev=span.members[i-1];if(i<0)bad(422,'world-entry','条目位置未知。');ops.push(next?[m.anchor,next.anchor,'']:prev?[prev.finish,m.finish,'']:[m.anchor,m.finish,'']);}
function exactEntryAction(doc,input){const {root,entries}=indexDoc(doc),id=input.id;if(!validId(id)||!['duplicate','delete'].includes(input.action))bad(400,'world-entry','缺有效的旧条目编号和操作。');const m=unique(entries,String(id));if(!m)bad(404,'entry-missing','原条目不存在。');const row=JSON.parse(doc.raw.slice(m.start,m.finish)),entrySpan=ranges(doc.raw,m.start);if(!object(row)||row.uid!==id||!unique(entrySpan,'uid'))bad(422,'world-entry','原条目 ID 或结构不明确，未改动。');
 const duplicate=input.action==='duplicate',newId=duplicate?view(doc).nextId:null,ops=[];if(duplicate&&newId===null)bad(409,'world-id-in-use','没有空闲条目编号。');
 if(duplicate){const u=unique(entrySpan,'uid'),copy=applyOps(doc.raw.slice(m.start,m.finish),[[u.start-m.start,u.finish-m.start,String(newId)]]);ops.push([entries.close,entries.close,(entries.members.length?',':'')+JSON.stringify(String(newId))+':'+copy]);}
 else removeMember(entries,m,ops);
 const original=unique(root,'originalData');if(original&&doc.value.originalData!==null){if(!object(doc.value.originalData)||!Array.isArray(doc.value.originalData.entries))bad(422,'world-unsupported','原始角色世界书镜像结构未知。');const mirror=unique(ranges(doc.raw,original.start),'entries');if(!mirror)bad(422,'world-unsupported','原始条目镜像缺失。');const arr=ranges(doc.raw,mirror.start),hits=arr.members.filter(x=>{const e=JSON.parse(doc.raw.slice(x.start,x.finish));return object(e)&&(e.id===id||e.uid===id);});if(hits.length>1)bad(422,'world-ambiguous','原始条目有重复 ID。');if(hits.length){const x=hits[0],v=JSON.parse(doc.raw.slice(x.start,x.finish)),s=ranges(doc.raw,x.start);if((own(v,'id')&&v.id!==id)||(own(v,'uid')&&v.uid!==id))bad(422,'world-ambiguous','原始条目 ID 不一致。');if(duplicate){const patches=['id','uid'].map(k=>unique(s,k)).filter(Boolean).map(m=>[m.start-x.start,m.finish-x.start,String(newId)]);const copy=applyOps(doc.raw.slice(x.start,x.finish),patches);ops.push([arr.close,arr.close,(arr.members.length?',':'')+copy]);}else removeMember(arr,x,ops);}}
 const bytes=Buffer.from(applyOps(doc.raw,ops));return {bytes,newId};}
function defaultWrite(file,bytes,{exclusive=false}={}){
    const temp=path.join(path.dirname(file),'.frost-world-'+randomUUID()+'.tmp');
    let fd;try{fd=fs.openSync(temp,'wx');fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;if(exclusive){try{fs.linkSync(temp,file);}catch(e){if(e.code==='EEXIST')mismatch();throw e;}}else fs.renameSync(temp,file);}
    finally{if(fd!==undefined)fs.closeSync(fd);if(fs.existsSync(temp))fs.unlinkSync(temp);}
}
function lock(file,fn){try{return withSessionLock(file,fn);}catch(e){if(e.code==='CHAT_BUSY')bad(409,'world-busy','世界书正被写入，请稍后重试。');throw e;}}
function requireRevision(expected,current){if(typeof expected!=='string'||expected!==current)mismatch();}
function same(a,b){return JSON.stringify(a)===JSON.stringify(b);}
function preserve(raw,start,end,old,next){
    if(same(old,next))return raw.slice(start,end);
    if(object(old)&&object(next)){
        const r=ranges(raw,start), lookup=new Map();
        for(const m of r.members){if(lookup.has(m.key))bad(422,'world-ambiguous','高级编辑可能移除重复键，拒绝覆盖。');lookup.set(m.key,m);}
        const oldKeys=Object.keys(old),newKeys=Object.keys(next);
        if(oldKeys.length===newKeys.length&&oldKeys.every(k=>own(next,k))){
            const ops=r.members.filter(m=>!same(old[m.key],next[m.key])).map(m=>[m.start-start,m.finish-start,preserve(raw,m.start,m.finish,old[m.key],next[m.key])]);
            return applyOps(raw.slice(start,end),ops);
        }
        return '{'+newKeys.map(k=>{const m=lookup.get(k);return JSON.stringify(k)+':'+(m?preserve(raw,m.start,m.finish,old[k],next[k]):JSON.stringify(next[k]));}).join(',')+'}';
    }
    if(Array.isArray(old)&&Array.isArray(next)){
        const r=ranges(raw,start);
        if(old.length===next.length&&old.every((v,i)=>!object(v)||!object(next[i])||((v.uid??v.id)===(next[i].uid??next[i].id)))){
            const ops=r.members.filter((m,i)=>!same(old[i],next[i])).map(m=>{const i=r.members.indexOf(m);return [m.start-start,m.finish-start,preserve(raw,m.start,m.finish,old[i],next[i])];});
            return applyOps(raw.slice(start,end),ops);
        }
        const remaining=new Set(old.keys());
        return '['+next.map(v=>{let idx=[...remaining].find(i=>same(old[i],v));
            if(idx===undefined&&object(v)&&(v.uid??v.id)!==undefined)idx=[...remaining].find(i=>object(old[i])&&(old[i].uid??old[i].id)===(v.uid??v.id));
            if(idx===undefined)return JSON.stringify(v);
            remaining.delete(idx);const m=r.members[idx];return preserve(raw,m.start,m.finish,old[idx],v);}).join(',')+']';
    }
    return JSON.stringify(next);
}
export function createWorldbookRepository({directory,write=defaultWrite}){
    const file=name=>fileFor(directory,name);let locked=false;
    const inLock=(target,fn)=>locked?fn():lock(target,fn);
    function read(name,{allowMissing=false,ifRevision=null}={}){
        const bytes=bytesOf(file(name));
        if(!bytes){if(allowMissing)return ifRevision==='missing'?{revision:'missing',notModified:true}:{revision:'missing',data:{entries:{}}};bad(404,'world-missing','世界书不存在。');}
        if(ifRevision&&hash(bytes)===ifRevision)return {revision:ifRevision,notModified:true};
        const doc=parse(bytes);return {revision:doc.revision,data:doc.value};
    }
    function inspect(name){const doc=parse(bytesOf(file(name)));if(!doc)bad(404,'world-missing','世界书不存在。');return view(doc);}
    function transact(name,expected,change){
        const target=file(name);
        return inLock(target,()=>{
            const bytes=bytesOf(target),current=bytes?hash(bytes):'missing';requireRevision(expected,current);
            const next=change(bytes);
            if(next===null){if(!bytes)bad(404,'world-missing','世界书不存在。');fs.unlinkSync(target);return {revision:'missing'};}
            if(next.length>maxBytes)bad(413,'world-too-large','保存结果超过限制。');
            const parsed=parse(next), summary=view(parsed);if(!bytes||!bytes.equals(next))write(target,next,{exclusive:!bytes});
            return {revision:parsed.revision,data:parsed.value,view:summary};
        });
    }
    const api={
        // Only synchronous internal operations may participate in this directory lock.
        withTransaction(fn){if(locked||typeof fn!=='function')bad(409,'world-busy','世界书事务已经占用。');return lock(path.join(directory,'.frost-worldbook-snapshot.json'),()=>{locked=true;try{const out=fn(api);if(out&&typeof out.then==='function')bad(500,'world-transaction','世界书事务不能跨异步操作。');return out;}finally{locked=false;}});},
        read,inspect,
        readBytes(name,expected){return inLock(file(name),()=>{const b=bytesOf(file(name));if(!b)bad(404,'world-missing','世界书不存在。');const d=parse(b);requireRevision(expected,d.revision);return {revision:d.revision,bytes:Buffer.from(b)};});},
        readGroup(names){
            if(!Array.isArray(names))bad(400,'world-bindings','世界书绑定无效。');
            const selected=[...new Set(names)];for(const name of selected)file(name);
            return inLock(path.join(directory,'.frost-worldbook-snapshot.json'),()=>new Map(selected.map(name=>[name,read(name,{allowMissing:true})])));
        },
        list(){return fs.readdirSync(directory,{withFileTypes:true}).filter(e=>e.isFile()&&path.extname(e.name).toLowerCase()==='.json').map(e=>path.parse(e.name).name).sort((a,b)=>a.localeCompare(b));},
        patch(name,expected,input){return transact(name,expected,b=>{const doc=parse(b);if(!doc)bad(404,'world-missing','世界书不存在。');return mutate(doc,input);});},
        entryAction(name,expected,input){let newId=null;const result=transact(name,expected,b=>{const doc=parse(b);if(!doc)bad(404,'world-missing','世界书不存在。');const x=exactEntryAction(doc,input);newId=x.newId;return x.bytes;});return {...result,newId};},
        replaceBytes(name,expected,bytes){if(expected==='missing')bad(400,'world-replace','替换已有世界书须核对原版本。');return transact(name,expected,()=>Buffer.from(bytes));},
        legacyReplace(name,expected,data){if(!object(data)||!object(data.entries))bad(400,'world-invalid','世界书缺少条目对象。');
            return transact(name,expected,b=>{if(!b)return Buffer.from(JSON.stringify(data,null,4));const doc=parse(b),start=ws(doc.raw,doc.start),end=valEnd(doc.raw,start);
                return Buffer.from(doc.raw.slice(0,start)+preserve(doc.raw,start,end,doc.value,data)+doc.raw.slice(end));});},
        import(name,bytes){return transact(name,'missing',()=>Buffer.from(bytes));},
        remove(name,expected,guard){return transact(name,expected,()=>{if(guard)guard();return null;});},
    };return api;
}
