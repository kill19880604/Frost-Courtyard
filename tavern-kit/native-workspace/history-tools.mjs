import fs from 'node:fs';import path from 'node:path';
import {revisionOf,withSessionLock} from '../core/session-repository.mjs';
import {readGroupSnapshot,editGroupSnapshot,insertGroupDocument,createGroupDocument} from '../core/group-sessions.mjs';
import {openHistoryWindow,readHistoryWindow,readHistoryMessageForVoice,readLatestHistoryAssistantForVoice,readHistoryHeader} from '../core/history-window.mjs';
import {canonicalHistoryScope,readAliases} from './history-scope-alias.mjs';
import {readRecordedMedia} from './chat-attachments.mjs';
import {createChatDrafts} from './chat-drafts.mjs';
import {independentChatBytes,publishChatBytes,nativeGroupMessage} from './session-writes.mjs';
import {publishLegacyChatJson} from './legacy-chat-import.mjs';
import {readRecentPins,recentPinKey,setRecentPin} from './recent-pins.mjs';
const cap=16*1024*1024;
export const historyToolRoutes={
 'voice-message-text':['roleId','groupId','groupRevision','historyId','revision','line'],
 'voice-latest':['roleId','groupId','groupRevision','historyId','revision'],
 'history-parent':['roleId','groupId','groupRevision','historyId','revision'],
 'history-media-bytes':['roleId','groupId','groupRevision','historyId','revision','line','index'],'recent-list':['previewLimit'],'recent-pin':['roleId','groupId','groupRevision','historyId','revision','pinned'],'group-message-open':['groupId','groupRevision','historyId','revision','line'],'group-message-save':['groupId','groupRevision','historyId','revision','line','text'],'group-draft-get':['groupId','historyId','groupRevision'],'group-draft-put':['groupId','historyId','groupRevision','text','revision','operationId'],'group-create':['operationId','name','members'],'group-members':['groupId','groupRevision','members'],'group-chat-new':['groupId','groupRevision','operationId'],'group-list':[],'group-read':['groupId'],'group-window':['groupId','historyId','groupRevision','revision','end','view','limit'],'group-choose':['groupId','historyId','groupRevision'],'group-title':['groupId','groupRevision','title'],
 'history-export':['roleId','groupId','groupRevision','historyId','revision'],'history-import':['roleId','groupId','groupRevision','operationId','data','format'],'history-branch':['roleId','groupId','groupRevision','historyId','revision','end','operationId'],
};
const fail=(status,msg)=>{throw Object.assign(Error(msg),{status,code:'native-history'});};
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const safe=s=>typeof s==='string'&&s.length&&s.length<=225&&!/[\\/:*?"<>|\x00-\x1f]/.test(s)&&!s.startsWith('.')&&!/[. ]$/.test(s)&&!/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(s);
function item(file,kind='file',optional=false){
 const st=fs.lstatSync(file,{throwIfNoEntry:false});if(optional&&!st)return null;
 if(!st||st.isSymbolicLink()||!same(fs.realpathSync.native(file),path.resolve(file))||(kind==='file'?!st.isFile()||st.nlink!==1:!st.isDirectory()))fail(409,'资料不存在或不是当前账号的普通原位文件。');return st;
}
const stable=f=>{const a=item(f);if(a.size>cap)fail(413,'历史超过单次导入或导出的 16 MiB 上限。');const fd=fs.openSync(f,'r');try{const sig=s=>[s.dev,s.ino,s.mtimeNs,s.ctimeNs,s.size].join(':');const before=fs.fstatSync(fd,{bigint:true});const bytes=fs.readFileSync(fd);if(bytes.length>cap||sig(before)!==sig(fs.fstatSync(fd,{bigint:true}))||sig(before)!==sig(fs.lstatSync(f,{bigint:true})))fail(409,'资料正在变动，请刷新后重试。');return bytes;}finally{fs.closeSync(fd);}};
function decoded(s){if(typeof s!=='string'||!s.length||s.length>Math.ceil(cap/3)*4)fail(413,'导入文件为空或大于 16 MiB。');const b=Buffer.from(s,'base64');if(b.toString('base64')!==s||b.length>cap)fail(400,'导入数据不完整。');return b;}
export function createHistoryTools({resolveDirs,profileRoot,catalog,historyList,actorDirectory,historyFile,username,roleName,settingsFile}){
 function dirs(){const d=resolveDirs(['groups','groupChats']);return {...d,backups:path.join(profileRoot,'backups')};}
 function guards(d){for(const [root,leaf] of [[d.groups,'.frost-group-operation'],[d.groups,'.frost-operation-receipts'],[d.groupChats,'.frost-incoming'],[profileRoot,'backups']]){
    const f=path.join(root,leaf),exists=fs.lstatSync(f,{throwIfNoEntry:false});if(!exists)continue;
    if(leaf==='.frost-group-operation'){fail(409,'这组会话有未结束的事务，先恢复该事务，未替你写入。');}item(f,'dir');}
 }
 function getGroup(d,id){if(!safe(id))fail(400,'分组身份无效。');guards(d);const s=item(path.join(d.groups,id+'.json'));if(s.size>2*1024*1024)fail(413,'群组索引超过 2 MiB。');return readGroupSnapshot(d,id);}
 function groupView(g){return {id:g.group.id,title:typeof g.group.name==='string'?g.group.name:g.group.id,revision:g.revision,active:g.group.chat_id,chats:g.group.chats,disabledMembers:Array.isArray(g.group.disabled_members)?g.group.disabled_members:[],members:Array.isArray(g.group.members)?g.group.members.filter(s=>typeof s==='string').slice(0,512):[]};}
 function groupContext(b,needFile=true,receiptName=null){const d=dirs(),g=getGroup(d,b.groupId);if(g.revision!==b.groupRevision&&(!receiptName||!g.group.chats.includes(receiptName)))fail(409,'群资料已更新，未继续使用旧索引。');
    let chat,file;if(needFile){if(!safe(b.historyId)||!b.historyId.endsWith('.jsonl'))fail(400,'群会话名称无效。');chat=b.historyId.slice(0,-6);if(!g.group.chats.includes(chat))fail(404,'此群不拥有所选历史。');file=path.join(d.groupChats,b.historyId);item(file);}
    return {d,g,chat,file};
 }
 function listGroups(){const d=dirs();guards(d);const files=fs.readdirSync(d.groups,{withFileTypes:true}).filter(e=>e.isFile()&&e.name.endsWith('.json')&&safe(e.name));if(files.length>4096)fail(413,'群列表超出可安全列出范围。');
    return files.map(e=>{const id=e.name.slice(0,-5);try{const v=groupView(getGroup(d,id));return {id,title:v.title,chatCount:v.chats.length,memberCount:v.members.length};}catch{return {id,title:id,unsupported:true};}});}
 function chooseMembers(members){const available=new Set(catalog().map(x=>x.id));if(!Array.isArray(members)||members.length<1||members.length>64||new Set(members).size!==members.length||members.some(x=>!available.has(x)))fail(400,'成员必须来自当前账号的可见角色卡（1—64 个，不能重复）。');return members;}
 function newBytes(id){return Buffer.from(JSON.stringify({chat_metadata:{integrity:id}})+'\n');}
 function operation(id){if(typeof id!=='string'||!/^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/.test(id))fail(400,'操作编号无效。');return id;}
 function conditional(b){if((b.groupId!=null)===(b.roleId!=null))fail(400,'必须选择且只选择一个具体角色或群身份。');if(b.groupId==null&&b.groupRevision!==undefined)fail(400,'角色会话不能混入群索引。');}
 function currentHistoryName(owner,original){const aliases=readAliases(profileRoot),seen=new Set();let id=canonicalHistoryScope(profileRoot,owner,original);for(let i=0;i<=aliases.length;i++){if(seen.has(id))fail(409,'父聊天身份索引存在循环。');seen.add(id);const matches=aliases.filter(r=>r.owner===owner&&r.operation==='rename'&&same(r.source,id));if(!matches.length)return id;if(matches.length!==1||matches[0].pending)fail(409,'父聊天改名事务还未核准。');id=matches[0].target;}fail(409,'父聊天身份索引超出范围。');}
 return async(name,b)=>{
  if(name==='group-draft-get'||name==='group-draft-put'){
    const {file,g}=groupContext(b);
    const store=createChatDrafts({profileRoot,historyFile:(scope,history)=>{if(scope!=='group:'+g.group.id||history!==b.historyId)fail(403,'草稿范围不符。');return file;}});
    const args={...b,roleId:'group:'+g.group.id};return name==='group-draft-get'?store.get(args):store.save(args);
  }
  if(name==='group-message-open'||name==='group-message-save'){
    const {g}=groupContext(b);const actor=g.group.members?.find(id=>!(g.group.disabled_members||[]).includes(id));if(!actor)fail(422,'没有可用群成员，先修复当前群目录。');
    return nativeGroupMessage(profileRoot,{...b,roleId:actor},{save:name==='group-message-save'});
  }
  if(name==='group-list')return listGroups();
  if(name==='group-create'){
    const d=dirs();guards(d);if(typeof b.name!=='string'||!b.name.trim()||b.name.trim().length>160||/[\x00-\x1f]/.test(b.name))fail(400,'请填写群名称。');const id=operation(b.operationId);
    return groupView(createGroupDocument(d,{operationId:id,name:b.name.trim(),members:chooseMembers(b.members),bytes:newBytes(id)}));
  }
  if(name==='group-members'){const {d,g}=groupContext(b,false),members=chooseMembers(b.members),disabled=Array.isArray(g.group.disabled_members)?g.group.disabled_members.filter(x=>members.includes(x)):[];return groupView(editGroupSnapshot(d,{id:g.group.id,frostRevision:g.revision,members,disabled_members:disabled}));}
  if(name==='group-chat-new'){const id=operation(b.operationId),target='新聊天-'+id,{d,g}=groupContext(b,false,target);const r=insertGroupDocument(d,{id:g.group.id,groupRevision:b.groupRevision,name:target,bytes:newBytes(id),operationId:id});return {group:groupView(r),historyId:target+'.jsonl'};}
  if(name==='group-read'){const d=dirs();return groupView(getGroup(d,b.groupId));}
  if(name==='recent-pin'){
    conditional(b);const group=b.groupId!=null,assertCurrent=()=>{if(group)groupContext(b);else historyFile(b.roleId,b.historyId);};assertCurrent();
    return setRecentPin(settingsFile,b,{revision:b.revision,pinned:b.pinned,assertCurrent});
  }
  if(name==='recent-list'){
    const previewLimit=b.previewLimit??0;if(!Number.isInteger(previewLimit)||previewLimit<0||previewLimit>8)fail(400,'主页正文预览数量为0—8。');
    let pinState={revision:null,pins:{}};try{pinState=readRecentPins(settingsFile);}catch(error){if(error.code!=='native-recent-pin')throw error;}
    const all=[];const add=row=>{row.pinned=Object.hasOwn(pinState.pins,recentPinKey(row));all.push(row);};let count=0;
    for(const role of catalog())for(const h of historyList(role.id)){if(++count>60000)fail(413,'会话目录超过本次可用扫描限制，请按角色查看。');add({roleId:role.id,historyId:h.id,label:h.label,owner:role.label,modifiedMs:h.modifiedMs});}
    for(const f of listGroups()){if(f.unsupported)continue;const d=dirs(),g=groupView(getGroup(d,f.id));for(const chat of g.chats){if(++count>60000)fail(413,'群会话目录过大。');if(!safe(chat+'.jsonl'))continue;const st=item(path.join(d.groupChats,chat+'.jsonl'),'file',true);if(st)add({groupId:g.id,groupRevision:g.revision,historyId:chat+'.jsonl',label:chat,owner:g.title,modifiedMs:st.mtimeMs});}}
    const items=all.sort((a,b)=>Number(b.pinned)-Number(a.pinned)||b.modifiedMs-a.modifiedMs||a.historyId.localeCompare(b.historyId)).slice(0,75);
    if(previewLimit)await Promise.all(items.slice(0,previewLimit).map(async row=>{
      try{const file=row.groupId?groupContext(row).file:historyFile(row.roleId,row.historyId),view=await openHistoryWindow(file,{limit:6});
       const recent=[...view.rows].reverse().find(r=>!r.isUser&&!r.isSystem&&r.mes.trim())??[...view.rows].reverse().find(r=>r.mes.trim());
       if(recent)row.preview=recent.mes.replace(/\s+/g,' ').slice(0,160);
      }catch{/* An unreadable preview must not prevent opening the original, or block the recent index. */}
    }));
    return {total:all.length,items,pinRevision:pinState.revision};
  }
  if(name==='group-window'){const {file}=groupContext(b);if(b.end!==undefined&&!b.revision)fail(400,'翻页缺少原版本。');return b.revision?readHistoryWindow(file,{revision:b.revision,end:b.end,limit:b.limit??24,view:b.view}):openHistoryWindow(file,{limit:b.limit??24,view:b.view});}
  if(name==='history-parent'){
    conditional(b);const grouped=b.groupId!==undefined,owner=grouped?'group:'+b.groupId:b.roleId,f=grouped?groupContext(b).file:historyFile(b.roleId,b.historyId),{header}=await readHistoryHeader(f,{revision:b.revision});
    if(f!==(grouped?groupContext(b).file:historyFile(b.roleId,b.historyId)))fail(409,'当前历史位置已改变。');
    const m=header?.chat_metadata,branch=m?.frost_native_branch_v1,imported=m?.frost_native_import_v1;let parent;
    if(branch&&typeof m?.integrity==='string'&&branch.integrity===m.integrity){if(branch.kind!==(grouped?'group':'solo')||branch.owner!==owner||!/^[a-f0-9]{64}$/.test(branch.revision||''))return {hasParent:true,available:false};parent=branch.historyId;}
    else if(imported&&typeof m?.integrity==='string'&&imported.integrity===m.integrity)return {hasParent:false};
    else if(typeof m?.main_chat==='string'&&m.main_chat.trim())parent=m.main_chat.endsWith('.jsonl')?m.main_chat:m.main_chat+'.jsonl';
    else return {hasParent:false};
    if(!safe(parent)||!parent.endsWith('.jsonl'))return {hasParent:true,available:false};
    parent=currentHistoryName(owner,parent);if(same(parent,b.historyId))return {hasParent:true,available:false};
    try{if(grouped)groupContext({...b,historyId:parent});else historyFile(b.roleId,parent);}catch(e){if([400,404,409,422].includes(e.status||e.statusCode))return {hasParent:true,available:false};throw e;}
    return {hasParent:true,available:true,historyId:parent};
  }
  if(name==='voice-message-text'||name==='voice-latest'){
    conditional(b);const f=b.groupId!==undefined?groupContext(b).file:historyFile(b.roleId,b.historyId);
    const result=name==='voice-latest'?await readLatestHistoryAssistantForVoice(f,{revision:b.revision}):await readHistoryMessageForVoice(f,{revision:b.revision,line:b.line});
    const sameFile=b.groupId!==undefined?groupContext(b).file:historyFile(b.roleId,b.historyId);
    if(f!==sameFile)fail(409,'角色或群历史位置已经改变，请刷新。');return result;
  }
  if(name==='history-media-bytes'){
    conditional(b);const f=b.groupId!==undefined?groupContext(b).file:historyFile(b.roleId,b.historyId);
    if(!Number.isSafeInteger(b.line)||b.line<1||!Number.isInteger(b.index)||b.index<0)fail(400,'原附件位置无效。');
    const result=await readHistoryWindow(f,{revision:b.revision,end:b.line,limit:1,includeMediaRefs:true}),row=result.rows[0];
    if(row?.number!==b.line||!row.attachments?.[b.index])fail(404,'原历史条目没有该附件。');
    return readRecordedMedia(profileRoot,row.attachments[b.index]);
  }
  if(name==='group-title'||name==='group-choose'){
    const select=name==='group-choose',{d,g,chat}=groupContext(b,select);
    if(!select&&(typeof b.title!=='string'||!b.title.trim()||b.title.length>160||/[\x00-\x1f]/.test(b.title)))fail(400,'请填写 1 至 160 字的群名。');
    // Outside these two explicit user operations no legacy group is normalized at read time.
    return groupView(editGroupSnapshot(d,{id:g.group.id,frostRevision:g.revision,...(select?{chat_id:chat}:{name:b.title.trim()})}));
  }
  conditional(b);const group=b.groupId!=null,importing=name==='history-import',ctx=group?groupContext(b,!importing,name==='history-branch'||importing?(importing?'导入-':'分支-')+b.operationId:null):null;
  const file=importing?null:(group?ctx.file:historyFile(b.roleId,b.historyId));
  if(name==='history-export'){const blob=stable(file);if(revisionOf(blob)!==b.revision)fail(409,'历史版本已变，未导出错误版本。');return {filename:b.historyId,bytes:blob.length,sha256:b.revision,data:blob.toString('base64')};}
  if(name!=='history-import'&&name!=='history-branch')fail(404,'未提供此会话操作。');
  if(typeof b.operationId!=='string'||!/^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/.test(b.operationId))fail(400,'会话操作缺少唯一编号。');
  if(importing&&b.format!==undefined&&!['jsonl','json'].includes(b.format))fail(400,'历史导入格式无效。');
  if(importing&&b.format==='json'){if(group)fail(400,'群聊仅支持已有 JSONL 格式。');if(typeof username!=='function'||typeof roleName!=='function')fail(503,'原角色名或账户名无法核定。');const source=decoded(b.data),u=username(),r=roleName(b.roleId),directory=actorDirectory(b.roleId,{create:true});return publishLegacyChatJson({source,roleId:b.roleId,directory,userName:u,roleName:r,operationId:b.operationId});}
  const target=(importing?'导入-':'分支-')+b.operationId,make=()=>{
     const source=importing?decoded(b.data):stable(file);if(!importing&&revisionOf(source)!==b.revision)fail(409,'原会话已变，未创建分支。');
     const owner=group?'group:'+b.groupId:b.roleId;
     return independentChatBytes(source,{id:b.operationId,...(importing?{}:{end:b.end,parent:{kind:group?'group':'solo',owner,historyId:canonicalHistoryScope(profileRoot,owner,b.historyId),revision:b.revision}})});
  };
  if(group){const bytes=make();const r=insertGroupDocument(ctx.d,{id:ctx.g.group.id,groupRevision:b.groupRevision,name:target,bytes,operationId:b.operationId,...(!importing?{parentId:ctx.chat,parentRevision:b.revision}:{})});return {groupId:b.groupId,groupRevision:r.revision,historyId:target+'.jsonl',revision:revisionOf(bytes)};}
  const directory=actorDirectory(b.roleId,{create:true}),output=path.join(directory,target+'.jsonl');return withSessionLock(output,()=>({...publishChatBytes(output,make()),roleId:b.roleId,historyId:target+'.jsonl'}));
 };
}

