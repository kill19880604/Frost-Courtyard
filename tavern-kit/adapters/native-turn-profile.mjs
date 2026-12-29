// Native-owned formatter for both Web and OneBot. Host factory only: never
// spread an HTTP body into its inputs, and never use data directories as code.
import path from 'node:path';
import {compileOwnedNativeTurn} from './native-prompt-boundary.mjs';
import {createFrozenOpenAIBudget} from './frozen-openai-budget.mjs';
const bad=msg=>Object.assign(Error(msg),{code:'native-profile-unsupported',statusCode:422,status:422});
const integer=(v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
// Native-owned planning units for backends that expose no offline tokenizer
// with a redistribution grant. This is one named product profile, not a claim
// about provider token billing or frozen ST equality, and does not change model.
export function createPortableNativeBudget(providerModelId){
 if(typeof providerModelId!=='string'||!providerModelId.trim())throw bad('必须保留明确的上游模型标识。');
 const local=createFrozenOpenAIBudget({providerModelId:'gpt-4o',ownedMultitext:true});
 const use=method=>(value,options)=>{
  if(options?.modelId!==providerModelId)throw bad('规划单位的供应商模型绑定已变化。');
  return local[method](value,{modelId:'gpt-4o'});
 };
 return {modelId:providerModelId,unit:'frost-o200k-planning-units',countTokens:use('countTokens'),countMessageTokens:use('countMessageTokens'),
  countExampleTokens:use('countExampleTokens'),dispose:()=>local.dispose()};
}
export function createNativeTurnAssembler({resolveProfile}={}){
 if(typeof resolveProfile!=='function')throw TypeError('需要服务端已授权的角色/账号资料。');
 return async args=>{
  const p=await resolveProfile(args);
  if(!p||p.format!=='frost-native-v1'||typeof p.assertCurrent!=='function'||!p.scope||!p.dataRoot)throw bad('缺少账号范围或原生配置。');
  // Only product formatter fields are interpreted. No path, counter, credential,
  // provider URL, tool permission or data-lookup function comes from a request.
  const limit=p.tokenBudget;
  if(!integer(limit,64,2_000_000))throw bad('当前模型未设置可用输入预算（上下文减输出保留）。');
  if(p.availableExampleTokens!=null&&!integer(p.availableExampleTokens,0,limit))throw bad('示例预算超出了该模型输入预算。');
  const budget=p.budgetAdapter||(p.budgetMode==='portable-native-v1'?createPortableNativeBudget(p.modelId):createFrozenOpenAIBudget({providerModelId:p.modelId,allowVersionedGptAlias:true,ownedMultitext:true}));
  try{
   if(!budget||typeof budget.countTokens!=='function'||typeof budget.countMessageTokens!=='function'||typeof budget.countExampleTokens!=='function')throw bad('需要本机预算器，不将字符数冒充服务商 token。');
   const result=await compileOwnedNativeTurn({...p,roleDir:p.roleDir||path.join(p.dataRoot,'characters'),worldDir:p.worldDir||path.join(p.dataRoot,'worlds'),
      chatDir:p.chatDir||path.join(p.dataRoot,'chats'),roleFile:p.roleFile||(args.scope.channel==='qq'?args.scope.conversationId+'.png':args.scope.roleId),
      countTokens:budget.countTokens,countMessageTokens:budget.countMessageTokens,countExampleTokens:budget.countExampleTokens,
      availableExampleTokens:p.availableExampleTokens??limit,memoryBudgetIncluded:true,budgetUnit:budget.tokenizerModel||budget.unit||'provider-tokenizer',
      ...(args.scope.channel==='qq'?{includeQQChannelHint:true,qqGroupApproved:true,allowOwnerMemory:false}:{})},args);
   result.budget.upstreamBillingVerified=false;
   return result;
  } finally {if(!p.budgetAdapter)budget.dispose();}
 };
}
