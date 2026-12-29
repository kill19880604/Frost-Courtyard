// Read-only, bounded navigation for a JSONL history. The index is derived from
// the exact bytes used for the list's revision, never a durable replacement.
import fs from 'node:fs';
import path from 'node:path';
import {historyMediaRefs,describeHistoryMedia} from './history-media.mjs';
import {createHash} from 'node:crypto';
const STRIDE=32, MAX_ROWS=1_000_000, MAX_WINDOW=3*1024*1024, CACHE_SIZE=48;
const cache=new Map();
const fail=(status,code,message)=>Object.assign(Error(message),{status,code});
const stale=()=>fail(409,'HISTORY_CHANGED','这份记录已更新，请刷新列表后再预览。');
const key=s=>s&&s.isFile()&&s.ino!==0n?[s.dev,s.ino,s.size,s.ctimeNs,s.mtimeNs].join(':'):null;
const observed=(p)=>key(fs.statSync(p,{bigint:true}));
const fdKey=(fd)=>key(fs.fstatSync(fd,{bigint:true}));
const touch=(p,o)=>{cache.delete(p);cache.set(p,o);while(cache.size>CACHE_SIZE)cache.delete(cache.keys().next().value);};
export function beginHistoryIndex(){
    let starts=[0],bytes=0,lines=0,lastLF=false,first=null;
    return {
        opened(fd){first=fdKey(fd);},
        append(block){
            if(starts){
                let i=-1;
                while((i=block.indexOf(10,i+1))!==-1){
                    lines++;if(lines>MAX_ROWS){starts=null;break;}
                    if(lines%STRIDE===0)starts.push(bytes+i+1);
                }
            }
            bytes+=block.length;if(block.length)lastLF=block.at(-1)===10;
        },
        seal(p,fd,revision,summary=null){
            if(!first||!starts||!Number.isInteger(fd)||fd<0||first!==fdKey(fd)||first!==observed(p))return null;
            const index={key:first,revision,size:bytes,lines:lines+(bytes&&!lastLF?1:0),starts,summary};
            touch(fs.realpathSync.native(p),index);return index;
        }
    };
}
export function historySummary(p){
    try{const canonical=fs.realpathSync.native(p),o=cache.get(canonical);
        if(!o?.summary)return null;if(o.key!==observed(p)){cache.delete(canonical);return null;}
        touch(canonical,o);return {...o.summary};
    }catch(e){if(e.code==='ENOENT')return null;throw e;}
}
async function getIndex(p,fh){
    const canonical=fs.realpathSync.native(p),prior=cache.get(canonical),identity=fdKey(fh.fd);
    if(prior&&prior.key===identity&&observed(p)===identity){touch(canonical,prior);return {index:prior,coldBytes:0};}
    const build=beginHistoryIndex(),hash=createHash('sha256');build.opened(fh.fd);
    let total=0;
    for await(const bytes of fh.createReadStream({autoClose:false,start:0})){hash.update(bytes);build.append(bytes);total+=bytes.length;}
    const index=build.seal(p,fh.fd,hash.digest('hex'));
    if(!index){if(fdKey(fh.fd)!==identity||observed(p)!==identity)throw stale();throw fail(413,'HISTORY_TOO_LARGE','这份历史超过索引上限；原记录可照常导出。');}
    return {index,coldBytes:total};
}
// A versionless OPEN is distinct from a version-pinned page; never let a
// pagination cursor silently choose a newer document. Both use the same fd/index.
export function openHistoryWindow(p,{limit=24}={}){
    return windowAt(p,{limit},true);
}
export function readHistoryWindow(p,options={}){
    return windowAt(p,options,false);
}
async function windowAt(p,{revision,end,limit=24,includeMediaRefs=false},opening){
    if((!opening&&!/^[0-9a-f]{64}$/.test(revision||''))||!Number.isInteger(limit)||limit<1||limit>32||end!==undefined&&(!Number.isSafeInteger(end)||end<0))throw fail(400,'HISTORY_CURSOR','预览位置无效。');
    if(fs.lstatSync(p).isSymbolicLink()||fs.realpathSync.native(p).toLowerCase()!==path.resolve(fs.realpathSync.native(path.dirname(p)),path.basename(p)).toLowerCase())throw fail(400,'HISTORY_PATH','不读取外部链接。');
    const fh=await fs.promises.open(p,'r');
    try{
        const {index,coldBytes}=await getIndex(p,fh);
        if(opening&&index.size===0)throw fail(422,'history-empty','这份历史为空，未创建替代记录。');
        if(!opening&&index.revision!==revision)throw stale();
        const total=Math.max(0,index.lines-1),until=end??total;
        if(until>total)throw fail(400,'HISTORY_CURSOR','预览位置超出该版本。');
        const start=Math.max(0,until-limit),firstLine=start+1,afterLine=until+1;
        const block=Math.floor(firstLine/STRIDE), pos=index.starts[block]??index.size;
        const endPos=index.starts[Math.ceil(afterLine/STRIDE)]??index.size;
        const wanted=until===start?0:endPos-pos;
        if(wanted>MAX_WINDOW)throw fail(413,'HISTORY_LARGE_LINE','这页包含超长消息，请导出原始 JSONL 阅读；未改动原件。');
        const raw=Buffer.alloc(wanted);let n=0;
        while(n<wanted){const part=await fh.read(raw,n,wanted-n,pos+n);if(!part.bytesRead)throw stale();n+=part.bytesRead;}
        if(index.key!==fdKey(fh.fd)||index.key!==observed(p))throw stale();
        const records=raw.toString('utf8').split('\n'),rows=[];
        for(let line=firstLine;line<afterLine;line++){
            const x=records[line-block*STRIDE];
            let v;try{v=JSON.parse(x);}catch{}
            const msg=typeof v?.mes==='string'?v.mes:null;
            const attachments=includeMediaRefs?historyMediaRefs(v):describeHistoryMedia(v);
            rows.push({...(attachments.length?{attachments}:{}),number:line,name:typeof v?.name==='string'?v.name.slice(0,96):'',mes:msg===null?'（这行没有可安全预览的消息正文）':msg.slice(0,500),shortened:msg!==null&&msg.length>500});
        }
        return {revision:index.revision,total,start,end:until,rows,windowBytes:wanted,coldBytes};
    }finally{await fh.close();}
}
