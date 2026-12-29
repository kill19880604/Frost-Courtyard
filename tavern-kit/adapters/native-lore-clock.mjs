// Recreate the owned turn's deterministic sampling without using account secrets.
// Timer checkpoints belong in the same successfully persisted message record.
import {createHash} from 'node:crypto';
import {validateScope} from '../core/contracts.mjs';
const bad=()=>Object.assign(Error('世界书跨轮状态不属于此账号/会话，或记录不完整。'),{code:'scope_mismatch',statusCode:409});
export function nativeLoreRng(scope,requestId){
 const canonical=validateScope(scope);if(typeof requestId!=='string'||!requestId||requestId.length>256)throw bad();
 let index=0;const seed=JSON.stringify([canonical,requestId]);
 return ()=>createHash('sha256').update(seed+'#'+index++).digest().readUInt32BE()/4294967296;
}
export function loadNativeLoreState(prior,scope,{group=false}={}){
 const s=validateScope(scope);
 if(prior==null)return {scope:s,timedWorldInfo:{sticky:{},cooldown:{}}};
 const old=validateScope(prior.scope);
 for(const k of ['channel','accountId','conversationId','roleId',...(group&&s.channel==='qq'?[]:['actorId'])])if((old[k]||'')!==(s[k]||''))throw bad();
 if(!prior.timedWorldInfo||Object.keys(prior.timedWorldInfo).some(k=>!['sticky','cooldown'].includes(k)))throw bad();
 const info={};for(const k of ['sticky','cooldown']){
  const rows=prior.timedWorldInfo[k];if(!rows||typeof rows!=='object'||Array.isArray(rows)||Object.keys(rows).length>4096)throw bad();
  const out=Object.create(null);
  for(const [id,v] of Object.entries(rows)){
   if(typeof id!=='string'||id.length>320||!id.includes('.')||!v||!Number.isSafeInteger(v.hash)||!Number.isSafeInteger(v.start)||v.start<0||!Number.isSafeInteger(v.end)||v.end<v.start||typeof v.protected!=='boolean')throw bad();
   out[id]={hash:v.hash,start:v.start,end:v.end,protected:v.protected};
  }
  info[k]=out;
 }
 return {scope:s,timedWorldInfo:info};
}
