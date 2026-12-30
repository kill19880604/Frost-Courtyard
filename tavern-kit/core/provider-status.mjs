// Public model-center observations. Never accept or return bearer tokens, raw account IDs,
// arbitrary upstream payloads or private URLs. A visible model is not a successful generation.
const observed = (state,source=null,observedAt=null)=>({state,source,observedAt:observedAt || null});
const format = w => w?.value==null ? (w?.freshness==='expired'?'过期':'未知') : Math.round(w.value)+'%'+(w.freshness==='reference'?'（参考）':'');
export function quotaWindows(q, {stale=false}={}){
  const one=k=>{
    const freshness=stale && q?.[k+'Pct']!=null?'stale':q?.[k+'Freshness'] ?? (q?.[k+'Pct']==null?'unknown':q?.referenceOnly?'reference':'observed');
    const value=q?.[k+'Pct'];
    return {value:typeof value==='number' && Number.isFinite(value) && ['observed','reference'].includes(freshness)?value:null,
      resetAt:q?.[k+'Reset'] ?? null,observedAt:q?.[k+'ObservedAt'] || null,freshness,source:q?.source || null};
  };
  return {fiveHour:one('fiveHour'),weekly:one('weekly')};
}
export function quotaText(q,opts) {
  const w=quotaWindows(q,opts);
  return '5h '+format(w.fiveHour)+' / 周 '+format(w.weekly);
}
export function createProviderEvidence({serviceState,authState,checkedAt=0,modelId='',listed=false,listingAt=0,
  callAt=0,quota=null,stale=false,usageSupported=true,local=false,source='configuration'}={}) {
  const windows=quotaWindows(quota,{stale});
  return {
    service:observed(serviceState || 'unprobed',serviceState?source:null,checkedAt),
    auth:observed(authState || 'unverified',authState?source:null,checkedAt),
    model:observed(listed?'observed':modelId?'configured':'unknown',listed?'provider-directory':modelId?'configuration':null,listed?listingAt:0),
    callability:observed(callAt?'observed':'unprobed',callAt?'explicit-probe':null,callAt),
    usage:{...observed(!usageSupported?'unsupported':quota?.tripped?'fused':Object.values(windows).some(w=>w.value!=null)?'observed':'unknown'),...windows},
    resource:observed(local?'unprobed':'remote',local?null:'remote-inference'),
  };
}

// All tests/probes are identity-bound: A→B→A or a restarted gateway has a different revision.
export function createCredentialObservations({now=Date.now}={}) {
  let revision=null, epoch=0,seq=0,lastApplied=0,online=null,auth=null,checked=0,list=new Set(),listAt=0,calls=new Map();
  const wipe=()=>{list=new Set();listAt=0;calls=new Map();};
  function invalidate(){epoch++;revision=null;online=auth=null;checked=0;lastApplied=++seq;wipe();}
  function ticket(){return {epoch,seq:++seq};}
  function canAccept(t){return t && t.epoch===epoch && t.seq>=lastApplied;}
  function setState(t,state){
    if(!canAccept(t))return false;
    lastApplied=t.seq; const r=state?.credentialRevision || null;
    const wasVerified=auth==='verified' && r!=null && r===revision;
    if(r!==revision)wipe();
    revision=r;checked=now();online=state?'observed':'unavailable';
    auth=state?.authenticated?(wasVerified?'verified':'configured'):state?'unconfigured':'unverified';
    return true;
  }
  function listModels(t,data){if(!canAccept(t) || !revision || data?.credentialRevision!==revision)return false;
    lastApplied=t.seq;list=new Set((data.data || []).map(m=>m.id).filter(id=>typeof id==='string'));listAt=now();return true;}
  function successfulCall(t,id,result){if(!canAccept(t) || !revision || result?.credentialRevision!==revision || !id)return false;
    lastApplied=t.seq;auth='verified';calls.set(id,now());return true;}
  return {invalidate,ticket,setState,listModels,successfulCall,forModel(id){return {serviceState:online,authState:auth,checkedAt:checked,listed:list.has(id),listingAt:listAt,callAt:calls.get(id) || 0};}};
}
export function classifyCustomEndpoint(baseUrl,gatewayUrl){
  if(!baseUrl)return 'unknown';
  try {
    const u=new URL(baseUrl),g=new URL(gatewayUrl);
    if(u.username || u.password || u.search || u.hash || !['http:','https:'].includes(u.protocol))return 'custom';
    const loop=x=>['localhost','127.0.0.1','[::1]'].includes(x.hostname);
    if(((u.origin===g.origin) || (loop(u)&&loop(g)&&u.protocol===g.protocol&&u.port===g.port)) && u.pathname.replace(/\/$/,'')===g.pathname.replace(/\/$/,'')+'/v1')return 'codex';
    return loop(u)?'local':'custom';
  }catch{return 'unknown';}
}
