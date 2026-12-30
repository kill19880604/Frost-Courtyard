// Extracted unchanged behavior from the former Frost worldbook-panel
// setKey/getKey. Shared by both views so entering a new shell does not alter
// old empty, multiline, comma, regexp or whitespace keyword values.
export function encodeWorldKeywords(values){
 const json=values.some(v=>v===''||v.includes('\n')||v.includes('\r'));
 return {mode:json?'json':'lines',text:json?JSON.stringify(values,null,2):values.join('\n')};
}
export function decodeWorldKeywords(text,mode){
 if(mode==='lines')return text.split(/\r?\n/).filter(x=>x!=='');
 let value;try{value=JSON.parse(text);}catch{throw Error('旧多行关键词须为有效的 JSON 字符串数组。');}
 if(!Array.isArray(value)||value.some(x=>typeof x!=='string'))throw Error('关键词必须是字符串数组。');return value;
}
