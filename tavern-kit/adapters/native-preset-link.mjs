// Native Web preset management uses existing WorkspaceStore sole canonical writer.
import {timingSafeEqual,randomUUID} from 'node:crypto';
import {normalizePreset} from '../workspace/store.mjs';
import {CONFIG_FIELDS} from '../../extensions/courtyard-workspace/character-config.js';
import {presetFields,presetRevision,publicPreset} from '../native-workspace/preset-config.mjs';
const BASE='/_native-backend/v1/presets/';
const fail=(status,message)=>Object.assign(Error(message),{status,statusCode:status,code:'native-presets'});
const hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v),safeId=v=>typeof v==='string'&&v.length>0&&v.length<=128&&!/[\\/:*?"<>|\x00-\x1f]/.test(v);
const exact=(x,k)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).every(z=>k.includes(z));
const eq=(a,b)=>hex(a)&&hex(b)&&timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));
const fields=['id','name','character','isCharacterDefault','overrides',...CONFIG_FIELDS];
function checked(op,b){
 if(op==='list'){if(!exact(b,[]))throw fail(400,'预设列表不接收额外字段。');return;}
 if(op==='delete'){if(!exact(b,['id','revision'])||!safeId(b.id)||!hex(b.revision))throw fail(400,'删除预设缺少原版身份。');return;}
 if(op!=='save'||!exact(b,['preset','revision','confirmReplaceDefault'])||!hex(b.revision)||!exact(b.preset,fields)||typeof b.preset.name!=='string'||!b.preset.name.trim()||b.preset.name.length>80||typeof b.preset.character!=='string'||!b.preset.character.toLowerCase().endsWith('.png')||typeof b.preset.isCharacterDefault!=='boolean'||b.preset.id!==undefined&&!safeId(b.preset.id)||b.confirmReplaceDefault!==undefined&&typeof b.confirmReplaceDefault!=='boolean')throw fail(400,'预设保存字段无效。');
 const p=b.preset;const x=presetFields(p,{allowPartial:true});
 if(!['inherit','custom','deepseek','agy','work'].includes(x.source)||x.source!=='inherit'&&!x.model||x.source==='inherit'&&x.model)throw fail(422,'预设模型来源/原始ID不完整，未猜测。');
 if(p.overrides!==undefined&&(!exact(p.overrides,CONFIG_FIELDS)||Object.values(p.overrides).some(v=>typeof v!=='boolean')))throw fail(400,'预设继承字段无效。');
}
function summary(list,roleExists){
 const rows=list.map(p=>{
  let v;try{v=publicPreset(p);}catch{if(!safeId(p?.id)||typeof p?.name!=='string'||!p.name||typeof p?.character!=='string')throw fail(422,'原预设目录存在无法安全确认的标识。');return {id:p.id,name:p.name.slice(0,80),character:p.character.slice(0,240),unsupported:true,isCharacterDefault:p.isCharacterDefault===true};}
  return {...v,...(!roleExists(p.character)?{roleUnavailable:true}:{})};
 });return {revision:presetRevision(list),presets:rows};
}
export function createNativePresetService({store,roleExists}){
 if(!store||typeof store.commit!=='function'||typeof roleExists!=='function')throw fail(503,'当前预设协调器不可用。');
 return async(op,b)=>{
  checked(op,b);if(store.nativeBinding)store.assertNativeFile();if(op==='list')return summary(store.data.presets,roleExists);
  return store.commit(current=>{
   const list=current.presets;if(presetRevision(list)!==b.revision)throw fail(409,'预设已在另一窗口更新，未覆盖。');
   if(op==='delete'){if(!list.some(p=>p.id===b.id))throw fail(404,'原预设不存在。');const next=list.filter(p=>p.id!==b.id);return {nextData:{...current,presets:next},result:summary(next,roleExists)};}
   const requested=b.preset;if(!roleExists(requested.character))throw fail(403,'所选角色未在当前网页账号登记。');
   const old=requested.id?list.find(p=>p.id===requested.id):null;if(requested.id&&!old)throw fail(404,'待编辑的预设已不存在。');
   const item=normalizePreset({...requested,id:old?.id??randomUUID()});
   if(!old&&list.length>=40)throw fail(422,'最多保存40份组合。');
   const others=list.filter(p=>p.id!==item.id),replaces=others.filter(p=>p.character===item.character&&p.isCharacterDefault===true);
   if(item.isCharacterDefault&&replaces.length&&b.confirmReplaceDefault!==true)throw fail(409,'该角色已有默认预设，须明确确认替换。');
   const preserved={...old,...item};for(const k of ['voiceProfileId','drawingEngine','drawingMotif','overrides','isCharacterDefault'])if(!Object.hasOwn(item,k))delete preserved[k];
   const next=list.map(p=>p.id===item.id?preserved:item.isCharacterDefault&&p.character===item.character&&p.isCharacterDefault===true?Object.fromEntries(Object.entries(p).filter(([k])=>k!=='isCharacterDefault')):p);
   if(!old)next.push(preserved);
   return {nextData:{...current,presets:next},result:summary(next,roleExists)};
  });
 };
}
function grantCheck(g){if(!hex(g?.token)||!/^[a-zA-Z0-9_.-]{1,128}$/.test(g?.runId||''))throw fail(503,'无本轮预设后台授权。');}
async function body(req){if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||'')||req.headers['content-encoding'])throw fail(415,'只接收JSON。');let n=0;const a=[];for await(const c of req){n+=c.length;if(n>32*1024)throw fail(413,'预设参数过大。');a.push(c);}try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(a)));}catch{throw fail(400,'预设请求无效。');}}
const reply=(res,status,b)=>{res.writeHead(status,{'content-type':'application/json;charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});res.end(JSON.stringify(b));};
export function createNativePresetBackplane({grant,synthetic,store,roleExists,lifetimeSignal}){
 grantCheck(grant);if(typeof synthetic!=='boolean')throw fail(503,'预设账号未确认。');const invoke=createNativePresetService({store,roleExists});
 return {async handle(req,res){const url=String(req.url||'');if(!url.startsWith(BASE))return false;try{
  if(lifetimeSignal?.aborted||!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)||req.headers.host!=='127.0.0.1:'+req.socket.localPort||['origin','cookie','referer','sec-fetch-site'].some(k=>req.headers[k]!==undefined)||!eq(req.headers['x-frost-native-backend'],grant.token)||req.headers['x-frost-native-run']!==grant.runId)throw fail(403,'仅本轮宿主可读写预设。');
  if(req.method!=='POST')throw fail(404,'未知预设操作。');const op=url.slice(BASE.length),b=await body(req);const r=await invoke(op,b);reply(res,200,{runId:grant.runId,synthetic,data:r});
 }catch(e){const status=[400,403,404,409,413,415,422,503].includes(e.statusCode??e.status)?e.statusCode??e.status:503;reply(res,status,{error:status===503?'预设协调器没有确认保存。':e.message});}return true;}};
}
export function createNativePresetLink({grant,port,synthetic,fetcher=fetch}){
 grantCheck(grant);if(!Number.isInteger(port)||port<1024||port>65535||typeof synthetic!=='boolean')throw fail(503,'预设后台端口未确认。');
 const origin='http://127.0.0.1:'+port,headers={'X-Frost-Native-Backend':grant.token,'X-Frost-Native-Run':grant.runId};
 return {async request(op,b={}){checked(op,b);const signal=AbortSignal.timeout(15000),h=await fetcher(origin+'/_native-backend/v1/health',{headers,signal,redirect:'error',cache:'no-store'});if(!h.ok)throw fail(503,'预设后台未就绪。');const hi=await h.json();
  if(hi.appIdentity!=='frost-native-bridge'||hi.protocol!==1||hi.runId!==grant.runId||hi.synthetic!==synthetic)throw fail(409,'预设后台不属于本轮。');
  const r=await fetcher(origin+BASE+op,{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(b),signal,redirect:'error',cache:'no-store'});const j=await r.json();if(!r.ok)throw fail(r.status,j.error||'预设操作未确认。');if(j.runId!==grant.runId||j.synthetic!==synthetic)throw fail(409,'预设后台代次不一致。');return j.data;
 }};
}
