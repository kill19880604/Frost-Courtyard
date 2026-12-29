import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { revisionOf, withSessionLock } from './session-repository.mjs';

const changed=(code,msg)=>Object.assign(Error(msg),{code,status:409,statusCode:409});
const stale=()=>changed('GROUP_CHANGED','群组或会话已变化，请重新打开列表再确认。');
const uncertain=()=>changed('GROUP_RECOVERY_REQUIRED','中断操作的文件已发生其他变化。已保留原始资料和恢复记录，不会覆盖。');
const safe=s=>typeof s==='string' && s.length>0 && s.length<=225 && !/[\\/:*?"<>|\x00-\x1f]/.test(s) && !/[. ]$/.test(s) && s!=='.' && s!=='..';
const check=s=>{if(!safe(s)) throw changed('GROUP_NAME','不支持的群组或聊天文件名。');return s;};
const idx=(d,id)=>path.join(d.groups,check(id)+'.json');
const chat=(d,id)=>path.join(d.groupChats,check(id)+'.jsonl');
const raw=file=>{try{return fs.readFileSync(file)}catch(e){if(e.code==='ENOENT')return null;throw e;}};
const ver=b=>b===null?'missing':revisionOf(b);
const journal=d=>path.join(d.groups,'.frost-group-operation');
function atomic(file,bytes) {
    const tmp=file+'.'+randomUUID()+'.pending';
    try {fs.writeFileSync(tmp,bytes,{flag:'wx',flush:true});fs.renameSync(tmp,file);}
    finally{try{fs.unlinkSync(tmp)}catch(e){if(e.code!=='ENOENT')throw e;}}
}
// Older ST serialized the group and history IDs as integers or omitted the
// histories list for its single implicit chat. This is a VIEW, never a read-time
// migration. Ambiguous or unrepresentable data is not guessed.
const legacyId=id=>typeof id==='string'&&safe(id)?id:Number.isSafeInteger(id)&&id>=0?String(id):null;
function groupView(value,expected){
    if(!value||typeof value!=='object'||Array.isArray(value)||!legacyId(value.id)||legacyId(value.id)!==expected)throw uncertain();
    const g={...value}, id=legacyId(g.id);
    const hadList=Object.hasOwn(g,'chats'),hadCurrent=Object.hasOwn(g,'chat_id');
    if(hadList&&!Array.isArray(g.chats))throw uncertain();
    const current=hadCurrent?legacyId(g.chat_id):null;
    if(hadCurrent&&!current)throw uncertain();
    const chats=hadList?g.chats.map(legacyId):[current || id];
    if(chats.some(x=>!x)||new Set(chats).size!==chats.length)throw uncertain();
    const selected=current||(chats.includes(id)?id:chats.length===1?chats[0]:null);
    if(!selected||!chats.includes(selected))throw uncertain();
    return {group:{...g,id,chat_id:selected,chats},legacy:g.id!==id||!hadList||!hadCurrent||g.chat_id!==selected||g.chats?.some((x,i)=>x!==chats[i])};
}
function groupBytes(d,id){
    const b=raw(idx(d,id));if(b===null)throw stale();
    let parsed;try{parsed=JSON.parse(b.toString('utf8').replace(/^\uFEFF/,''));}catch{throw uncertain();}
    return {...groupView(parsed,id),revision:ver(b)};
}
function preserveLegacy(d,id,revision,legacy){
    if(!legacy)return;
    const current=raw(idx(d,id));if(!current||ver(current)!==revision)throw stale();
    const ref=path.join(d.backups,'frost-group-legacy',revision+'.json');
    const retained=raw(ref);
    if(retained===null){fs.mkdirSync(path.dirname(ref),{recursive:true});atomic(ref,current);}
    if(ver(raw(ref))!==revision)throw uncertain();
}
function groupLock(d,fn){return withSessionLock(path.join(d.groups,'index'),()=>withSessionLock(path.join(d.groupChats,'chats'),fn));}
function freezeDelete(d,from,revision,backupFile) {
    if(revision==='missing'){if(raw(from)!==null)throw uncertain();return;}
    const now=raw(from),copy=raw(backupFile);
    if(now===null){if(ver(copy)!==revision)throw uncertain();return;}
    if(ver(now)!==revision || (copy!==null && ver(copy)!==revision))throw uncertain();
    if(copy===null){
        fs.mkdirSync(path.dirname(backupFile),{recursive:true});
        atomic(backupFile,now);
        if(ver(raw(backupFile))!==revision)throw uncertain();
    }
    fs.unlinkSync(from);
}
// The operation file is published atomically with only server-validated names.
// The journal stores expected bytes' fingerprints, not a time heuristic. When
// an uncoordinated writer changes either side, recovery stops rather than guessing.
function apply(d,op,hook=()=>{}) {
    if(op?.v!==1||!Array.isArray(op.moves)||!/^[-0-9a-f]{36}$/.test(op.tx))throw uncertain();
    const groupFile=idx(d,op.id), original=ver(raw(groupFile));
    const next=op.next===null?null:Buffer.from(JSON.stringify(op.next,null,4));
    if(original!==op.groupRevision && original!==ver(next))throw uncertain();
    const backup=path.join(d.backups,'frost-history',op.tx);
    for(const m of op.moves){
        const from=m.staged===true?path.join(d.groupChats,'.frost-incoming',op.tx+'.pending'):chat(d,m.from);
        if(m.to===null)freezeDelete(d,from,m.revision,path.join(backup,check(m.from)+'.jsonl'));
        else {
            const to=chat(d,m.to),a=ver(raw(from)),b=ver(raw(to));
            if(a===m.revision && a!=='missing' && b==='missing')fs.renameSync(from,to);
            else if(!(a==='missing' && b===m.revision && b!=='missing'))throw uncertain();
        }
    }
    hook('after-files');
    if(op.next===null)freezeDelete(d,groupFile,op.groupRevision,path.join(backup,'_group-index.json'));
    else if(original!==ver(next))atomic(groupFile,next);
    hook('after-index');
    if(op.receipt){
        const rec=op.receipt;
        if(!/^[a-f0-9]{64}$/.test(rec.token))throw uncertain();
        const dest=path.join(d.groups,'.frost-operation-receipts',rec.token+'.json');
        fs.mkdirSync(path.dirname(dest),{recursive:true});atomic(dest,Buffer.from(JSON.stringify(rec)));
    }
    fs.unlinkSync(journal(d));
    return {group:op.next,revision:ver(next)};
}
function resumeLocked(d){const pending=raw(journal(d));if(pending)apply(d,JSON.parse(pending.toString('utf8')));}
export function recoverGroupOperation(d){if(d?.groups && fs.existsSync(journal(d)))groupLock(d,()=>resumeLocked(d));}
export function readGroupSnapshot(d,id){recoverGroupOperation(d);return groupBytes(d,id);}
export function editGroupSnapshot(d,input){
    const id=check(input.id);
    return groupLock(d,()=>{
        resumeLocked(d);
        const {group,revision,legacy}=groupBytes(d,id);
        if(input.frostRevision!==revision)throw stale();
        const updated={...group,...input};
        for(const k of ['frostRevision','date_last_chat','chat_size','date_added','create_date']) {
            if(Object.hasOwn(group,k) && k!=='frostRevision')updated[k]=group[k];else delete updated[k];
        }
        if(!Array.isArray(updated.chats)||!updated.chats.every(safe))throw stale();
        const data=Buffer.from(JSON.stringify(updated,null,4));
        if(revision!==ver(data)){preserveLegacy(d,id,revision,legacy);atomic(idx(d,id),data);}
        return {group:updated,revision:ver(data)};
    });
}
export function groupDeletePreview(d,id) {
    return groupLock(d,()=>{
        resumeLocked(d);const {group,revision}=groupBytes(d,id);
        return {groupRevision:revision,chats:Object.fromEntries(group.chats.map(x=>[x,ver(raw(chat(d,x)))]))};
    });
}
export function mutateGroupFiles(d,{id,groupRevision,oldId,newId,revision,guard,deleteGroup=false,chatRevisions},hook) {
    if(!d?.groups||!d?.backups||!id)throw stale();
    return groupLock(d,()=>{
        resumeLocked(d);
        const {group,revision:actual,legacy}=groupBytes(d,id);
        if(actual!==groupRevision)throw stale();
        const files=deleteGroup?[...new Set(group.chats)]:[check(oldId)];
        if(!deleteGroup&&!group.chats.includes(oldId))throw stale();
        if(newId && (!safe(newId)||group.chats.includes(newId)||raw(chat(d,newId))!==null))throw stale();
        // Obsolete / malformed groups sharing a filename must not lose data in
        // a different group. Preserve the real file instead of silently moving it.
        const candidates=new Set(files);
        for(const f of fs.readdirSync(d.groups).filter(n=>n.endsWith('.json')&&n!==id+'.json')){
            const {group:other}=groupBytes(d,f.slice(0,-5));
            if(other.chats?.some(x=>candidates.has(x)))throw changed('GROUP_SHARED_CHAT','该记录也被另一群组使用，原文件已保留。');
        }
        let next=deleteGroup?null:{...group};
        const moves=files.map(from=>{
            const source=chat(d,from), observed=ver(raw(source));
            if(deleteGroup){
                if(!Object.hasOwn(chatRevisions||{},from)||chatRevisions[from]!==observed)throw stale();
            }else if(guard){if(!guard(source))throw stale();}
            else if(!revision || observed!==revision || observed==='missing')throw stale();
            return {from,to:deleteGroup?null:newId||null,revision:observed};
        });
        if(next){
            next.chats=newId?next.chats.map(x=>x===oldId?newId:x):next.chats.filter(x=>x!==oldId);
            if(next.chat_id===oldId)next.chat_id=newId||next.chats.at(-1)||('chat-'+randomUUID());
            if(!next.chats.length)next.chats=[next.chat_id]; // reserve next empty chat; no new message written
        }
        const op={v:1,tx:randomUUID(),id,groupRevision:actual,next,moves};
        // Ensure the exact originals can be recovered before publishing an
        // irreversible intent. A full backup disk never means “delete later”.
        const reserve=(from,expected,dest)=>{
            if(expected==='missing')return;
            const original=raw(from);if(ver(original)!==expected)throw stale();
            fs.mkdirSync(path.dirname(dest),{recursive:true});
            atomic(dest,original);if(ver(raw(dest))!==expected)throw uncertain();
        };
        preserveLegacy(d,id,actual,legacy);
        const base=path.join(d.backups,'frost-history',op.tx);
        for(const m of moves)if(m.to===null)reserve(chat(d,m.from),m.revision,path.join(base,m.from+'.jsonl'));
        if(next===null)reserve(idx(d,id),actual,path.join(base,'_group-index.json'));
        atomic(journal(d),Buffer.from(JSON.stringify(op)));
        return apply(d,op,hook);
    });
}

export function insertGroupDocument(d,{id,groupRevision,name,bytes,operationId,parentId,parentRevision},hook){
    if(!d?.groups||!id||typeof operationId!=='string'||operationId.length<1||operationId.length>128)throw stale();
    return groupLock(d,()=>{
        resumeLocked(d);
        const {group,revision:actual,legacy}=groupBytes(d,id);
        const token=revisionOf(JSON.stringify([id,operationId])), digest=revisionOf(bytes);
        name=check(name || ('导入-'+token.slice(0,16)));
        const rec={token,id,name,digest,parentId:parentId||null,parentRevision:parentRevision||null};
        const prior=raw(path.join(d.groups,'.frost-operation-receipts',token+'.json'));
        if(prior!==null) {
            if(JSON.stringify(JSON.parse(prior.toString('utf8')))!==JSON.stringify(rec)||!group.chats.includes(name))throw stale();
            return {group,revision:actual,name};
        }
        if(actual!==groupRevision || group.chats.includes(name) || raw(chat(d,name))!==null)throw stale();
        if(parentId && (!group.chats.includes(parentId)||!parentRevision||ver(raw(chat(d,parentId)))!==parentRevision))throw stale();
        preserveLegacy(d,id,actual,legacy);
        const tx=randomUUID(), next={...group,chats:[...group.chats,name]};
        const stage=path.join(d.groupChats,'.frost-incoming',tx+'.pending');
        fs.mkdirSync(path.dirname(stage),{recursive:true});atomic(stage,bytes);
        const op={v:1,tx,id,groupRevision:actual,next,moves:[{staged:true,to:name,revision:digest}],receipt:rec};
        atomic(journal(d),Buffer.from(JSON.stringify(op)));
        return {...apply(d,op,hook),name};
    });
}

// Create a new group and its first empty, independently identified conversation.
// Journal, lock and receipt are the same as group import/branch, not a second store.
export function createGroupDocument(d,{operationId,name,members,bytes}){
    if(typeof operationId!=='string'||!/^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/.test(operationId))throw stale();
    const id='group-'+operationId,chatId='chat-'+operationId;
    if(typeof name!=='string'||!name.trim()||!Array.isArray(members)||!members.length||new Set(members).size!==members.length||!members.every(x=>safe(x)&&x.toLowerCase().endsWith('.png')))throw stale();
    return groupLock(d,()=>{
        resumeLocked(d);const token=revisionOf(JSON.stringify([id,operationId])),digest=revisionOf(bytes),rec={token,id,name:chatId,digest,title:name,members};
        const prior=raw(path.join(d.groups,'.frost-operation-receipts',token+'.json'));
        if(prior!==null){const {group,revision}=groupBytes(d,id);if(JSON.stringify(JSON.parse(prior.toString('utf8')))!==JSON.stringify(rec)||!group.chats.includes(chatId))throw stale();return {group,revision,replayed:true};}
        if(raw(idx(d,id))!==null||raw(chat(d,chatId))!==null)throw stale();
        const tx=randomUUID(),next={id,name,members:[...members],chats:[chatId],chat_id:chatId,disabled_members:[],allow_self_responses:false};
        const stage=path.join(d.groupChats,'.frost-incoming',tx+'.pending');fs.mkdirSync(path.dirname(stage),{recursive:true});atomic(stage,bytes);
        const op={v:1,tx,id,groupRevision:'missing',next,moves:[{staged:true,to:chatId,revision:digest}],receipt:rec};
        atomic(journal(d),Buffer.from(JSON.stringify(op)));return {...apply(d,op),replayed:false};
    });
}
