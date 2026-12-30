// Read only the two native Web scopes. Never persist bridge state or manufacture a missing fact.
import path from 'node:path';import fs from 'node:fs';
import {canonicalHistoryScope} from './history-scope-alias.mjs';
import {OWNER_MEMORY_SCOPE} from '../workspace/bm25.mjs';
const err=()=>Object.assign(Error('本账号的记忆索引正在变化或格式不受支持。'),{status:409,code:'native-memory-scope'});
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const sig=s=>[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':');
export function createNativeScopedMemory({storageRoot,profileRoot,roleId,chatId,groupId=null,includeOwner=false}){
 if(includeOwner&&groupId)throw err();
 const canonical=profileRoot?canonicalHistoryScope(profileRoot,groupId?'group:'+groupId:roleId,chatId+'.jsonl').slice(0,-6):chatId;
 const file=path.join(storageRoot,'Data','Settings','Bridge','workspace.json'),keys=new Set(groupId?[JSON.stringify(['web','',groupId,chatId])]:[JSON.stringify(['character','web',roleId]),JSON.stringify(['web',roleId,'',chatId]),...(includeOwner?[OWNER_MEMORY_SCOPE]:[])]);
 const currentKey=groupId?JSON.stringify(['web','',groupId,chatId]):JSON.stringify(['web',roleId,'',chatId]);
 const originalKey=groupId?JSON.stringify(['web','',groupId,canonical]):JSON.stringify(['web',roleId,'',canonical]);
 let cache=null,stamp=null;
 return {memory(k){
   if(!keys.has(k))throw err();const stat=fs.lstatSync(file,{throwIfNoEntry:false,bigint:true});if(!stat){cache=null;stamp=null;return {revision:0,facts:[]};}
   if(stat.isSymbolicLink()||!stat.isFile()||stat.nlink!==1n||stat.size>64n*1024n*1024n||!same(fs.realpathSync.native(file),file))throw err();
   if(stamp!==sig(stat)){
      const text=fs.readFileSync(file,'utf8');if(sig(fs.lstatSync(file,{bigint:true}))!==sig(stat))throw err();
      let j;try{j=JSON.parse(text.replace(/^\uFEFF/,''));}catch{throw err();}
      if(!j||typeof j!=='object'||Array.isArray(j)||j.memories!==undefined&&(!j.memories||typeof j.memories!=='object'||Array.isArray(j.memories)))throw err();
      const scoped=new Map();for(const key of keys){const canonicalKey=key===currentKey?originalKey:key;const v=j.memories?.[canonicalKey];if(v==null)continue;
         if(!Number.isSafeInteger(v.revision)||v.revision<0||!Array.isArray(v.facts)||v.facts.some(f=>typeof f?.text!=='string'))throw err();
         scoped.set(key,{revision:v.revision,facts:v.facts});}
      cache=scoped;stamp=sig(stat);
   }
   return cache.get(k)||{revision:0,facts:[]};
 }};
}

