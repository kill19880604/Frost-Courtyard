import vm from 'node:vm';
import {makeFrozenScan} from './scan.mjs';
import {validateScope} from '../../core/contracts.mjs';
import {isDeepStrictEqual} from 'node:util';

const err=(text,code='unsupported_prompt')=>Object.assign(Error(text),{code,statusCode:code==='scope_mismatch'?403:422});
const cleanLog=Object.freeze({debug(){},log(){},warn(){},error(){}});
const safeNames=new Set(['__proto__','prototype','constructor','toString','valueOf','hasOwnProperty','isPrototypeOf','propertyIsEnumerable','toLocaleString','__defineGetter__','__defineSetter__','__lookupGetter__','__lookupSetter__']);
const clone=structuredClone;


// ST 1.19 world-info.js:2914 parseRegexFromString delimiter/flag grammar,
// adapted here to compile and match plain keyword data inside constant code.
// No caller-provided JS, replacement script, browser extension or evaluation.
const keywordCompile=new vm.Script('try { new RegExp(pattern, flags); true } catch(e) { false }');
const keywordTest=new vm.Script('new RegExp(pattern, flags).test(haystack)');
function createKeywordRegexParser(signal){
 let context,remaining=250;
 const parsed=new Map();
 const run=(script,variables)=>{
  signal?.throwIfAborted();
  if(remaining<1)throw err('世界书正则扫描已超过单轮本地时间预算。');
  context??=vm.createContext(Object.create(null),{codeGeneration:{strings:false,wasm:false}});
  for(const [key,value] of Object.entries(variables))context[key]=value;
  const start=performance.now();
  try{return script.runInContext(context,{timeout:Math.max(1,Math.min(30,Math.floor(remaining)))});}
  catch(e){if(e?.code==='ERR_SCRIPT_EXECUTION_TIMEOUT')throw err('世界书正则匹配超出本地时间预算；本轮没有使用不完整扫描。');throw e;}
  finally{remaining-=performance.now()-start;for(const key of Object.keys(variables))delete context[key];}
 };
 return input=>{
  if(typeof input!=='string'||!input.startsWith('/'))return null;
  let value=parsed.get(input);
  if(value===undefined){
   const match=input.match(/^\/([\w\W]+?)\/([gimsuy]*)$/);
   if(!match||match[1].match(/(^|[^\\])\//)){parsed.set(input,null);return null;}
   if(match[1].length>8192)throw err('世界书正则关键词长度超过当前编辑器许可范围。');
   const pattern=match[1].replace('\\/','/'),flags=match[2];
   value=run(keywordCompile,{pattern,flags})?{pattern,flags}:null;parsed.set(input,value);
  }
  if(!value)return null; // Original parser falls back to plaintext for invalid regex format.
  return {test(haystack){
   if(typeof haystack!=='string'||haystack.length>2_000_000)throw err('世界书正则扫描文本超出本轮本地容量。');
   return run(keywordTest,{...value,haystack});
  }};
 };
}

// Inputs are the frozen reader's normalized WIScanEntry list in its resolved book/character priority order,
// not unsorted raw imports. No DOM, extension event execution, global state, actual tokenizer guessing or network.
export async function evaluateFrozenWorldInfo({scope,modelId,conversation,sortedEntries,options={},maxContext,
  countTokens,substituteParams,globalScanData={},scopedTimers,characterFilename='',characterTags=[],
  extensionScanTexts=[],rng,signal}={}) {
  const bound=validateScope(scope);
  if(scopedTimers && !isDeepStrictEqual(validateScope(scopedTimers.scope),bound))throw err('世界书时序属于其他账号或会话。','scope_mismatch');
  if(!Array.isArray(conversation)||!Array.isArray(sortedEntries)||!Number.isSafeInteger(maxContext)||maxContext<1 || typeof countTokens!=='function' || typeof substituteParams!=='function')
    throw err('冻结扫描需要完整已排序条目、聊天、实际模型 tokenizer 和宏映射。');
  if(sortedEntries.length>4096 || conversation.length>20000)throw err('超出已验证的冻结扫描容量；保留原路线。');
  if(options.externalScanModifiers || options.regexScripts || options.externalActivations)throw err('扩展监听器或 Regex 脚本未取得等价验证，不替换原路线。');
  const entries=clone(sortedEntries), seen=new Set();
  for(const e of entries){
    if(typeof e.world!=='string' || !e.world || e.uid==null || seen.has(e.world+'.'+e.uid))throw err('世界书缺少唯一书名或 uid。');
    seen.add(e.world+'.'+e.uid);
    if([...(e.key || []),...(e.keysecondary || [])].some(k=>typeof k!=='string'))throw err('世界书关键词不是文本。');
    if(String(e.group || '').split(/,\s*/).some(k=>safeNames.has(k)) || (e.outletName && safeNames.has(e.outletName))) throw err('世界书分组/出口名称不受支持。');
    if((e.sticky || e.cooldown) && e.hash==null)throw err('时序世界书缺少冻结条目修订标识。');
    e.decorators ??=[];e.key ??=[];e.keysecondary ??=[];e.order ??=100;e.position ??=0;
    if((e.characterFilter?.names?.length || e.characterFilter?.tags?.length) && !characterFilename)throw err('缺少角色范围，无法验证世界书过滤。');
  }
  const metadata={timedWorldInfo:clone(scopedTimers?.timedWorldInfo || {sticky:{},cooldown:{}})};
  // Computing the hypothetical next state mutates only these clones; it is never written by the compiler.
  const math=Object.create(Math);
  Object.defineProperty(math,'random',{value:()=>{if(typeof rng!=='function')throw err('随机词条要求与冻结路线共享的确定 RNG 序列。');const v=rng();if(!Number.isFinite(v)||v<0||v>=1)throw err('世界书 RNG 结果无效。');return v;}});
  const optionsMap={scanDepth:2,budgetPercent:25,budgetCap:0,minActivations:0,minActivationDepthMax:0,maxRecursionSteps:0,...options};
  for(const k of ['scanDepth','budgetPercent','budgetCap','minActivations','minActivationDepthMax','maxRecursionSteps']){
    if(!Number.isSafeInteger(optionsMap[k]) || optionsMap[k]<0)throw err('世界书参数无效：'+k);
  }
  const prompts=Object.fromEntries(extensionScanTexts.map((value,i)=>['frozen-'+i,{value,scan:true}]));
  let loreOverflow=false;
  const deps={
    DEFAULT_DEPTH:4,DEFAULT_WEIGHT:100,MAX_SCAN_DEPTH:1000,Math:math,NOTE_MODULE_NAME:'frozen-author-note',
    chat_metadata:metadata,console:cleanLog,defaultGlobalScanData:{},toastr:{warning(){loreOverflow=true;}},
    escapeRegex:v=>v.replace(/[.*+?^$()|[\]\\]/g,'\\$&'),
    eventSource:{async emit(){signal?.throwIfAborted();}},event_types:{WORLDINFO_SCAN_DONE:'scan-done'},
    extension_prompt_roles:{SYSTEM:0},extension_settings:{note:{}},
    getCharaFilename:()=>characterFilename,getContext:()=>({extensionPrompts:prompts,tagMap:{'fixture-character':characterTags}}),
    getExtensionPromptByName:key=>prompts[key]?.value || '',getRegexedString:value=>value,
    getSortedEntries:async()=>entries,getTagKeyForEntity:()=>characterFilename?'fixture-character':null,
    getTokenCountAsync:async s=>{signal?.throwIfAborted();const n=await countTokens(s,{modelId});if(!Number.isSafeInteger(n)||n<0)throw err('所选模型 tokenizer 返回无效值。');return n;},
    metadata_keys:{},parseRegexFromString:createKeywordRegexParser(signal),regex_placement:{WORLD_INFO:0},
    scan_state:{NONE:0,INITIAL:1,RECURSION:2,MIN_ACTIVATIONS:3},shouldWIAddPrompt:false,
    sortFn:(a,b)=>b.order-a.order,substituteParams,this_chid:'fixture-character',wi_anchor_position:{before:0,after:1},
    world_info_budget:optionsMap.budgetPercent,world_info_budget_cap:optionsMap.budgetCap,world_info_case_sensitive:Boolean(options.caseSensitive),
    world_info_depth:optionsMap.scanDepth,world_info_logic:{AND_ANY:0,NOT_ALL:1,NOT_ANY:2,AND_ALL:3},world_info_match_whole_words:Boolean(options.matchWholeWords),
    world_info_max_recursion_steps:optionsMap.maxRecursionSteps,world_info_min_activations:optionsMap.minActivations,world_info_min_activations_depth_max:optionsMap.minActivationDepthMax,
    world_info_overflow_alert:Boolean(options.overflowAlert),world_info_position:{before:0,after:1,ANTop:2,ANBottom:3,atDepth:4,EMTop:5,EMBottom:6,outlet:7},world_info_recursive:Boolean(options.recursive),world_info_use_group_scoring:Boolean(options.groupScoring),
  };
  signal?.throwIfAborted();
  const result=await makeFrozenScan(deps)([...conversation].reverse(),maxContext,false,clone(globalScanData));
  signal?.throwIfAborted();
  return {before:result.worldInfoBefore,after:result.worldInfoAfter,depth:result.WIDepthEntries || [],examples:result.EMEntries || [],
    authorBefore:result.ANBeforeEntries || [],authorAfter:result.ANAfterEntries || [],outlets:result.outletEntries || {},
    loreOverflow,activeIds:[...result.allActivatedEntries].map(e=>e.world+':'+e.uid), nextTimers:{scope:bound,timedWorldInfo:metadata.timedWorldInfo}};
}
