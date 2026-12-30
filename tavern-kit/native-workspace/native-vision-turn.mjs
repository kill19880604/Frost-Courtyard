// Only owned, decoded local image bytes reach a model. Current-turn attachments
// have priority over older images under the same verified 4/6MiB/12MiB boundary.
import {CHAT_IMAGE_COUNT,CHAT_IMAGE_BYTES,CHAT_IMAGE_TOTAL,chatImageMime} from '../adapters/frozen-vision-1_19/vision-input.mjs';
import {imageSize} from 'image-size';
const fail=m=>Object.assign(Error(m),{status:422,statusCode:422,code:'native-vision'});
const mime=x=>['image/png','image/jpeg','image/webp','image/gif'].includes(x);
function image(v){
 if(!v||!mime(v.mimeType)||typeof v.data!=='string'||v.data.length>Math.ceil(CHAT_IMAGE_BYTES/3)*4||v.data.length%4!==0||!/^[A-Za-z0-9+/]+={0,2}$/.test(v.data))throw fail('图片字节或格式无效。');
 const b=Buffer.from(v.data,'base64');if(!b.length||b.length>CHAT_IMAGE_BYTES||b.toString('base64')!==v.data||chatImageMime(b)!==v.mimeType)throw fail('图片内容与申报格式不一致。');
 let d;try{d=imageSize(b);}catch{throw fail('图片尺寸无法验证。');}if(!Number.isSafeInteger(d?.width)||!Number.isSafeInteger(d?.height)||d.width<1||d.height<1||d.width*d.height>160_000_000)throw fail('图片尺寸超出验证范围。');
 return {mimeType:v.mimeType,data:v.data,bytes:b.length};
}
function part(p){const u=p?.image_url?.url,m=typeof u==='string'&&/^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/.exec(u);if(!m)throw fail('历史图片没有已核验的原始字节。');return image({mimeType:m[1],data:m[2]});}
export function selectNativeVision(history,current=[]){
 if(!Array.isArray(current)||current.length>CHAT_IMAGE_COUNT)throw fail('一次对话最多选四张图片。');
 const currentImages=current.map(image);let count=currentImages.length,bytes=currentImages.reduce((n,p)=>n+p.bytes,0),omitted=0;
 if(bytes>CHAT_IMAGE_TOTAL)throw fail('本轮图片总大小超过 12 MiB。');
 let hasVision=Boolean(count);
 const out=history.map(m=>({...m}));
 for(let j=out.length-1;j>=0;j--){const m=out[j];if(!Array.isArray(m.content))continue;const p=m.content.map(x=>{if(x?.type==='text'&&typeof x.text==='string')return x;if(x?.type!=='image_url')throw fail('未知历史附件类型。');hasVision=true;const item=part(x);if(count>=CHAT_IMAGE_COUNT||bytes+item.bytes>CHAT_IMAGE_TOTAL){omitted++;return {type:'text',text:'[较早的图片原件仍在历史中，本轮视觉容量已满]'};}count++;bytes+=item.bytes;return {type:'image_url',image_url:{url:'data:'+item.mimeType+';base64,'+item.data}};});m.content=p;}
 return {history:out,images:currentImages.map(({mimeType,data})=>({mimeType,data})),hasVision,omitted};
}
