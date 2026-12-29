// One server-selected native Web turn for the current account, role, and original chat.
// Isolated synthetic hosts can supply only the dedicated loopback transport, never an account or secret.
import {prepareNativeGroupTurn,commitNativeGroupTurn} from './session-writes.mjs';
import {prepareWebCompaction,isCompactionCommand} from './web-compaction.mjs';
import {selectNativeVision} from './native-vision-turn.mjs';
import {nativeTurnToolConfig,nativeToolsEnabled} from '../adapters/native-web-tool-link.mjs';
import {createOwnedNativeDrawingWriter} from './drawing-writer.mjs';
import {withNativeAcpLink} from '../adapters/native-acp-link.mjs';
import {isDeepStrictEqual} from 'node:util';import {createHash} from 'node:crypto';import path from 'node:path';import fs from 'node:fs';
import {readNativeSelection} from './native-settings.mjs';
import {createNativeScopedMemory} from './memory-scope.mjs';
import {createConversationService} from '../core/conversation.mjs';
import {createNativeTurnAssembler} from '../adapters/native-turn-profile.mjs';
import {createNativeConnections} from '../adapters/native-connections.mjs';
import {createChatCompletionsProvider} from '../adapters/openai-compatible-provider.mjs';
import {expectSnapshot} from '../core/session-repository.mjs';
const fail=(status,message)=>{throw Object.assign(Error(message),{status,statusCode:status,code:'native-turn'});};
const sha=s=>createHash('sha256').update(s).digest('hex');
function selected(settings,acp,work){
 const c=readNativeSelection(settings);if(c.source==='agy'&&!acp)fail(503,'当前桌面未安装通过验收的 ACP 引擎，不会改用其他模型。');
 if(c.source==='work'&&!work)fail(503,'当前桌面没有已确认的 Work 宿主，不会改用其他模型。');
 if(!['custom','deepseek','agy','work'].includes(c.source)||!c.modelId)fail(422,'请先在连接设置中明确选择已支持的供应商和模型。');
 if(!c.tokenBudget)fail(422,'该连接没有可核验的上下文与输出预算。');
 return c;
}
function fixtureConnections(port){
 if(!Number.isSafeInteger(port)||port<1024||port>65535)throw Error('测试模型需要本次专属环回端口。');
 const id='qa-local-native',leases=new Map();
 const provider=createChatCompletionsProvider({id,capabilities:['text','vision'],toolProtocol:'shared-agent-v1',reasoningField:'reasoning_effort',expectedTerminal:'finish-and-marker',resolveBinding(ref,admission){const a=leases.get(ref);if(!a||admission&&(!isDeepStrictEqual(a.scope,admission.scope)||admission.modelId!==a.modelId))fail(403,'本轮测试连接不再有效。');
   return {baseUrl:'http://127.0.0.1:'+port+'/v1',accountId:'isolated-qa',credentialRevision:'no-secret',allowedModels:[a.modelId],requestParams:a.requestParams,assertCurrent:a.assertCurrent};}});
 return {get:k=>k===id?provider:null,allocate(a){const accountRef=crypto.randomUUID();leases.set(accountRef,a);return {providerId:id,accountRef,release:()=>leases.delete(accountRef)};}};
}
export function createOwnedNativeTurns(repository,{synthetic=true,loopbackPort=null,acp=null,work=null,toolsLink=null}={}){
 const trusted=repository.trusted;if(!trusted||!repository.writes)throw Error('必须先确认当前安装的写入权限。');
 if(!synthetic&&loopbackPort!==null)throw Error('正式资料不能绑定合成服务。');
 const http=synthetic?(loopbackPort!==null?fixtureConnections(loopbackPort):null):createNativeConnections({dataRoot:trusted.dataRoot,synthetic:false});
 const connections=http||acp||work?withNativeAcpLink(http,acp,work):null;
 const active=new Map(),key=b=>JSON.stringify([b.groupId??null,b.roleId,b.historyId,b.requestId]);
 const cancel=b=>{const a=active.get(key(b));a?.abort();return {cancelled:!!a};};
 async function execute(body,emit){
   if(!connections)fail(503,'合成资料未配置专属测试模型，不读取真实账号。');
   const k=key(body);if(active.has(k))fail(409,'此请求正在执行，不重复调用模型。');
   const grouped=body.groupId!==undefined;if(!grouped&&body.groupRevision!==undefined)fail(400,'单角色请求不能包含群资料版本。');
   const prepared=grouped?prepareNativeGroupTurn(trusted.dataRoot,body):repository.writes.prepareTurn(body);if(prepared.replay)return {...prepared.replay,roleId:body.roleId,historyId:body.historyId,...(grouped?{groupId:body.groupId}:{})};
   const scope={channel:'web',accountId:'default-user',conversationId:body.historyId.slice(0,-6),roleId:body.roleId,actorId:grouped?'group:'+body.groupId:body.roleId};
   const settings=trusted.settings(),stamp=sha(JSON.stringify(settings)),config=selected(settings,acp,work),persona=grouped?null:repository.person();
   if(!grouped&&![0,9].includes(persona.values.position))fail(422,'当前人设使用了尚未验证的聊天深度或作者注释位置，未请求模型。');
   const controller=new AbortController();let lease,toolPort;
   const stat=p=>{const s=fs.lstatSync(p,{bigint:true});return [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':');},settingsFile=path.join(trusted.dataRoot,'settings.json');
   const files=[prepared.file,settingsFile,...(grouped?[prepared.group.index]:[])],stamps=files.map(stat);
   expectSnapshot(prepared.file,body.revision);if(sha(JSON.stringify(trusted.settings()))!==stamp)fail(409,'模型或人设在打开时改变，请重试。');
   const assertCurrent=()=>{controller.signal.throwIfAborted();if(!files.every((f,i)=>stat(f)===stamps[i]))fail(409,'生成期间聊天、设置或人设发生变化，未写入旧上下文。');};
   active.set(k,controller);
   try{
     const vision=selectNativeVision(prepared.history,prepared.images||[]),manual=isCompactionCommand(body.userText),permissions=nativeTurnToolConfig(config);if(vision.images.length&&manual)fail(422,'压缩口令不能与当前图片混用，原图片未写入。');
     lease=connections.allocate({scope,...config,requestParams:config.params,assertCurrent});const {providerId,accountRef}=lease,provider=connections.get(providerId);
     if(vision.hasVision&&provider?.supportsImages!==true)fail(422,'已选模型不支持视觉消息，未改用其他模型或丢弃图片。');
     if(!manual&&nativeToolsEnabled(permissions)&&(!toolsLink||!provider?.describe?.().capabilities?.includes('tavern-tools-v1')))fail(422,'已选模型或本次安装未通过共享工具能力，不会偷偷关闭工具或改模型。');
     const compact=await prepareWebCompaction({profileRoot:trusted.dataRoot,scope,groupId:grouped?body.groupId:null,historyId:body.historyId,history:prepared.history,connections,config,requestId:body.requestId,revision:body.revision,userText:body.userText,assertCurrent,signal:controller.signal});
     if(compact.manual){emit({type:'delta',delta:compact.text,text:compact.text});return {roleId:body.roleId,historyId:body.historyId,revision:body.revision,...(grouped?{groupId:body.groupId}:{}),text:compact.text,compaction:compact.compaction,replayed:compact.replayed===true,synthetic,modelId:config.modelId};}
     if(nativeToolsEnabled(permissions))toolPort=await toolsLink.allocate({scope,requestId:body.requestId,config:permissions,assertCurrent,signal:controller.signal});
     const selectedHistory=compact.history===prepared.history?vision.history:compact.history;
     const meta=prepared.snapshot.rows[0]?.chat_metadata||{},wi=settings.world_info_settings||{},legacy=wi.world_info||settings.world_info||{};
     const books=grouped?[]:Array.isArray(settings.world_info)?settings.world_info:typeof settings.world_info==='string'&&settings.world_info?[settings.world_info]:(legacy.globalSelect||[]);
     if(!Array.isArray(books)||books.some(x=>typeof x!=='string'))fail(422,'账号绑定的全局世界书格式尚未识别。');
     const assemble=createNativeTurnAssembler({resolveProfile:()=>({format:'frost-native-v1',scope,providerId,modelId:config.modelId,effort:config.effort,roleFile:body.roleId,
       dataRoot:trusted.dataRoot,storageRoot:trusted.storageRoot,userName:grouped?'群聊用户':settings.username,tokenBudget:config.tokenBudget,assertCurrent,
       ...(!/^gpt[-.]/i.test(config.modelId)?{budgetMode:'portable-native-v1'}:{}),
       ...(grouped?{webGroupApproved:true,groupName:prepared.group.group.name||body.groupId,groupNames:prepared.group.group.members.map(id=>trusted.roleData(id).data.name+' ('+id+')'),isGroup:true}:{}),
       memoryPolicy:{mode:'fixed-st',includeOwner:false,...(grouped?{webGroupId:body.groupId}:{})},memoryStore:createNativeScopedMemory({profileRoot:trusted.dataRoot,storageRoot:trusted.storageRoot,roleId:body.roleId,chatId:scope.conversationId,groupId:grouped?body.groupId:null}),
       loreScanHistory:prepared.history,loreClock:{persistWithTurn:true,requestId:body.requestId,prior:prepared.snapshot.rows.findLast(row=>row.extra?.frost_native_lore&&(!grouped||row.extra?.frost_native_group?.roleId===body.roleId))?.extra.frost_native_lore??null},
       ...(persona?.values.position===0?{persona:{description:persona.values.description}}:{}),
       worldBindings:{global:books,persona:grouped?'':settings.power_user?.persona_description_lorebook||persona?.lorebook||'',chat:meta.world_info||'',strategy:wi.world_info_character_strategy??0},
       dialogueMarkerEnabled:true,newChatSeparator:config.exampleSeparator,systemPrompt:[config.systemPrompt,toolPort?.catalog().policy].filter(Boolean).join('\n\n'),...(config.systemTemplate?{systemTemplate:config.systemTemplate}:{})
     })});
     let saved;const service=createConversationService({tavernAdapter:{assemblePrompt:assemble},chatProviders:connections,
       persistTurn:async r=>{assertCurrent();if(r.requestId!==body.requestId||r.modelId!==config.modelId||!isDeepStrictEqual(r.scope,scope)||!toolPort&&r.output.some(x=>x.type!=='text'))fail(409,'返回的角色、模型或消息种类与本轮不一致。');
          const output=toolPort?await toolPort.confirm(r.output):r.output;assertCurrent();const artifacts=output.filter(x=>x.type!=='text');if(artifacts.some(x=>!['image','audio'].includes(x.type)))fail(409,'工具回执类别未验证。');
          const receipt={...body,images:vision.images,artifacts,assistantText:r.text,modelId:config.modelId,loreState:r.loreState};
          saved=grouped?commitNativeGroupTurn(trusted.dataRoot,{...receipt,roleName:trusted.roleData(body.roleId).data.name}):repository.writes.appendTurn(receipt);},deliverTurn:async()=>{}});
     const r=await service.executeTurn({requestId:body.requestId,scope,kind:grouped?'group':'private',userText:body.userText,history:selectedHistory,providerId,accountRef,modelId:config.modelId,effort:config.effort,
       signal:controller.signal,webSearch:!!toolPort&&permissions.webSearch,allowOwnerMemory:false,images:vision.images,...(toolPort?{metadata:{toolPort}}:{}),onChunk:(delta,text)=>emit({type:'delta',delta,text})});
     if(!saved)fail(500,'未收到持久化回执。');return {...saved,text:r.text,synthetic,modelId:config.modelId,...(vision.omitted?{historyVisionOmitted:vision.omitted}:{}),...(compact.compaction?{compaction:compact.compaction}:{})};
   }finally{toolPort?.release();lease?.release();active.delete(k);}
 }
 const drawingWriter=createOwnedNativeDrawingWriter({trusted,connections,select:s=>selected(s,acp,work),synthetic});
 return {execute,cancel,drawingWriter,available:!!connections};
}

