import fs from 'node:fs';
import path from 'node:path';
import {validateScope} from '../core/contracts.mjs';
import {CHAT_IMAGE_BYTES,CHAT_IMAGE_COUNT,CHAT_IMAGE_TOTAL,chatImageMime} from '../adapters/frozen-vision-1_19/vision-input.mjs';
const bad=m=>Object.assign(Error(m),{code:'unsupported_native_history',statusCode:422});
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const ordinary=(file,dir=false)=>{const st=fs.lstatSync(file,{throwIfNoEntry:false});if(!st||st.isSymbolicLink()||!same(fs.realpathSync.native(file),path.resolve(file))||(dir?!st.isDirectory():!st.isFile()))throw bad('附件路径未核验为当前资料的普通文件。');return st;};
function mediaRoot(dataRoot,storageRoot){
 const root=path.resolve(dataRoot),logical=path.join(root,'user','images');ordinary(root,true);
 const suffix=path.join('Data','QQ','Runtime','default-user');
 if(storageRoot&&same(root,path.join(path.resolve(storageRoot),suffix))){
  const target=path.join(path.resolve(storageRoot),'Library','Images','QQ');
  const l=fs.lstatSync(logical,{throwIfNoEntry:false});if(!l?.isSymbolicLink()||!same(fs.realpathSync.native(logical),target))throw bad('S0 QQ 图片资料不是批准的 Library/Images/QQ 目录。');
  ordinary(target,true);return target;
 }
 ordinary(logical,true);return logical;
}
export function readScopedNativeQQImages({dataRoot,storageRoot,scope,items,expected}){
 const bound=validateScope(scope);
 if(bound.channel!=='qq'||!(/^[1-9]\d{4,12}$/).test(bound.accountId)||!(/^[a-f0-9]{20}$/).test(bound.conversationId))throw bad('附件不属于本轮 QQ 账号/会话。');
 if(!Number.isSafeInteger(expected)||expected<0||expected>CHAT_IMAGE_COUNT||!Array.isArray(items)||items.length!==expected)throw bad('附件数与已提交回执不一致。');
 if(!expected)return [];
 const root=mediaRoot(dataRoot,storageRoot),folder=path.join(root,'qq-incoming',bound.accountId,bound.conversationId);
 ordinary(folder,true);
 const prefix='/user/images/qq-incoming/'+bound.accountId+'/'+bound.conversationId+'/',seen=new Set();let total=0;
 return items.map(item=>{
  if(item?.type!=='image'||item.source!=='upload'||item.vision_input!==true||typeof item.url!=='string'||!item.url.startsWith(prefix)||seen.has(item.url))throw bad('历史附件来源/账户验证失败。');
  const name=item.url.slice(prefix.length);
  if(!/^[a-f0-9-]{36}\.(jpeg|png|webp|gif)$/.test(name))throw bad('历史附件标识无效。');
  seen.add(item.url);
  const full=path.join(folder,name),st=ordinary(full);
  if(!st.size||st.size>CHAT_IMAGE_BYTES)throw bad('附件大小不符合视觉合同。');
  const bytes=fs.readFileSync(full),mime=chatImageMime(bytes);
  total+=bytes.length;
  if(!mime||mime.split('/')[1]!==path.extname(name).slice(1)||bytes.length>CHAT_IMAGE_BYTES||total>CHAT_IMAGE_TOTAL)throw bad('附件格式与已确认数据不一致。');
  return {mimeType:mime,data:bytes.toString('base64')};
 });
}
const mediaPart=({data,mimeType})=>({type:'image_url',image_url:{url:'data:'+mimeType+';base64,'+data}});
// Prior user image bytes are used only on explicitly verified vision routes.
// Generated image/audio artifacts are system media rows in old ST; its coreChat
// filter excludes those rows. Keep their metadata in journal evidence, not model input.
export function buildNativeQQHistory({rows,job,scope,dataRoot,storageRoot,allowHistoryImages=false}){
 const bound=validateScope(scope),alias=job.binding?.legacyHistoryId;
 if(alias!==undefined&&alias!==null&&alias!==''&&(!/^[a-f0-9]{20}$/.test(alias)||job.binding.id!==bound.conversationId||job.binding.account!==bound.accountId||job.binding.character!==bound.roleId))throw bad('旧历史关联不属于当前已保存账号与角色。');
 const allowedConversationIds=new Set([bound.conversationId,...(alias?[alias]:[])]),index=rows.findIndex(r=>r.role==='user'&&r.jobId===job.id);
 if(index<0)throw bad('缺本轮已持久化历史边界。');
 const earlier=[],mediaEvidence=[];
 for(const r of rows.slice(0,index)){
  if(!['user','assistant','manual'].includes(r.role))throw bad('未知历史角色需原执行端。');
  if(r.role==='user'){
   const content=String(r.text||'');
   if(job.kind==='group'&&!/^.+（QQ [1-9]\d{4,12}）：/s.test(content))throw bad('群聊历史缺少已确认成员身份。');
   if(r.imageCount||r.inputMedia?.length){
    if(!allowHistoryImages||r.mediaStatus?.missing!==0||r.mediaStatus?.expected!==r.imageCount)throw bad('旧图片历史尚未有当前提供方的完整回执或冻结视觉合同。');
    if(!Number.isSafeInteger(r.imageCount)||r.imageCount<1||r.imageCount>CHAT_IMAGE_COUNT||!Array.isArray(r.inputMedia)||r.inputMedia.length!==r.imageCount)throw bad('历史图片数与原回执不一致。');
    const urls=new Set();let bytes=0;
    const images=r.inputMedia.map(item=>{const conversationId=[...allowedConversationIds].find(id=>typeof item?.url==='string'&&item.url.startsWith('/user/images/qq-incoming/'+bound.accountId+'/'+id+'/'));if(!conversationId||urls.has(item.url))throw bad('历史附件来源/账户验证失败。');urls.add(item.url);
      const [image]=readScopedNativeQQImages({dataRoot,storageRoot,scope:{...bound,conversationId},items:[item],expected:1});bytes+=Buffer.from(image.data,'base64').length;if(bytes>CHAT_IMAGE_TOTAL)throw bad('历史附件超出当前单轮图片预算。');return image;});
    earlier.push({role:'user',content:[...(content?[{type:'text',text:content}]:[]),...images.map(mediaPart)]});
    mediaEvidence.push({jobId:r.jobId,type:'input',count:images.length});continue;
   }
   if(content)earlier.push({role:'user',content});
  }else{
   const out=Array.isArray(r.output)?r.output:[];
   if(out.some(x=>!['text','image','audio'].includes(x?.type)))throw bad('未知历史素材格式需原执行端。');
   const generated=out.filter(x=>x.type==='image'||x.type==='audio');if(generated.length)mediaEvidence.push({jobId:r.jobId,type:'generated-system-excluded',count:generated.length});
   const content=r.text||out.filter(x=>x.type==='text').map(x=>x.text||'').filter(Boolean).join('\n');if(content)earlier.push({role:'assistant',content});
  }
 }
 return {history:earlier,mediaEvidence};
}
