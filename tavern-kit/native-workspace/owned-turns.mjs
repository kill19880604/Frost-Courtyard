// One server-selected native Web turn for the current account, role, and original chat.
// Isolated synthetic hosts can supply only the dedicated loopback transport, never an account or secret.
import {prepareNativeGroupTurn,commitNativeGroupTurn,commitNativeGroupRegeneration,commitNativeGroupContinuation} from './session-writes.mjs';
import {prepareWebCompaction,isCompactionCommand} from './web-compaction.mjs';
import {selectNativeVision} from './native-vision-turn.mjs';
import {nativeTurnToolConfig,nativeToolsEnabled,nativeDirectImageConfig} from '../adapters/native-web-tool-link.mjs';
import {createOwnedNativeDrawingWriter} from './drawing-writer.mjs';
import {withNativeAcpLink} from '../adapters/native-acp-link.mjs';
import {isDeepStrictEqual} from 'node:util';import {createHash} from 'node:crypto';import path from 'node:path';import fs from 'node:fs';
import {readNativeSelection,createNativeSettings} from './native-settings.mjs';
import {assertNativeWebGroup} from './group-boundary.mjs';
import {parseNativeChatDrawingCommand,nativeChatImageEngine,nativeChatDrawingDescription} from '../../extensions/courtyard-workspace/native-chat-drawing-command.js';
import {resolveNativePersonaNote} from './persona-note.mjs';
import {readNativeGlobalWorldBindings,readNativeActivePersonaWorldBinding,readNativeWorldOptions,readNativeWorldScanTexts} from './world-bindings.mjs';
import {readNativePresets,presetWorkspaceFile,resolveNativePresetSettings} from './preset-config.mjs';
import {createNativeScopedMemory} from './memory-scope.mjs';
import {createConversationService} from '../core/conversation.mjs';
import {createNativeTurnAssembler} from '../adapters/native-turn-profile.mjs';
import {createNativeConnections} from '../adapters/native-connections.mjs';
import {createChatCompletionsProvider} from '../adapters/openai-compatible-provider.mjs';
import {expectSnapshot} from '../core/session-repository.mjs';
import {createTemporaryTurns} from './temporary-turns.mjs';
const fail=(status,message)=>{throw Object.assign(Error(message),{status,statusCode:status,code:'native-turn'});};
const sha=s=>createHash('sha256').update(s).digest('hex');
function selected(settings,acp,work,chosen=readNativeSelection(settings)){
 const c=chosen;if(c.source==='agy'&&!acp)fail(503,'当前桌面未安装通过验收的 ACP 引擎，不会改用其他模型。');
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
export function createOwnedNativeTurns(repository,{synthetic=true,loopbackPort=null,acp=null,work=null,toolsLink=null,memoryDocsLink=null}={}){
 const trusted=repository.trusted;if(!trusted||!repository.writes)throw Error('必须先确认当前安装的写入权限。');
 if(!synthetic&&loopbackPort!==null)throw Error('正式资料不能绑定合成服务。');
 const http=synthetic?(loopbackPort!==null?fixtureConnections(loopbackPort):null):createNativeConnections({dataRoot:trusted.dataRoot,synthetic:false});
 const connections=http||acp||work?withNativeAcpLink(http,acp,work):null;
 const active=new Map(),key=b=>JSON.stringify([b.groupId??null,b.roleId,b.historyId,b.requestId]);
 const cancel=b=>{const a=active.get(key(b));a?.abort();return {cancelled:!!a};};
 async function checkConnection({settingsRevision,confirmed}={}){
   if(confirmed!==true||!/^[a-f0-9]{64}$/.test(settingsRevision||''))fail(400,'连接检查必须明确选择当前保存版本。');
   const file=path.join(trusted.dataRoot,'settings.json'),assertCurrent=()=>{if(sha(fs.readFileSync(file))!==settingsRevision)fail(409,'保存的模型连接已改变，未继续检查旧连接。');};assertCurrent();const config=readNativeSelection(trusted.settings());
   if(!['custom','deepseek'].includes(config.source)||!config.modelId)fail(400,'只有当前已保存的兼容或 DeepSeek 模型可从此入口检查。');
   if(synthetic)return {synthetic:true,modelId:config.modelId,source:config.source,state:'synthetic-disabled',callability:'unprobed'};
   const scope={channel:'web',accountId:'default-user',roleId:'connection-check.png',conversationId:'connection-check',actorId:'connection-check.png'},signal=AbortSignal.timeout(15000),lease=connections?.allocate({scope,source:config.source,modelId:config.modelId,assertCurrent});if(!lease)fail(503,'原连接尚未取得本机授权。');
   try{const provider=connections.get(lease.providerId),observed=await provider.checkAvailability(lease.accountRef,'connection',{signal});assertCurrent();const listed=Array.isArray(observed?.models)&&observed.models.some(m=>m.id===config.modelId);return {synthetic:false,source:config.source,modelId:config.modelId,state:observed?.ok===true?listed?'model-directory-confirmed':'model-unlisted':'not-confirmed',callability:'unprobed'};}finally{lease.release();}
 }
 async function execute(body,emit){
   const continuing=body.continueLine!==undefined;
   const command=body.regenerateLine===undefined&&!continuing?parseNativeChatDrawingCommand(body.userText):null;
   if(command?.kind==='invalid')fail(400,'仅保留旧霜庭的 /sd last|you|face|background 或 /icw anima-preview.json|anima-quality.json；没有发送普通模型。');
   if(command?.kind==='mode'){
     if(body.images!==undefined&&(!Array.isArray(body.images)||body.images.length)||body.citationToken!==undefined||(!body.groupId&&body.groupRevision!==undefined))fail(422,'绘图档位命令不能混入当前附件、引用或他人范围。');
     if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(body.requestId||''))fail(400,'绘图档位操作编号无效。');
     const grouped=body.groupId!==undefined,g=grouped?assertNativeWebGroup(trusted.dataRoot,{groupId:body.groupId,groupRevision:body.groupRevision,conversationId:body.historyId.slice(0,-6),roleId:body.roleId}):null,f=g?g.file:trusted.historyFile(body.roleId,body.historyId);g?.assertCurrent();expectSnapshot(f,body.revision);
     const settings=createNativeSettings({settingsFile:()=>path.join(trusted.dataRoot,'settings.json')}),snap=settings('settings-read');expectSnapshot(f,body.revision);g?.assertCurrent();
     const saved=settings('settings-save',{revision:snap.revision,section:'chatMedia',patch:{chatImageMode:command.mode}}),text='已选择聊天配图'+(command.mode==='quality'?'精画':'快速')+'档；没有发消息、启用自动工具或启动绘图。';
     emit({type:'delta',delta:text,text});return {roleId:body.roleId,historyId:body.historyId,revision:body.revision,...(grouped?{groupId:body.groupId}:{}),text,command:'drawing-mode',modelId:saved.modelId,synthetic};
   }
   if(!connections)fail(503,'合成资料未配置专属测试模型，不读取真实账号。');
   const k=key(body);if(active.has(k))fail(409,'此请求正在执行，不重复调用模型。');
   const grouped=body.groupId!==undefined;if(!grouped&&body.groupRevision!==undefined)fail(400,'单角色请求不能包含群资料版本。');
   const regenerate=body.regenerateLine!==undefined,prepared=grouped?prepareNativeGroupTurn(trusted.dataRoot,body):repository.writes.prepareTurn(body);if(prepared.replay)return {...prepared.replay,roleId:body.roleId,historyId:body.historyId,...(grouped?{groupId:body.groupId}:{}),...(regenerate?{regenerated:true}:{})};
   const userText=regenerate||continuing?prepared.userText:body.userText;
   const scope={channel:'web',accountId:'default-user',conversationId:body.historyId.slice(0,-6),roleId:body.roleId,actorId:grouped?'group:'+body.groupId:body.roleId};
   const settings=trusted.settings(),stamp=sha(JSON.stringify(settings)),presetFile=presetWorkspaceFile(trusted.storageRoot),presetDoc=readNativePresets(presetFile,scope.roleId);
   if(body.turnPresetId!==undefined&&body.turnPresetRevision!==presetDoc.revision||body.turnPresetId===undefined&&body.turnPresetRevision!==undefined)fail(409,'本次角色预设已改变或未提供同一版本。');
   const resolvedPreset=resolveNativePresetSettings({settings,presets:presetDoc.presets,scope,turnPresetId:body.turnPresetId}),config=selected(settings,acp,work,{...resolvedPreset.selection,...(body.turnPresetId?{presetId:body.turnPresetId}:{})}),persona=repository.person({meta:prepared.snapshot.rows[0]?.chat_metadata??{},target:grouped?{type:'group',id:body.groupId}:{type:'character',id:body.roleId},selection:body.personaSelection});
   const agyOwnerRecall=config.source==='agy'&&!grouped;
   const nativePersona=grouped?{}:resolveNativePersonaNote({persona,meta:prepared.snapshot.rows[0]?.chat_metadata??{},settings,roleId:body.roleId,userMessages:prepared.snapshot.rows.slice(1).filter(r=>r.is_user===true).length+(regenerate||continuing?0:1)});
   const controller=new AbortController();let lease,toolPort;
   const stat=p=>{const s=fs.lstatSync(p,{bigint:true});return [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':');},settingsFile=path.join(trusted.dataRoot,'settings.json');
   const files=[prepared.file,settingsFile,...(grouped?[prepared.group.index]:[])],stamps=files.map(stat);
   expectSnapshot(prepared.file,body.revision);if(sha(JSON.stringify(trusted.settings()))!==stamp)fail(409,'模型或人设在打开时改变，请重试。');
   const presetStat=()=>{const st=fs.lstatSync(presetFile,{throwIfNoEntry:false,bigint:true});return st?[st.dev,st.ino,st.size,st.mtimeNs,st.ctimeNs].join(':'):'missing';};let lastPresetStat=presetStat();
   const assertCurrent=()=>{controller.signal.throwIfAborted();if(!files.every((f,i)=>stat(f)===stamps[i]))fail(409,'生成期间聊天、设置或人设发生变化，未写入旧上下文。');const p=presetStat();if(lastPresetStat!==p){if(readNativePresets(presetFile,scope.roleId).revision!==presetDoc.revision)fail(409,'当前角色的预设已更新；未写入旧模型结果。');lastPresetStat=p;}};
   if(readNativePresets(presetFile,scope.roleId).revision!==presetDoc.revision)fail(409,'生成准备期间角色预设已变化。');
   active.set(k,controller);
   try{
     if(command?.kind==='draw'&&(!command.natural||nativeTurnToolConfig(config).imageMode==='off')){
       if(body.citationToken!==undefined||prepared.images?.length)fail(422,'明确配图命令不能与尚未处理的资料引用或识图输入混用；未发送模型。');
       if(command.natural&&/mossyume|anima\s*3\.8\s*b|krea\s*2/i.test(command.description))fail(422,'聊天固定使用旧 Anima 2B；指定的大模型请在绘图工作台使用，没有替换模型。');
       const mode=command.mode||config.chatImageMode;if(!mode||!nativeChatImageEngine(mode))fail(422,'请先选择聊天配图「快速」或「精画」，可用 /icw anima-preview.json 或 /icw anima-quality.json。');
       if(!toolsLink)fail(503,'本机同一运行代次的受管配图工具尚未就绪；没有转发普通对话。');
       assertCurrent();const directConfig=nativeDirectImageConfig(mode),role=trusted.roleData(body.roleId).data,description=nativeChatDrawingDescription(command,{role,rows:prepared.snapshot.rows});
       toolPort=await toolsLink.allocate({scope,requestId:body.requestId,config:directConfig,directImageMode:mode,...(config.presetId?{presetId:config.presetId}:{}),assertCurrent,signal:controller.signal});
       const call=(name,args,suffix)=>toolPort.invoke({name,arguments:args,callId:body.requestId+'-'+suffix,signal:controller.signal});
       await call('tavern_plan',{steps:['image'],goal:description.slice(0,300)},'direct-plan');assertCurrent();
       const presetScope={roleId:body.roleId,historyId:body.historyId,revision:body.revision,...(grouped?{groupId:body.groupId,groupRevision:body.groupRevision}:{}),...(body.turnPresetId?{turnPresetId:body.turnPresetId,turnPresetRevision:body.turnPresetRevision}:{})};
       const note='正在使用当前选择的模型编写本次配图提示词…';emit({type:'delta',delta:note,text:note});
       const written=await drawingWriter({requestId:body.requestId,engine:nativeChatImageEngine(mode),description,expected:{source:config.source,modelId:config.modelId,effort:config.effort,settingsRevision:sha(fs.readFileSync(settingsFile)),presetScope,presetRevision:presetDoc.revision},signal:controller.signal});assertCurrent();
       if(written.blockingIssues?.length||typeof written.prompt!=='string'||!written.prompt.trim()||written.prompt.length>4000)fail(422,'写词结果未通过本地工作流检查或超过原聊天提示词上限，未生成配图。');
       await call('tavern_image',{prompt:written.prompt,mode,width:null,height:null,seed:null},'direct-image');assertCurrent();
       const output=await toolPort.confirm([]),artifacts=output.filter(x=>x.type!=='text');assertCurrent();if(artifacts.length!==1||artifacts[0].type!=='image')fail(409,'本轮明确配图没有唯一可信原件，未写入聊天。');
       const receipt={...body,...(persona?{personaName:persona.name}:{}),images:[],artifacts,assistantText:'',modelId:config.modelId};
       const saved=grouped?commitNativeGroupTurn(trusted.dataRoot,{...receipt,roleName:role.name}):repository.writes.appendTurn(receipt);
       return {...saved,text:'',synthetic,modelId:config.modelId,command:'drawing-image'};
     }
     // Original Frost search.js interceptSearch excludes type=continue.
     // The account preference is retained; continuing does not replay tools.
     const vision=selectNativeVision(prepared.history,prepared.images||[]),manual=!regenerate&&!continuing&&isCompactionCommand(userText),permissions=continuing?{webSearch:false,imageMode:'off',voiceMode:'off'}:nativeTurnToolConfig(config);if(vision.images.length&&manual)fail(422,'压缩口令不能与当前图片混用，原图片未写入。');
     if(regenerate&&(nativeToolsEnabled(permissions)||isCompactionCommand(userText)))fail(422,'请先关闭会话工具；不重放有外部效果的工具或压缩指令。');
     let citationReference=null;if(body.citationToken!==undefined){if(regenerate||manual||typeof memoryDocsLink?.consumeCitation!=='function')fail(422,'本轮没有明确资料引用许可；不自动引用或重放。');assertCurrent();const cited=await memoryDocsLink.consumeCitation({scope:{kind:'session',roleId:body.roleId,historyId:body.historyId,...(grouped?{groupId:body.groupId,groupRevision:body.groupRevision}:{})},historyRevision:body.revision,token:body.citationToken,requestId:body.requestId});assertCurrent();if(typeof cited?.promptText!=='string'||!cited.promptText.trim()||cited.promptText.length>6000)fail(422,'资料引用没有可靠的受限文本回执。');citationReference=cited.promptText;}
     lease=connections.allocate({scope,...config,requestParams:config.params,assertCurrent});const {providerId,accountRef}=lease,provider=connections.get(providerId);
     if(vision.hasVision&&provider?.supportsImages!==true)fail(422,'已选模型不支持视觉消息，未改用其他模型或丢弃图片。');
     if(!manual&&nativeToolsEnabled(permissions)&&(!toolsLink||!provider?.describe?.().capabilities?.includes('tavern-tools-v1')))fail(422,'已选模型或本次安装未通过共享工具能力，不会偷偷关闭工具或改模型。');
     const compact=regenerate||continuing?{history:prepared.history}:await prepareWebCompaction({profileRoot:trusted.dataRoot,scope,groupId:grouped?body.groupId:null,historyId:body.historyId,history:prepared.history,connections,config,requestId:body.requestId,revision:body.revision,userText,assertCurrent,signal:controller.signal});
     if(compact.manual){emit({type:'delta',delta:compact.text,text:compact.text});return {roleId:body.roleId,historyId:body.historyId,revision:body.revision,...(grouped?{groupId:body.groupId}:{}),text:compact.text,compaction:compact.compaction,replayed:compact.replayed===true,synthetic,modelId:config.modelId};}
     if(nativeToolsEnabled(permissions))toolPort=await toolsLink.allocate({scope,requestId:body.requestId,config:permissions,...(config.presetId?{presetId:config.presetId}:{}),assertCurrent,signal:controller.signal});
     const selectedHistory=compact.history===prepared.history?vision.history:compact.history;
     const meta=prepared.snapshot.rows[0]?.chat_metadata||{},wi=readNativeWorldOptions(settings),books=readNativeGlobalWorldBindings(settings);
      const oldPrompts=Array.isArray(settings.oai_settings?.prompts)?settings.oai_settings.prompts:[],mainRule=oldPrompts.find(x=>x?.identifier==='main'),postRule=oldPrompts.find(x=>x?.identifier==='jailbreak');
      const postOrder=settings.oai_settings?.prompt_order?.find?.(x=>x?.character_id===100001)?.order?.find?.(x=>x?.identifier==='jailbreak');
      const webRoleInstructions={preferSystem:config.appearance?.prefer_character_prompt!==false,preferPost:config.appearance?.prefer_character_jailbreak!==false,forbidSystem:mainRule?.forbid_overrides===true,forbidPost:postRule?.forbid_overrides===true,postEnabled:postOrder?.enabled!==false,
       chatMain:typeof meta.system_prompt==='string'?meta.system_prompt:'',mainOriginal:Object.hasOwn(settings.oai_settings??{},'main_prompt')||config.systemPrompt?config.systemPrompt||'':typeof mainRule?.content==='string'?mainRule.content:nativePersona.authorNote?.relativeMain?.mainText||'',postOriginal:typeof postRule?.content==='string'?postRule.content:typeof settings.oai_settings?.jailbreak==='string'?settings.oai_settings.jailbreak:'',supplement:toolPort?.catalog().policy||''};
     const personaWorld=grouped?'':persona.id===settings.user_avatar?readNativeActivePersonaWorldBinding(settings,persona.lorebook):readNativeActivePersonaWorldBinding({},persona.lorebook);
     const assemble=createNativeTurnAssembler({resolveProfile:()=>({format:'frost-native-v1',scope,providerId,modelId:config.modelId,effort:config.effort,roleFile:body.roleId,
       dataRoot:trusted.dataRoot,storageRoot:trusted.storageRoot,userName:grouped?'群聊用户':persona.name,tokenBudget:config.tokenBudget,assertCurrent,
       ...(!/^gpt[-.]/i.test(config.modelId)?{budgetMode:'portable-native-v1'}:{}),
       ...(grouped?{webGroupApproved:true,webGroupGlobalApproved:true,...(persona?{webGroupPersona:{accountId:scope.accountId,groupId:body.groupId,avatarId:persona.id,name:persona.name,description:persona.values.position===9?'':persona.values.description}}:{}),groupName:prepared.group.group.name||body.groupId,groupNames:prepared.group.group.members.map(id=>trusted.roleData(id).data.name+' ('+id+')'),isGroup:true}:{}),
       allowOwnerMemory:agyOwnerRecall,memoryPolicy:{mode:agyOwnerRecall?'agy-recalled':'fixed-st',includeOwner:agyOwnerRecall,...(grouped?{webGroupId:body.groupId}:{})},memoryStore:createNativeScopedMemory({profileRoot:trusted.dataRoot,storageRoot:trusted.storageRoot,roleId:body.roleId,chatId:scope.conversationId,groupId:grouped?body.groupId:null,includeOwner:agyOwnerRecall}),
       generationTrigger:continuing?'continue':regenerate?'regenerate':'normal',characterTags:Array.isArray(settings.tag_map?.[body.roleId])?settings.tag_map[body.roleId]:[],loreOptions:wi,loreScanTexts:readNativeWorldScanTexts(prepared.snapshot.rows,{regenerateLine:body.regenerateLine,continuing,userName:grouped?'群聊用户':persona.name,userText,includeNames:wi.includeNames}),loreScanHistory:prepared.history,loreClock:{persistWithTurn:true,requestId:body.requestId,prior:(regenerate?prepared.snapshot.rows.slice(0,-1):prepared.snapshot.rows).findLast(row=>row.extra?.frost_native_lore&&(!grouped||row.extra?.frost_native_group?.roleId===body.roleId))?.extra.frost_native_lore??null},
       ...(citationReference?{citationReference}:{}),...nativePersona,...(nativePersona.authorNote?.relativeMain&&toolPort?.catalog().policy?{authorNote:{...nativePersona.authorNote,relativeMain:{...nativePersona.authorNote.relativeMain,additionalSystemPrompt:toolPort.catalog().policy}}}:{}),
       worldBindings:{global:books,persona:personaWorld,chat:meta.world_info||'',strategy:wi.strategy},
       dialogueMarkerEnabled:true,newChatSeparator:config.exampleSeparator,webRoleInstructions,systemPrompt:[config.systemPrompt,toolPort?.catalog().policy].filter(Boolean).join('\n\n'),...(config.systemTemplate?{systemTemplate:config.systemTemplate}:{})
     })});
     let saved;const service=createConversationService({tavernAdapter:{assemblePrompt:assemble},chatProviders:connections,
       persistTurn:async r=>{assertCurrent();if(r.requestId!==body.requestId||r.modelId!==config.modelId||!isDeepStrictEqual(r.scope,scope)||!toolPort&&r.output.some(x=>x.type!=='text'))fail(409,'返回的角色、模型或消息种类与本轮不一致。');
          const output=toolPort?await toolPort.confirm(r.output):r.output;assertCurrent();const artifacts=output.filter(x=>x.type!=='text');if(artifacts.some(x=>!['image','audio'].includes(x.type)))fail(409,'工具回执类别未验证。');
          const receipt={...body,...(persona?{personaName:persona.name}:{}),images:vision.images,artifacts,assistantText:r.text,modelId:config.modelId,loreState:r.loreState};
          saved=continuing?(grouped?commitNativeGroupContinuation(trusted.dataRoot,receipt):repository.writes.appendContinuation(receipt)):regenerate?(grouped?commitNativeGroupRegeneration(trusted.dataRoot,receipt):repository.writes.appendRegeneration(receipt)):(grouped?commitNativeGroupTurn(trusted.dataRoot,{...receipt,roleName:trusted.roleData(body.roleId).data.name}):repository.writes.appendTurn(receipt));},deliverTurn:async()=>{}});
     const r=await service.executeTurn({requestId:body.requestId,scope,kind:grouped?'group':'private',userText,history:selectedHistory,providerId,accountRef,modelId:config.modelId,effort:config.effort,
       signal:controller.signal,webSearch:!!toolPort&&permissions.webSearch,allowOwnerMemory:agyOwnerRecall,images:vision.images,...(toolPort?{metadata:{toolPort}}:{}),onChunk:(delta,text)=>emit({type:'delta',delta,text})});
     if(!saved)fail(500,'未收到持久化回执。');return {...saved,text:continuing?saved.text:r.text,synthetic,modelId:config.modelId,...(r.loreOverflow?{loreOverflow:true}:{}),...(vision.omitted?{historyVisionOmitted:vision.omitted}:{}),...(compact.compaction?{compaction:compact.compaction}:{})};
   }finally{toolPort?.release();lease?.release();active.delete(k);}
 }
 const drawingWriter=createOwnedNativeDrawingWriter({trusted,connections,select:(s,chosen)=>selected(s,acp,work,chosen),synthetic});
 const temporaryTurns=createTemporaryTurns({trusted,connections,synthetic,selectConfig:s=>selected(s,acp,work)});
 return {execute,cancel,drawingWriter,checkConnection,temporaryTurns,available:!!connections};
}

