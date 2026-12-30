import fs from 'node:fs';
import path from 'node:path';
import {randomUUID,timingSafeEqual} from 'node:crypto';
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(x),hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
export const validNativeDrawingOwner=b=>!!b&&Object.keys(b).length===3&&b.schema===1&&uuid(b.requestId)&&hex(b.proof);
export const sameNativeDrawingOwner=(a,b)=>validNativeDrawingOwner(a)&&validNativeDrawingOwner(b)&&a.requestId===b.requestId&&timingSafeEqual(Buffer.from(a.proof,'hex'),Buffer.from(b.proof,'hex'));

// Single atomic file: length, UTF-8 metadata, original PNG.
export function drawingDrafts(directory) {
  fs.mkdirSync(directory, { recursive: true });
  const file = id => {
    if (!/^[a-f0-9-]{36}$/i.test(id)) throw Error('绘图编号无效。');
    return path.join(directory, id + '.draft');
  };
  const base=path.resolve(directory),same=(a,b)=>path.relative(path.resolve(a),path.resolve(b))==='',exists=p=>!!fs.lstatSync(p,{throwIfNoEntry:false});
  const confirmedFile=id=>path.join(base,id+'.confirmed.json'),discardFile=id=>path.join(base,id+'.native-discarded.json');
  function ordinary(p){const d=fs.lstatSync(base,{bigint:true});if(d.isSymbolicLink()||!d.isDirectory()||!same(fs.realpathSync.native(base),base))throw Error('绘图草稿目录不是原位资料。');const st=fs.lstatSync(p,{bigint:true});if(st.isSymbolicLink()||!st.isFile()||st.nlink!==1n||!same(fs.realpathSync.native(p),p)||st.size>64n*1024n*1024n)throw Error('绘图草稿原件不符合物理资料合同。');return st;}
  const stamp=s=>[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs,s.nlink].map(String).join(':');
  function stable(p,parse){const st=ordinary(p),fd=fs.openSync(p,'r');try{if(stamp(fs.fstatSync(fd,{bigint:true}))!==stamp(st))throw Error('绘图原件已变化。');const v=parse(fd,st);if(stamp(fs.fstatSync(fd,{bigint:true}))!==stamp(st)||stamp(ordinary(p))!==stamp(st))throw Error('绘图原件已变化。');return v;}finally{fs.closeSync(fd);}}
  function readSmall(p){return stable(p,(fd,st)=>{if(st.size>1024n*1024n)throw Error('绘图回执过大。');return JSON.parse(fs.readFileSync(fd));});}
  function writeReceipt(target,value){const temp=path.join(base,randomUUID()+'.native-drawing.tmp'),fd=fs.openSync(temp,'wx');try{try{fs.writeFileSync(fd,JSON.stringify(value));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}fs.renameSync(temp,target);}finally{if(exists(temp))fs.unlinkSync(temp);}}
  function nativeDiscardRecord(id){const target=discardFile(id);return exists(target)?readSmall(target):null;}
  let warnings = [];
  function parseMeta(fd, id) {
    const prefix = Buffer.alloc(4);
    if (fs.readSync(fd, prefix) !== 4) throw Error('草稿头不完整');
    const size = prefix.readUInt32LE();
    const stat = fs.fstatSync(fd);
    if (!size || size > 8 * 1024 * 1024 || 4 + size + 24 > stat.size) throw Error('草稿长度无效');
    const data = Buffer.alloc(size);
    if (fs.readSync(fd, data) !== size) throw Error('草稿元数据不完整');
    const job = JSON.parse(data.toString('utf8'));
    if (job?.id !== id || job.status !== 'done' || !job.recipe || !job.result || job.result.saved || !job.previewOutput) throw Error('草稿记录不完整');
    const png = Buffer.alloc(8);
    if (fs.readSync(fd, png) !== 8 || !png.equals(Buffer.from([137,80,78,71,13,10,26,10]))) throw Error('预览格式无效');
    return job;
  }
  return {
    warnings() { return warnings.map(x => ({ ...x })); },
    nativeExists(id){file(id);return [file(id),file(id)+'.tmp',confirmedFile(id),discardFile(id)].some(exists);},
    nativeRecovery(binding){
      if(!validNativeDrawingOwner(binding))throw Error('绘图所属回执无效。');const id=binding.requestId,d=file(id),c=confirmedFile(id),mark=nativeDiscardRecord(id);
      // A saved receipt supersedes an old transient unsaved file only if it
      // independently carries the exact native owner. Never delete either here.
      if(exists(c)){const job=readSmall(c);if(job.id!==id||job.status!=='done'||job.result?.saved!==true||!sameNativeDrawingOwner(job.nativeOwner,binding))throw Error('不是此窗口拥有的绘图确认回执。');return {state:'done',job};}
      if(exists(d)){const job=stable(d,fd=>parseMeta(fd,id));if(!sameNativeDrawingOwner(job.nativeOwner,binding)||mark&&(!sameNativeDrawingOwner(mark.nativeOwner,binding)||mark.status==='discarded'))throw Error('不是此窗口拥有的绘图草稿。');return {state:'done',job};}
      if(mark&&sameNativeDrawingOwner(mark.nativeOwner,binding)&&['discard-intent','discarded'].includes(mark.status))return {state:'discarded'};
      throw Error('没有可独立核验的本账号绘图原件。');
    },
    nativeDiscardIntent(binding){
      if(!validNativeDrawingOwner(binding))throw Error('绘图所属回执无效。');const id=binding.requestId,existing=nativeDiscardRecord(id),recovery=this.nativeRecovery(binding);
      if(recovery.state!=='done'||recovery.job.result.saved||exists(confirmedFile(id)))throw Error('只能舍弃当前未保存草稿。');
      if(existing){if(!sameNativeDrawingOwner(existing.nativeOwner,binding)||existing.status!=='discard-intent')throw Error('绘图舍弃回执已变化。');return;}
      writeReceipt(discardFile(id),{schema:1,id,status:'discard-intent',nativeOwner:binding});
    },
    nativeDiscardFinish(binding){
      const id=binding.requestId,existing=nativeDiscardRecord(id);if(!existing||!sameNativeDrawingOwner(existing.nativeOwner,binding)||existing.status!=='discard-intent'||exists(file(id))||exists(confirmedFile(id)))throw Error('尚不能确认原绘图草稿已舍弃。');
      writeReceipt(discardFile(id),{schema:1,id,status:'discarded',nativeOwner:binding});
    },
    list() {
      const jobs = [], issues = [];
      // A directory access error is not an empty directory. Report it to the caller.
      for (const name of fs.readdirSync(directory).filter(n => n.endsWith('.draft'))) {
        const id = name.slice(0, -6);
        let fd;
        try {
          fd = fs.openSync(file(id), 'r');
          jobs.push(parseMeta(fd, id));
        } catch (error) {
          // File-specific failure must neither hide unrelated drawings nor mutate the failed original.
          issues.push({ id: /^[a-f0-9-]{36}$/i.test(id) ? id : null, code: error.code || 'DRAFT_INVALID' });
        } finally { if (fd !== undefined) fs.closeSync(fd); }
      }
      warnings = issues;
      return jobs.sort((a,b) => a.startedAt - b.startedAt);
    },
    confirmed() {
      const jobs = [];
      for (const name of fs.readdirSync(directory).filter(n => n.endsWith('.confirmed.json'))) {
        try {
          const id=name.slice(0,-15); file(id);
          const job=JSON.parse(fs.readFileSync(path.join(directory,name),'utf8'));
          if(job.id===id && job.status==='done' && job.result?.saved===true && job.result.mediaUrl==='/user/images/drawing-'+id+'.png') jobs.push(job);
        } catch { /* Invalid or unrelated receipts are never used or deleted. */ }
      }
      return jobs.sort((a,b)=>(a.startedAt || 0)-(b.startedAt || 0)).slice(-20);
    },
    async confirm(job) {
      file(job.id);
      const target=path.join(directory,job.id+'.confirmed.json'), temp=target+'.'+process.pid+'.tmp';
      try {
        await fs.promises.writeFile(temp,JSON.stringify(job),{flush:true});
        await fs.promises.rename(temp,target);
      } finally { await fs.promises.unlink(temp).catch(()=>{}); }
    },
    async write(job, png) {
      if (png.readUInt32BE() !== 0x89504e47 || png.length < 24) throw Error('预览不是有效的 PNG。');
      const header = Buffer.from(JSON.stringify(job));
      const length = Buffer.alloc(4);
      length.writeUInt32LE(header.length);
      const target = file(job.id);
      await fs.promises.writeFile(target + '.tmp', Buffer.concat([length,header,png]), { flush: true });
      await fs.promises.rename(target + '.tmp', target);
    },
    async read(id) {
      const data = await fs.promises.readFile(file(id));
      return data.subarray(data.readUInt32LE() + 4);
    },
    remove(id) { fs.rmSync(file(id), { force: true }); },
  };
}
