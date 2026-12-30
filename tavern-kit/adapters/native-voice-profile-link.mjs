import {createHash,timingSafeEqual} from 'node:crypto';
const BASE='/_native-backend/v1/voice-profile/',MAX=15*1024*1024,MAX_JSON=22*1024*1024;
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x),id=x=>typeof x==='string'&&/^[\w-]{1,80}$/.test(x),sha=b=>createHash('sha256').update(b).digest('hex');
const fail=(status,message)=>Object.assign(Error(message),{status,statusCode:status,code:'native-voice-profile'});
const eq=(a,b)=>hex(a)&&hex(b)&&timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));
function exact(v,keys){return v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).every(k=>keys.includes(k));}
function str(v,max){return typeof v==='string'&&v.trim()&&v.length<=max&&!v.includes('\0');}
const ops=Object.freeze({list:[],add:['name','text','audio','activate'],activate:['id','allowOffline'],delete:['id'],audio:['id']});
export const nativeVoiceProfileRoutes=Object.freeze(Object.fromEntries(Object.entries(ops).map(([k,v])=>['voice-profile-'+k,v])));
function validate(op,b){
 if(!Object.hasOwn(ops,op)||!exact(b,ops[op]))throw fail(400,'音色操作字段无效。');
 if(op==='add'){
  if(!str(b.name,60)||!str(b.text,400)||typeof b.audio!=='string'||b.audio.length>Math.ceil(MAX/3)*4||typeof b.activate!=='boolean')throw fail(400,'请选择 WAV、填写音色和原文，并明确是否启用。');
  const bytes=Buffer.from(b.audio,'base64');if(bytes.toString('base64')!==b.audio)throw fail(422,'WAV 字节不完整。');validateNativeVoiceWav(bytes);
 }else if(op!=='list'&&(!id(b.id)||op==='activate'&&typeof b.allowOffline!=='boolean'))throw fail(400,'请指定原位音色和明确的启用方式。');
}
// Validate only ordinary PCM/float WAVE samples, preserving selected original bytes.
export function validateNativeVoiceWav(b){
 if(!Buffer.isBuffer(b)||b.length<1024||b.length>MAX||b.toString('ascii',0,4)!=='RIFF'||b.toString('ascii',8,12)!=='WAVE'||b.readUInt32LE(4)!==b.length-8)throw fail(422,'音色需要 1 KB–15 MB 完整标准 WAV。');
 let fmt=null,data=null,count=0,at=12;
 while(at<b.length){if(++count>4096||at+8>b.length)throw fail(422,'WAV 块损坏。');
  const type=b.toString('ascii',at,at+4),n=b.readUInt32LE(at+4),start=at+8,end=start+n;if(end+(n%2)>b.length)throw fail(422,'WAV 块长度不完整。');
  if(type==='fmt '){if(fmt||n<16)throw fail(422,'WAV 格式块无效。');const codec=b.readUInt16LE(start),channels=b.readUInt16LE(start+2),rate=b.readUInt32LE(start+4),byteRate=b.readUInt32LE(start+8),align=b.readUInt16LE(start+12),bits=b.readUInt16LE(start+14);
   let encoding=codec;
   if(codec===65534){if(n<40||b.readUInt16LE(start+16)<22||!b.subarray(start+26,start+40).equals(Buffer.from('000000001000800000aa00389b71','hex')))throw fail(422,'不支持此 WAV 扩展编码。');encoding=b.readUInt16LE(start+24);}
   if(![1,3].includes(encoding)||channels<1||channels>16||rate<8000||rate>192000||![8,16,24,32,64].includes(bits)||encoding===1&&bits===64||encoding===3&&![32,64].includes(bits)||align!==channels*bits/8||byteRate!==rate*align)throw fail(422,'WAV 音频采样参数无效。');fmt={align,rate};
  }
  if(type==='data'){if(data!==null||!n)throw fail(422,'WAV 音频数据块缺失或重复。');data=n;}
  at=end+(n%2);
 }
 if(!fmt||!data||data%fmt.align)throw fail(422,'WAV 不包含完整样本。');return {duration:data/fmt.align/fmt.rate};
}
function checkGrant(grant){if(!hex(grant?.token)||typeof grant.runId!=='string'||!/^[A-Za-z0-9_.-]{1,128}$/.test(grant.runId))throw fail(503,'缺少本轮音色后台授权。');}
export function nativeVoiceProfileView(value,synthetic){
 if(!value||!Array.isArray(value.profiles)||value.profiles.length>2000)throw fail(422,'音色目录无有效回执。');
 const profiles=value.profiles.map(p=>{if(!id(p?.id)||!str(p.name,60)||typeof p.text!=='string'||p.text.length>400)throw fail(422,'原音色目录含有无法安全识别的记录，未改动。');return {id:p.id,name:p.name,text:p.text,createdAt:Number.isFinite(p.createdAt)?p.createdAt:0};});
 if(new Set(profiles.map(x=>x.id)).size!==profiles.length)throw fail(422,'音色目录存在重复身份。');
 const selected=k=>id(value[k])?value[k]:'';
 return {synthetic,profiles,activeId:selected('activeId'),appliedId:selected('appliedId'),desiredId:selected('desiredId'),protectedIds:Array.isArray(value.protectedIds)?value.protectedIds.filter(id):[],...(typeof value.synced==='boolean'?{synced:value.synced}:{}),...(typeof value.activated==='boolean'?{activated:value.activated}:{}),...(typeof value.pending==='boolean'?{pending:value.pending}:{}),...(value.sampleRetained===true?{sampleRetained:true}:{})};
}
function reply(res,status,v){if(!res.destroyed){res.writeHead(status,{'Content-Type':'application/json;charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(v));}}
async function readJson(req){if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||'')||req.headers['content-encoding'])throw fail(415,'只接受 JSON。');let n=0;const a=[];for await(const c of req){n+=c.length;if(n>MAX_JSON)throw fail(413,'音色请求超过 22 MiB。');a.push(c);}try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(a)));}catch{throw fail(400,'音色请求格式无效。');}}
function audioView(value){const b=Buffer.from(value);validateNativeVoiceWav(b);return {type:'audio/wav',bytes:b.length,sha256:sha(b),base64:b.toString('base64')};}
export function createNativeVoiceProfileBackplane({grant,synthetic,invoke,lifetimeSignal}){
 checkGrant(grant);if(typeof synthetic!=='boolean'||typeof invoke!=='function')throw fail(503,'音色管理协调器不可用。');
 return {async handle(req,res){const url=String(req.url||'');if(!url.startsWith(BASE))return false;
  try{if(lifetimeSignal?.aborted)throw fail(503,'本机音色后台正在关闭。');
   if(!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)||req.headers.host!=='127.0.0.1:'+req.socket.localPort||['origin','cookie','referer','sec-fetch-site'].some(k=>req.headers[k]!==undefined)||!eq(req.headers['x-frost-native-backend'],grant.token)||req.headers['x-frost-native-run']!==grant.runId)throw fail(403,'仅允许本轮已授权的本机音色后台。');
   if(req.method!=='POST')throw fail(404,'未知音色操作。');const op=url.slice(BASE.length),b=await readJson(req);validate(op,b);
   const r=await invoke(op,b);reply(res,200,{runId:grant.runId,data:op==='audio'?audioView(r):nativeVoiceProfileView(r,synthetic)});
  }catch(e){const status=[400,403,404,409,413,415,422,429,503].includes(e?.statusCode??e?.status)?e.statusCode??e.status:503;reply(res,status,{error:status===409?'原音色仍可能在用或状态已变化，未删除样本。':status===422?'音色原件或 WAV 格式无效。':status===403?'本轮音色授权不匹配。':status===503?'音色服务未取得原位授权或尚未就绪。':'音色操作未确认，请刷新后核对。'});}
  return true;
 }};
}
export function createNativeVoiceProfileLink({grant,port,synthetic,fetcher=fetch}){
 checkGrant(grant);if(!Number.isInteger(port)||port<1024||port>65535||typeof synthetic!=='boolean')throw fail(503,'本机音色端口未确认。');
 const url='http://127.0.0.1:'+port,headers={'X-Frost-Native-Backend':grant.token,'X-Frost-Native-Run':grant.runId};
 async function request(op,b={}){validate(op,b);const signal=AbortSignal.timeout(30000),h=await fetcher(url+'/_native-backend/v1/health',{headers,signal,redirect:'error',cache:'no-store'});
  if(!h.ok)throw fail(503,'未确认本轮音色后台。');const v=await h.json();if(v?.appIdentity!=='frost-native-bridge'||v.protocol!==1||v.runId!==grant.runId||v.synthetic!==synthetic)throw fail(409,'音色后台并非本轮协调器。');
  const r=await fetcher(url+BASE+op,{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(b),signal,redirect:'error',cache:'no-store'});
  if(!r.ok){await r.body?.cancel();throw fail(r.status,r.status===409?'音色仍可能在用或状态已变化，未确认删除。':r.status===422?'音色原件或 WAV 不完整。':'音色操作未确认；无自动重试。');}
  let n=0;const parts=[];for await(const x of r.body){n+=x.length;if(n>(op==='audio'?MAX_JSON:4*1024*1024))throw fail(413,'音色回执过大。');parts.push(x);}const answer=JSON.parse(Buffer.concat(parts).toString('utf8'));if(answer.runId!==grant.runId||op!=='audio'&&answer.data?.synthetic!==synthetic)throw fail(409,'后台启动代次不一致。');
  if(op==='audio'){const m=answer.data,b=Buffer.from(m?.base64||'','base64');if(m?.type!=='audio/wav'||m.bytes!==b.length||m.sha256!==sha(b)||b.toString('base64')!==m.base64)throw fail(502,'试听的原件字节不完整。');validateNativeVoiceWav(b);}
  return answer.data;
 }
 return Object.freeze({request});
}
export function createNativeVoiceProfileRoutes(link){return (name,b)=>{if(!link)throw fail(503,'当前窗口没有本轮已授权音色后台。');const op=name.slice('voice-profile-'.length),fields=ops[op];if(!Object.hasOwn(nativeVoiceProfileRoutes,name))throw fail(404,'未知音色操作。');return link.request(op,Object.fromEntries(fields.filter(k=>b[k]!==undefined).map(k=>[k,b[k]])));};}
