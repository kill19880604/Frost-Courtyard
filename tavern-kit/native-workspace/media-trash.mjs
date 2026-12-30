// The native Web process forwards only these specific operations to its current owned Bridge.
// It never edits the shared workspace index or a media file directly.
export const nativeMediaTrashRoutes=Object.freeze({
 'media-catalog-tags':['id','revision','tags'], 'media-catalog-sync':['confirmed'], 'media-catalog-regenerate-preview':['id','revision'], 'media-catalog-regenerate':['id','revision','confirmed','requestId','approval'],
 'media-trash-list':['q','type','offset'],
 'media-trash-remove':['id','revision','requestId','confirmed'],
 'media-trash-restore':['trashId','revision','requestId','confirmed'],
});
export function createNativeMediaTrashRoutes(link){
 return async(name,b)=>{
  if(!link||typeof link.list!=='function'||typeof link.remove!=='function'||typeof link.restore!=='function')throw Object.assign(Error('本次窗口的原生素材回收区未就绪，原件保留。'),{status:503,code:'media-trash-unavailable'});
  // Web library dispatch already authenticates account/version; the private Bridge
  // receives only the operation fields, never the Web envelope or browser proof.
  const fields=nativeMediaTrashRoutes[name];const input=fields?Object.fromEntries(fields.filter(k=>Object.hasOwn(b||{},k)).map(k=>[k,b[k]])):{};
  switch(name){
   case 'media-catalog-sync':if(typeof link.catalogSync!=='function')throw Object.assign(Error('当前本机历史同步服务未就绪。'),{status:503});return link.catalogSync(input);
   case 'media-catalog-regenerate-preview':if(typeof link.catalogRegeneratePreview!=='function')throw Object.assign(Error('当前本机配方预览服务未就绪。'),{status:503});return link.catalogRegeneratePreview(input);
   case 'media-catalog-regenerate':if(typeof link.catalogRegenerate!=='function')throw Object.assign(Error('当前本机重新生成服务未就绪。'),{status:503});return link.catalogRegenerate(input);
   case 'media-catalog-tags':if(typeof link.catalogTags!=='function')throw Object.assign(Error('当前素材标签服务未就绪。'),{status:503,code:'media-tags-unavailable'});return link.catalogTags(input);
   case 'media-trash-list':return link.list(input);
   case 'media-trash-remove':return link.remove(input);
   case 'media-trash-restore':return link.restore(input);
   default:throw Object.assign(Error('未知原生素材回收区操作。'),{status:404,code:'media-trash-route'});
  }
 };
}

