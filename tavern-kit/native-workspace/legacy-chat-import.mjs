// Original ST 1.19 solo JSON import algorithms, extracted from
// SillyTavern/src/endpoints/chats.js:130–334 and format dispatcher 929–964
// (AGPL-3.0). Preserve the original formats and field mapping, but publish
// exclusively through the native independently named JSONL repository. The
// original CAI initializer referenced its own const before initialization;
// its intended one-output-per-history map is repaired here.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {parseSnapshotBytes,revisionOf,withSessionLock} from '../core/session-repository.mjs';
import {independentChatBytes,publishChatBytes} from './session-writes.mjs';
const CAP=16*1024*1024,HEX=/^[a-f0-9]{64}$/,UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const fail=(msg,status=422)=>{throw Object.assign(Error(msg),{status,statusCode:status,code:'native-legacy-history-import'});};
const object=v=>v&&typeof v==='object'&&!Array.isArray(v);
const arr=v=>{if(!Array.isArray(v)||v.length>60000)fail('旧 JSON 会话列表无效或超过导入容量。');return v;};
const str=(s,max=1_000_000)=>{if(typeof s!=='string'||s.length>max||s.includes('\0'))fail('旧 JSON 消息正文或名称格式无效。');return s;};
const iso=v=>{const d=new Date(v);if(!Number.isFinite(d.getTime()))fail('旧 JSON 消息时间无法转换。');return d.toISOString();};
const starter=()=>({chat_metadata:{},user_name:'unused',character_name:'unused'});
function msg(name,isUser,mes,date){return {name:str(name,256),is_user:isUser===true,send_date:date,mes:str(mes),extra:{}};}
function ooba(user,role,data,date){const rows=[starter()];for(const pair of arr(data.data_visible)){if(!Array.isArray(pair)||pair.length>2)fail('旧 Ooba 对话条目无效。');if(pair[0])rows.push(msg(user,true,pair[0],date));if(pair[1])rows.push(msg(role,false,pair[1],date));}return [rows];}
function agnai(user,role,data,date){return [[starter(),...arr(data.messages).map(m=>{if(!object(m))fail('旧 Agnai 消息无效。');const own=!!m.userId;return msg(own?user:role,own,m.msg,date);})]];}
function cai(user,role,data,date){if(!object(data.histories))fail('旧 CAI 历史无效。');const histories=arr(data.histories.histories??[]);if(!histories.length||histories.length>100)fail('请选择包含至多 100 个会话的 CAI 导出。');return histories.map(h=>{if(!object(h))fail('旧 CAI 会话无效。');return [starter(),...arr(h.msgs).map(m=>{if(!object(m)||!object(m.src)||typeof m.src.is_human!=='boolean')fail('旧 CAI 消息无效。');return msg(m.src.is_human?user:role,m.src.is_human,m.text,date);})];});}
function kobold(_user,_role,data,date){if(!object(data.savedsettings))fail('旧 Kobold Lite 设置无效。');const user=str(String(data.savedsettings.chatname),256),role=str(String(data.savedsettings.chatopponent).split('||$||')[0],256);
 const input='{{[INPUT]}}',output='{{[OUTPUT]}}';const process=m=>{str(m);const own=m.includes(input);return msg(own?user:role,own,m.replaceAll(input,'').replaceAll(output,'').trim(),date);};
 const rows=arr(data.actions).map(process);if(data.prompt)rows.unshift(process(data.prompt));return [[starter(),...rows]];}
function risu(user,role,data,date){if(!object(data.data))fail('旧 RisuAI 导出无效。');return [[starter(),...arr(data.data.message).map(m=>{if(!object(m))fail('旧 RisuAI 消息无效。');const own=m.role==='user';return msg(m.name??(own?user:role),own,m.data??'',m.time==null?date:iso(Number(m.time)));})]];}
export function convertLegacyChatJson(source,{userName,roleName,createdAt}){
 str(userName,256);str(roleName,256);if(iso(createdAt)!==createdAt)fail('导入时间回执无效。');
 let data;try{data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(source).replace(/^\uFEFF/,''));}catch{fail('无法读取旧 JSON 聊天导出。');}
 if(!object(data))fail('无法识别旧 JSON 聊天格式。');
 const convert=data.savedsettings!==undefined?['kobold-lite',kobold]:data.histories!==undefined?['cai-tools',cai]:Array.isArray(data.data_visible)?['ooba',ooba]:Array.isArray(data.messages)?['agnai',agnai]:data.type==='risuChat'?['risu-ai',risu]:null;
 if(!convert)fail('未识别的 JSON 聊天格式（支持 Kobold Lite、CAI Tools、Ooba、Agnai、RisuAI）。');
 return {format:convert[0],chats:convert[1](userName,roleName,data,createdAt)};
}
const childId=(op,i)=>{if(!i)return op;const h=createHash('sha256').update(JSON.stringify(['legacy-json-history',op,i])).digest('hex');return [h.slice(0,8),h.slice(8,12),'4'+h.slice(13,16),'8'+h.slice(17,20),h.slice(20,32)].join('-');};
function samePath(a,b){return process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;}
function existing(file){
 const st=fs.lstatSync(file,{throwIfNoEntry:false});if(!st)return null;
 if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>CAP||!samePath(fs.realpathSync.native(file),path.resolve(file)))fail('导入目标不是可核定的原位会话。',409);
 return fs.readFileSync(file);
}
export function publishLegacyChatJson({source,roleId,directory,userName,roleName,operationId}){
 if(!Buffer.isBuffer(source)||!source.length||source.length>CAP||!UUID.test(operationId??''))fail('旧 JSON 导入内容或操作编号无效。',400);
 const target=i=>'导入-'+childId(operationId,i)+'.jsonl',first=path.join(directory,target(0)),sha=revisionOf(source);
 return withSessionLock(first,()=>{
  const old=existing(first);let receipt=old?parseSnapshotBytes(old).rows[0]?.chat_metadata?.frost_legacy_json_import_v1:null;
  if(old&&(!object(receipt)||receipt.operationId!==operationId||receipt.sourceSha256!==sha||receipt.roleId!==roleId||receipt.index!==0||!HEX.test(receipt.sourceSha256??'')))fail('同一导入编号已用于不同会话；未覆盖。',409);
  const now=receipt?.createdAt??new Date().toISOString(),u=receipt?.userName??userName,c=receipt?.roleName??roleName;
  const converted=convertLegacyChatJson(source,{userName:u,roleName:c,createdAt:now});
  if(receipt&&(receipt.count!==converted.chats.length||receipt.format!==converted.format))fail('旧导入回执与本次原资料不一致。',409);
  const outputs=converted.chats.map((rows,index)=>{
   const id=childId(operationId,index),meta={operationId,sourceSha256:sha,roleId,index,count:converted.chats.length,format:converted.format,createdAt:now,userName:u,roleName:c};
   rows[0].chat_metadata.frost_legacy_json_import_v1=meta;
   const data=independentChatBytes(Buffer.from(rows.map(row=>JSON.stringify(row)).join('\n')),{id});
   return {historyId:target(index),file:path.join(directory,target(index)),data};
  });
  if(outputs.reduce((n,x)=>n+x.data.length,0)>CAP)fail('转换后的全部旧会话超过 16 MiB 导入限制。',413);
  // All source conversion and every existing destination are checked before
  // the first new file. If a process interruption occurs after a publication,
  // the first retained metadata pins the same conversion timestamp and bytes.
  for(const x of outputs){const prior=existing(x.file);if(prior&&!prior.equals(x.data))fail('同一导入编号的目标历史已变化；未覆盖。',409);}
  const results=outputs.map(x=>({...publishChatBytes(x.file,x.data),historyId:x.historyId}));
  return {...results[0],roleId,historyIds:results.map(x=>x.historyId),items:results,legacyFormat:converted.format};
 });
}
