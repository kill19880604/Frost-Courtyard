// Reuse pngjs 7.0.0, the original ST's locked MIT PNG decoder. The new
// boundary only checks declared sizes and bounded compressed input before
// invoking that existing decoder; it never resamples or re-encodes the card.
import {PNG} from 'pngjs';import {inflateSync} from 'node:zlib';
import {plainAvatarImageInfo} from '../characters/card.mjs';
const types={0:{channels:1,bits:[1,2,4,8,16]},2:{channels:3,bits:[8,16]},3:{channels:1,bits:[1,2,4,8]},4:{channels:2,bits:[8,16]},6:{channels:4,bits:[8,16]}};
const adam7=[[0,0,8,8],[4,0,8,8],[0,4,4,8],[2,0,4,4],[0,2,2,4],[1,0,2,2],[0,1,1,2]];
const requireValid=(v)=>{if(!v)throw Error('Invalid bounded PNG avatar pixels.');};
export function validateNativeAvatar(image){
 const raw=plainAvatarImageInfo(image),t=types[raw.colorType];requireValid(t?.bits.includes(raw.bitDepth)&&raw.compression===0&&raw.filter===0&&[0,1].includes(raw.interlace)&&raw.idat.length>0);
 const extent=(n,o,s)=>n<=o?0:Math.ceil((n-o)/s),bytes=(w,h)=>w&&h?h*(1+Math.ceil(w*t.channels*raw.bitDepth/8)):0;
 const expected=raw.interlace?adam7.reduce((n,[x,y,dx,dy])=>n+bytes(extent(raw.width,x,dx),extent(raw.height,y,dy)),0):bytes(raw.width,raw.height);
 requireValid(expected>0&&expected<=34*1024*1024);
 // For interlaced inputs pngjs's upstream sync parser can allocate before
 // knowing the inflated size; bound it here and verify the whole zlib stream.
 const decodedStream=inflateSync(raw.idat,{maxOutputLength:expected,info:true});requireValid(decodedStream.buffer.length===expected&&decodedStream.engine.bytesWritten===raw.idat.length);
 const decoded=PNG.sync.read(image,{checkCRC:true});requireValid(decoded.width===raw.width&&decoded.height===raw.height&&decoded.data.length===raw.width*raw.height*4);
 return image;
}
