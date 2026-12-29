// Participant of the existing ST-compatible JSONL revision and directory-lock protocol.
// Scoped writes only in the managed synthetic workspace. No database or new chat format.
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID,createHash,randomBytes} from 'node:crypto';
import {validatePickedImages,imageDigests,historyMessageContent,stageCommittedImages,assistantMedia} from './chat-attachments.mjs';
import {assertNativeWebGroup} from './group-boundary.mjs';
import {parseSnapshotBytes,revisionOf,withSessionLock,expectSnapshot} from '../core/session-repository.mjs';
const fail=(status,code,message)=>{throw Object.assign(Error(message),{status,statusCode:status,code});};
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const revisionPattern=/^[0-9a-f]{64}$/;
const limit=16*1024*1024;
const maxEdit=100000;
const marker='frost_native_request';
const safeText=v=>typeof v==='string'&&v.length>0&&v.length<=maxEdit&&!v.includes('\0');
const eq=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
function stableId(...parts){
    const h=createHash('sha256').update(JSON.stringify(parts)).digest('hex');
    return h.slice(0,8)+'-'+h.slice(8,12)+'-4'+h.slice(13,16)+'-a'+h.slice(17,20)+'-'+h.slice(20,32);
}
function validateHeader(rows){
    if(!rows.length||!object(rows[0]?.chat_metadata)||typeof rows[0].mes==='string')fail(422,'chat-format','原历史不是已验证的 JSONL 会话；保留原件。');
}
function inspect(file){
    const st=fs.lstatSync(file,{throwIfNoEntry:false});
    if(!st?.isFile()||st.isSymbolicLink()||!eq(fs.realpathSync.native(file),path.resolve(file)))fail(404,'chat-missing','原会话文件不存在或不在已核定目录。');
    if(st.size>limit)fail(413,'chat-too-large','原会话超出当前编辑容量，仍可使用旧版。');
    const bytes=fs.readFileSync(file),snapshot=parseSnapshotBytes(bytes);validateHeader(snapshot.rows);
    return {bytes,...snapshot};
}
function writeAtomic(file,bytes,{exclusive=false}={}){
    const temp=path.join(path.dirname(file),'.frost-native-'+randomUUID()+'.tmp');
    let fd;
    try{
        fd=fs.openSync(temp,'wx');fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;
        if(exclusive)fs.linkSync(temp,file);else fs.renameSync(temp,file);
    }finally{if(fd!==undefined)fs.closeSync(fd);if(fs.existsSync(temp))fs.unlinkSync(temp);}
}
function ensurePlainDirectory(dir){
    if(!fs.existsSync(dir)){try{fs.mkdirSync(dir);}catch(error){if(error.code!=='EEXIST')throw error;}}
    const st=fs.lstatSync(dir);
    if(!st.isDirectory()||st.isSymbolicLink()||!eq(fs.realpathSync.native(dir),path.resolve(dir)))fail(403,'chat-directory-link','会话资料目录不是原位普通目录。');
    return dir;
}
function publish(file,bytes){
    if(fs.existsSync(file)){
        if(!fs.lstatSync(file).isFile()||!eq(fs.realpathSync.native(file),path.resolve(file))||!fs.readFileSync(file).equals(bytes))fail(409,'chat-copy-exists','同名会话已存在且内容不同，不覆盖。');
        return {revision:revisionOf(bytes),replayed:true};
    }
    try{writeAtomic(file,bytes,{exclusive:true});}catch(error){if(error.code==='EEXIST')fail(409,'chat-copy-exists','目标会话已存在，不覆盖。');throw error;}
    if(!fs.readFileSync(file).equals(bytes))fail(500,'chat-write-unconfirmed','写入未能确认，请重开核对。');
    return {revision:revisionOf(bytes),replayed:false};
}
function preserveBefore(profileRoot,roleId,historyId,revision,bytes){
    const backups=ensurePlainDirectory(path.join(profileRoot,'backups'));
    const base=ensurePlainDirectory(path.join(backups,'frost-history'));
    const key=stableId('native-before',roleId,historyId);
    const dir=ensurePlainDirectory(path.join(base,key));
    publish(path.join(dir,'native-before-'+revision+'.jsonl'),bytes);
}
function lineRanges(raw){
    const lines=[];let from=0;
    for(let p=raw.indexOf('\n',from);p!==-1;p=raw.indexOf('\n',from)){
        lines.push({start:from,end:p>from&&raw[p-1]==='\r'?p-1:p});from=p+1;
    }
    if(from<raw.length)lines.push({start:from,end:raw.length});
    return lines;
}
const ws=(s,i)=>{while(i<s.length&&/[\x20\t\r\n]/.test(s[i]))i++;return i;};
function strEnd(s,i){for(let j=i+1;j<s.length;j++){if(s[j]==='\\'){j++;continue;}if(s[j]==='"')return j+1;}fail(422,'chat-format','JSON 字符串格式无效。');}
function valEnd(s,i){
    if(s[i]==='"')return strEnd(s,i);
    if(s[i]==='{'||s[i]==='['){let depth=0;for(let j=i;j<s.length;j++){if(s[j]==='"'){j=strEnd(s,j)-1;continue;}if(s[j]==='{'||s[j]==='[')depth++;else if(s[j]==='}'||s[j]===']'){if(--depth===0)return j+1;}}}
    else{while(i<s.length&&!/[\x20\t\r\n,}\]]/.test(s[i]))i++;return i;}
    fail(422,'chat-format','JSON 字段范围无效。');
}
function spans(s,offset){
    let i=ws(s,offset),isObj=s[i]==='{',end=isObj?'}':']';
    if(!isObj&&s[i]!=='[')fail(422,'chat-format','需要明确的 JSON 对象/数组。');
    const list=[];i=ws(s,i+1);
    while(s[i]!==end){let key=null;if(isObj){if(s[i]!=='"')fail(422,'chat-format','JSON 属性无效。');const j=strEnd(s,i);key=JSON.parse(s.slice(i,j));i=ws(s,j);if(s[i]!==':')fail(422,'chat-format','JSON 属性无效。');i=ws(s,i+1);}
        const start=i,finish=valEnd(s,start);list.push({key,start,finish});i=ws(s,finish);
        if(s[i]===',')i=ws(s,i+1);else if(s[i]!==end)fail(422,'chat-format','JSON 结束无效。');
    }return {list,close:i};
}
function unique(o,k){const rows=o.list.filter(x=>x.key===k);if(rows.length>1)fail(422,'chat-format','目标字段重复，无法无损编辑。');return rows[0];}
function replace(s,ops){for(const [a,b,v] of ops.sort((x,y)=>y[0]-x[0]))s=s.slice(0,a)+v+s.slice(b);return s;}
function updateObject(raw,offset,key,value){
    const object=spans(raw,offset),span=unique(object,key);
    return span?[span.start,span.finish,JSON.stringify(value)]:[object.close,object.close,(object.list.length?',':'')+JSON.stringify(key)+':'+JSON.stringify(value)];
}
const unsupportedExtra=extra=>extra?.display_text!==undefined||extra?.media?.length||extra?.image||extra?.audio||extra?.attachments?.length||extra?.reasoning||extra?.tool_invocations;
function validateEditable(row,{allowMedia=false}={}){
    if(!object(row)||typeof row.mes!=='string'||row.mes.length>maxEdit||row.is_system===true||typeof row.is_user!=='boolean'||(allowMedia?unsupportedExtra({...row.extra,media:undefined,image:undefined,audio:undefined}):unsupportedExtra(row.extra)))
        fail(422,'chat-row-unsupported','当前消息含未接管媒体或复杂格式；不覆盖原文。');
    if(row.swipes!==undefined||row.swipe_id!==undefined){
        if(!Array.isArray(row.swipes)||!Number.isInteger(row.swipe_id)||row.swipe_id<0||row.swipe_id>=row.swipes.length||
            typeof row.swipes[row.swipe_id]!=='string'||row.swipes[row.swipe_id]!==row.mes||unsupportedExtra(row.swipe_info?.[row.swipe_id]?.extra))
            fail(422,'chat-swipe-unsupported','候选回复结构不一致或含高级字段，未覆盖原文。');
    }
}

function patchMessage(snapshot,line,text,{newIntegrity}={}){
    if(!safeText(text))fail(400,'chat-text','消息须为非空文字且不超过当前编辑容量。');
    const row=snapshot.rows[line];validateEditable(row);
    const raw=snapshot.bytes.toString('utf8'),lines=lineRanges(raw),part=lines[line];
    if(!part)fail(409,'chat-row-missing','原消息行已不存在。');
    const message=raw.slice(part.start,part.end),o=spans(message,0),mes=unique(o,'mes'),ops=[];
    if(!mes)fail(422,'chat-format','原消息正文不存在。');
    ops.push([mes.start,mes.finish,JSON.stringify(text)]);
    if(row.swipes){const field=unique(o,'swipes');if(!field)fail(422,'chat-format','候选回复范围无效。');const current=spans(message,field.start).list[row.swipe_id];if(!current)fail(422,'chat-format','候选回复范围无效。');ops.push([current.start,current.finish,JSON.stringify(text)]);}
    const all=[[part.start,part.end,replace(message,ops)]];
    if(newIntegrity){
        const h=lines[0],header=raw.slice(h.start,h.end),start=header.charCodeAt(0)===0xfeff?1:0,o=spans(header,start),meta=unique(o,'chat_metadata');
        if(!meta)fail(422,'chat-format','聊天头缺少资料。');
        all.push([h.start,h.end,replace(header,[updateObject(header,meta.start,'integrity',newIntegrity)])]);
    }
    return Buffer.from(replace(raw,all));
}
// For a new independent history only: preserve every original byte except its identity
// and an explicitly dropped suffix. Do not normalize BOM, CRLF, precision or unknown fields.
export function independentChatBytes(input,{id,end}={}){
    validateOperation(id);const bytes=Buffer.from(input);if(bytes.length>limit)fail(413,'chat-limit','会话超过单次 16 MiB 上限。');
    const snap=parseSnapshotBytes(bytes);validateHeader(snap.rows);
    const raw=bytes.toString('utf8'),lines=lineRanges(raw);
    if(end!==undefined&&(!Number.isSafeInteger(end)||end<0||end>=snap.rows.length))fail(400,'branch-line','分支终点不是原会话中的消息。');
    const h=lines[0],header=raw.slice(h.start,h.end),o=spans(header,header.charCodeAt(0)===0xfeff?1:0),meta=unique(o,'chat_metadata');if(!meta)fail(422,'chat-format','聊天头缺少资料。');
    const frozen=replace(header,[updateObject(header,meta.start,'integrity',id)]);
    let stop=end===undefined||end===snap.rows.length-1?raw.length:lines[end+1].start;
    return Buffer.from(frozen+raw.slice(h.end,stop));
}
export function publishChatBytes(file,bytes){return publish(file,bytes);}
function appendBytes(snapshot,rows){
    const old=snapshot.bytes,delimiter=old.includes(Buffer.from('\r\n'))?'\r\n':'\n';
    const prefix=old.length&&old.at(-1)!==10?delimiter:'';
    return Buffer.concat([old,Buffer.from(prefix+rows.map(row=>JSON.stringify(row)).join(delimiter))]);
}
const timestamp=value=>{if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)||Number.isNaN(Date.parse(value)))fail(400,'chat-time','会话时间无效。');return value;};
function message(name,isUser,mes,time,extra={}){return {name,is_user:isUser,is_system:false,send_date:time,mes,extra};}
function validateOperation(id){if(typeof id!=='string'||!uuid.test(id))fail(400,'chat-operation','操作标识无效。');}
export function createNativeSessionWrites({profileRoot,roleData,historyFile,actorDirectory,username,assertPlainTransforms=()=>{}}){
    const drafts=new Map();let draftBytes=0;
    const get=(token,roleId,historyId)=>{
        const value=drafts.get(token);
        if(!value||value.roleId!==roleId||value.historyId!==historyId)fail(403,'draft-scope','草稿不属于当前原会话，未写入。');
        return value;
    };
    const drop=token=>{const v=drafts.get(token);if(v){draftBytes-=v.snapshot.bytes.length;drafts.delete(token);}};
    function openEdit({roleId,historyId,revision,line}){
        if(!revisionPattern.test(revision??'')||!Number.isSafeInteger(line)||line<1)fail(400,'chat-edit','编辑版本或消息行无效。');
        assertPlainTransforms(roleId);const file=historyFile(roleId,historyId),snapshot=inspect(file);if(snapshot.revision!==revision)fail(409,'chat-changed','原会话已更新，请重新打开后编辑。');
        const row=snapshot.rows[line];validateEditable(row);
        while(drafts.size>=12||draftBytes+snapshot.bytes.length>32*1024*1024){if(!drafts.size)fail(413,'draft-capacity','草稿超过当前编辑容量。');drop(drafts.keys().next().value);}
        const token=randomBytes(32).toString('hex');drafts.set(token,{roleId,historyId,snapshot,line});draftBytes+=snapshot.bytes.length;
        return {editToken:token,roleId,historyId,revision,line,mes:row.mes};
    }
    function saveEdit({roleId,historyId,editToken,text,saveAs=false,operationId}){
        validateOperation(operationId);assertPlainTransforms(roleId);
        const draft=get(editToken,roleId,historyId),dir=saveAs?actorDirectory(roleId,{create:true}):path.dirname(historyFile(roleId,historyId)),file=path.join(dir,historyId);
        const id=saveAs?'另存-'+operationId+'.jsonl':historyId;
        const bytes=patchMessage(draft.snapshot,draft.line,text,{...(saveAs?{newIntegrity:stableId('native-copy',roleId,id)}:{})});
        parseSnapshotBytes(bytes);
        return withSessionLock(file,()=>{
            if(saveAs){
                const result=publish(path.join(dir,id),bytes);
                return {roleId,historyId:id,revision:result.revision,state:'saved-copy',replayed:result.replayed};
            }
            const now=inspect(file);
            if(now.revision===revisionOf(bytes))return {roleId,historyId,revision:now.revision,state:'saved',replayed:true};
            if(now.revision!==draft.snapshot.revision)fail(409,'chat-changed','原会话已更新，草稿仍在；可以另存到新会话，不覆盖他人的版本。');
            preserveBefore(profileRoot,roleId,historyId,now.revision,now.bytes);
            writeAtomic(file,bytes);const revision=revisionOf(bytes);
            if(expectSnapshot(file,revision).revision!==revision)fail(500,'chat-write-unconfirmed','未收到可靠写入确认。');
            return {roleId,historyId,revision,state:'saved',replayed:false};
        });
    }
    function createChat({roleId,operationId,createdAt}){
        validateOperation(operationId);assertPlainTransforms(roleId);const time=timestamp(createdAt),role=roleData(roleId);
        const id='新聊天-'+operationId+'.jsonl';
        const header={chat_metadata:{integrity:stableId('native-new',roleId,operationId)},user_name:'unused',character_name:'unused'};
        const greetings=[role.first_mes??'',...(Array.isArray(role.alternate_greetings)?role.alternate_greetings:[])];
        if(greetings.some(v=>typeof v!=='string'||/\{\{|\}\}/.test(v)))fail(422,'chat-greeting','原角色开场含未验证宏或格式，保留旧版。');
        const dir=actorDirectory(roleId,{create:true});
        const active=greetings[0]||greetings[1]||'',rows=[header];
        if(active||greetings.length>1){
            const opening=message(role.name,false,active,time);
            if(greetings.length>1){const swipes=greetings[0]?greetings:greetings.slice(1);opening.swipe_id=0;opening.swipes=swipes;opening.swipe_info=swipes.map(()=>({send_date:time,extra:{}}));}
            rows.push(opening);
        }
        const bytes=Buffer.from(rows.map(row=>JSON.stringify(row)).join('\n'));
        return withSessionLock(path.join(dir,id),()=>{
            const result=publish(path.join(dir,id),bytes);return {roleId,historyId:id,revision:result.revision,state:'created',replayed:result.replayed};
        });
    }
    function turnReplay(snapshot,requestId,userText,images=[]){
        const matches=snapshot.rows.filter(row=>row?.extra?.[marker]?.id===requestId);
        if(!matches.length)return null;
        if(matches.length!==2||matches[0].is_user!==true||matches[1].is_user!==false||matches[0].mes!==userText||JSON.stringify(matches[0].extra?.[marker]?.images??[])!==JSON.stringify(imageDigests(images)))
            fail(409,'turn-receipt-conflict','同一请求已存在不匹配回执，不重复生成。');
        return {revision:snapshot.revision,text:matches[1].mes,replayed:true};
    }
    function prepareTurn({roleId,historyId,revision,requestId,userText,images=[]}){
        images=validatePickedImages(images);validateOperation(requestId);assertPlainTransforms(roleId);if(!safeText(userText)||!revisionPattern.test(revision??''))fail(400,'turn-request','生成输入或版本无效。');
        const file=historyFile(roleId,historyId),snapshot=inspect(file);
        const replay=turnReplay(snapshot,requestId,userText,images);if(replay)return {replay};
        if(snapshot.revision!==revision)fail(409,'chat-changed','原会话已更新，未发起生成。');
        const mediaBudget={bytes:0,count:0},history=snapshot.rows.slice(1).map(row=>{validateEditable(row,{allowMedia:true});if(row.swipes||row.extra?.reasoning||row.extra?.tool_invocations)fail(422,'turn-history-unsupported','当前独立生成试点不接管复杂候选或工具历史。');
            return {role:row.is_user?'user':'assistant',content:historyMessageContent(profileRoot,row,row.mes,mediaBudget)};});
        return {file,snapshot,history,images};
    }
    function appendTurn({roleId,historyId,revision,requestId,userText,assistantText,createdAt,modelId,loreState,images=[],artifacts=[]}){
        validateOperation(requestId);assertPlainTransforms(roleId);if(!(safeText(assistantText)||assistantText===''&&Array.isArray(artifacts)&&artifacts.length>0)||!safeText(userText))fail(400,'turn-text','未收到可保存的完整回复。');
        const file=historyFile(roleId,historyId),time=timestamp(createdAt),role=roleData(roleId);
        return withSessionLock(file,()=>{
            const now=inspect(file),replay=turnReplay(now,requestId,userText,images);
            if(replay)return {roleId,historyId,...replay};
            if(now.revision!==revision)fail(409,'chat-changed','生成期间原会话已更新，未覆盖或追加旧范围。');
            const receipt={id:requestId,baseRevision:revision,...(images.length?{images:imageDigests(images)}:{})};
              const generated=assistantMedia(profileRoot,artifacts),staged=stageCommittedImages(profileRoot,['solo',roleId,historyId],requestId,images);let replaced=false;
              try{
            const bytes=appendBytes(now,[message(username(),true,userText,time,{[marker]:receipt,...(staged.media.length?{media:staged.media,media_display:'list',inline_image:true}:{})}),message(role.name,false,assistantText,time,{[marker]:receipt,model:modelId,...(generated.length?{media:generated,media_display:'list',inline_image:true}:{}),...(loreState?{frost_native_lore:loreState}:{})})]);
            parseSnapshotBytes(bytes);writeAtomic(file,bytes);replaced=true;staged.finish();const next=revisionOf(bytes);expectSnapshot(file,next);
            return {roleId,historyId,revision:next,text:assistantText,replayed:false};
            }catch(e){if(!replaced)try{if(inspect(file).revision===now.revision)staged.rollback();}catch{/* uncertain terminal: keep attachment bytes */}throw e;}
        });
    }
    return {openEdit,saveEdit,cancelEdit:({roleId,historyId,editToken})=>{get(editToken,roleId,historyId);drop(editToken);return {cancelled:true};},createChat,prepareTurn,appendTurn};
}

// The group and chat directories follow the same global lock order as group import/rename.
function groupFor(profileRoot,b){return assertNativeWebGroup(profileRoot,{groupId:b.groupId,roleId:b.roleId,conversationId:b.historyId?.endsWith('.jsonl')?b.historyId.slice(0,-6):null,groupRevision:b.groupRevision});}
function groupReplay(s,b){const rows=s.rows.filter(x=>x?.extra?.[marker]?.id===b.requestId);if(!rows.length)return null;
 if(rows.length!==2||rows[0].mes!==b.userText||JSON.stringify(rows[0].extra?.[marker]?.images??[])!==JSON.stringify(imageDigests(b.images??[]))||rows[0].is_user!==true||rows[1].is_user!==false||rows[1].extra?.frost_native_group?.roleId!==b.roleId||rows[1].extra.frost_native_group.groupId!==b.groupId)fail(409,'group-request-replay','该请求已经有不同角色或正文的回执。');
 return {revision:s.revision,text:rows[1].mes,replayed:true};
}
export function prepareNativeGroupTurn(profileRoot,b){
 const images=validatePickedImages(b.images??[]);
 validateOperation(b.requestId);if(!safeText(b.userText)||!revisionPattern.test(b.revision??'')||!revisionPattern.test(b.groupRevision??''))fail(400,'group-turn','缺原群和会话版本。');
 const g=groupFor(profileRoot,b),snapshot=inspect(g.file),replay=groupReplay(snapshot,b);if(replay)return {replay};
 if(snapshot.revision!==b.revision)fail(409,'group-chat-changed','群中的聊天已经更改，未请求模型。');
 const mediaBudget={bytes:0,count:0},history=snapshot.rows.slice(1).map(row=>{
    validateEditable(row,{allowMedia:true});if(row.swipes||row.extra?.reasoning||row.extra?.tool_invocations)fail(422,'group-history-complex','群历史含未支持的候选或工具类型。');
    const roleId=row.extra?.frost_native_group?.roleId||row.original_avatar||null;
    const speaker=row.is_user?'群聊用户':typeof row.name==='string'?row.name.slice(0,128):'旧历史角色';
    const isOwn=!row.is_user&&roleId===b.roleId;
    return {role:isOwn?'assistant':'user',content:historyMessageContent(profileRoot,row,isOwn?row.mes:'【'+speaker+(roleId&&g.group.members.includes(roleId)?' / '+roleId:'')+'】\n'+row.mes,mediaBudget)};
 });
 return {file:g.file,group:g,snapshot,history,images};
}
export function commitNativeGroupTurn(profileRoot,b){
 const g=groupFor(profileRoot,b);validateOperation(b.requestId);if(!safeText(b.userText)||!(safeText(b.assistantText)||b.assistantText===''&&Array.isArray(b.artifacts)&&b.artifacts.length>0)||!safeText(b.roleName))fail(400,'group-turn-text','群回复缺可靠文字。');
 return withSessionLock(g.index,()=>withSessionLock(g.file,()=>{
   g.assertCurrent();const now=inspect(g.file),replay=groupReplay(now,b);if(replay)return {...replay,historyId:b.historyId,groupId:b.groupId,roleId:b.roleId};if(now.revision!==b.revision)fail(409,'group-chat-changed','群历史在生成时已更新，没覆盖旧内容。');
   const images=validatePickedImages(b.images??[]),time=timestamp(b.createdAt),receipt={id:b.requestId,baseRevision:b.revision,...(images.length?{images:imageDigests(images)}:{})},speaker={groupId:b.groupId,roleId:b.roleId};
   const generated=assistantMedia(profileRoot,b.artifacts??[]),staged=stageCommittedImages(profileRoot,['group',b.groupId,b.historyId],b.requestId,images);let replaced=false;try{
   const user=message('群聊用户',true,b.userText,time,{[marker]:receipt,...(staged.media.length?{media:staged.media,media_display:'list',inline_image:true}:{})}),assistant=message(b.roleName,false,b.assistantText,time,{[marker]:receipt,model:b.modelId,frost_native_group:speaker,...(generated.length?{media:generated,media_display:'list',inline_image:true}:{}),...(b.loreState?{frost_native_lore:b.loreState}:{})});
   assistant.original_avatar=b.roleId;const bytes=appendBytes(now,[user,assistant]);parseSnapshotBytes(bytes);writeAtomic(g.file,bytes);replaced=true;staged.finish();const revision=revisionOf(bytes);expectSnapshot(g.file,revision);
   return {groupId:b.groupId,roleId:b.roleId,historyId:b.historyId,revision,text:b.assistantText,replayed:false};
   }catch(e){if(!replaced)try{if(inspect(g.file).revision===now.revision)staged.rollback();}catch{}throw e;}
 }));
}

export function nativeGroupMessage(profileRoot,b,{save=false}={}){
 if(!revisionPattern.test(b.revision??'')||!revisionPattern.test(b.groupRevision??'')||!Number.isSafeInteger(b.line)||b.line<1)fail(400,'group-edit','缺群聊版本或行号。');
 const g=groupFor(profileRoot,b);
 function view(){const snapshot=inspect(g.file);if(snapshot.revision!==b.revision)fail(409,'group-edit-changed','群聊天已变化；保留草稿并重新读取。');const row=snapshot.rows[b.line];validateEditable(row);return {snapshot,row};}
 if(!save){const {row}=view();return {revision:b.revision,line:b.line,mes:row.mes};}
 return withSessionLock(g.index,()=>withSessionLock(g.file,()=>{
   g.assertCurrent();const {snapshot}=view(),bytes=patchMessage(snapshot,b.line,b.text);parseSnapshotBytes(bytes);
   if(bytes.equals(snapshot.bytes))return {revision:snapshot.revision,line:b.line,state:'unchanged'};
   preserveBefore(profileRoot,'group:'+b.groupId,b.historyId,snapshot.revision,snapshot.bytes);writeAtomic(g.file,bytes);const revision=revisionOf(bytes);expectSnapshot(g.file,revision);
   return {revision,line:b.line,state:'saved'};
 }));
}
