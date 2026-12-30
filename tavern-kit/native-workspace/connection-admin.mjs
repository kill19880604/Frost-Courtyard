// Local authenticated account, no automatic provider calls. Credential material never
// enters a public/JS response, URL query, log, or the shared chat/QQ operation ledger.
import fs from 'node:fs';import path from 'node:path';import {createHash,randomUUID} from 'node:crypto';
import {withSessionLock} from '../core/session-repository.mjs';
export const connectionAdminRoutes=Object.freeze({
 'connection-admin-read':['source'],
 'connection-admin-update':['source','revision','action','url','label','value','id','confirm'],
});
const fail=(status,message)=>{throw Object.assign(Error(message),{status,statusCode:status,code:'native-connection-admin'});};
const digest=b=>createHash('sha256').update(b).digest('hex'),plain=o=>o!==null&&typeof o==='object'&&!Array.isArray(o);
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const secretKey=source=>source==='custom'?'api_key_custom':source==='deepseek'?'api_key_deepseek':null;
function ordinary(file,optional=false){
 const s=fs.lstatSync(file,{throwIfNoEntry:false});if(!s&&optional)return null;
 if(!s||!s.isFile()||s.nlink!==1||s.isSymbolicLink()||s.size>16*1024*1024||!same(fs.realpathSync.native(file),file))fail(409,'本账号的连接资料不是可安全更新的普通文件。');
 return s;
}
function read(file,optional=false){
 if(!ordinary(file,optional))return {value:{},revision:'missing'};
 const b=fs.readFileSync(file);let v;try{v=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(b),(k,v)=>{if(typeof v==='number'&&(!Number.isFinite(v)||Number.isInteger(v)&&!Number.isSafeInteger(v)))throw Error('unsupported number');return v;});}catch{fail(422,'连接资料格式无法读取，原文件保留。');}
 if(!plain(v))fail(422,'连接资料不是对象。');return {value:v,revision:digest(b)};
}
function write(file,old,value){
 if(read(file,true).revision!==old.revision)fail(409,'另一窗口更新了本账号连接，未覆盖。');
 const tmp=path.join(path.dirname(file),'.frost-connection-'+randomUUID()+'.pending');let fd;
 try{
  fd=fs.openSync(tmp,'wx');fs.writeFileSync(fd,JSON.stringify(value,null,4)+'\n','utf8');fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;
  if(read(file,true).revision!==old.revision)fail(409,'连接资料发生冲突，未覆盖。');
  if(old.revision==='missing'){fs.linkSync(tmp,file);fs.unlinkSync(tmp);}else fs.renameSync(tmp,file);
 }finally{if(fd!==undefined)fs.closeSync(fd);if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
}
function validURL(v){
 if(typeof v!=='string'||v.length>2048||/[\x00-\x21]/.test(v))return null;
 let u;try{u=new URL(v);}catch{return null;}
 const local=['127.0.0.1','localhost','[::1]'].includes(u.hostname);
 if(u.username||u.password||u.search||u.hash||!(u.protocol==='https:'||local&&u.protocol==='http:'))return null;
 return u.href;
}
function rows(raw){
 if(raw===undefined||raw===null||raw==='')return [];
 if(typeof raw==='string')return raw.trim()?[{id:'legacy-string',label:'原有连接密钥',value:raw,active:true}]:[];
 if(!Array.isArray(raw)||raw.length>128||raw.some(x=>!plain(x)||typeof x.id!=='string'||!x.id||x.id.length>128||typeof x.value!=='string'||x.value.length>16384))fail(422,'已有密钥集合格式不受支持，原配置未改。');
 if(new Set(raw.map(x=>x.id)).size!==raw.length)fail(422,'已有密钥身份冲突，不能可靠选择。');
 return raw;
}
const opaqueID=(source,raw)=>digest(JSON.stringify([source,raw]));
function state(settings,secrets,source,key){
 const records=rows(secrets.value[key]),available=records.filter(x=>x.value.trim()),actives=available.filter(x=>x.active===true);
 const active=actives.length===1?actives[0].id:actives.length===0&&available.length===1?available[0].id:null;
 const privateValues=available.map(x=>x.value.trim()).filter(v=>v.length>0);const safeText=v=>typeof v==='string'&&!privateValues.some(secret=>v.includes(secret));
 const rawURL=source==='custom'?validURL(settings.value.oai_settings?.custom_url):'https://api.deepseek.com/v1',url=safeText(rawURL)?rawURL:null;
 return {source,revision:digest(JSON.stringify([settings.revision,secrets.revision,source])),url,configured:!!active,ambiguous:available.length>0&&!active,
  keys:records.map(x=>({id:opaqueID(source,x.id),label:safeText(x.label)&&x.label.trim()?x.label.slice(0,120):'已保存的密钥',selected:x.id===active,configured:!!x.value.trim()})),
  localOnly:true,credentialStatus:'metadata-only'};
}
export function createNativeConnectionAdmin({settingsFile}){
 function paths(){const f=path.resolve(settingsFile());if(path.basename(f)!=='settings.json'||!same(fs.realpathSync.native(path.dirname(f)),path.dirname(f)))fail(403,'连接配置没有对应本机已初始化的账号。');return [f,path.join(path.dirname(f),'secrets.json')];}
 function get(files,source,key){const settings=read(files[0]),secrets=read(files[1],true);return {settings,secrets,view:state(settings,secrets,source,key)};}
 return (route,b)=>{
  const source=b?.source,key=secretKey(source);if(!key)fail(400,'只支持当前账号的兼容 API 或 DeepSeek 密钥管理。');
  const files=paths(),current=get(files,source,key);
  if(route==='connection-admin-read')return current.view;
  if(route!=='connection-admin-update'||!/^[0-9a-f]{64}$/.test(b.revision||'')||!['set-url','add-key','select-key','remove-key'].includes(b.action))fail(400,'无效连接操作。');
  return withSessionLock(files[0],()=>{
   const {settings,secrets,view}=get(files,source,key);if(view.revision!==b.revision)fail(409,'本账号连接已有其他修改，未覆盖。');
   const allowed=b.action==='set-url'?['url']:b.action==='add-key'?['label','value']:b.action==='select-key'?['id']:['id','confirm'];
   for(const n of ['url','label','value','id','confirm'])if(Object.hasOwn(b,n)&&!allowed.includes(n))fail(400,'包含与本次操作无关的字段。');
   if(b.action==='set-url'){
    const u=validURL(b.url);if(source!=='custom'||!u)fail(400,'仅兼容连接可修改地址；必须使用 HTTPS 或本机 HTTP，不可含凭据、查询或片段。');
    if(rows(secrets.value[key]).some(x=>x.value.trim()&&u.includes(x.value.trim())))fail(400,'地址不可包含已保存的连接密钥。');
    if(!plain(settings.value.oai_settings))fail(422,'当前账号未初始化模型连接。');settings.value.oai_settings.custom_url=u;write(files[0],settings,settings.value);
   }else{
    let list=rows(secrets.value[key]).map(x=>({...x}));const legacy=typeof secrets.value[key]==='string';
    if(b.action==='add-key'){
     if(typeof b.value!=='string'||!b.value.trim()||b.value.length>16384||/[\x00-\x1f]/.test(b.value)||typeof b.label!=='string'||b.label.length>120||/[\x00-\x1f]/.test(b.label))fail(400,'密钥或本地备注格式不正确。');
     if(list.length>=128)fail(409,'当前账号已经有太多密钥。');
     list=list.map(x=>({...x,active:false,...(x.id==='legacy-string'?{id:randomUUID()}:{} )}));
     list.push({id:randomUUID(),label:b.label.trim()||'新密钥',value:b.value.trim(),active:true});
    }else{
     const chosen=list.find(x=>opaqueID(source,x.id)===b.id);if(typeof b.id!=='string'||!chosen)fail(409,'当前密钥项目已经变化。');
     if(b.action==='remove-key'){if(b.confirm!==true)fail(400,'移除本地密钥必须明确确认。');list=list.filter(x=>x.id!==chosen.id);}
     else{if(legacy){return view;}list=list.map(x=>({...x,active:x.id===chosen.id}));}
    }
    if(!list.length)delete secrets.value[key];else secrets.value[key]=list;
    write(files[1],secrets,secrets.value);
   }
   // Return status and identifiers only; never echo the requested key.
   return get(files,source,key).view;
  });
 };
}
