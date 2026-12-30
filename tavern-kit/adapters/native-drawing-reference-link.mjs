// Pure same-launch native Web reference client: no canonical parser, image reader, browser or disk access.
import {BASE,HEALTH,fail,grantCheck,validate,bounded,checkReceipt} from './native-drawing-reference-contract.mjs';
export {nativeDrawingReferenceFields} from './native-drawing-reference-contract.mjs';
export function createNativeDrawingReferenceLink({grant,port,synthetic,fetcher=fetch}={}){
 grantCheck(grant);if(!Number.isInteger(port)||port<1024||port>65535||typeof synthetic!=='boolean')throw fail(503,'本机参考图协调器未确认。');
 const origin='http://127.0.0.1:'+port,headers={'X-Frost-Native-Backend':grant.token,'X-Frost-Native-Run':grant.runId};
 return async(op,b={},callerSignal)=>{validate(op,b);const signal=AbortSignal.any([callerSignal,AbortSignal.timeout(57000)].filter(Boolean));
  const h=await fetcher(origin+HEALTH,{headers,signal,redirect:'error',cache:'no-store'});if(!h.ok)throw fail(503,'未确认本次参考图后台。');const id=await bounded(h.body,65536);
  if(id.appIdentity!=='frost-native-bridge'||id.protocol!==1||id.runId!==grant.runId||id.synthetic!==synthetic)throw fail(409,'参考图后台启动身份不匹配。');
  const r=await fetcher(origin+BASE+op,{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(b),signal,redirect:'error',cache:'no-store'}),v=await bounded(r.body,op==='find'?1024*1024:9*1024*1024);
  if(v.runId!==grant.runId)throw fail(409,'参考图回执不属于当前启动。');if(!r.ok)throw fail(r.status,v.error||'公开参考图尚未确认。');
  if(op==='find'){if(v.data?.synthetic!==synthetic||!Array.isArray(v.data.groups))throw fail(409,'参考图结果身份不匹配。');return v.data;}
  if(op==='select'&&v.data?.synthetic!==synthetic)throw fail(409,'参考图选择身份不匹配。');return checkReceipt(v.data);
 };
}
