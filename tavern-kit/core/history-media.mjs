// Pure projection from one historical JSONL record. The server separately validates
// the account's approved local file mapping; a historic path is never a fetch URL.
export function historyMediaRefs(row){
 const x=row?.extra??{},out=[];
 if(Array.isArray(x.media))for(const r of x.media.slice(0,32)){
   const kind=r?.type==='image'?'image':r?.type==='audio'?'audio':null;
   if(kind&&typeof r.url==='string')out.push({kind,url:r.url,title:typeof r.title==='string'?r.title.slice(0,160):kind,vision:r.vision_input===true});
 }
 if(typeof x.image==='string'&&x.image&&!out.some(m=>m.url===x.image))out.push({kind:'image',url:x.image,title:typeof x.title==='string'?x.title.slice(0,160):'原图片',vision:x.vision_input===true});
 if(typeof x.audio==='string'&&x.audio&&!out.some(m=>m.url===x.audio))out.push({kind:'audio',url:x.audio,title:typeof x.title==='string'?x.title.slice(0,160):'原音频',vision:false});
 return out;
}
export function describeHistoryMedia(row){return historyMediaRefs(row).map((r,index)=>({index,kind:r.kind,title:r.title,local:/^\/?user\/(?:images|files)\//.test(r.url)}));}

