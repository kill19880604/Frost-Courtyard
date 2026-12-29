import fs from 'node:fs';
import path from 'node:path';

// Single atomic file: length, UTF-8 metadata, original PNG.
export function drawingDrafts(directory) {
  fs.mkdirSync(directory, { recursive: true });
  const file = id => {
    if (!/^[a-f0-9-]{36}$/i.test(id)) throw Error('绘图编号无效。');
    return path.join(directory, id + '.draft');
  };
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
