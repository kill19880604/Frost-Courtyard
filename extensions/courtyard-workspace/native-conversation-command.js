// Reuse the existing Frost confirmation sheet and its focus/IME/escape behavior.
// This port binds one exact selected history; no mutation is based on a later UI
// selection. The new durable conversation is always checked before deleting any
// old one, and the existing recovery-backed delete route owns that operation.
import {createNewChatCommand} from './conversation-commands.js';
const validRevision=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const knownID=x=>typeof x==='string'&&x.endsWith('.jsonl');
const message=e=>e?.message||'未收到可靠回执。';

export async function createVerifiedNativeConversation(api,origin,{deletePrevious=false,operationId=crypto.randomUUID(),createdAt=new Date().toISOString()}={}){
 const group=origin.kind==='group',historyId=origin.chatId,revision=origin.revision;
 if(!knownID(historyId)||!validRevision(revision)||!origin.ownerId||group&&!validRevision(origin.groupRevision))throw Error('旧会话的身份或版本尚未核对。');
 const scope=group?{groupId:origin.ownerId,groupRevision:origin.groupRevision}:{roleId:origin.ownerId};
 const route=group?'group-window':'history-window',limit=group?{}:{limit:1};
 const old=await api(route,{...scope,historyId,revision,end:0,...limit});
 if(old?.revision!==revision)throw Error('原会话已变；未创建或删除。');
 const expected='新聊天-'+operationId+'.jsonl';let created,confirmed=false,currentGroup=null,nextRevision;
 try{
  created=group?await api('group-chat-new',{...scope,operationId}):await api('chat-create',{roleId:origin.ownerId,operationId,createdAt});
  if(created?.historyId!==expected||expected===historyId)throw Error('新建回执不对应本次会话。');
  if(group){
   currentGroup=created.group;
   if(currentGroup?.id!==origin.ownerId||!validRevision(currentGroup.revision)||!currentGroup.chats?.includes(expected.slice(0,-6))||!currentGroup.chats.includes(historyId.slice(0,-6)))throw Error('群回执未同时核定新旧会话。');
   const first=await api(route,{groupId:origin.ownerId,groupRevision:currentGroup.revision,historyId:expected});
   if(!validRevision(first?.revision)||first.total!==0)throw Error('新群会话尚未核定为空白原件。');
   nextRevision=first.revision;confirmed=true;
   currentGroup=await api('group-choose',{groupId:origin.ownerId,groupRevision:currentGroup.revision,historyId:expected});
   if(currentGroup?.id!==origin.ownerId||currentGroup.active!==expected.slice(0,-6)||!validRevision(currentGroup.revision)||!currentGroup.chats?.includes(historyId.slice(0,-6)))throw Error('新群会话尚未核定为当前会话。');
   const reread=await api(route,{groupId:origin.ownerId,groupRevision:currentGroup.revision,historyId:expected,revision:nextRevision,end:0});
   if(reread?.revision!==nextRevision)throw Error('新群会话重读版本不一致。');
  }else{
   if(created.roleId!==origin.ownerId||!validRevision(created.revision)||created.state!=='created')throw Error('新角色会话回执不完整。');
   const reread=await api(route,{...scope,historyId:expected,revision:created.revision,end:0,...limit});
   if(reread?.revision!==created.revision)throw Error('新角色会话重读版本不一致。');
   nextRevision=created.revision;confirmed=true;
  }
 }catch(e){throw Error((confirmed?'新会话已确认保存，但当前会话切换或重读未完成；没有发起旧会话删除。':'新建未取得可靠的原位保存确认；没有发起旧会话删除。请查看聊天记录核对可能已创建的会话。')+' '+message(e));}
 let recoveryId=null;
 if(deletePrevious){
  try{
   const targetScope=group?{groupId:origin.ownerId,groupRevision:currentGroup.revision}:scope;
   const removed=await api('history-delete',{...targetScope,historyId,revision,confirm:true});
   if(removed?.historyId!==null||removed.recoverable!==true||typeof removed.recoveryId!=='string'||!removed.recoveryId||(!group&&removed.roleId!==origin.ownerId)||(group&&(removed.groupId!==origin.ownerId||removed.active!==expected.slice(0,-6)||!validRevision(removed.groupRevision))))throw Error('未获得原会话的独立恢复证明。');
   recoveryId=removed.recoveryId;if(group)currentGroup={...currentGroup,revision:removed.groupRevision,chats:currentGroup.chats.filter(x=>x!==historyId.slice(0,-6))};
  }catch(e){throw Error('新会话已核实保存；旧会话删除未取得完整回执，不会自动重试。请在聊天记录及恢复仓核对原会话；原记录发生变更时不会删除。 '+message(e));}
 }
 return {historyId:expected,revision:nextRevision,group:currentGroup,recoveryId};
}

export function createNativeNewChatAction({api,origin,alive,canChange=()=>true,lock=()=>{},open,inspect,say,openSheet}){
 const fixed=Object.freeze({...origin});
 const blocked=()=>!alive()?'当前聊天已切换；本次新建已取消。':!canChange()?'请先完成或取消当前操作并保存草稿。':null;
 const port={snapshot:()=>({...fixed,blocked:blocked()}),subscribe(onChange){
   const observer=new MutationObserver(()=>{if(blocked())onChange();});observer.observe(document.body,{childList:true,subtree:true});return ()=>observer.disconnect();
  },async create(scope,decision){
   const reason=blocked();if(reason)throw Error(reason);lock(true);
   try{const result=await createVerifiedNativeConversation(api,scope,decision);if(!alive())throw Error('新会话已保存；原页面已切换，请在聊天记录核对。');await open(result);say?.(result.recoveryId?'新会话已创建；明确选择的旧会话已进入可核验恢复仓。':'新会话已创建；旧会话原样保留。');}
   finally{lock(false);}
  }};
 return createNewChatCommand({port,...(openSheet?{openSheet}:{}),notify:say,getHistoryAction:()=>alive()&&inspect?inspect:null});
}
