// Host-only Chat Completions / ACP bindings. Call only for an existing authenticated
// turn, never offer this module through a generic HTTP route or return a binding.
import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {createChatCompletionsProvider,checkedNativeRequestParams} from './openai-compatible-provider.mjs';
import {createAgyChatProvider} from './agy-chat-provider.mjs';
import {validateScope} from '../core/contracts.mjs';

const reject=(message,statusCode=409)=>Object.assign(Error(message),{code:'native-connection',statusCode,status:statusCode});
const equal=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const digest=x=>createHash('sha256').update(x).digest('hex');
function readOwned(root,name,optional=false){
 // These are the authenticated Web profile's own settings/secrets, not the
 // QQ worker's old synchronized key cache, not another installation's profile.
 if(!path.isAbsolute(root)||!equal(fs.realpathSync.native(root),path.resolve(root))||!fs.lstatSync(root).isDirectory())throw reject('当前账号根未核准。');
 const target=path.join(root,name),s=fs.lstatSync(target,{throwIfNoEntry:false});
 if(!s&&optional)return {value:{},revision:'missing'};
 if(!s||!s.isFile()||s.isSymbolicLink()||!equal(fs.realpathSync.native(target),target)||s.size>16*1024*1024)throw reject('本账号的连接配置不可读。');
 const buf=fs.readFileSync(target);
 let v;try{v=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buf));}catch{throw reject('当前账号连接配置不完整。');}
 if(!v||typeof v!=='object'||Array.isArray(v))throw reject('当前账号连接配置格式不支持。');
 return {value:v,revision:digest(buf)};
}
function secret(settings,key){
 const raw=settings[key]; if(raw===undefined)return '';
 if(typeof raw==='string')return raw.trim();
 if(!Array.isArray(raw))throw reject('连接密钥格式无效。');
 const withValue=raw.filter(x=>typeof x?.value==='string'&&x.value.trim()),selected=withValue.filter(x=>x.active===true);
 if(!withValue.length)return '';
 if(selected.length===1)return selected[0].value.trim();
 if(!selected.length&&withValue.length===1)return withValue[0].value.trim();
 throw reject('当前账号有多个连接密钥但没有唯一选中项；请在连接页明确选中。');
}
export const nativeProviderId=source=>({custom:'custom-native',deepseek:'deepseek-native',agy:'agy-native',work:'work-native'})[source]||null;
export function createNativeConnections({dataRoot,synthetic=false,fetcher=fetch,agyService,workBindingResolver}={}){
 if(typeof dataRoot!=='string'||!path.isAbsolute(dataRoot))throw reject('缺少宿主所属资料根。');
 const leases=new Map(),providers=new Map();
 function read(source){
  if(synthetic)throw reject('隔离账号没有真实连接；不会读取密钥、借用登录或调用外部模型。',503);
  const config=readOwned(dataRoot,'settings.json'),secretDoc=readOwned(dataRoot,'secrets.json',true),oai=config.value.oai_settings||{};
  const baseUrl=source==='deepseek'?'https://api.deepseek.com/v1':oai.custom_url;
  let u;try{u=new URL(baseUrl);}catch{throw reject('没有找到该账号已保存的连接地址。');}
  const local=['127.0.0.1','localhost','[::1]'].includes(u.hostname);
  if(u.username||u.password||u.search||u.hash||!(u.protocol==='https:'||local&&u.protocol==='http:'))throw reject('模型连接只允许 HTTPS 或本机环回，不能含嵌入式凭据。');
  const key=secret(secretDoc.value,source==='deepseek'?'api_key_deepseek':'api_key_custom');
  if(!key&&!local)throw reject('当前远端供应商未配置账号密钥。',401);
  const revision=digest(JSON.stringify([config.revision,secretDoc.revision,source,u.href]));
  return {url:u.href.replace(/\/$/,''),key,revision};
 }
 function allocate({scope,source,modelId,assertCurrent=()=>{},requestParams,kind='private'}={}){
  const params=checkedNativeRequestParams(requestParams);
  const s=validateScope(scope),id=nativeProviderId(source);
  if(synthetic||!id||typeof modelId!=='string'||!modelId.trim()||modelId.length>256||typeof assertCurrent!=='function')throw reject('本账号的模型来源或权限未确认。');
  assertCurrent();
  if(source==='agy'){
   if(!agyService?.quota?.captureAccount)throw reject('本机未提供通过托管审查的 ACP 引擎。',503);
   return {providerId:id,accountRef:'native-acp:'+digest(JSON.stringify(s)),release(){}};
  }
  if(source==='work'&&typeof workBindingResolver!=='function')throw reject('本机未批准 Work 连接宿主。',503);
  const r=source==='work'?{revision:null}:read(source),accountId='profile:'+source+':'+digest(path.resolve(dataRoot)).slice(0,16);
  // Short-lived server-side capability; only nonsecret identity metadata ever
  // reaches the task ledger. Caller drops capability in finally after the turn.
  const accountRef='native-binding:'+randomUUID();
  if(leases.size>=128)throw reject('同时运行的模型会话过多。',429);
  leases.set(accountRef,{scope:s,source,modelId,accountId,expected:r.revision,assertCurrent,params,kind});
  return {providerId:id,accountRef,release:()=>leases.delete(accountRef)};
 }
 for(const source of ['custom','deepseek']){
  const id=nativeProviderId(source);
  providers.set(id,createChatCompletionsProvider({id,fetcher,capabilities:source==='custom'?['text','vision']:['text'],toolProtocol:'shared-agent-v1',
   reasoningField:'reasoning_effort',expectedTerminal:'finish-and-marker',
   resolveBinding(ref,admission){
    const lease=leases.get(ref);if(!lease||lease.source!==source||(admission&&(JSON.stringify(validateScope(admission.scope))!==JSON.stringify(lease.scope)||admission.modelId!==lease.modelId)))throw reject('模型会话不是此供应商已授权的账号。',403);
    const current=read(source); if(current.revision!==lease.expected)throw reject('连接账号或密钥已变化。');
    // Per-chunk checks should not reload/retain secret values; recheck when one
    // of the captured files changes. A complete revision is also checked at capture.
    const signature=()=>['settings.json','secrets.json'].map(name=>{const p=path.join(dataRoot,name);const s=fs.lstatSync(p,{throwIfNoEntry:false,bigint:true});return s?[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':'):'-';}).join('|');
    const stamp=signature();
    const guard=()=>{lease.assertCurrent();if(!leases.has(ref)||stamp!==signature())throw reject('账号配置已更改，本轮未切换到其他账号。');};
    return {baseUrl:current.url,requestParams:lease.params,headers:current.key?{Authorization:'Bearer '+current.key}:{},allowedModels:[lease.modelId],accountId:lease.accountId,credentialRevision:lease.expected,assertCurrent:guard};
   }
  }));
 }
 if(typeof workBindingResolver==='function'){
  const raw=createChatCompletionsProvider({id:'work-native',fetcher,capabilities:['text','vision'],toolProtocol:'shared-agent-v1',reasoningField:'reasoning_effort',expectedTerminal:'finish-and-marker',async resolveBinding(ref,a){
    const l=leases.get(ref);if(!l||l.source!=='work'||JSON.stringify(validateScope(a.scope))!==JSON.stringify(l.scope)||a.modelId!==l.modelId)throw reject('Work 不属于已核验的 QQ 会话。',403);
    l.assertCurrent();const v=await workBindingResolver();if(!v?.localKey||!v?.proof||!v?.credentialRevision)throw reject('Work 当前账号未授权。',503);l.assertCurrent();l.workRevision=v.credentialRevision;
    return {baseUrl:v.baseUrl,headers:{Authorization:'Bearer '+v.localKey,'X-Frost-Native-Gateway-Proof':v.proof,'X-Frost-Credential-Revision':v.credentialRevision,'X-Tavern-Channel':l.scope.channel,'X-Tavern-Kind':l.kind},allowedModels:[l.modelId],credentialRevision:v.credentialRevision,accountId:l.accountId,assertCurrent(){l.assertCurrent();if(!leases.has(ref))throw reject('Work 会话已释放。');}};
  }});
  const admit=async input=>{const a=await raw.admit(input);return {...a,async *generate(turn){for await(const e of a.generate(turn)){if(e.type==='done'){const current=await workBindingResolver();if(current.credentialRevision!==a.identity.credentialRevision)throw reject('Work 账号已更换，未送出旧结果。');}a.assertCurrent();yield e;}}};};
  providers.set('work-native',Object.freeze({...raw,admit,async *generate(input){yield* (await admit(input)).generate(input);}}));
 }
 if(agyService)providers.set('agy-native',createAgyChatProvider({service:agyService,id:'agy-native',nativePlan:true}));
 return {allocate,get:id=>providers.get(id),canHandle:source=>providers.has(nativeProviderId(source))};
}
