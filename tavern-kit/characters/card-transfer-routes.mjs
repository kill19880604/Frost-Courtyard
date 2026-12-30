import { importCard, editCardField, exportCard } from './card.mjs';
import { createHash } from 'node:crypto';

// Request-only parser: no paths, temp files, user profile reads, writes, imports
// into the chat library, or retained card data. The desktop sends the bytes of
// the one local file explicitly selected in its file picker.
export const CHARACTER_CARD_ROUTES=new Set(['/api/character-card/preview','/api/character-card/export']);
export const CARD_BYTES_MAX=12*1024*1024;
export const CARD_REQUEST_MAX=Math.ceil(CARD_BYTES_MAX/3)*4+512*1024;
const fields=['name','description','personality','scenario','first_mes','mes_example','system_prompt','post_history_instructions','creator_notes'];
function assert(v,message,statusCode=400){if(!v)throw Object.assign(Error(message),{statusCode});}
function selected(body){
  assert(body&&typeof body==='object'&&!Array.isArray(body),'请从本机选择一张 PNG 或 JSON 角色卡。');
  assert(['png','json'].includes(body.format),'只支持 PNG 或 JSON 角色卡。');
  const data=body.data;
  assert(typeof data==='string'&&data.length>0,'角色卡为空。');
  assert(data.length<=Math.ceil(CARD_BYTES_MAX/3)*4,'角色卡超过 12 MB，请使用高级导入。',413);
  assert(/^[A-Za-z0-9+/]+={0,2}$/.test(data),'角色卡内容格式无效。');
  const b=Buffer.from(data,'base64');
  assert(b.length<=CARD_BYTES_MAX&&b.toString('base64')===data,'角色卡内容格式无效或超过 12 MB。',400);
  let doc;
  try{doc=importCard(b,{format:body.format});}
  catch(error){throw Object.assign(Error('无法读取此角色卡：'+error.message+' 原件未修改。'),{statusCode:422});}
  return {doc,sha256:createHash('sha256').update(b).digest('hex')};
}
function preview(doc,sha256){
  const data=doc.card?.data&&typeof doc.card.data==='object'&&!Array.isArray(doc.card.data)?doc.card.data:doc.card;
  const details=Object.fromEntries(fields.map(k=>[k,typeof data?.[k]==='string'?data[k]:'']));
  return {format:doc.format,version:doc.version,editable:doc.editable,warnings:doc.warnings,fields:details,cardTags:Array.isArray(data?.tags)?data.tags.filter(x=>typeof x==='string').slice(0,500).map(x=>x.slice(0,1000)):[],sha256,
    counts:{alternateGreetings:Array.isArray(data?.alternate_greetings)?data.alternate_greetings.length:0,
      loreEntries:Array.isArray(data?.character_book?.entries)?data.character_book.entries.length:0,
      extensions:data?.extensions&&typeof data.extensions==='object'?Object.keys(data.extensions).length:0,
      assets:Array.isArray(data?.assets)?data.assets.length:0}};
}
export function characterCardTransfer(route,body){
  assert(CHARACTER_CARD_ROUTES.has(route),'角色卡操作不存在。',404);
  const {doc,sha256}=selected(body);
  if(route.endsWith('/preview'))return preview(doc,sha256);
  assert(typeof body.originalSha256==='string'&&body.originalSha256===sha256,'打开的卡片已变化，请重新预览再导出。',409);
  const changes=body.changes;
  assert(changes&&typeof changes==='object'&&!Array.isArray(changes),'请明确需要修改的字段。');
  assert(Object.keys(changes).every(k=>fields.includes(k)),'只能修改工作台明确显示的角色字段。');
  let edited=doc;
  if(Object.keys(changes).length){
    assert(doc.editable,'未知格式或冲突角色卡仅可原样导出。',422);
    for(const [key,value] of Object.entries(changes)){
      assert(typeof value==='string'&&value.length<=(key==='name'?200:100000),'字段内容超出允许长度。');
      if(preview(edited,sha256).fields[key]===value)continue;
      try{edited=editCardField(edited,key,value);}
      catch(error){throw Object.assign(Error('修改未完成：'+error.message+' 原件未修改。'),{statusCode:422});}
    }
  }
  const output=exportCard(edited);
  assert(output.length<=CARD_BYTES_MAX+512*1024,'导出文件超过工作台限制，请使用高级编辑。',413);
  return {format:doc.format,version:edited.version,changed:edited!==doc,sha256:createHash('sha256').update(output).digest('hex'),data:output.toString('base64')};
}
