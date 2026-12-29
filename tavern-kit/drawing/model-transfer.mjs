// Only a user-requested import can reach this module. Models are treated as data;
// no model is executed here. All actual transfers go through the pinned Windows system curl.
import {createWriteStream} from 'node:fs';
import {createHash} from 'node:crypto';
import {Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {holdVerifiedSystemCurl} from './checked-os-curl.mjs';

const MAX=1024**3, INDEX_MAX=8*1024**2;
export function permittedModelURL(value,initial=false){
  const u=value instanceof URL?value:new URL(value);
  const ok=initial?/^(?:www\.)?modelscope\.cn$/i.test(u.hostname):/^(?:(?:www|cdn-lfs-cn-[0-9]+)\.)?modelscope\.cn$/i.test(u.hostname);
  if(!ok||u.protocol!=='https:'||u.username||u.password||u.port||u.hash)throw Error('只允许魔搭大陆 modelscope.cn HTTPS 直连地址；没有连接该跳转目标。');
  return u;
}
export function modelObject(value){
  const u=permittedModelURL(value,true);
  const m=/^\/models\/([^/]+)\/([^/]+)\/resolve\/([^/]+)\/(.+)$/.exec(u.pathname);
  if(!m)throw Error('缺少魔搭仓库、版本或文件。');
  const owner=decodeURIComponent(m[1]),repo=decodeURIComponent(m[2]),rev=decodeURIComponent(m[3]),parts=m[4].split('/').map(decodeURIComponent);
  if(![owner,repo,rev].every(x=>/^[a-zA-Z0-9_.-]{1,180}$/.test(x)&&!['.','..'].includes(x))||
     parts.some(x=>!x||['.','..'].includes(x)||/[/\\\x00-\x1f]/.test(x))||!/\.safetensors$/i.test(parts.at(-1)))throw Error('魔搭文件名称或版本无效。');
  const name=parts.join('/'),base='https://modelscope.cn/api/v1/models/'+encodeURIComponent(owner)+'/'+encodeURIComponent(repo)+'/repo';
  const index=new URL(base+'/files');index.searchParams.set('Revision',rev);index.searchParams.set('Recursive','false');
  if(parts.length>1)index.searchParams.set('Root',parts.slice(0,-1).join('/'));
  return {name,base,index:index.href};
}
export function pinModelFile(ref,listing,{expectedSha256}={}){
  const matches=listing?.Data?.Files?.filter(row=>row.Path===ref.name&&row.Type!=='tree')||[];
  if(matches.length!==1)throw Error('在魔搭官方版本清单未能唯一确认此文件，没有开始下载。');
  const f=matches[0],size=Number(f.Size),sha=String(f.Sha256||'').toLowerCase(),revision=String(f.Revision||'');
  if(!Number.isSafeInteger(size)||size<=0||size>MAX||!/^[a-f0-9]{64}$/.test(sha)||!/^[a-f0-9]{40,64}$/i.test(revision))throw Error('魔搭清单缺少精确大小、SHA-256 或不可变版本，未下载。');
  if(expectedSha256!=null&&sha!==String(expectedSha256).toLowerCase())throw Error('指定 SHA-256 与官方版本清单不一致。');
  const url=new URL(ref.base);url.searchParams.set('Revision',revision);url.searchParams.set('FilePath',ref.name);
  return {url:url.href,bytes:size,sha256:sha,revision};
}
function closed(p){
  return new Promise((yes,no)=>{p.once('error',()=>no(Error('系统 curl 未能运行或已取消。')));p.once('close',c=>c===0?yes():no(Error('魔搭直连传输失败，未更改原模型。')));});
}
async function collect(p,cap){
  const finished=closed(p);
  const collect=async()=>{let n=0,buf=[];for await(const chunk of p.stdout){n+=chunk.length;if(n>cap)throw Error('魔搭清单或响应头超出限制。');buf.push(chunk);}return Buffer.concat(buf).toString('utf8');};
  const result=collect();
  try{return (await Promise.all([result,finished]))[0];}
  finally{if(p.exitCode===null)p.kill();await Promise.allSettled([result,finished]);}
}
async function follow(guard,value,signal){
  let u=permittedModelURL(value,true);
  for(let n=0;n<=5;n++){
    const out=await collect(guard.invoke(u.href,'head',8192,signal),16384);
    const [code,loc]=out.trimEnd().split(/\r?\n/);
    if(code==='200')return u.href;
    if(!['301','302','303','307','308'].includes(code)||!loc||n===5)throw Error('魔搭直连源未返回完整文件。');
    u=permittedModelURL(new URL(loc,u));
  }
}
export async function copyModelResponse(source,destination,{bytes,sha256,signal}){
  if(!Number.isSafeInteger(bytes)||bytes<=0||bytes>MAX||!/^[a-f0-9]{64}$/.test(sha256))throw Error('模型期望字节数或 SHA-256 无效。');
  let count=0;const h=createHash('sha256');
  const meter=new Transform({transform(chunk,_enc,cb){count+=chunk.length;if(count>bytes){cb(Error('模型超出清单字节数。'));return;}h.update(chunk);cb(null,chunk);}});
  await pipeline(source,meter,createWriteStream(destination,{flags:'wx',mode:0o600}),{signal});
  if(count!==bytes||h.digest('hex')!==sha256)throw Error('模型长度或 SHA-256 与官方清单不一致，原件未改动。');
  return {sha256,bytes};
}
export async function downloadModelScope(value,destination,{signal,expectedSha256,systemApproval}={}){
  const ref=modelObject(value),timer=AbortSignal.timeout(20*60_000),stop=signal?AbortSignal.any([signal,timer]):timer;
  const guard=await holdVerifiedSystemCurl(systemApproval,stop);
  try{
    const index=await collect(guard.invoke(ref.index,'metadata',INDEX_MAX,stop),INDEX_MAX);
    const pin=pinModelFile(ref,JSON.parse(index),{expectedSha256});
    const clean=await follow(guard,pin.url,stop);
    const p=guard.invoke(clean,'weights',pin.bytes,stop),finished=closed(p);
    const copying=copyModelResponse(p.stdout,destination,{...pin,signal:stop});
    try{return {...(await Promise.all([copying,finished]))[0],revision:pin.revision};}
    finally{if(p.exitCode===null)p.kill();await Promise.allSettled([copying,finished]);}
  }finally{guard.close();}
}

