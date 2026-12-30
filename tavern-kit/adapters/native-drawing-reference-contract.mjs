// Pure same-launch reference contract; no network, filesystem, image decoder or HTML parser.
import {createHash,timingSafeEqual} from 'node:crypto';
import {artwork,referenceSites} from '../drawing/reference-site-contract.mjs';
export const BASE='/_native-backend/v1/drawing-reference/',HEALTH='/_native-backend/v1/health',MAX=6*1024*1024;
const fields=Object.freeze({find:['query','sites','character','artist','outfit','pose','confirmed'],preview:['key'],select:['key','previewSha256','confirmed']});
export const nativeDrawingReferenceFields=Object.freeze(Object.fromEntries(Object.entries(fields).map(([k,v])=>['tools-reference-'+k,v])));
export const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x),uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(x),hash=b=>createHash('sha256').update(b).digest('hex');
export const fail=(status,message)=>Object.assign(Error(message),{status,statusCode:status,code:'native-drawing-reference'});
export const eq=(a,b)=>hex(a)&&hex(b)&&timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));
export function grantCheck(g){if(!hex(g?.token)||typeof g.runId!=='string'||!/^[A-Za-z0-9_.-]{1,128}$/.test(g.runId))throw fail(503,'缺少本次参考图后台授权。');}
function text(v,max){return typeof v==='string'&&v.length<=max&&!/[\0-\x1f\x7f]/.test(v);}
export function validate(op,b){
 if(!Object.hasOwn(fields,op)||!b||typeof b!=='object'||Array.isArray(b)||Object.keys(b).some(k=>!fields[op].includes(k)))throw fail(400,'未知参考图操作字段。');
 if(op!=='find'){if(!uuid(b.key)||op==='select'&&(b.confirmed!==true||!hex(b.previewSha256)))throw fail(400,'请选择本轮已预览候选并明确确认。');return {key:b.key,...(op==='select'&&{confirmed:true,previewSha256:b.previewSha256})};}
 if(b.confirmed!==true||!text(b.query,180)||!Array.isArray(b.sites)||!b.sites.length||b.sites.length>4||new Set(b.sites).size!==b.sites.length||b.sites.some(s=>!Object.hasOwn(referenceSites,s)))throw fail(400,'请填写公开搜索词、选择固定网站并明确开始搜索。');
 const tags={};for(const k of ['character','artist','outfit','pose']){const v=b[k]??'';if(!text(v,95)||/:|https?\/\/|[\/\\]/i.test(v))throw fail(400,'交叉标签只接受标签名称，不接受链接或站点指令。');tags[k]=v.trim();}
 let query=b.query.trim();const url=/^https:\/\/\S+$/i.test(query)?query:undefined;
 if(url&&!b.sites.some(site=>artwork(site,url)))throw fail(400,'仅可填写这四个图站的公开作品链接。');
 if(!url&&(/(?:https?:\/\/|www\.|rating\s*:|file:|javascript:)/i.test(query)))throw fail(400,'关键词不得包含任意网址或站点筛选指令。');
 if(!query)query=Object.values(tags).filter(Boolean).join(', ');
 if(!query)throw fail(400,'请输入角色、作品或标签。');
 const active=!b.query.trim()?b.sites.filter(s=>['danbooru','safebooru'].includes(s)):b.sites;
 if(!active.length)throw fail(400,'交叉标签需要勾选 Danbooru 或 Safebooru。');
 return {query,sites:active,...(url?{url}:{}),...tags,chrome:false,automatic:false};
}
export function checkReceipt(v){const b=Buffer.from(v?.base64||'','base64');if(!['image/png','image/jpeg','image/webp'].includes(v?.mimeType)||!b.length||b.length>MAX||b.length!==v.bytes||b.toString('base64')!==v.base64||hash(b)!==v.sha256)throw fail(422,'参考图回执不完整。');return v;}
export async function bounded(stream,max){if(!stream)throw fail(502,'缺少本次参考图回执。');const parts=[];let n=0;for await(const c of stream){n+=c.length;if(n>max)throw fail(413,'参考图请求或回执过大。');parts.push(c);}try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts)));}catch{throw fail(400,'参考图请求或回执不是 JSON。');}}
