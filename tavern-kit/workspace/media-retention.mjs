// Read-only, bounded recovery guard. Never logs file names, chat contents or private references.
// Any unreadable, unstable, unsupported or oversized recovery corpus means "keep", not "orphan".
import fs from 'node:fs/promises';
import path from 'node:path';
const folded = value => {
  let s=String(value); try{s=decodeURIComponent(s)}catch{}
  return s.replaceAll('\\','/').normalize('NFC').toLocaleLowerCase('en-US');
};
export const retentionName=value=>folded(value).split('/').at(-1);
const tag=st=>[st.size,st.mtimeMs,st.ctimeMs,String(st.ino)].join(':');
const requiredError=()=>Error('未能完整核对当前会话和备份中的媒体引用。原文件和索引均已保留。');

export async function inspectMediaRetention(profile, names, limits={}) {
  const targets=[...new Set(names.map(retentionName).filter(Boolean))], uses=new Map();
  const maxFiles=limits.maxFiles??5000,maxBytes=limits.maxBytes??128*1024*1024,maxEach=limits.maxEach??24*1024*1024,maxWork=limits.maxWork??250_000_000;
  if(!targets.length)return {complete:true, uses};
  let work=0;
  async function inventory(){
    let files=0,bytes=0, entries=0;const list={};
    async function collect(dir,mode,depth=0,format='jsonl'){
      if(depth>16)throw requiredError();
      let st;try{st=await fs.lstat(dir)}catch(e){if(e.code==='ENOENT')return;throw e}
      if(!st.isDirectory() || st.isSymbolicLink())throw requiredError();
      for(const e of (await fs.readdir(dir,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){
        if(++entries>3*maxFiles)throw requiredError();
        const f=path.join(dir,e.name);
        if(e.isSymbolicLink())throw requiredError();
        if(e.isDirectory()){if(format==='qq-journal'||mode==='backup-root' && e.name!=='frost-history')continue;await collect(f,mode==='backup-root'?'backup':mode,depth+1,format);continue;}
        if(format==='qq-journal'?!/^[a-zA-Z0-9_.-]{1,70}-[a-f0-9]{20}\.json$/i.test(e.name):!/\.jsonl$/i.test(e.name))continue;
        if(!e.isFile() || ++files>maxFiles)throw requiredError();
        const s=await fs.lstat(f);bytes+=s.size;if(s.isSymbolicLink()||!s.isFile()||s.size>maxEach||bytes>maxBytes)throw requiredError();
        list[f]={tag:tag(s),backup:mode.startsWith('backup'),format};
      }
    }
    for(const [folder,mode] of [['chats','active'],['group chats','active'],['backups','backup-root']]) await collect(limits.trustedRoots?.[folder]??path.join(profile,folder),mode);
    if(limits.qqJournalDir)await collect(limits.qqJournalDir,'active',0,'qq-journal');
    return list;
  }
  try{
    const before=await inventory();const decoder=new TextDecoder('utf-8',{fatal:true});
    for(const [file,meta] of Object.entries(before)){
      const s=decoder.decode(await fs.readFile(file));const hits=new Set();
      for(const line of meta.format==='qq-journal'?[s]:s.split(/\r?\n/)){
        if(!line.trim())continue;
        const record=JSON.parse(line);if(!record || typeof record!=='object')throw requiredError();
        const pending=[record];while(pending.length){
          const obj=pending.pop();
          if(typeof obj==='string'){
            const value=folded(obj);work+=value.length*targets.length;if(work>maxWork)throw requiredError();
            for(const key of targets)if(value.includes(key))hits.add(key);
          } else if(obj && typeof obj==='object'){for(const val of Object.values(obj))pending.push(val);}
        }
      }
      for(const key of hits){
        const info=uses.get(key)||{backup:0,active:0};
        info[meta.backup?'backup':'active']++;if(!meta.backup && info.active===1)info.activeChat=path.basename(file,'.jsonl');uses.set(key,info);
      }
    }
    const after=await inventory();
    if(JSON.stringify(before)!==JSON.stringify(after))throw requiredError();
    return {complete:true,uses};
  }catch{return {complete:false,uses};}
}
export async function requireMediaUnretained(profile,url,{explicit=false,chatId=null,retentionLimits}={}){
  const {complete,uses}=await inspectMediaRetention(profile,[url],retentionLimits);
  if(!complete)throw requiredError();
  const info=uses.get(retentionName(url));
  if(info?.backup || (info?.active && !(explicit && info.active===1 && chatId && info.activeChat===chatId)))throw Error('其他会话或历史备份仍引用这个附件，原文件和索引均已保留。');
}

