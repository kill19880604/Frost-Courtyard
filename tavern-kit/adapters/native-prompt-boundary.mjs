import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {importCard} from '../characters/card.mjs';
import {validateScope} from '../core/contracts.mjs';
import {createWorldbookRepository} from '../core/worldbook-repository.mjs';
import {loadBoundWorldbookEntries} from '../core/worldbook-bindings.mjs';
import {createGuardedPromptAssembler,compilePromptPlan} from '../core/prompt-compiler.mjs';
import {loadNativeLoreState,nativeLoreRng} from './native-lore-clock.mjs';
import {readRoleAuxBindings} from '../core/role-world-bindings.mjs';
import {convertCharacterBook} from './frozen-lore-1_19/embedded-card-book.mjs';
import {evaluateFrozenWorldInfo} from './frozen-lore-1_19/index.mjs';
import {resolveS0RoleDataDirectories} from '../core/s0-role-data-roots.mjs';
import {captureNativeMemory} from './native-memory-plan.mjs';

const reject=(message,code='unsupported_prompt')=>Object.assign(Error(message),{code,statusCode:code==='scope_mismatch'?403:422});
const require=(x,m,c)=>{if(!x)throw reject(m,c);};
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const boundedInteger=x=>Number.isSafeInteger(x)&&x>=0;
const text=x=>x==null?'':typeof x==='string'?x:(()=>{throw reject('角色或模板文本格式未验证。');})();
const canon=(dir,type)=>{require(typeof dir==='string'&&path.isAbsolute(dir),'宿主资料目录缺失。');const p=path.resolve(dir),st=fs.lstatSync(p,{throwIfNoEntry:false});require(st&&!st.isSymbolicLink()&&same(fs.realpathSync.native(p),p)&&(type==='dir'?st.isDirectory():st.isFile()),'资料目录或角色文件不可通过链接读取。');return p;};

function roleSnapshot(profile,scope,owned=false){
 const dir=canon(profile.roleDir,'dir');
 const expected=scope.channel==='qq'?scope.conversationId+'.png':scope.roleId;
 require(typeof expected==='string' && path.basename(expected)===expected && /\.(png|json)$/i.test(expected) && !/[:/\\]/.test(expected),'角色文件标识无效。');
 require(profile.roleFile===expected,'角色快照并非当前绑定。','scope_mismatch');
 const file=canon(path.join(dir,expected),'file'),bytes=fs.readFileSync(file);
 require(bytes.length<=12*1024*1024,'角色卡超过已验收大小。');
 const parsed=importCard(bytes), d=parsed.card.data||parsed.card;
 require(parsed.editable && parsed.version!=='unknown' && typeof d.name==='string' && d.name.trim(),'角色卡结构未取得保真验证。');
 require(owned||!text(d.post_history_instructions).trim(),'角色的 post-history 系统注入尚未通过此试点。');
 require(owned||!(d.character_book && Object.keys(d.character_book.entries||{}).length),'角色内嵌世界书尚需单独保真映射。');
 const ext=d.extensions||{};
 require(Object.keys(ext).every(k=>['world','talkativeness','fav'].includes(k)||k==='depth_prompt'&&(owned||!ext[k]?.prompt)||owned&&['github_repo','source','tags'].includes(k)),'角色有未取得冻结对照的扩展字段。');
 const name=d.name;
 const promptBlock=[['角色名',name],['角色系统指令',owned&&scope.channel==='web'&&profile.webRoleInstructions!==undefined?'':text(d.system_prompt)],['角色设定',text(d.description)],['性格',text(d.personality)],['场景',text(d.scenario)]].filter(([,v])=>v).map(([k,v])=>`【${k}】\n${v}`).join('\n\n');
 return {character:{id:scope.roleId,name,promptBlock,description:text(d.description),personality:text(d.personality),scenario:text(d.scenario)},raw:d,revision:createHash('sha256').update(bytes).digest('hex'),assertUnchanged:()=>{require(createHash('sha256').update(fs.readFileSync(canon(file,'file'))).digest('hex')===createHash('sha256').update(bytes).digest('hex'),'角色快照在冷对照期间发生变化。');}};
}
// The original Web account switches govern the card override of its selected
// main and post-history text, rather than force a second unconditional card prompt.
// The trusted Web host supplies only pinned settings and history metadata; card
// text is read exactly once by roleSnapshot. QQ/frozen comparison never inherit it.
export function applyOwnedWebRoleInstructions(policy,card){
 const replaceOriginal=(value,original)=>text(value).replace(/\{\{\s*original\s*\}\}/gi,()=>text(original));
 const mainCard=(text(policy.chatMain).trim()||text(card.system_prompt).trim());
 const postCard=text(card.post_history_instructions).trim();
 const mainOverridden=Boolean(policy.preferSystem&&!policy.forbidSystem&&mainCard);
 const main=mainOverridden?replaceOriginal(mainCard,policy.mainOriginal):text(policy.mainOriginal);
 const post=policy.postEnabled===false?'':policy.preferPost&&!policy.forbidPost&&postCard?replaceOriginal(postCard,policy.postOriginal):text(policy.postOriginal);
 return {main,post,mainOverridden,supplement:text(policy.supplement)};
}
async function captureProfile(profile,args,{owned=false}={}){
 const scope=validateScope(args.scope);require(profile && isDeepStrictEqual(validateScope(profile.scope),scope),'宿主资料与当前账号/角色/会话不匹配。','scope_mismatch');
 require(typeof profile.assertCurrent==='function' && profile.modelId===args.modelId && profile.providerId===args.providerId && (profile.effort||'auto')===(args.effort||'auto'),'模型、档位、账号资料尚未固定。','scope_mismatch');
 profile.assertCurrent();
 require(owned?profile.format==='frost-native-v1':profile.format==='st-1.19-openai' && profile.independentlyVerified===true,'未核准的系统模板或原执行端语义。');
 require(typeof profile.userName==='string'&&profile.userName.trim()&&typeof profile.countTokens==='function'&&typeof profile.countMessageTokens==='function'&&typeof profile.countExampleTokens==='function'&&boundedInteger(profile.tokenBudget)&&profile.tokenBudget>0&&boundedInteger(profile.availableExampleTokens),'缺实际模型 tokenizer 或模板预算。');
 if(scope.channel==='qq'){
  require(/^[a-f0-9]{20}$/.test(scope.conversationId)&&scope.accountId&&scope.roleId&&scope.actorId,'QQ 会话未完整验证。','scope_mismatch');
  require(!profile.persona && !profile.allowOwnerMemory && !(profile.memory||[]).some(x=>x.ownerOnly),'QQ 不可读取主人设定或私有记忆。','scope_mismatch');
  if(args.kind==='group')require(profile.qqGroupApproved===true&&profile.includeQQChannelHint===true&&profile.userName==='群成员','QQ 群聊必须明确授权同群成员格式与共享记忆边界。','scope_mismatch');
 }
 const groupWeb=scope.channel==='web'&&args.kind==='group';
 const groupPersona=profile.webGroupPersona;
 if(groupPersona!==undefined)require(groupWeb&&owned&&groupPersona&&Object.keys(groupPersona).length===5&&Object.keys(groupPersona).every(k=>['accountId','groupId','avatarId','name','description'].includes(k))&&groupPersona.accountId===scope.accountId&&groupPersona.groupId===scope.actorId.slice(6)&&typeof groupPersona.avatarId==='string'&&groupPersona.avatarId.length<=255&&groupPersona.avatarId.length>0&&!/[/\\:\x00-\x1f]/.test(groupPersona.avatarId)&&typeof groupPersona.name==='string'&&groupPersona.name.trim()&&groupPersona.name.length<=128&&typeof groupPersona.description==='string'&&groupPersona.description.length<=100000,'人设仅允许当前网页群明确绑定的独立名称与描述。','scope_mismatch');
 if(groupWeb){require(owned&&profile.webGroupApproved===true&&profile.userName==='群聊用户'&&/^group:[a-zA-Z0-9_-]{1,118}$/.test(scope.actorId||'')&&typeof profile.groupName==='string'&&profile.groupName.trim()&&profile.groupName.length<=256&&Array.isArray(profile.groupNames)&&profile.groupNames.length>0&&profile.groupNames.length<=128&&profile.groupNames.every(x=>typeof x==='string'&&x.length>0&&x.length<=256)&&!profile.persona&&!profile.allowOwnerMemory&&!args.allowOwnerMemory&&profile.memoryPolicy?.webGroupId===scope.actorId.slice(6),'网页多人角色群缺少实际群成员、会话与共享记忆授权。','scope_mismatch');}
 else require(!(scope.channel==='web'&&scope.actorId?.startsWith('group:')),'网页多人角色群不得使用独聊模板。','scope_mismatch');
 require(!(profile.memory||[]).length,'记忆必须来自已绑定 WorkspaceStore，不接受调用者提供的裸文本。');
 const privateWeb=owned&&scope.channel==='web'&&!groupWeb;
 if(profile.citationReference!==undefined)require(owned&&scope.channel==='web'&&typeof profile.citationReference==='string'&&profile.citationReference.trim()&&profile.citationReference.length<=6000,'资料引用须是当前网页本轮明确授权的受限正文。','scope_mismatch');
 require(privateWeb||(!profile.personaDepth&&!profile.personaScanDescription&&!profile.authorNoteScan&&!profile.authorNote?.personaContent&&!profile.authorNote?.relativeMain),'人设/作者注不能越过网页独聊身份。','scope_mismatch');
 if(profile.personaDepth)require(privateWeb&&typeof profile.personaDepth.content==='string'&&boundedInteger(profile.personaDepth.depth)&&profile.personaDepth.depth<=9999&&['system','user','assistant'].includes(profile.personaDepth.role),'人设聊天深度格式无效。');
 const allowOwner=scope.channel==='web'&&args.allowOwnerMemory===true&&profile.allowOwnerMemory===true;
 require(!args.allowOwnerMemory||allowOwner&&profile.memoryPolicy?.includeOwner===true,'本轮 owner 记忆授权未核验。','scope_mismatch');
 const resolveRoots=()=>resolveS0RoleDataDirectories({root:profile.dataRoot,characters:profile.roleDir,worlds:profile.worldDir,...(profile.chatDir?{chats:profile.chatDir}:{})},{storageRoot:profile.storageRoot,channel:scope.channel==='qq'?'QQ':'Web',kinds:['characters','worlds',...(profile.chatDir?['chats']:[])]});
 const policy=profile.webRoleInstructions;
 if(policy!==undefined)require(owned&&scope.channel==='web'&&policy&&typeof policy==='object'&&Object.keys(policy).length===9&&['preferSystem','preferPost','forbidSystem','forbidPost','postEnabled'].every(k=>typeof policy[k]==='boolean')&&['chatMain','mainOriginal','postOriginal','supplement'].every(k=>typeof policy[k]==='string'&&policy[k].length<=100000),'角色提示词选择只能来自已固定的网页账号。','scope_mismatch');
 const roots=resolveRoots(),card=roleSnapshot({...profile,roleDir:roots.characters},scope,owned),worldDir=roots.worlds;
 const webInstructions=policy?applyOwnedWebRoleInstructions(policy,card.raw):null;
 const physicalBooks=createWorldbookRepository({directory:worldDir}),bindings=profile.worldBindings||{};
 // A user-editable named book is authoritative. Only a card without one uses
 // its own immutable embedded book; the virtual name never touches disk.
 const embedded=owned&&(!card.raw.extensions?.world)&&card.raw.character_book?.entries?.length?card.raw.character_book:null;
 const virtualName='card:'+scope.roleId;
 if(embedded){const ids=new Set();require(Array.isArray(embedded.entries)&&embedded.entries.length<=8192&&embedded.entries.every((e,i)=>{const id=e?.id??i;if(!e||!Number.isSafeInteger(id)||id<0||ids.has(id)||!Array.isArray(e.keys)||e.keys.some(k=>typeof k!=='string')||typeof e.content!=='string')return false;ids.add(id);return true;}),'内嵌世界书格式/条目标识无效。');}
 const embeddedData=embedded?convertCharacterBook(structuredClone(embedded)):null;
 const repository=embedded?{readGroup(names){const m=physicalBooks.readGroup(names.filter(n=>n!==virtualName));if(names.includes(virtualName))m.set(virtualName,{revision:card.revision,data:embeddedData});return m;}}:physicalBooks;
 require(!bindings.primary || bindings.primary===(card.raw.extensions?.world||''),'绑定世界书与真实角色卡修订不一致。','scope_mismatch');
 if(scope.channel==='qq')require(!(bindings.global||[]).length&&!bindings.persona,'QQ不能自动继承网页账号全局世界书或私人设定。','scope_mismatch');
 if(groupWeb)require(!bindings.persona&&(!(bindings.global||[]).length||profile.webGroupGlobalApproved===true),'网页群仅可使用宿主当前网页账号显式全局绑定，禁止个人设定。','scope_mismatch');
 const ownedBindings=roots.chats?readRoleAuxBindings(roots,profile.roleFile):null;
 const boundBooks={...bindings,...(ownedBindings?{additional:ownedBindings.additional}:{}),primary:card.raw.extensions?.world||(embedded?virtualName:'')}, worlds=loadBoundWorldbookEntries(repository,boundBooks);
 require(Object.values(worlds.revisions).every(x=>typeof x==='string'&&x.length>0&&x!=='missing'),'绑定世界书未找到或缺少修订，不能静默丢失。');
 require(owned&&profile.loreClock?.persistWithTurn===true||!worlds.entries.some(e=>e.sticky||e.cooldown||e.delay),'此角色世界书有跨轮时序，当前试点尚不能持久化等价状态。');
 require(owned&&profile.loreClock?.requestId||!worlds.entries.some(e=>e.useProbability&&e.probability!==undefined&&e.probability!==100),'概率世界书尚无两路同一 RNG 回放，不在本试点放行。');
 if(!groupWeb)require(!profile.groupNames?.length && profile.isGroup!==true,'只有已核验的网页群可以启用多人角色群聊格式。');
 const imageParts=(args.images||[]).map(im=>im?.mimeType&&im?.data?{type:'image_url',image_url:{url:'data:'+im.mimeType+';base64,'+im.data}}:im);
 const capturedMemory=await captureNativeMemory({scope,kind:args.kind,userText:args.userText,profile,allowOwnerMemory:allowOwner,signal:args.signal});
 if(capturedMemory.tokens)require(profile.memoryBudgetIncluded===true,'模板例子预算必须已扣除当前已核验固定记忆。');
 const effective={...args,scope,character:card.character,images:imageParts,persona:{name:profile.userName,...(scope.channel==='web'&&profile.persona?{scope,description:text(profile.persona.description)}:{})},allowOwnerMemory:allowOwner};
 const qqHint=scope.channel==='qq'&&profile.includeQQChannelHint===true?(args.kind==='group'?'当前来自 QQ 群。昵称和 QQ 号区分发言者，本群共享记忆，不混淆成员经历；只回应本次被提及的内容。':'当前来自 QQ 私聊。使用本角色与本会话的记忆。'):'';
 const groupHint=groupWeb?'当前网页群聊：'+JSON.stringify(profile.groupName)+'；已核验成员名称：'+JSON.stringify(profile.groupNames)+'；本轮仅以选定成员 '+JSON.stringify(card.character.name)+' 的身份回复。保留历史中的各发言者，不替其他成员发言。群聊共享记忆独立于角色私聊。'+(groupPersona?'\n本群明确选定的用户人设：'+JSON.stringify(groupPersona.name)+'；其仅供本群的描述：'+JSON.stringify(groupPersona.description):''):'';
 const depth=owned&&card.raw.extensions?.depth_prompt;
 if(depth?.prompt)require(typeof depth.prompt==='string'&&boundedInteger(depth.depth)&&depth.depth<=10000&&['system','assistant','user'].includes(depth.role??'system'),'角色深度指令格式无效。');
 // Scope-selected avatar ID (not its possibly duplicated visible display name)
 // matches the original ST filename-stem character filter; tags retain their
 // exact authenticated tag_map IDs supplied by the owning host.
 const characterFilename=String(scope.roleId||profile.roleFile).replace(/\.[^/.]+$/,'');
 const characterTags=profile.characterTags??[];
 require(Array.isArray(characterTags)&&characterTags.length<=4096&&characterTags.every(x=>typeof x==='string'&&x.length>0&&x.length<=256&&!x.includes('\0')),'角色标签未取得当前账号的有效映射。');
 const generationTrigger=profile.generationTrigger??'normal';
 require(['normal','regenerate','swipe','continue','impersonate','quiet'].includes(generationTrigger),'世界书生成触发类型未经宿主确认。');
 const loreSources={characterDescription:card.character.description,characterPersonality:card.character.personality,scenario:card.character.scenario,characterDepthPrompt:text(card.raw.extensions?.depth_prompt?.prompt),creatorNotes:text(card.raw.creator_notes),trigger:generationTrigger,...(privateWeb&&profile.personaScanDescription?{personaDescription:profile.personaScanDescription}:{})};
 const trusted={...(depth?.prompt?{characterDepth:{scope,depth:depth.depth,role:depth.role??'system',content:depth.prompt}}:{}),...((webInstructions?webInstructions.post:owned?text(card.raw.post_history_instructions):'')?{postHistoryInstructions:webInstructions?webInstructions.post:text(card.raw.post_history_instructions)}:{}),character:card.character,persona:effective.persona,systemPrompt:[...(webInstructions?[webInstructions.main,webInstructions.supplement]:[text(profile.systemPrompt)]),qqHint,groupHint].filter(Boolean).join('\n\n'),...(profile.systemTemplate!=null?{systemTemplate:text(profile.systemTemplate)}:{}),
  countTokens:profile.countTokens,countMessageTokens:profile.countMessageTokens,countExampleTokens:profile.countExampleTokens,tokenBudget:profile.tokenBudget,
  ...(profile.loreBudget!=null?{loreBudget:profile.loreBudget}:{}),worldInfos:worlds.entries,memory:capturedMemory.items,
  ...(owned&&Array.isArray(profile.loreScanHistory)?{loreScanHistory:profile.loreScanHistory}:{}),...(owned&&scope.channel==='web'&&Array.isArray(profile.loreScanTexts)?{nativeLoreScanTexts:profile.loreScanTexts}:{}),
  ...(owned?{nativeNamedOutlets:true}:{}),frozenLoreScanner:evaluateFrozenWorldInfo,frozenLoreProfile:{maxContext:profile.tokenBudget-capturedMemory.tokens,options:profile.loreOptions||{},characterFilename,characterTags:[...characterTags],globalScanData:loreSources,...(privateWeb&&profile.authorNoteScan?{extensionScanTexts:[profile.authorNoteScan]}:{}),...(owned&&profile.loreClock?.persistWithTurn===true?{scopedTimers:loadNativeLoreState(profile.loreClock.prior,scope,{group:args.kind==='group'})}:{}),...(owned&&profile.loreClock?.requestId?{rng:nativeLoreRng(scope,profile.loreClock.requestId)}:profile.rng?{rng:profile.rng}:{})},
  frozenExamplesProfile:{scope,version:1,format:'st-1.19-openai',dialogueMarkerEnabled:profile.dialogueMarkerEnabled===true,characterExamples:text(card.raw.mes_example),newChatSeparator:text(profile.newChatSeparator),isGroup:groupWeb,groupNames:groupWeb?profile.groupNames:[],availableExampleTokens:profile.availableExampleTokens},
  ...(profile.citationReference?{citationReference:{scope,content:profile.citationReference}}:{}),...(profile.personaDepth?{personaDepth:{...profile.personaDepth,scope}}:{}),...(profile.authorNote?{authorNote:{...profile.authorNote,scope,...(webInstructions&&profile.authorNote.relativeMain?{relativeMain:{...profile.authorNote.relativeMain,mainText:profile.authorNote.relativeMain.mainEnabled?(webInstructions.mainOverridden?webInstructions.main:profile.authorNote.relativeMain.mainText):''}}:{})}}:{})};
 const assertCurrent=()=>{profile.assertCurrent();capturedMemory.assertCurrent();const newRoots=resolveRoots();require(same(newRoots.characters,roots.characters)&&same(newRoots.worlds,roots.worlds),'当前资料根在冷对照期间发生变化。','scope_mismatch');card.assertUnchanged();if(ownedBindings)require(same(newRoots.chats,roots.chats)&&readRoleAuxBindings(newRoots,profile.roleFile).revision===ownedBindings.revision,'角色附加世界书在生成期间变化。','scope_mismatch');const again=loadBoundWorldbookEntries(repository,boundBooks);require(isDeepStrictEqual(again.revisions,worlds.revisions),'世界书在冷对照期间发生变化。');};
 return {effective,trusted,evidence:{roleRevision:card.revision,worldRevisions:worlds.revisions,...(ownedBindings?{auxBindingRevision:ownedBindings.revision}:{}),memoryRevisions:capturedMemory.revisions},assertCurrent};
}

// Only callable by a verified host (not an HTTP body). Reference is the existing independently
// reviewed frozen formatter. It is invoked exactly once and must not generate or write.
export function createBoundNativePromptAssembler({resolveProfile,referencePlan,observe=()=>{}}={}){
 if(typeof resolveProfile!=='function'||typeof referencePlan!=='function')throw TypeError('缺宿主范围解析或冻结参考。');
 return async args=>{
  const captured=await captureProfile(await resolveProfile(args),args);
  const {effective,trusted,evidence,assertCurrent}=captured;assertCurrent();
  const compare=createGuardedPromptAssembler({resolveInput:async()=>trusted,referencePlan:async a=>referencePlan({...a,sourceEvidence:evidence}),enabledFor:()=>true,observe});
  const result=await compare(effective);assertCurrent();
  require(result.promptRoute==='candidate'&&result.comparison?.equivalent,'本次真实绑定冷对照不等价，未调用模型；保留正式原路线。');
  return {...result,character:effective.character,sourceEvidence:evidence};
 };
}


// The owned formatter is a named, host-selected product contract. It does not
// claim bit parity with an arbitrary user's legacy 1.19 prompt preset.
export async function compileOwnedNativeTurn(profile,args){
 const {effective,trusted,evidence,assertCurrent}=await captureProfile(profile,args,{owned:true});
 assertCurrent();
 const built=await compilePromptPlan({...effective,...trusted});
 assertCurrent();
 return {messages:built.messages,currentMessageIndex:built.currentMessageIndex,character:effective.character,loreState:built.loreState,...(built.loreOverflow?{loreOverflow:true}:{}),promptRoute:'frost-native-v1',sourceEvidence:evidence,
  budget:{tokens:built.tokens,limit:built.tokenBudget,unit:profile.budgetUnit||'host-defined'},assertCurrent};
}
