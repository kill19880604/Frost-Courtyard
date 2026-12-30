// Authenticated Web-side adapter translating the reserved Web account to explicit QQ account.
// Browser never sees the per-run backend grant or invokes the Bridge directly.
export const nativeQQRoutes=Object.freeze({
 'qq-state':[],'qq-connection':[],'qq-login-state':['qqAccount','revision'],'qq-login-action':['qqAccount','revision','action','confirmed'],'qq-history':['qqAccount','revision','id','historyRevision','end'],'qq-history-media':['qqAccount','revision','id','historyRevision','index','attachment'],'qq-history-output':['qqAccount','revision','id','historyRevision','index','outputIndex','action','confirmed','requestId'],
 'qq-contacts':['qqAccount','revision','refresh'],
 'qq-prepare':['confirmed'],
 'qq-bind':['qqAccount','revision','kind','target','character','label','enabled','source','model','effort','imageMode','voiceMode','voiceSpeed','webSearch','split','segmentLength','contextK','policy','policyReceipt'],
 'qq-policy-preview':['qqAccount','revision','kind','target','character','label','enabled','source','model','effort','imageMode','voiceMode','voiceSpeed','webSearch','split','segmentLength','contextK','policy'],
 'qq-test-start':['qqAccount','revision','id','testModel','confirmed'],
 'qq-associate-history':['qqAccount','revision','id','confirmed'],'qq-context':['qqAccount','revision','id'],'qq-compact':['qqAccount','revision','id','confirmed'],
 'qq-manual-start':['qqAccount','revision','id','operationId','text','confirmed'],'qq-manual-status':['qqAccount','revision','id','operationId'],'qq-binding-presets':['qqAccount','revision','character'],
 'qq-test-media':['qqAccount','revision','id','index'],
 'qq-diagnose':['qqAccount','revision','id'],
 'qq-test-clear':['qqAccount','revision','id','confirmed'],
 'qq-budget-reconcile':['qqAccount','revision','id','receipt','decision','confirmed'],
 'qq-manual-reconcile':['qqAccount','revision','id','operationId','decision','confirmed'],
 'qq-enabled':['qqAccount','revision','enabled'],
 'qq-job':['qqAccount','revision','id','action','confirmed','delivery','decision','operationId'],
});
export function createNativeQQRoutes(link){
 const deny=msg=>{throw Object.assign(Error(msg),{status:503,code:'native-qq-unavailable'});};
 return async(route,input)=>{
   if(!link)deny('当前程序没有通过核验的 QQ 本机协调服务，未尝试连接或使用其他账号。');
   if(!Object.hasOwn(nativeQQRoutes,route))deny('没有此 QQ 工作台操作。');
   const payload=Object.fromEntries(nativeQQRoutes[route].filter(key=>Object.hasOwn(input,key)).map(key=>[key==='qqAccount'?'account':key,input[key]]));
   switch(route){
      case 'qq-state':return link.state();
      case 'qq-connection':return link.connection();
      case 'qq-login-state':return link.loginState(payload);
      case 'qq-login-action':return link.loginAction(payload);
      case 'qq-contacts':return link.contacts(payload);
      case 'qq-prepare':return link.prepare(payload);
      case 'qq-bind':return link.bind(payload);
      case 'qq-history-output':case 'qq-associate-history':case 'qq-context':case 'qq-compact':case 'qq-manual-start':case 'qq-manual-status':case 'qq-binding-presets':case 'qq-policy-preview':case 'qq-test-start':case 'qq-test-media':case 'qq-diagnose':case 'qq-test-clear':case 'qq-budget-reconcile':case 'qq-manual-reconcile':return link.request(route.slice(3),payload);
      case 'qq-enabled':return link.enabled(payload);
      case 'qq-job':return link.job(payload);
      case 'qq-history':return link.history(payload);
      case 'qq-history-media':return link.historyMedia(payload);
   }
 };
}

