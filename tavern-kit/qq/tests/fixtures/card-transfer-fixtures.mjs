import { crc32, deflateSync } from 'node:zlib';
const signature=Buffer.from([137,80,78,71,13,10,26,10]);
export const pixelBytes=Buffer.from([0,96,165,220,255,178,127,220,180]);
function chunk(type,data){const b=Buffer.alloc(data.length+12);b.writeUInt32BE(data.length);b.write(type,4);data.copy(b,8);b.writeUInt32BE(crc32(b.subarray(4,-4)),b.length-4);return b;}
const tag=(keyword,raw)=>chunk('tEXt',Buffer.concat([Buffer.from(keyword+'\0'),Buffer.from(Buffer.from(raw,'utf8').toString('base64'))]));
export const v2='{ "spec":"chara_card_v2", "spec_version":"2.0", "data":{"name":"旧版本的霜庭角色","description":"V2 独立设定","first_mes":"V2 开场白","alternate_greetings":["V2 备用一","V2 备用二"],"character_book":{"entries":[{"id":11,"content":"V2 本地世界书"}]},"extensions":{"future_id":90071992547409930031}} }';
export const v3='{ "spec":"chara_card_v3", "spec_version":"3.0", "data":{"name":"雪羽 · 预览样品","description":"仅供界面测试的虚构角色。","first_mes":"欢迎回到霜庭。","alternate_greetings":["V3 备用"],"character_book":{"entries":[{"id":22,"content":"V3 本地世界书"}]},"extensions":{"future_id":90071992547409930033,"unchanged":"保留原文字"},"assets":[{"name":"main","uri":"ccdefault:"}]}, "unknown_root":[1,2,true] }';
export const future=v3.replace('chara_card_v3','chara_card_v4').replace('"3.0"','"4.0"');
export function makePng(first=v2,second=v3){
 const header=Buffer.alloc(13);header.writeUInt32BE(2);header.writeUInt32BE(1,4);header[8]=8;header[9]=6;
 return Buffer.concat([signature,chunk('IHDR',header),chunk('tEXt',Buffer.from('Comment\0fixture-only')),chunk('vpAg',Buffer.from([11,12,13])),
 chunk('IDAT',deflateSync(pixelBytes)),tag('chara',first),tag('ccv3',second),chunk('IEND',Buffer.alloc(0))]);
}
export function rows(b){const a=[];for(let p=8;p<b.length;){const n=b.readUInt32BE(p),type=b.toString('ascii',p+4,p+8),e=p+n+12,payload=b.subarray(p+8,e-4),sep=payload.indexOf(0),keyword=type==='tEXt'?payload.subarray(0,sep).toString('utf8'):'';a.push({type,keyword,raw:b.subarray(p,e),...(keyword==='chara'||keyword==='ccv3'?{card:Buffer.from(payload.subarray(sep+1).toString('ascii'),'base64').toString('utf8')}:{})});p=e;}return a;}
export const nonCards=b=>rows(b).filter(r=>!r.card).map(r=>r.raw);
