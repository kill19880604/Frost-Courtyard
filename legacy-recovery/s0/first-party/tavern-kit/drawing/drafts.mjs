import fs from 'node:fs';
import path from 'node:path';

// Single atomic file: length, UTF-8 metadata, original PNG.
export function drawingDrafts(directory) {
  fs.mkdirSync(directory, { recursive: true });
  const file = id => {
    if (!/^[a-f0-9-]{36}$/i.test(id)) throw Error('绘图编号无效。');
    return path.join(directory, id + '.draft');
  };
  return {
    list() {
      const jobs = [];
      for (const name of fs.readdirSync(directory).filter(n => n.endsWith('.draft'))) {
        const id = name.slice(0, -6);
        const fd = fs.openSync(file(id), 'r');
        try {
          const prefix = Buffer.alloc(4);
          fs.readSync(fd, prefix);
          const size = prefix.readUInt32LE();
          if (!size || size > 8 * 1024 * 1024) throw Error('草稿头无效');
          const data = Buffer.alloc(size);
          fs.readSync(fd, data);
          const job = JSON.parse(data.toString());
          if (job.id === id) jobs.push(job);
        } catch (error) { console.warn('草稿读取失败，保留原件', id, error.message); }
        finally { fs.closeSync(fd); }
      }
      return jobs.sort((a,b) => a.startedAt - b.startedAt);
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
