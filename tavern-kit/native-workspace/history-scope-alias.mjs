// Stable per-actor chat identity when the user changes a file's display filename.
// A private account-local alias is inert data only. A history name isn't reusable
// across an earlier tombstone, preventing old memory/drafts from attaching to a new chat.
import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';
const fail=m=>{throw Object.assign(Error(m),{status:409,statusCode:409,code:'native-history-alias'});};
const compare=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
export const aliasPath=profileRoot=>path.join(profileRoot,'.frost-history-scope-v1.json');
const name=v=>typeof v==='string'&&v.length>7&&v.length<=225&&/\.jsonl$/i.test(v)&&!/[\x00-\x1f\\/:*?"<>|]/.test(v)&&!v.startsWith('.')&&!/[. ]$/.test(v)&&!/^(?:CON|PRN|AUX|NUL|COM\d|LPT\d)(?:\.|$)/i.test(v);
const matches=(r,o,n)=>r.owner===o&&compare(r.target,n);
export function readAliases(profileRoot){
 const f=aliasPath(profileRoot),s=fs.lstatSync(f,{throwIfNoEntry:false});if(!s)return [];
 if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>8*1024*1024||!compare(fs.realpathSync.native(f),path.resolve(f)))fail('会话的原位身份索引不受支持。');
 let d;try{d=JSON.parse(fs.readFileSync(f,'utf8'));}catch{fail('会话身份索引无法读取。');}
 if(d?.version!==1||!Array.isArray(d.rows)||d.rows.length>50000||d.rows.some(r=>typeof r?.owner!=='string'||!r.owner||r.owner.length>255||!name(r.source)||!name(r.target)||r.operation!=='rename'&&r.operation!=='delete'))fail('会话身份索引结构不受支持。');
 return d.rows;
}
export function canonicalHistoryScope(profileRoot,owner,history){
 const rows=readAliases(profileRoot),visited=new Set();let id=history;
 for(let i=0;i<=rows.length;i++){
  const matched=rows.filter(r=>r.operation==='rename'&&matches(r,owner,id));
  if(matched.length===0)return id;if(matched.length!==1||matched[0].pending||visited.has(id))fail('会话身份发生歧义，未混用其他草稿和记忆。');
  visited.add(id);id=matched[0].source;
 }
 fail('会话身份索引出现循环。');
}
function write(profileRoot,rows){
 const f=aliasPath(profileRoot),tmp=f+'.'+randomUUID()+'.pending';
 let fd;try{fd=fs.openSync(tmp,'wx');fs.writeFileSync(fd,JSON.stringify({version:1,rows})+'\n','utf8');fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;fs.renameSync(tmp,f);}
 finally{if(fd!==undefined)fs.closeSync(fd);if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
}
export function reserveHistoryMutation(profileRoot,{owner,source,target,operation}){
 if(typeof owner!=='string'||!name(source)||!name(target)||!['rename','delete'].includes(operation))fail('会话标识无效。');
 const rows=readAliases(profileRoot),equivalent=rows.some(r=>r.owner===owner&&r.operation===operation&&r.source===source&&r.target===target);
 if(equivalent){const r=rows.find(r=>r.owner===owner&&r.operation===operation&&r.source===source&&r.target===target);return {already:true,pending:r.pending===true};}
 if(operation==='rename'&&(compare(source,target)||rows.some(r=>r.owner===owner&&(compare(r.source,target)||compare(r.target,target)))))fail('新会话名与历史身份或保留的旧名冲突，请使用不同名称。');
 const next=[...rows,{owner,source,target,operation,pending:true}];if(next.length>50000)fail('当前账号的身份索引超过容量。');
 write(profileRoot,next);return {already:false,pending:true};
}

export function finishHistoryMutation(profileRoot,{owner,source,target,operation},committed){
 const rows=readAliases(profileRoot),sameRow=r=>r.owner===owner&&r.source===source&&r.target===target&&r.operation===operation&&r.pending===true;
 const item=rows.find(sameRow);if(!item){if(committed&&rows.some(r=>r.owner===owner&&r.source===source&&r.target===target&&r.operation===operation&&!r.pending))return;fail('缺少同一会话的未完成事务。');}
 write(profileRoot,committed?rows.map(r=>sameRow(r)?{...r,pending:false}:r):rows.filter(r=>!sameRow(r)));
}
