// Account-scoped picked/current images and recorded historical assets. Never fetch a raw URL.
import fs from 'node:fs';import path from 'node:path';import {createHash,randomUUID} from 'node:crypto';
import {CHAT_IMAGE_BYTES,CHAT_IMAGE_COUNT,CHAT_IMAGE_TOTAL,chatImageMime} from '../adapters/frozen-vision-1_19/vision-input.mjs';
import {historyMediaRefs} from '../core/history-media.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
const fail=(status,message)=>{throw Object.assign(Error(message),{status,statusCode:status,code:'native-chat-attachment'});};
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const safe=s=>typeof s==='string'&&s.length>0&&s.length<=225&&!/[\\/:*?"<>|\x00-\x1f]/.test(s)&&!s.startsWith('.')&&!/[. ]$/.test(s)&&!/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(s);
const extensions={'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/gif':'gif'};
function dimensions(b,mime){
 if(mime==='image/png'&&b.length>=33&&b.toString('ascii',12,16)==='IHDR')return {width:b.readUInt32BE(16),height:b.readUInt32BE(20)};
 if(mime==='image/gif'&&b.length>=13)return {width:b.readUInt16LE(6),height:b.readUInt16LE(8)};
 if(mime==='image/webp'&&b.length>=30){
  const type=b.toString('ascii',12,16);
  if(type==='VP8X')return {width:1+b.readUIntLE(24,3),height:1+b.readUIntLE(27,3)};
  if(type==='VP8L'&&b[20]===0x2f){const v=b.readUInt32LE(21);return {width:(v&16383)+1,height:((v>>>14)&16383)+1};}
  if(type==='VP8 '&&b[23]===0x9d&&b[24]===1&&b[25]===0x2a)return {width:b.readUInt16LE(26)&16383,height:b.readUInt16LE(28)&16383};
 }
 if(mime==='image/jpeg'){let at=2;const sof=new Set([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf]);
  while(at+4<=b.length){if(b[at++]!==255)break;while(b[at]===255)at++;const kind=b[at++];if(kind===0xd9||kind===0xda)break;if(kind===1||kind>=0xd0&&kind<=0xd7)continue;const len=b.readUInt16BE(at);if(len<2||at+len>b.length)break;if(sof.has(kind)&&len>=8)return {height:b.readUInt16BE(at+3),width:b.readUInt16BE(at+5)};at+=len;}}
 return null;
}
function checkedImage(bytes,mime){if(chatImageMime(bytes)!==mime||!extensions[mime])fail(422,'图片内容与所选 PNG、JPEG、WebP 或 GIF 类型不符。');
 let d;try{d=dimensions(bytes,mime);}catch{fail(422,'无法读取图片尺寸；原件未改。');}if(!d?.width||!d?.height||d.width>32768||d.height>32768||d.width*d.height>100_000_000)fail(422,'图片尺寸超出本机已核验范围。');return bytes;}
export function validatePickedImages(images=[]){
 if(!Array.isArray(images)||images.length>CHAT_IMAGE_COUNT)fail(400,'每条最多选四张图片。');
 let bytes=0;return images.map(i=>{
  if(!i||Object.keys(i).some(k=>!['mimeType','data'].includes(k))||typeof i.data!=='string'||i.data.length>Math.ceil(CHAT_IMAGE_BYTES/3)*4||!extensions[i.mimeType])fail(400,'仅支持明确挑选的四种图片格式。');
  const b=Buffer.from(i.data,'base64');if(!b.length||b.toString('base64')!==i.data||b.length>CHAT_IMAGE_BYTES||(bytes+=b.length)>CHAT_IMAGE_TOTAL)fail(413,'单张最多6 MiB，合计12 MiB。');
  checkedImage(b,i.mimeType);return {mimeType:i.mimeType,data:i.data};
 });
}
export const imageDigests=images=>validatePickedImages(images).map(i=>({mimeType:i.mimeType,sha256:sha(Buffer.from(i.data,'base64'))}));
function actual(p,dir=true,optional=false){const st=fs.lstatSync(p,{throwIfNoEntry:false});if(!st&&optional)return null;
 if(!st||st.isSymbolicLink()||!same(fs.realpathSync.native(p),path.resolve(p))||(dir?!st.isDirectory():!st.isFile()||st.nlink!==1))fail(403,'素材不属于当前账号的真实原位目录。');return st;}
function roots(profileRoot,kind){
 const storage=path.resolve(profileRoot,'../../../..'),profile=path.join(storage,'Data','Settings','Web','default-user'),leaf=kind==='image'?'images':'files',target=path.join(storage,'Library',kind==='image'?'Images':'Audio','Web');
 if(!same(profile,profileRoot))fail(403,'资料账号路径未知。');actual(storage);actual(profileRoot);actual(path.join(profileRoot,'user'));actual(target);
 const logical=path.join(profileRoot,'user',leaf),l=fs.lstatSync(logical,{throwIfNoEntry:false});
 if(!l?.isSymbolicLink()||!same(fs.realpathSync.native(logical),target))fail(403,'Web 素材原位联接不一致。');return {target,leaf};
}
function locate(profileRoot,ref){
 if(!ref||!['image','audio'].includes(ref.kind)||typeof ref.url!=='string')fail(400,'未取得原历史中明确登记的素材。');
 let uri;try{uri=decodeURIComponent(ref.url);}catch{fail(422,'素材记录格式无效。');}
 const {target,leaf}=roots(profileRoot,ref.kind),prefix='user/'+leaf+'/';uri=uri.replace(/^\//,'');if(!uri.startsWith(prefix))fail(422,'外部、跨账号或未知素材不自动读取。');
 const parts=uri.slice(prefix.length).split('/');if(parts.length>10||parts.some(p=>!safe(p)))fail(422,'素材名称或层级不受支持。');
 let file=target;for(let i=0;i<parts.length;i++){file=path.join(file,parts[i]);actual(file,i<parts.length-1);}return file;
}
function stable(file,cap){const s=actual(file,false);if(s.size>cap)fail(413,'历史素材超过当前预览/模型的已验证容量。');const fd=fs.openSync(file,'r');
 try{const sig=x=>[x.dev,x.ino,x.size,x.ctimeNs,x.mtimeNs].join(':'),before=fs.fstatSync(fd,{bigint:true}),b=fs.readFileSync(fd);if(b.length>cap||sig(before)!==sig(fs.fstatSync(fd,{bigint:true}))||sig(before)!==sig(fs.lstatSync(file,{bigint:true})))fail(409,'原素材读取期间发生变化。');return b;}finally{fs.closeSync(fd);}}
function audioMime(b,file){const str=(k,n)=>b.toString('ascii',k,k+n),ext=path.extname(file).toLowerCase();if(ext==='.wav'&&str(0,4)==='RIFF'&&str(8,4)==='WAVE')return 'audio/wav';if(ext==='.ogg'&&str(0,4)==='OggS')return 'audio/ogg';if(ext==='.flac'&&str(0,4)==='fLaC')return 'audio/flac';if(ext==='.mp3'&&(str(0,3)==='ID3'||b[0]===255&&(b[1]&224)===224))return 'audio/mpeg';if(ext==='.m4a'&&str(4,4)==='ftyp')return 'audio/mp4';return null;}
export function readRecordedMedia(profileRoot,ref,{vision=false}={}){
 const file=locate(profileRoot,ref),bytes=stable(file,vision?CHAT_IMAGE_BYTES:32*1024*1024);
 const mime=ref.kind==='image'?chatImageMime(bytes):audioMime(bytes,file);if(!mime)fail(415,'未识别历史素材的格式。');if(ref.kind==='image')checkedImage(bytes,mime);
 return {bytes,mime};
}
export function historyMessageContent(profileRoot,row,text,budget={bytes:0,count:0}){
 const refs=historyMediaRefs(row).filter(x=>x.kind==='image'&&x.vision);if(!refs.length)return text;
 if(refs.length>CHAT_IMAGE_COUNT)fail(422,'历史消息图片超出已验证数量，未自动丢弃。');
 let total=0;const parts=[{type:'text',text}];for(const ref of refs){const data=readRecordedMedia(profileRoot,ref,{vision:true});budget.bytes+=data.bytes.length;budget.count++;if(budget.bytes>48*1024*1024||budget.count>24)fail(413,'该历史的有效图片超出本次上下文的本机安全容量，请使用已有分支或压缩合同。');if((total+=data.bytes.length)>CHAT_IMAGE_TOTAL)fail(413,'历史图片超出本机预算边界。');
  parts.push({type:'image_url',image_url:{url:'data:'+data.mime+';base64,'+data.bytes.toString('base64')}});}
 return parts;
}
function ensureDir(dir){if(!actual(dir,true,true)){try{fs.mkdirSync(dir);}catch(e){if(e.code!=='EEXIST')throw e;}}actual(dir);}
function fileIdentity(p){const s=fs.lstatSync(p,{bigint:true});return [s.dev,s.ino,s.size].join(':');}
export function stageCommittedImages(profileRoot,scope,requestId,images){
 const picked=validatePickedImages(images);if(!picked.length)return {media:[],rollback(){},finish(){}};
 const {target}=roots(profileRoot,'image'),key=sha(JSON.stringify(scope)),base=path.join(target,'frost-native-chat'),dir=path.join(base,key);ensureDir(base);ensureDir(dir);
 const owned=[],media=[];let sealed=false;
 function rollback(){if(sealed)return;for(const x of owned.reverse())try{if(actual(x.path,false,true)&&fileIdentity(x.path)===x.identity&&sha(stable(x.path,CHAT_IMAGE_BYTES))===x.digest)fs.unlinkSync(x.path);}catch{/* keep uncertain data; never remove other's original */} }
 try{for(let i=0;i<picked.length;i++){const v=picked[i],bytes=Buffer.from(v.data,'base64'),digest=sha(bytes),name=requestId+'-'+i+'-'+digest+'.'+extensions[v.mimeType],file=path.join(dir,name);
   if(!safe(name))fail(400,'附件请求身份无效。');
   const exists=actual(file,false,true);
   if(exists){if(!stable(file,CHAT_IMAGE_BYTES).equals(bytes))fail(409,'已存在不匹配的附件，未覆盖。');}
   else{
    const tmp=path.join(dir,'frost-pending-'+randomUUID()),fd=fs.openSync(tmp,'wx');try{try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}fs.linkSync(tmp,file);const id=fileIdentity(file);owned.push({path:file,identity:id,digest});}
    finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
   }
   media.push({url:'/user/images/frost-native-chat/'+key+'/'+name,type:'image',title:'已选图片 '+(i+1),source:'upload',vision_input:true});
 }}catch(e){rollback();throw e;}
 return {media,rollback,finish(){sealed=true;}};
}


// The coordinator has already confirmed a tool result. Re-check that its reference
// really resolves to one Web local asset. Never delete canonical tool output on turn failure.
export function assistantMedia(profileRoot,artifacts=[]){
 if(!Array.isArray(artifacts)||artifacts.length>8)fail(422,'工具素材回执数量无效。');
 const seen=new Set();return artifacts.map(a=>{
   const kind=a?.type,url=a?.url;if(!['image','audio'].includes(kind)||typeof url!=='string'||!(kind==='image'?/^\/user\/images\/agent-[a-f0-9-]{36}\.png$/i:/^\/user\/files\/agent-[a-f0-9-]{36}\.wav$/i).test(url)||seen.has(url))fail(422,'工具素材不是已确认的原位结果。');
   seen.add(url);const data=readRecordedMedia(profileRoot,{kind,url});if(!data.mime.startsWith(kind+'/'))fail(422,'工具素材真实类型与回执不符。');
   return {type:kind,url,title:kind==='image'?'已生成图像':'已生成语音',source:'generated'};
 });
}
