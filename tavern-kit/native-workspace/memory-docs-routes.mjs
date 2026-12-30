// Only these fixed operations are exposed to the session-authenticated native
// Web origin. In particular docs-consume is server-owned by the model turn.
import {nativeMemoryDocsOps} from '../workspace/native-memory-docs.mjs';
const mapping=Object.freeze({'memory-center-qq-options':'qq-options','memory-center-read':'memory-read','memory-center-save':'memory-save','memory-center-restore':'memory-restore','memory-center-recall':'memory-recall',
 'local-docs-list':'docs-list','local-docs-collection-save':'docs-collection-save','local-docs-collection-delete':'docs-collection-delete','local-docs-upload':'docs-upload','local-docs-document':'docs-document','local-docs-remove':'docs-remove','local-docs-undo':'docs-undo','local-docs-query':'docs-query','local-docs-cite':'docs-cite','local-docs-revoke':'docs-revoke'});
export const nativeMemoryDocsRoutes=Object.freeze(Object.fromEntries(Object.entries(mapping).map(([name,op])=>[name,nativeMemoryDocsOps[op]])));
export const nativeMemoryDocsCap=name=>name==='local-docs-upload'?14*1024*1024:1024*1024;
export function createNativeMemoryDocsRoutes(link){return (name,b)=>{
 const op=mapping[name];if(!op)throw Object.assign(Error('未知记忆或本地资料入口。'),{status:404,code:'native-memory-docs'});
 if(!link)throw Object.assign(Error('本次窗口尚未连接已核验的记忆及本地资料后台。'),{status:503,code:'native-memory-docs'});
 return link.request(op,Object.fromEntries(nativeMemoryDocsRoutes[name].filter(k=>Object.hasOwn(b,k)).map(k=>[k,b[k]])));
};}
