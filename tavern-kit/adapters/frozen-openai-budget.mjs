// Offline budgeting for the reviewed ST-1.19 Chat Completions formatter only.
// These counts reproduce its client-side budget, not proprietary upstream billing.
import tiktoken from 'tiktoken';
import {imageSize} from 'image-size';
import {chatImageMime,CHAT_IMAGE_BYTES} from './frozen-vision-1_19/vision-input.mjs';
const bad=m=>Object.assign(Error(m),{code:'unsupported_tokenizer',statusCode:422});
export function resolveReviewedFrozenTokenizer(queryModel,{allowVersionedGptAlias=false}={}){
 if(typeof queryModel!=='string'||!queryModel)throw bad('缺所选模型的冻结 tokenizer ID。');
 if(queryModel==='o1'||['o1-preview','o1-mini','o3-mini','gpt-5','gpt-6-astra','o3','o4-mini'].some(x=>queryModel.includes(x)))return 'o1';
 if(['gpt-4o','chatgpt-4o-latest','gpt-4.1','gpt-4.5'].some(x=>queryModel.includes(x)))return 'gpt-4o';
 if(queryModel.includes('gpt-4-32k'))return 'gpt-4-32k';
 if(queryModel.includes('gpt-4'))return 'gpt-4';
 if(queryModel.includes('gpt-3.5-turbo-0301'))return 'gpt-3.5-turbo-0301';
 if(queryModel.includes('gpt-3.5-turbo'))return 'gpt-3.5-turbo';
 // These versioned aliases took the old formatter's default route. This is only
 // a compatibility estimate; do not change the requested provider model.
 if(allowVersionedGptAlias&&/^gpt-6\.\d+-(?:sol|astra)(?:$|[-.][\w.-]+$)/i.test(queryModel))return 'gpt-3.5-turbo';
 throw bad('未找到已核验的本地 tokenizer；不可将未知模型的计费或上下文数算成已验证。');
}
export function frozenPngImageCost(url,quality='auto'){
 if(!['auto','low','high'].includes(quality))throw bad('未审核的图片质量档位。');
 const match=typeof url==='string'&&/^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/.exec(url);
 if(!match)throw bad('此预算切片只审核本地 PNG，不把 base64 字符数冒充视觉 token。');
 const bytes=Buffer.from(match[1],'base64');
 if(bytes.length<33||!bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))||bytes.toString('ascii',12,16)!=='IHDR')throw bad('PNG 尺寸未知。');
 return imageBudgetDimensions(bytes.readUInt32BE(16),bytes.readUInt32BE(20),quality);
}
function imageBudgetDimensions(width,height,quality){
 if(!['auto','low','high'].includes(quality)||!width||!height||width>32768||height>32768)throw bad('视觉输入尺寸或质量无效。');
 if(quality==='low'||quality==='auto'&&width<=512&&height<=512)return 85;
 const scale=2048/Math.min(width,height),sw=Math.round(width*scale),sh=Math.round(height*scale),finalScale=768/Math.min(sw,sh);
 return Math.ceil(Math.round(sw*finalScale)/512)*Math.ceil(Math.round(sh*finalScale)/512)*170+85;
}
export function frozenImageCost(url,quality='auto'){
 if(typeof url!=='string'||url.length>Math.ceil(CHAT_IMAGE_BYTES/3)*4+64)throw bad('视觉预算需要已载入的 PNG/JPEG/GIF/WebP。');
 if(url.startsWith('data:image/png;base64,'))return frozenPngImageCost(url,quality);
 const match=/^data:(image\/(?:jpeg|gif|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(url);
 if(!match)throw bad('视觉预算只接受本地 PNG/JPEG/GIF/WebP，不访问远程图片。');
 const bytes=Buffer.from(match[2],'base64');
 if(bytes.length>CHAT_IMAGE_BYTES||chatImageMime(bytes)!==match[1])throw bad('图像类型或尺寸不匹配。');
 let dims;try{dims=imageSize(bytes);}catch{throw bad('无法读取图像尺寸。');}
 if(({jpg:'image/jpeg',gif:'image/gif',webp:'image/webp'})[dims.type]!==match[1])throw bad('图像声明类型不符。');
 return imageBudgetDimensions(dims.width,dims.height,quality);
}
export function createFrozenOpenAIBudget({providerModelId,queryModel=providerModelId,imageQuality='auto',allowVersionedGptAlias=false,ownedMultitext=false}={}){
 if(providerModelId!==queryModel)throw bad('冻结预算必须显式绑定本次用户选定模型，而不是另一个默认模型。');
 const tokenizerModel=resolveReviewedFrozenTokenizer(queryModel,{allowVersionedGptAlias}),encoding=tiktoken.encoding_for_model(tokenizerModel);
 let disposed=false;
 const check=options=>{if(disposed||options?.modelId!==providerModelId)throw bad('冻结 tokenizer 的模型绑定已变化。');};
 const old0301=queryModel.includes('gpt-3.5-turbo-0301');
 const singleFull=message=>{
  let tokens=old0301?4:3;
  for(const [k,v] of Object.entries(message)){
   if(typeof v!=='string')throw bad('字符串之外的消息字段需专门冻结合同。');
   tokens+=encoding.encode(v).length;
   if(k==='name')tokens+=old0301?-1:1;
  }
  return tokens+3+(old0301?9:0);
 };
 const countOne=message=>{
  if(!message||!['system','user','assistant','developer'].includes(message.role)||Object.keys(message).some(k=>!['role','content','name'].includes(k)))throw bad('消息角色/字段未审核。');
  const name=message.name;
  if(name!=null&&typeof name!=='string')throw bad('消息 speaker 格式无效。');
  if(typeof message.content==='string')return !message.content&&!name?0:singleFull({role:message.role,content:message.content,...(name?{name}:{})})-2;
  if(!Array.isArray(message.content))throw bad('不支持此消息内容。');
  let content='',media=0,hasText=false,extraText=0;
  for(const p of message.content){
   if(p?.type==='text'&&typeof p.text==='string'&&Object.keys(p).every(k=>['type','text'].includes(k))){if(hasText){if(!ownedMultitext)throw bad('多个文本片段尚无冻结 token 计数对照。');extraText+=encoding.encode(p.text).length+1;}else {content=p.text;hasText=true;}}
   else if(p?.type==='image_url'&&typeof p.image_url?.url==='string'&&Object.keys(p.image_url).every(k=>['url','detail'].includes(k)))media+=frozenImageCost(p.image_url.url,p.image_url.detail||imageQuality);
   else throw bad('此媒体 token 尚未审核。');
  }
  const base=content||name||extraText?singleFull({role:message.role,content,...(name?{name}:{})})-2:0;
  return base+media+extraText;
 };
 return Object.freeze({
  modelId:providerModelId,tokenizerModel,profile:ownedMultitext?'frost-native-budget-multitext-v1':'st-1.19-openai-budget-v1',upstreamBillingVerified:false,
  countTokens(value,options){check(options);return value?singleFull({content:String(value)}):0;},
  countMessageTokens(messages,options){check(options);if(!Array.isArray(messages))throw bad('预算需要完整消息计划。');return messages.reduce((n,m)=>n+countOne(m),0);},
  countExampleTokens(message,options){check(options);return countOne(message);},
  dispose(){if(!disposed){disposed=true;encoding.free();}}
 });
}
