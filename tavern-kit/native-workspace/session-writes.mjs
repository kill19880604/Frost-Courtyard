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
// Explicit one-turn selection is part of idempotency, never store its reference token.
function turnOptionsDigest(b={}){const {turnPresetId,turnPresetRevision,citationToken,personaSelection}=b;if(turnPresetId===undefined&&turnPresetRevision===undefined&&citationToken===undefined&&personaSelection===undefined)return undefined;
    if((turnPresetId===undefined)!==(turnPresetRevision===undefined)||turnPresetId!==undefined&&(!/^[A-Za-z0-9_.-]{1,128}$/.test(turnPresetId)||!revisionPattern.test(turnPresetRevision))||citationToken!==undefined&&!revisionPattern.test(citationToken))fail(400,'turn-options','本轮预设版本或资料引用标识无效。');
    if(personaSelection!==undefined&&(!object(personaSelection)||Object.keys(personaSelection).sort().join(',')!=='avatarId,profileRevision'||typeof personaSelection.avatarId!=='string'||!personaSelection.avatarId||personaSelection.avatarId.length>255||!revisionPattern.test(personaSelection.profileRevision)))fail(400,'turn-persona','本次人设选择标识或版本无效。');
    return createHash('sha256').update(JSON.stringify([turnPresetId??null,turnPresetRevision??null,citationToken??null,...(personaSelection===undefined?[]:[personaSelection.avatarId,personaSelection.profileRevision])])).digest('hex');}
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
    while(s[i]!==end){let key=null,keyStart=null;if(isObj){if(s[i]!=='"')fail(422,'chat-format','JSON 属性无效。');keyStart=i;const j=strEnd(s,i);key=JSON.parse(s.slice(i,j));i=ws(s,j);if(s[i]!==':')fail(422,'chat-format','JSON 属性无效。');i=ws(s,i+1);}
        const start=i,finish=valEnd(s,start);list.push({key,keyStart,start,finish});i=ws(s,finish);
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

// Candidate metadata is stored in the original ST-compatible row. Unknown raw values are
// copied by range, not JSON.stringify, including old numbers which JS cannot round-trip.
const candidateLedger='frost_native_swipe_v1';
const candidateFields=['send_date','gen_started','gen_finished'];
const candidateText=v=>typeof v==='string'&&v.length<=maxEdit&&!v.includes('\0');
function candidateState(row){
    validateEditable(row);
    if(row.is_user!==false)fail(422,'swipe-user','只能切换或重生成角色回复。');
    const list=row.swipes??[row.mes],index=row.swipe_id??0;
    if(!Array.isArray(list)||list.length<1||list.length>100||list.some(x=>!candidateText(x))||!Number.isInteger(index)||index<0||index>=list.length||list[index]!==row.mes)
        fail(422,'swipe-shape','旧候选列表或当前正文不匹配；原回复未变。');
    if(row.swipe_info!==undefined&&(!Array.isArray(row.swipe_info)||row.swipe_info.length!==list.length||row.swipe_info.some(x=>x!==null&&!object(x))))
        fail(422,'swipe-info','旧候选资料与列表不匹配；未覆盖原资料。');
    const ledger=row[candidateLedger];
    if(ledger!==undefined&&(!object(ledger)||ledger.version!==1||!Array.isArray(ledger.requests)||ledger.requests.length>100||
       Object.keys(ledger).some(k=>!['version','origin','requests'].includes(k))||
       ledger.origin!==null&&(!object(ledger.origin)||!uuid.test(ledger.origin.id??'')||!Number.isInteger(ledger.origin.index)||ledger.origin.index<0||ledger.origin.index>=list.length||ledger.origin.resultText!==undefined&&!candidateText(ledger.origin.resultText))||
       ledger.requests.some(r=>!object(r)||!uuid.test(r.id??'')||!revisionPattern.test(r.baseRevision??'')||!Number.isInteger(r.index)||r.index<0||r.index>=list.length||typeof r.modelId!=='string'||r.optionsDigest!==undefined&&!revisionPattern.test(r.optionsDigest)||r.kind!==undefined&&r.kind!=='continue'||r.resultText!==undefined&&!candidateText(r.resultText))||
       new Set(ledger.requests.map(r=>r.id)).size!==ledger.requests.length))fail(422,'swipe-ledger','角色候选回执不完整，未覆盖原资料。');
    return {list,index,ledger:ledger??{version:1,origin:uuid.test(row.extra?.[marker]?.id??'')?{id:row.extra[marker].id,index}:null,requests:[]}};
}
function rawField(raw,o,k){const s=unique(o,k);return s?raw.slice(s.start,s.finish):undefined;}
function setRaw(raw,key,value){
    const o=spans(raw,0),s=unique(o,key);
    return replace(raw,[s?[s.start,s.finish,value]:[o.close,o.close,(o.list.length?',':'')+JSON.stringify(key)+':'+value]]);
}
function mergeRawMetadata(oldRaw,activeRaw){
    if(oldRaw===undefined)return activeRaw??'{}';
    if(activeRaw===undefined)return oldRaw;
    if(!object(JSON.parse(oldRaw))||!object(JSON.parse(activeRaw)))fail(422,'swipe-extra','候选附加资料不是普通对象。');
    let out=oldRaw;
    for(const s of spans(activeRaw,0).list){
        const incoming=activeRaw.slice(s.start,s.finish),existing=rawField(out,spans(out,0),s.key);
        if(existing!==undefined&&existing!==incoming){
            // Conflicting unknown values are not rounded, silently merged or guessed.
            // The active row and its per-candidate mirror must agree if both specify the key.
            fail(422,'swipe-extra-conflict','当前回复与候选附加资料的同一字段不一致；原资料保留，可先核对。');
        }
        if(existing===undefined)out=setRaw(out,s.key,incoming);
    }
    return out;
}
function patchCandidates(snapshot,line,{index,generated,continued,requestId,revision,modelId,time,loreState,optionsDigest}={}){
    const row=snapshot.rows[line],state=candidateState(row),{ledger}=state;
    if(continued!==undefined){
        if(generated!==undefined||!safeText(continued)||!safeText(row.mes+continued)||typeof modelId!=='string'||!modelId||modelId.length>256||ledger.requests.length>=100)
            fail(422,'continue-capacity','续写内容、模型或长度超限，原回复未改变。');
        index=state.index;
        // Preserve the response of every earlier receipt for this active
        // candidate before appending, so retry remains idempotent.
        if(ledger.origin?.index===index&&ledger.origin.resultText===undefined)ledger.origin.resultText=row.mes;
        for(const record of ledger.requests)if(record.index===index&&record.resultText===undefined)record.resultText=row.mes;
    }else if(generated!==undefined){
        if(!safeText(generated)||typeof modelId!=='string'||!modelId||modelId.length>256||state.list.length>=100||ledger.requests.length>=100)
            fail(422,'swipe-capacity','新候选文本、模型或候选容量无效，原回复未变。');
        index=state.list.length;
    }else if(!Number.isSafeInteger(index)||index<0||index>=state.list.length)fail(400,'swipe-index','候选序号不属于当前回复。');
    if(index===state.index&&generated===undefined&&continued===undefined)return snapshot.bytes;
    const raw=snapshot.bytes.toString('utf8'),part=lineRanges(raw)[line];if(!part)fail(409,'swipe-row','回复行已变化。');
    const source=raw.slice(part.start,part.end),o=spans(source,0),array=unique(o,'swipes'),info=unique(o,'swipe_info');
    const swipes=array?spans(source,array.start).list.map(x=>source.slice(x.start,x.finish)):[JSON.stringify(row.mes)];
    const infos=info?spans(source,info.start).list.map(x=>source.slice(x.start,x.finish)):state.list.map(()=>'{ }');
    if(swipes.length!==state.list.length||infos.length!==state.list.length)fail(422,'swipe-range','候选的原始数组边界不匹配。');
    let active=infos[state.index]==='null'?'{ }':infos[state.index];
    const currentExtra=rawField(source,o,'extra'),infoExtra=rawField(active,spans(active,0),'extra');
    active=setRaw(active,'extra',mergeRawMetadata(infoExtra,currentExtra));
    for(const k of candidateFields){const v=rawField(source,o,k),old=rawField(active,spans(active,0),k);if(v!==undefined&&old!==undefined&&v!==old)fail(422,'swipe-time-conflict','当前回复与候选时间资料不一致，未覆盖。');if(v!==undefined&&old===undefined)active=setRaw(active,k,v);}
    infos[state.index]=active;
    if(continued!==undefined){
        const nextText=row.mes+continued;
        swipes[index]=JSON.stringify(nextText);
        let extra=rawField(active,spans(active,0),'extra')??'{}';
        extra=setRaw(extra,'model',JSON.stringify(modelId));
        if(loreState)extra=setRaw(extra,'frost_native_lore',JSON.stringify(loreState));
        active=setRaw(active,'extra',extra);
        active=setRaw(active,'send_date',JSON.stringify(time));
        active=setRaw(active,'gen_finished',JSON.stringify(time));
        infos[index]=active;
        ledger.requests.push({id:requestId,baseRevision:revision,index,modelId,kind:'continue',resultText:nextText,...(optionsDigest?{optionsDigest}:{})});
    }else if(generated!==undefined){
        const extra={model:modelId,...(loreState?{frost_native_lore:loreState}:{}),...(row.original_avatar&&row.extra?.frost_native_group?{frost_native_group:row.extra.frost_native_group}:{})};
        swipes.push(JSON.stringify(generated));infos.push(JSON.stringify({send_date:time,extra}));ledger.requests.push({id:requestId,baseRevision:revision,index,modelId,...(optionsDigest?{optionsDigest}:{})});
    }
    const next=infos[index]==='null'?'{ }':infos[index],nextDoc=JSON.parse(next);
    if(unsupportedExtra(nextDoc.extra)||nextDoc.extra!==undefined&&!object(nextDoc.extra))fail(422,'swipe-complex','目标候选含未接管媒体或工具资料；原候选保持不变。');
    let message=source;
    message=setRaw(message,'mes',swipes[index]);message=setRaw(message,'swipes','['+swipes.join(',')+']');message=setRaw(message,'swipe_info','['+infos.join(',')+']');
    message=setRaw(message,'swipe_id',String(index));message=setRaw(message,'extra',rawField(next,spans(next,0),'extra')??'{}');
    for(const k of candidateFields){const v=rawField(next,spans(next,0),k);if(v!==undefined)message=setRaw(message,k,v);else if(k!=='send_date'&&rawField(message,spans(message,0),k)!==undefined)message=setRaw(message,k,'null');}
    if(ledger.origin||ledger.requests.length||row[candidateLedger]!==undefined)message=setRaw(message,candidateLedger,JSON.stringify(ledger));
    const bytes=Buffer.from(raw.slice(0,part.start)+message+raw.slice(part.end));
    parseSnapshotBytes(bytes);return bytes;
}
function normalAssistantReceipt(row,id){
    if(row?.is_user!==false)return null;
    const ledger=row[candidateLedger];
    if(ledger?.origin?.id===id){const {list}=candidateState(row);return {text:ledger.origin.resultText??list[ledger.origin.index]};}
    if(row.extra?.[marker]?.id===id)return {text:row.mes};
    return null;
}
function regenReplay(snapshot,b){const {requestId,regenerateLine}=b,optionsDigest=turnOptionsDigest(b);
    for(const [line,row] of snapshot.rows.entries()){
        const record=row?.[candidateLedger]?.requests?.find(x=>x.id===requestId);
        if(record){const {list}=candidateState(row);if(record.kind==='continue'||line!==regenerateLine||record.optionsDigest!==optionsDigest)fail(409,'regen-replay-conflict','重生成回执不属于当前消息或明确选择。');return {revision:snapshot.revision,text:record.resultText??list[record.index],replayed:true};}
        if(row?.extra?.[marker]?.id===requestId||row?.[candidateLedger]?.origin?.id===requestId)fail(409,'regen-replay-conflict','标识已属于原来的普通生成。');
    }
    return null;
}
function regenPrepare(profileRoot,snapshot,b,historyMapper){
    validateOperation(b.requestId);if(!revisionPattern.test(b.revision??'')||!Number.isSafeInteger(b.regenerateLine)||b.regenerateLine<2||b.userText!==undefined||b.images!==undefined||b.citationToken!==undefined)
        fail(400,'regen-request','重生成只能使用已保存的原用户消息和回复。');
    const prior=regenReplay(snapshot,b);if(prior)return {replay:prior};
    if(snapshot.revision!==b.revision)fail(409,'regen-changed','原会话已经改变，未发起重生成。');
    if(b.regenerateLine!==snapshot.rows.length-1)fail(422,'regen-last','只能重生成会话最后一条角色回复；更早位置请先建独立分支。');
    const answer=snapshot.rows[b.regenerateLine],user=snapshot.rows[b.regenerateLine-1];candidateState(answer);validateEditable(user);
    if(user.is_user!==true||!safeText(user.mes)||user.swipes!==undefined||user.swipe_id!==undefined)fail(422,'regen-input','未找到可安全重用的原用户纯文本消息。');
    const history=historyMapper(snapshot.rows.slice(1,b.regenerateLine-1));
    return {snapshot,history,userText:user.mes,images:[]};
}
// Old ST Generate('continue') / saveReply('continue'): append to the selected
// last assistant reply in place; neither a new user line nor a new swipe.
// This internal instruction is sent only to the current selected model.
const continuationInstruction='继续上面最后一条角色回复，从上一段的末尾自然接着写。只输出续写的新内容，不重复已有正文。';
function continuationReplay(snapshot,b){
    const optionsDigest=turnOptionsDigest(b);
    for(const [line,row] of snapshot.rows.entries()){
        const record=row?.[candidateLedger]?.requests?.find(x=>x.id===b.requestId);
        if(record){candidateState(row);if(record.kind!=='continue'||line!==b.continueLine||record.optionsDigest!==optionsDigest||!safeText(record.resultText))fail(409,'continue-replay-conflict','此标识不属于同一原回复续写。');return {revision:snapshot.revision,text:record.resultText,replayed:true,continued:true};}
        if(row?.extra?.[marker]?.id===b.requestId||row?.[candidateLedger]?.origin?.id===b.requestId)fail(409,'continue-replay-conflict','此标识属于原来另一轮生成。');
    }
    return null;
}
function continuePrepare(snapshot,b,historyMapper){
    validateOperation(b.requestId);
    if(!revisionPattern.test(b.revision??'')||!Number.isSafeInteger(b.continueLine)||b.continueLine<1||b.regenerateLine!==undefined||b.userText!==undefined||b.images!==undefined||b.citationToken!==undefined)
        fail(400,'continue-request','续写只使用当前原回复，不混入新用户消息、图片或引用。');
    const prior=continuationReplay(snapshot,b);if(prior)return {replay:prior};
    if(snapshot.revision!==b.revision||b.continueLine!==snapshot.rows.length-1)fail(409,'continue-changed','只能续写原会话最后一条角色回复；未改变原会话。');
    const answer=snapshot.rows[b.continueLine];candidateState(answer);
    if(!safeText(answer.mes))fail(422,'continue-empty','最后一条角色回复没有可续写正文。');
    return {snapshot,history:historyMapper(snapshot.rows.slice(1)),userText:continuationInstruction,images:[]};
}
function searchMessages(snapshot,{revision,q,after=0}){
    if(!revisionPattern.test(revision??'')||snapshot.revision!==revision)fail(409,'search-revision','原历史已变化，请重新打开后搜索。');
    if(typeof q!=='string'||!q.trim()||q.length>150||q.includes('\0')||!Number.isSafeInteger(after)||after<0||after>=snapshot.rows.length)fail(400,'search-query','消息关键词或搜索位置无效。');
    const needle=q.toLowerCase(),rows=[],total=snapshot.rows.length-1;
    for(let i=after+1;i<=total;i++){
        const r=snapshot.rows[i];if(typeof r.mes!=='string')continue;
        const lower=r.mes.toLowerCase(),at=lower.indexOf(needle);
        if(at<0)continue;
        if(rows.length>=20)return {revision,total,rows,next:rows.at(-1).line};
        const begin=Math.max(0,at-55),end=Math.min(r.mes.length,at+q.length+90);
        rows.push({line:i,name:typeof r.name==='string'?r.name.slice(0,96):'',preview:(begin?'…':'')+r.mes.slice(begin,end)+(end<r.mes.length?'…':'')});
    }
    return {revision,total,rows,next:null};
}
// Original ST world-info.js assignLorebookToChat: set or delete only chat_metadata.world_info.
// All unchanged header/message bytes, including BOM, line endings, and unknown numbers stay original.
function chatWorldValue(snapshot){const v=snapshot.rows[0]?.chat_metadata?.world_info;if(v===undefined||v===null||v==='')return '';if(typeof v!=='string')fail(422,'chat-world-shape','旧聊天世界书绑定不是已知字符串；未改变原会话。');return v;}
function deleteObjectField(raw,offset,key){const o=spans(raw,offset),s=unique(o,key);if(!s)return null;const i=o.list.indexOf(s),next=o.list[i+1],previous=o.list[i-1];return next?[s.keyStart,next.keyStart,'']:previous?[previous.finish,s.finish,'']:[s.keyStart,s.finish,''];}
function patchChatWorld(snapshot,name){const raw=snapshot.bytes.toString('utf8'),h=lineRanges(raw)[0],header=raw.slice(h.start,h.end),o=spans(header,header.charCodeAt(0)===0xfeff?1:0),field=unique(o,'chat_metadata');if(!field)fail(422,'chat-world-format','原会话头缺少世界书绑定所在的 chat_metadata。');const op=name?updateObject(header,field.start,'world_info',name):deleteObjectField(header,field.start,'world_info');if(!op)return snapshot.bytes;const b=Buffer.from(replace(raw,[[h.start,h.end,replace(header,[op])]]));parseSnapshotBytes(b);return b;}
export function rewriteNativeChatWorldBindingBytes(raw,oldName,newName){const snapshot={...parseSnapshotBytes(raw),bytes:raw};if(chatWorldValue(snapshot)!==oldName)fail(409,'chat-world-conflict','原聊天世界书绑定已经变化。');return patchChatWorld(snapshot,newName);}
export function nativeChatWorldBinding({profileRoot,historyFile},b,{save=false}={}){
 const grouped=b.groupId!==undefined;if(!grouped&&b.groupRevision!==undefined)fail(400,'chat-world-scope','非群会话不能包含群版本。');
 const g=grouped?groupFor(profileRoot,b):null,file=g?.file??historyFile(b.roleId,b.historyId);
 function view(){if(g)g.assertCurrent();const s=inspect(file);return {s,name:chatWorldValue(s)};}
 if(!save){const {s,name}=view();return {revision:s.revision,name,...(g?{groupId:b.groupId,groupRevision:g.revision}:{roleId:b.roleId}),historyId:b.historyId};}
 if(!revisionPattern.test(b.revision??'')||typeof b.name!=='string'||b.name.length>240)fail(400,'chat-world-request','聊天世界书名称或原版本无效。');
 function write(){const {s,name}=view();if(s.revision!==b.revision)fail(409,'chat-world-conflict','聊天在打开绑定后已更新；未覆盖新记录。');if(name===b.name)return {revision:s.revision,name,unchanged:true};const bytes=patchChatWorld(s,b.name);preserveBefore(profileRoot,g?'group:'+b.groupId:b.roleId,b.historyId,s.revision,s.bytes);writeAtomic(file,bytes);const revision=revisionOf(bytes);expectSnapshot(file,revision);return {revision,name:b.name,unchanged:false};}
 return g?withSessionLock(g.index,()=>withSessionLock(file,write)):withSessionLock(file,write);
}
export function nativeSoloPersonaLock({profileRoot,historyFile},b,{save=false}={}){
 if(b.groupId!==undefined||b.groupRevision!==undefined)fail(400,'persona-lock-scope','人设会话锁仅用于明确的网页角色单聊。');
 const file=historyFile(b.roleId,b.historyId);
 function view(){const s=inspect(file),v=s.rows[0]?.chat_metadata?.persona;if(v!=null&&typeof v!=='string')fail(422,'persona-lock-format','原单聊人设锁格式未知，未改变。');return {s,avatarId:v||''};}
 if(!save){const {s,avatarId}=view();return {revision:s.revision,avatarId,roleId:b.roleId,historyId:b.historyId};}
 if(!revisionPattern.test(b.revision??'')||typeof b.avatarId!=='string'||b.avatarId.length>255)fail(400,'persona-lock-request','缺原单聊版本或明确人设编号。');
 return withSessionLock(file,()=>{const {s,avatarId}=view();if(s.revision!==b.revision)fail(409,'persona-lock-conflict','该单聊已变化，未覆盖人设锁。');if(avatarId===b.avatarId)return {revision:s.revision,avatarId,unchanged:true};
    const raw=s.bytes.toString('utf8'),h=lineRanges(raw)[0],header=raw.slice(h.start,h.end),o=spans(header,header.charCodeAt(0)===0xfeff?1:0),field=unique(o,'chat_metadata');if(!field)fail(422,'persona-lock-format','原会话头缺少 chat_metadata。');
    const op=b.avatarId?updateObject(header,field.start,'persona',b.avatarId):deleteObjectField(header,field.start,'persona');if(!op)return {revision:s.revision,avatarId,unchanged:true};
    const bytes=Buffer.from(replace(raw,[[h.start,h.end,replace(header,[op])]]));parseSnapshotBytes(bytes);preserveBefore(profileRoot,b.roleId,b.historyId,s.revision,s.bytes);writeAtomic(file,bytes);const revision=revisionOf(bytes);expectSnapshot(file,revision);return {revision,avatarId:b.avatarId,unchanged:false};
 });
}
export const nativeHistoryCandidateRoutes=Object.freeze({
 'history-message-search':['roleId','groupId','groupRevision','historyId','revision','q','after'],
 'history-swipe':['roleId','groupId','groupRevision','historyId','revision','line','index']
});
export function createNativeHistoryCandidateActions({profileRoot,historyFile}){
 return (route,b)=>{
    const grouped=b.groupId!==undefined;if(!grouped&&b.groupRevision!==undefined)fail(400,'swipe-scope','非群聊请求不能包含群版本。');
    const g=grouped?groupFor(profileRoot,b):null,file=g?.file??historyFile(b.roleId,b.historyId);
    if(route==='history-message-search'){
        if(g)g.assertCurrent();const snapshot=inspect(file),r=searchMessages(snapshot,b);if(expectSnapshot(file,r.revision).revision!==r.revision)fail(409,'search-revision','搜索时历史变化。');if(g)g.assertCurrent();return r;
    }
    if(route!=='history-swipe'||!revisionPattern.test(b.revision??'')||!Number.isSafeInteger(b.line)||b.line<1)fail(400,'swipe-request','候选修改请求无效。');
    function change(){
        if(g)g.assertCurrent();const s=inspect(file);if(s.revision!==b.revision)fail(409,'swipe-changed','原历史已变化，未切换候选。');
        if(g){const row=s.rows[b.line],who=row?.extra?.frost_native_group?.roleId??row?.original_avatar;if(who!==b.roleId)fail(403,'swipe-speaker','群候选不属于指定当前成员。');}
        const bytes=patchCandidates(s,b.line,{index:b.index});if(bytes.equals(s.bytes))return {revision:s.revision,line:b.line,index:b.index,unchanged:true};
        preserveBefore(profileRoot,g?'group:'+b.groupId:b.roleId,b.historyId,s.revision,s.bytes);
        writeAtomic(file,bytes);const revision=revisionOf(bytes);expectSnapshot(file,revision);return {revision,line:b.line,index:b.index,unchanged:false};
    }
    return g?withSessionLock(g.index,()=>withSessionLock(file,change)):withSessionLock(file,change);
 };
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
export function independentChatBytes(input,{id,end,parent}={}){
    validateOperation(id);const bytes=Buffer.from(input);if(bytes.length>limit)fail(413,'chat-limit','会话超过单次 16 MiB 上限。');
    const snap=parseSnapshotBytes(bytes);validateHeader(snap.rows);
    const raw=bytes.toString('utf8'),lines=lineRanges(raw);
    if(end!==undefined&&(!Number.isSafeInteger(end)||end<0||end>=snap.rows.length))fail(400,'branch-line','分支终点不是原会话中的消息。');
    const h=lines[0],header=raw.slice(h.start,h.end),o=spans(header,header.charCodeAt(0)===0xfeff?1:0),meta=unique(o,'chat_metadata');if(!meta)fail(422,'chat-format','聊天头缺少资料。');
    let frozen=replace(header,[updateObject(header,meta.start,'integrity',id)]);
    const metaSet=(key,value)=>{const props=spans(frozen,frozen.charCodeAt(0)===0xfeff?1:0),m=unique(props,'chat_metadata');frozen=replace(frozen,[updateObject(frozen,m.start,key,value)]);};
    if(parent!==undefined){if(!parent||!['solo','group'].includes(parent.kind)||typeof parent.owner!=='string'||typeof parent.historyId!=='string'||!parent.historyId.endsWith('.jsonl')||!revisionPattern.test(parent.revision||''))fail(400,'branch-parent','原父聊天身份无效。');metaSet('main_chat',parent.historyId.slice(0,-6));metaSet('frost_native_branch_v1',{integrity:id,...parent});}
    else metaSet('frost_native_import_v1',{integrity:id});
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
    function turnReplay(snapshot,requestId,userText,images=[],optionsDigest){
        const users=snapshot.rows.filter(row=>row?.is_user===true&&row.extra?.[marker]?.id===requestId);
        const assistants=snapshot.rows.map(row=>normalAssistantReceipt(row,requestId)).filter(Boolean);
        if(!users.length&&!assistants.length){if(snapshot.rows.some(r=>r?.[candidateLedger]?.requests?.some(x=>x.id===requestId)))fail(409,'turn-receipt-conflict','标识已属于重生成。');return null;}
        if(users.length!==1||assistants.length!==1||users[0].mes!==userText||JSON.stringify(users[0].extra?.[marker]?.images??[])!==JSON.stringify(imageDigests(images))||users[0].extra?.[marker]?.optionsDigest!==optionsDigest)
            fail(409,'turn-receipt-conflict','同一请求已存在不匹配回执，不重复生成。');
        return {revision:snapshot.revision,text:assistants[0].text,replayed:true};
    }
    function mapHistory(rows){
        const mediaBudget={bytes:0,count:0};return rows.map(row=>{validateEditable(row,{allowMedia:true});
            if(row.extra?.reasoning||row.extra?.tool_invocations)fail(422,'turn-history-unsupported','旧工具或推理回执无法安全转换为真实工具轮次。');
            return {role:row.is_user?'user':'assistant',content:historyMessageContent(profileRoot,row,row.mes,mediaBudget)};});
    }
    function prepareTurn(b){
        const {roleId,historyId,revision,requestId,userText}=b;validateOperation(requestId);assertPlainTransforms(roleId);
        const file=historyFile(roleId,historyId),snapshot=inspect(file);
        if(b.continueLine!==undefined){const r=continuePrepare(snapshot,b,mapHistory);return r.replay?r:{...r,file};}
        if(b.regenerateLine!==undefined){const r=regenPrepare(profileRoot,snapshot,b,mapHistory);return r.replay?r:{...r,file};}
        const images=validatePickedImages(b.images??[]);if(!safeText(userText)||!revisionPattern.test(revision??''))fail(400,'turn-request','生成输入或版本无效。');
        const replay=turnReplay(snapshot,requestId,userText,images,turnOptionsDigest(b));if(replay)return {replay};
        if(snapshot.revision!==revision)fail(409,'chat-changed','原会话已更新，未发起生成。');
        return {file,snapshot,history:mapHistory(snapshot.rows.slice(1)),images};
    }
    function appendRegeneration(b){
        validateOperation(b.requestId);assertPlainTransforms(b.roleId);
        const file=historyFile(b.roleId,b.historyId);
        return withSessionLock(file,()=>{
            const now=inspect(file),prior=regenReplay(now,b);if(prior)return {roleId:b.roleId,historyId:b.historyId,...prior};
            const r=regenPrepare(profileRoot,now,{roleId:b.roleId,historyId:b.historyId,revision:b.revision,requestId:b.requestId,regenerateLine:b.regenerateLine,turnPresetId:b.turnPresetId,turnPresetRevision:b.turnPresetRevision},mapHistory);
            if(r.replay)fail(409,'regen-replay-conflict','重生成回执异常。');
            if((b.images?.length??0)||(b.artifacts?.length??0))fail(422,'regen-artifacts','重生成不替换原用户附件或执行媒体工具。');
            const bytes=patchCandidates(now,b.regenerateLine,{generated:b.assistantText,requestId:b.requestId,revision:b.revision,modelId:b.modelId,time:timestamp(b.createdAt),loreState:b.loreState,optionsDigest:turnOptionsDigest(b)});
            preserveBefore(profileRoot,b.roleId,b.historyId,now.revision,now.bytes);writeAtomic(file,bytes);const revision=revisionOf(bytes);expectSnapshot(file,revision);
            return {roleId:b.roleId,historyId:b.historyId,revision,text:b.assistantText,replayed:false,regenerated:true};
        });
    }
    function appendContinuation(b){
        validateOperation(b.requestId);assertPlainTransforms(b.roleId);
        const file=historyFile(b.roleId,b.historyId);
        return withSessionLock(file,()=>{
            const now=inspect(file),prior=continuationReplay(now,b);if(prior)return {roleId:b.roleId,historyId:b.historyId,...prior};
            continuePrepare(now,{...b,userText:undefined,images:undefined},mapHistory);
            if((b.images?.length??0)||(b.artifacts?.length??0))fail(422,'continue-artifacts','续写不追加新用户附件或外部媒体。');
            const bytes=patchCandidates(now,b.continueLine,{continued:b.assistantText,requestId:b.requestId,revision:b.revision,modelId:b.modelId,time:timestamp(b.createdAt),loreState:b.loreState,optionsDigest:turnOptionsDigest(b)});
            preserveBefore(profileRoot,b.roleId,b.historyId,now.revision,now.bytes);writeAtomic(file,bytes);const revision=revisionOf(bytes);expectSnapshot(file,revision);
            return {roleId:b.roleId,historyId:b.historyId,revision,text:now.rows[b.continueLine].mes+b.assistantText,replayed:false,continued:true};
        });
    }
    function appendTurn({roleId,historyId,revision,requestId,userText,assistantText,createdAt,modelId,loreState,images=[],artifacts=[],turnPresetId,turnPresetRevision,citationToken,personaName,personaSelection}){
        const optionsDigest=turnOptionsDigest({turnPresetId,turnPresetRevision,citationToken,personaSelection});
        validateOperation(requestId);assertPlainTransforms(roleId);if(!(safeText(assistantText)||assistantText===''&&Array.isArray(artifacts)&&artifacts.length>0)||!safeText(userText))fail(400,'turn-text','未收到可保存的完整回复。');
        const file=historyFile(roleId,historyId),time=timestamp(createdAt),role=roleData(roleId);
        return withSessionLock(file,()=>{
            const now=inspect(file),replay=turnReplay(now,requestId,userText,images,optionsDigest);
            if(replay)return {roleId,historyId,...replay};
            if(now.revision!==revision)fail(409,'chat-changed','生成期间原会话已更新，未覆盖或追加旧范围。');
            const receipt={id:requestId,baseRevision:revision,...(images.length?{images:imageDigests(images)}:{}),...(optionsDigest?{optionsDigest}:{})};
              const generated=assistantMedia(profileRoot,artifacts),staged=stageCommittedImages(profileRoot,['solo',roleId,historyId],requestId,images);let replaced=false;
              try{
            const bytes=appendBytes(now,[message(personaName??username(),true,userText,time,{[marker]:receipt,...(staged.media.length?{media:staged.media,media_display:'list',inline_image:true}:{})}),message(role.name,false,assistantText,time,{[marker]:receipt,model:modelId,...(generated.length?{media:generated,media_display:'list',inline_image:true}:{}),...(loreState?{frost_native_lore:loreState}:{})})]);
            parseSnapshotBytes(bytes);writeAtomic(file,bytes);replaced=true;staged.finish();const next=revisionOf(bytes);expectSnapshot(file,next);
            return {roleId,historyId,revision:next,text:assistantText,replayed:false};
            }catch(e){if(!replaced)try{if(inspect(file).revision===now.revision)staged.rollback();}catch{/* uncertain terminal: keep attachment bytes */}throw e;}
        });
    }
    return {openEdit,saveEdit,cancelEdit:({roleId,historyId,editToken})=>{get(editToken,roleId,historyId);drop(editToken);return {cancelled:true};},createChat,prepareTurn,appendTurn,appendRegeneration,appendContinuation};
}

// The group and chat directories follow the same global lock order as group import/rename.
function groupFor(profileRoot,b){return assertNativeWebGroup(profileRoot,{groupId:b.groupId,roleId:b.roleId,conversationId:b.historyId?.endsWith('.jsonl')?b.historyId.slice(0,-6):null,groupRevision:b.groupRevision});}
function groupReplay(s,b){
 const users=s.rows.filter(row=>row?.is_user===true&&row.extra?.[marker]?.id===b.requestId);
 const assistants=s.rows.map(row=>({row,receipt:normalAssistantReceipt(row,b.requestId)})).filter(v=>v.receipt);
 if(!users.length&&!assistants.length){if(s.rows.some(r=>r?.[candidateLedger]?.requests?.some(x=>x.id===b.requestId)))fail(409,'group-request-replay','标识已属于群重生成。');return null;}
 const a=assistants[0]?.row;
 if(users.length!==1||assistants.length!==1||users[0].mes!==b.userText||JSON.stringify(users[0].extra?.[marker]?.images??[])!==JSON.stringify(imageDigests(b.images??[]))||users[0].extra?.[marker]?.optionsDigest!==turnOptionsDigest(b)||(a.extra?.frost_native_group?.roleId??a.original_avatar)!==b.roleId||a.extra?.frost_native_group&&a.extra.frost_native_group.groupId!==b.groupId)fail(409,'group-request-replay','该请求已经有不同角色或正文的回执。');
 return {revision:s.revision,text:assistants[0].receipt.text,replayed:true};
}
function groupHistory(profileRoot,g,b,rows){
 const mediaBudget={bytes:0,count:0};return rows.map(row=>{
    validateEditable(row,{allowMedia:true});if(row.extra?.reasoning||row.extra?.tool_invocations)fail(422,'group-history-complex','旧工具或推理回执无法安全转换为真实群工具轮次。');
    const roleId=row.extra?.frost_native_group?.roleId||row.original_avatar||null;
    const speaker=row.is_user?'群聊用户':typeof row.name==='string'?row.name.slice(0,128):'旧历史角色';
    const isOwn=!row.is_user&&roleId===b.roleId;
    return {role:isOwn?'assistant':'user',content:historyMessageContent(profileRoot,row,isOwn?row.mes:'【'+speaker+(roleId&&g.group.members.includes(roleId)?' / '+roleId:'')+'】\n'+row.mes,mediaBudget)};
 });
}
export function prepareNativeGroupTurn(profileRoot,b){
 validateOperation(b.requestId);if(!revisionPattern.test(b.revision??'')||!revisionPattern.test(b.groupRevision??''))fail(400,'group-turn','缺原群和会话版本。');
 const g=groupFor(profileRoot,b),snapshot=inspect(g.file);
 if(b.continueLine!==undefined){const answer=snapshot.rows[b.continueLine];if((answer?.extra?.frost_native_group?.roleId??answer?.original_avatar)!==b.roleId)fail(403,'group-continue-speaker','只允许原回复的群成员续写。');
     const r=continuePrepare(snapshot,b,rows=>groupHistory(profileRoot,g,b,rows));if(r.replay)return r;return {...r,file:g.file,group:g};}
 if(b.regenerateLine!==undefined){const answer=snapshot.rows[b.regenerateLine];if((answer?.extra?.frost_native_group?.roleId??answer?.original_avatar)!==b.roleId)fail(403,'group-regen-speaker','只允许原回复的群成员重生成。');
    const r=regenPrepare(profileRoot,snapshot,b,rows=>groupHistory(profileRoot,g,b,rows));if(r.replay)return r;return {...r,file:g.file,group:g};}
 const images=validatePickedImages(b.images??[]);if(!safeText(b.userText))fail(400,'group-turn','缺原群消息。');
 turnOptionsDigest(b);const replay=groupReplay(snapshot,b);if(replay)return {replay};
 if(snapshot.revision!==b.revision)fail(409,'group-chat-changed','群中的聊天已经更改，未请求模型。');
 return {file:g.file,group:g,snapshot,history:groupHistory(profileRoot,g,b,snapshot.rows.slice(1)),images};
}
export function commitNativeGroupRegeneration(profileRoot,b){
 const g=groupFor(profileRoot,b);validateOperation(b.requestId);
 return withSessionLock(g.index,()=>withSessionLock(g.file,()=>{
    g.assertCurrent();const now=inspect(g.file),answer=now.rows[b.regenerateLine];if((answer?.extra?.frost_native_group?.roleId??answer?.original_avatar)!==b.roleId)fail(403,'group-regen-speaker','只允许原回复的群成员重生成。');
    const prior=regenReplay(now,b);if(prior)return {...prior,groupId:b.groupId,historyId:b.historyId,roleId:b.roleId};
    regenPrepare(profileRoot,now,{...b,userText:undefined,images:undefined},rows=>groupHistory(profileRoot,g,b,rows));
    if((b.images?.length??0)||(b.artifacts?.length??0))fail(422,'regen-artifacts','重生成不替换原用户附件或执行媒体工具。');
    const bytes=patchCandidates(now,b.regenerateLine,{generated:b.assistantText,requestId:b.requestId,revision:b.revision,modelId:b.modelId,time:timestamp(b.createdAt),loreState:b.loreState,optionsDigest:turnOptionsDigest(b)});
    preserveBefore(profileRoot,'group:'+b.groupId,b.historyId,now.revision,now.bytes);writeAtomic(g.file,bytes);const revision=revisionOf(bytes);expectSnapshot(g.file,revision);
    return {groupId:b.groupId,historyId:b.historyId,roleId:b.roleId,revision,text:b.assistantText,replayed:false,regenerated:true};
 }));
}
export function commitNativeGroupContinuation(profileRoot,b){
 const g=groupFor(profileRoot,b);validateOperation(b.requestId);
 return withSessionLock(g.index,()=>withSessionLock(g.file,()=>{
    g.assertCurrent();const now=inspect(g.file),answer=now.rows[b.continueLine];if((answer?.extra?.frost_native_group?.roleId??answer?.original_avatar)!==b.roleId)fail(403,'group-continue-speaker','只允许原回复的群成员续写。');
    const prior=continuationReplay(now,b);if(prior)return {...prior,groupId:b.groupId,historyId:b.historyId,roleId:b.roleId};
    continuePrepare(now,{...b,userText:undefined,images:undefined},rows=>groupHistory(profileRoot,g,b,rows));
    if((b.images?.length??0)||(b.artifacts?.length??0))fail(422,'continue-artifacts','续写不追加新用户附件或外部媒体。');
    const bytes=patchCandidates(now,b.continueLine,{continued:b.assistantText,requestId:b.requestId,revision:b.revision,modelId:b.modelId,time:timestamp(b.createdAt),loreState:b.loreState,optionsDigest:turnOptionsDigest(b)});
    preserveBefore(profileRoot,'group:'+b.groupId,b.historyId,now.revision,now.bytes);writeAtomic(g.file,bytes);const revision=revisionOf(bytes);expectSnapshot(g.file,revision);
    return {groupId:b.groupId,historyId:b.historyId,roleId:b.roleId,revision,text:answer.mes+b.assistantText,replayed:false,continued:true};
 }));
}
export function commitNativeGroupTurn(profileRoot,b){
 const g=groupFor(profileRoot,b);validateOperation(b.requestId);if(!safeText(b.userText)||!(safeText(b.assistantText)||b.assistantText===''&&Array.isArray(b.artifacts)&&b.artifacts.length>0)||!safeText(b.roleName))fail(400,'group-turn-text','群回复缺可靠文字。');
 return withSessionLock(g.index,()=>withSessionLock(g.file,()=>{
   g.assertCurrent();const now=inspect(g.file),replay=groupReplay(now,b);if(replay)return {...replay,historyId:b.historyId,groupId:b.groupId,roleId:b.roleId};if(now.revision!==b.revision)fail(409,'group-chat-changed','群历史在生成时已更新，没覆盖旧内容。');
   const images=validatePickedImages(b.images??[]),time=timestamp(b.createdAt),optionsDigest=turnOptionsDigest(b),receipt={id:b.requestId,baseRevision:b.revision,...(images.length?{images:imageDigests(images)}:{}),...(optionsDigest?{optionsDigest}:{})},speaker={groupId:b.groupId,roleId:b.roleId};
   const generated=assistantMedia(profileRoot,b.artifacts??[]),staged=stageCommittedImages(profileRoot,['group',b.groupId,b.historyId],b.requestId,images);let replaced=false;try{
   const user=message(b.personaName??'群聊用户',true,b.userText,time,{[marker]:receipt,...(staged.media.length?{media:staged.media,media_display:'list',inline_image:true}:{})}),assistant=message(b.roleName,false,b.assistantText,time,{[marker]:receipt,model:b.modelId,frost_native_group:speaker,...(generated.length?{media:generated,media_display:'list',inline_image:true}:{}),...(b.loreState?{frost_native_lore:b.loreState}:{})});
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
