// Standard Chat Completions tool protocol; no local execution here. The scoped host
// Agent Port is the sole tool executor and owner of the artifact receipts.
import {isDeepStrictEqual} from 'node:util';
const names=['tavern_plan','tavern_search','tavern_image','tavern_speech'];
const steps={tavern_search:'search',tavern_image:'image',tavern_speech:'speech'};
export const toolProblem=(message,code='unsupported')=>Object.assign(Error(message),{code,statusCode:code==='tool_review_required'?409:code==='tool_receipt_unknown'?502:422});
const fail=message=>{throw toolProblem(message)};
const validId=s=>typeof s==='string' && /^[A-Za-z0-9_.:-]{1,160}$/.test(s);
const object=v=>v && typeof v==='object' && !Array.isArray(v);
const canonical=v=>Array.isArray(v)?v.map(canonical):object(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
export function prepareToolPort(port,input){
 if(!port || typeof port.assertScope!=='function' || typeof port.invoke!=='function' || typeof port.catalog!=='function' || typeof port.finalize!=='function')fail('未提供经过核验的本轮工具端口。');
 port.assertScope(input.scope);
 const catalog=port.catalog()?.tools;
 if(!Array.isArray(catalog))fail('工具目录未准备好。');
 const available=new Map();
 for(const row of catalog){
  if(!names.includes(row?.name))continue; // Arbitrary tools are never advertised.
  if(row.name==='tavern_search' && (!input.toolPermissions?.webSearch || input.scope.channel==='web'&&port.publicSearchOnly!==true))continue;
  if(available.has(row.name) || !object(row.inputSchema))fail('工具目录合同无效。');
  const schema=structuredClone(row.inputSchema);delete schema.$schema;
  available.set(row.name,{name:row.name,description:String(row.description || ''),parameters:schema});
 }
 if(!available.has('tavern_plan'))fail('未找到本应用规划工具。');
 return {port,available,definitions:[...available.values()].map(fn=>({type:'function',function:fn}))};
}
export function createToolBatch({maxCalls=12}={}){
 const rows=new Map();let addedBytes=0;
 function append(deltas){
  if(!Array.isArray(deltas) || deltas.length===0)fail('工具流片格式异常。');
  for(const d of deltas){
   if(!Number.isSafeInteger(d?.index)||d.index<0||d.index>=maxCalls || (d.type!=null&&d.type!=='function'))fail('工具序号或类型不符合合同。');
   const row=rows.get(d.index)||{index:d.index,id:'',name:'',arguments:''};
   if(d.id!=null){if(!validId(d.id) || (row.id && row.id!==d.id))fail('工具调用编号缺失或变化。');row.id=d.id;}
   const f=d.function;
   if(f!=null){
    if(!object(f))fail('工具流片函数字段无效。');
    if(f.name!=null){
     if(typeof f.name!=='string' || !f.name)fail('工具名流片无效。');
     if(f.name!==row.name){row.name+=f.name;if(row.name.length>64 || !names.some(n=>n.startsWith(row.name)))fail('当前工具不在许可范围。');}
    }
    if(f.arguments!=null){
     if(typeof f.arguments!=='string')fail('工具参数流片不是文本。');
     row.arguments+=f.arguments; addedBytes+=Buffer.byteLength(f.arguments,'utf8');
     if(row.arguments.length>65536 || addedBytes>262144)fail('工具参数过大。');
    }
   }
   rows.set(d.index,row);
  }
 }
 function finish(available){
  if(!rows.size)fail('工具结束回执缺少实际调用。');
  const ordered=[...rows.values()].sort((a,b)=>a.index-b.index),ids=new Set();
  return ordered.map((row,i)=>{
   if(row.index!==i || !validId(row.id) || ids.has(row.id) || !available.has(row.name))fail('工具索引、编号或授权不匹配。');
   ids.add(row.id);let args;
   try{args=JSON.parse(row.arguments);}catch{fail('工具参数不是完整 JSON。');}
   if(!object(args))fail('工具参数必须为对象。');
   const properties=available.get(row.name).parameters.properties || {};
   const required=available.get(row.name).parameters.required || [];
   if(Object.keys(args).some(k=>!Object.hasOwn(properties,k)) || required.some(k=>!Object.hasOwn(args,k)))fail('工具参数与已公布的字段不符。');
   if(row.name==='tavern_plan' && (!Array.isArray(args.steps)||args.steps.some(step=>!available.has('tavern_'+({search:'search',image:'image',speech:'speech'}[step]||'invalid'))) || new Set(args.steps).size!==args.steps.length))fail('工具计划含未经授权的执行步骤。');
   if(row.name==='tavern_search' && args.requiresLogin!==false)fail('此独立通道仅支持公开搜索，不自动读取身份受限资料。');
   return {id:row.id,name:row.name,args,identity:JSON.stringify([row.name,canonical(args)]),
     message:{id:row.id,type:'function',function:{name:row.name,arguments:row.arguments}}};
  });
 }
 return {append,finish,get size(){return rows.size;}};
}

function mediaReceipt(a,type){
 if(a?.type!==type || typeof a.url!=='string' || !/^\/user\/(?:images|files)\/[A-Za-z0-9_.-]+$/.test(a.url) || a.url.includes('..'))fail('工具产物未取得应用内有效回执。');
 return {type,url:a.url};
}
export function encodeHostReceipt(call,result){
 if(!object(result) || result.isError || result.error || ['uncertain','unknown','failed','cancelled','pending'].includes(result.status))fail('工具未返回已完成回执。');
 switch(call.name){
 case 'tavern_plan':if(!isDeepStrictEqual(result.steps,call.args.steps))fail('本轮计划回执不完整。');break;
 case 'tavern_search':
  if(result.provider!=='exa' || !Array.isArray(result.sources) || !result.sources.length)fail('未取得可用于此通道的公开检索回执。');break;
 case 'tavern_image':mediaReceipt(result.artifact,'image');break;
 case 'tavern_speech':mediaReceipt(result.artifact,'audio');break;
 }
 const value=JSON.stringify(result);
 if(!value || Buffer.byteLength(value,'utf8')>512*1024)fail('工具回执无效或过大，无法继续该轮。');
 return value;
}
export async function settleOnAbort(task,signal){
 signal?.throwIfAborted();
 if(!signal)return task();
 let abort;
 const cancelled=new Promise((_,reject)=>{abort=()=>reject(signal.reason || Error('已取消'));signal.addEventListener('abort',abort,{once:true});});
 try{
  signal.throwIfAborted();
  return await Promise.race([Promise.resolve().then(()=>{signal.throwIfAborted();return task();}),cancelled]);
 }finally{signal.removeEventListener('abort',abort);}
}
export function finalPortArtifacts(port,scope,text){
 port.assertScope(scope);
 const supplied=text.trim()?[{type:'text',text:text.trim()}]:[];
 const result=port.finalize(supplied);
 if(!Array.isArray(result))fail('未取得宿主最终交付回执。');
 if(!isDeepStrictEqual(result.filter(x=>x.type==='text'),supplied))fail('宿主返回了歧义的文本结果。');
 return result.filter(x=>x.type!=='text').map(a=>{if(!['image','audio'].includes(a.type))fail('本轮工具产物类别未经验证。');return mediaReceipt(a,a.type);});
}
