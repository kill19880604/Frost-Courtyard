// Explicit old ST/Novel/Agnai/Risu file imports, no third-party runtime.
import {readPngTextMetadata} from '../characters/card.mjs';
import {convertAgnaiMemoryBook,convertNovelLorebook,convertRisuLorebook} from '../adapters/frozen-world-import-1_19/index.mjs';
const MAX=32*1024*1024;
const fail=(status,message)=>{throw Object.assign(Error(message),{status,statusCode:status,code:'native-world-import'});};
const obj=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
function decode(input){if(typeof input!=='string'||input.length>Math.ceil(MAX/3)*4+4||! /^[A-Za-z0-9+/]+={0,2}$/.test(input))fail(400,'世界书文件编码无效或超过32 MiB。');const b=Buffer.from(input,'base64');if(!b.length||b.length>MAX||b.toString('base64').replace(/=+$/,'')!==input.replace(/=+$/,''))fail(400,'世界书文件长度或编码不一致。');return b;}
function document(bytes){let d;try{d=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes).replace(/^\uFEFF/,''));}catch{fail(422,'世界书 JSON 无法解析；原文件未改动。');}if(!obj(d))fail(422,'世界书必须是 JSON 对象。');return d;}
export function convertNativeWorldImport({format,data}){
 if(!['json','lorebook','png'].includes(format))fail(400,'只接受 .json、.lorebook 或含 Novel 元数据的 .png。');const source=decode(data);let bytes=source,d;
 if(format==='png'){let text;try{text=readPngTextMetadata(source,'naidata').toString('latin1').replace(/[\r\n\t ]/g,'');}catch{fail(422,'PNG 中没有唯一且完整的 naidata 世界书数据。');}bytes=decode(text);}
 d=document(bytes);
 const kinds=[...(d.lorebookVersion!==undefined?['novel']:[]),...(d.kind==='memory'?['agnai']:[]),...(d.type==='risu'?['risu']:[])];
 if(kinds.length>1)fail(422,'原文件声明多种不同世界书格式，不能猜测。');
 if(!kinds.length){if(!obj(d.entries))fail(422,'未知旧世界书格式；请选择 ST、Novel、Agnai 或 Risu 原文件。');return {format:'st',bytes};}
 const kind=kinds[0],rows=kind==='risu'?d.data:d.entries;if(!Array.isArray(rows)||rows.length>100000||rows.some(r=>!obj(r)))fail(422,'旧格式世界书条目无法安全转换。');
 let converted;try{converted=kind==='novel'?convertNovelLorebook(d):kind==='agnai'?convertAgnaiMemoryBook(d):convertRisuLorebook(d);}catch{fail(422,'旧格式条目字段不完整；未生成错误世界书。');}
 // Original Risu converter used a numeric truthy value in the switch. Preserve the
 // exact old scanner truthiness in native boolean representation, not a different rate.
 if(kind==='risu')for(const e of Object.values(converted.entries))if(typeof e.useProbability==='number')e.useProbability=Boolean(e.useProbability);
 for(const e of Object.values(converted.entries))if(!Array.isArray(e.key)||!e.key.every(x=>typeof x==='string')||!Array.isArray(e.keysecondary)||!e.keysecondary.every(x=>typeof x==='string')||typeof e.content!=='string')fail(422,'转换后的关键词或正文不是旧世界书支持的文字。');
 bytes=Buffer.from(JSON.stringify(converted,null,4)+'\n');if(bytes.length>MAX)fail(413,'转换结果超过32 MiB。');return {format:kind,bytes};
}
