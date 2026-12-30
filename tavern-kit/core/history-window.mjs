// Read-only, bounded navigation for a JSONL history. The index is derived from
// the exact bytes used for the list's revision, never a durable replacement.
import fs from 'node:fs';
import path from 'node:path';
import {historyMediaRefs,describeHistoryMedia} from './history-media.mjs';
import {createHash} from 'node:crypto';
const STRIDE=32, MAX_ROWS=1_000_000, MAX_WINDOW=3*1024*1024, CACHE_SIZE=48;
const cache=new Map();
const fail=(status,code,message)=>Object.assign(Error(message),{status,code});
// Voice eligibility is deliberately independent of swipe/edit eligibility: a
// readable assistant reply can carry attachments, reasoning or tool metadata.
const voiceEligible=row=>typeof row?.mes==='string'&&Boolean(row.mes.trim())&&row.is_system!==true&&typeof row.is_user==='boolean';
// Preserve the original global last-reply choice: skip media-only/tool media
// turns as well as non-assistant rows. Explicit per-message speech is separate.
const latestVoiceEligible=row=>voiceEligible(row)&&row.is_user===false&&!row.extra?.media?.length;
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
export function openHistoryWindow(p,{limit=24,view='preview'}={}){
    return windowAt(p,{limit,view},true);
}
export function readHistoryWindow(p,options={}){
    return windowAt(p,options,false);
}
// The explicit adjacent-message voice action uses the very same bounded index
// and pinned file descriptor as the history view, not the 500-char preview.
export async function readHistoryMessageForVoice(p,{revision,line}={}){
    if(!Number.isSafeInteger(line)||line<1)throw fail(400,'HISTORY_CURSOR','朗读消息位置无效。');
    const r=await windowAt(p,{revision,end:line,limit:1,voiceTextOnly:true},false),row=r.rows[0];
    if(!row||row.number!==line)throw fail(404,'HISTORY_VOICE','没有该条可朗读的原消息。');
    return {revision:r.revision,line,...row.voice};
}
// Parent navigation needs only the pinned first JSONL row, not old message text.
export async function readHistoryHeader(p,{revision}={}){
    if(!/^[0-9a-f]{64}$/.test(revision||''))throw fail(400,'HISTORY_CURSOR','需要已核定的会话版本。');
    assertHistoryPath(p);const fh=await fs.promises.open(p,'r');
    try{const {index}=await getIndex(p,fh);if(index.revision!==revision)throw stale();const max=Math.min(index.size,MAX_WINDOW),chunks=[];let n=0,ended=false;
        while(n<max&&!ended){const b=Buffer.alloc(Math.min(4096,max-n)),r=await fh.read(b,0,b.length,n);if(!r.bytesRead)throw stale();n+=r.bytesRead;const part=b.subarray(0,r.bytesRead),at=part.indexOf(10);if(at!==-1){chunks.push(part.subarray(0,at));ended=true;}else chunks.push(part);}
        if(!ended&&n<index.size)throw fail(413,'HISTORY_LARGE_LINE','会话头过长，未读取父聊天。');if(index.key!==fdKey(fh.fd)||index.key!==observed(p))throw stale();
        let header;try{header=JSON.parse(Buffer.concat(chunks).toString('utf8').replace(/^\ufeff/,''));}catch{throw fail(422,'HISTORY_HEADER','会话头不是可核验的原始资料。');}return {revision,header};
    }finally{await fh.close();}
}
// The palette can address the last reply even if it is not displayed in the
// current page. Reuse the current revision's checkpoint index and read backwards
// only until that reply, never returning older message text to the browser.
export async function readLatestHistoryAssistantForVoice(p,{revision}={}){
    if(!/^[0-9a-f]{64}$/.test(revision||''))throw fail(400,'HISTORY_CURSOR','朗读最近回复缺少原历史版本。');
    assertHistoryPath(p);
    const fh=await fs.promises.open(p,'r');
    try{
        const {index,coldBytes}=await getIndex(p,fh);
        if(index.revision!==revision)throw stale();
        const checked=()=>{if(index.key!==fdKey(fh.fd)||index.key!==observed(p))throw stale();};
        let lookupBytes=0;
        if(Object.hasOwn(index,'latestVoiceLine')){checked();return {revision,line:index.latestVoiceLine,lookupBytes,coldBytes};}
        let end=Math.max(0,index.lines-1),latest=null;
        while(end>0&&latest===null){
            const block=Math.floor(end/STRIDE),first=Math.max(1,block*STRIDE),pos=index.starts[block]??index.size;
            const endPos=index.starts[block+1]??index.size,wanted=endPos-pos;
            if(wanted>MAX_WINDOW)throw fail(413,'HISTORY_LARGE_LINE','最近回复检索遇到超过预览上限的消息，未选择更早的错误回复。');
            const raw=Buffer.alloc(wanted);let n=0;
            while(n<wanted){const part=await fh.read(raw,n,wanted-n,pos+n);if(!part.bytesRead)throw stale();n+=part.bytesRead;}
            lookupBytes+=n;checked();const records=raw.toString('utf8').split('\n');
            for(let line=end;line>=first;line--){let row;try{row=JSON.parse(records[line-block*STRIDE]);}catch{}
                if(latestVoiceEligible(row)){latest=line;break;}}
            end=first-1;
        }
        checked();index.latestVoiceLine=latest;return {revision,line:latest,lookupBytes,coldBytes};
    }finally{await fh.close();}
}
function assertHistoryPath(p){
    if(fs.lstatSync(p).isSymbolicLink()||fs.realpathSync.native(p).toLowerCase()!==path.resolve(fs.realpathSync.native(path.dirname(p)),path.basename(p)).toLowerCase())throw fail(400,'HISTORY_PATH','不读取外部链接。');
}
// The old daily conversation displayed the whole visible message, not the
// compact 500-character inspection preview. Both views use the same pinned
// file, 32-row/3 MiB window and authorization; no history is rewritten.
const displayScalar=(v,max=160)=>typeof v==='string'&&v.length<=max?v:typeof v==='number'&&Number.isFinite(v)?v:undefined;
function conversationDisplay(row,mes){
    const extra=row?.extra&&typeof row.extra==='object'&&!Array.isArray(row.extra)?row.extra:{};
    return {isSystem:row?.is_system===true,messageLength:mes?.length??0,
        ...(displayScalar(row?.send_date)!==undefined?{sentAt:displayScalar(row.send_date)}:{}),
        ...(displayScalar(extra.model)!==undefined?{modelId:displayScalar(extra.model)}:{}),
        ...(displayScalar(extra.api)!==undefined?{provider:displayScalar(extra.api)}:{}),
        ...(displayScalar(row?.gen_started)!==undefined?{genStarted:displayScalar(row.gen_started)}:{}),
        ...(displayScalar(row?.gen_finished)!==undefined?{genFinished:displayScalar(row.gen_finished)}:{}),
        ...(typeof extra.display_text==='string'?{displayText:extra.display_text}:{}),
        ...(typeof extra.reasoning==='string'?{reasoning:extra.reasoning}:{}),
        ...(displayScalar(extra.reasoning_duration)!==undefined?{reasoningDuration:displayScalar(extra.reasoning_duration)}:{}),
        ...(Number.isSafeInteger(extra.token_count)&&extra.token_count>=0?{tokenCount:extra.token_count}:{})};
}
async function windowAt(p,{revision,end,limit=24,includeMediaRefs=false,voiceTextOnly=false,view='preview'},opening){
    if(!['preview','conversation'].includes(view)||(!opening&&!/^[0-9a-f]{64}$/.test(revision||''))||!Number.isInteger(limit)||limit<1||limit>32||end!==undefined&&(!Number.isSafeInteger(end)||end<0))throw fail(400,'HISTORY_CURSOR','预览位置无效。');
    assertHistoryPath(p);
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
        const records=raw.toString('utf8').split('\n'),rows=[];let latestVoiceLine=null;
        for(let line=firstLine;line<afterLine;line++){
            const x=records[line-block*STRIDE];
            let v;try{v=JSON.parse(x);}catch{}
            if(!voiceTextOnly&&until===total&&latestVoiceEligible(v))latestVoiceLine=line;
            const msg=typeof v?.mes==='string'?v.mes:null;
            if(voiceTextOnly){if(!voiceEligible(v))throw fail(422,'HISTORY_VOICE','该条原记录没有可朗读正文。');
                let text=msg.slice(0,3000);if(/[\uD800-\uDBFF]$/.test(text))text=text.slice(0,-1);
                rows.push({number:line,voice:{text,originalLength:msg.length,truncated:text.length<msg.length}});continue;}
            const attachments=includeMediaRefs?historyMediaRefs(v):describeHistoryMedia(v);
            const plainExtra=e=>!e||typeof e==='object'&&!Array.isArray(e)&&e.display_text===undefined&&!e.media?.length&&!e.image&&!e.audio&&!e.attachments?.length&&!e.reasoning&&!e.tool_invocations;
              const plain=msg!==null&&msg.length<=100000&&v?.is_system!==true&&typeof v?.is_user==='boolean'&&plainExtra(v.extra);
              const state=v?.swipes===undefined&&v?.swipe_id===undefined?null:Array.isArray(v.swipes)&&v.swipes.length>0&&v.swipes.length<=100&&v.swipes.every(x=>typeof x==='string'&&x.length<=100000)&&Number.isInteger(v.swipe_id)&&v.swipe_id>=0&&v.swipe_id<v.swipes.length&&v.swipes[v.swipe_id]===msg?{total:v.swipes.length,index:v.swipe_id}:false;
              const candidate=plain&&v.is_user===false&&(state===null||state&&plainExtra(v.swipe_info?.[state.index]?.extra))?state??{total:1,index:0}:null;
              const speaker=v?.extra?.frost_native_group?.roleId??v?.original_avatar;
              const readableVoice=voiceEligible(v);
               const full=view==='conversation';
               rows.push({...(attachments.length?{attachments}:{}),number:line,name:typeof v?.name==='string'?v.name.slice(0,96):'',mes:msg===null?'（这行没有可安全预览的消息正文）':full?msg:msg.slice(0,500),shortened:!full&&msg!==null&&msg.length>500,isUser:v?.is_user===true,voiceEligible:readableVoice,voiceAssistant:readableVoice&&v.is_user===false,plainInput:plain&&v.is_user===true&&state===null,...(candidate?{candidate}:{}),...(typeof speaker==='string'&&speaker.length<=128&&speaker.toLowerCase().endsWith('.png')&&!/[\\/:*?"<>|\x00-\x1f]/.test(speaker)?{speakerId:speaker}:{}),...(full?conversationDisplay(v,msg):{})});
        }
        if(!voiceTextOnly&&until===total&&(latestVoiceLine!==null||start===0))index.latestVoiceLine=latestVoiceLine;
        return {revision:index.revision,total,start,end:until,rows,windowBytes:wanted,coldBytes};
    }finally{await fh.close();}
}
