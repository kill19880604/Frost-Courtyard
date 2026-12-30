import fs from 'node:fs';
import path from 'node:path';

// Each pending entry replaces a row by index. Replay is idempotent even after rename.
export function historyJournal(dir, cache, notify) {
  const pending = new Map(), writes = new Map(), failures = new Map(), timers = new Map();
  function requestSnapshot(file) {
    if (timers.has(file) || writes.has(file)) return;
    timers.set(file, setTimeout(() => {
      timers.delete(file);
      schedule(file);
    }, 180).unref());
  }
  function schedule(file) {
    if (writes.has(file)) return;
    const write = Promise.resolve().then(async () => {
      for (;;) {
        const entry = pending.get(file);
        const payload = JSON.stringify(entry.rows);
        await fs.promises.writeFile(file + '.tmp', payload, { flush: true });
        await fs.promises.rename(file + '.tmp', file);
        cache.invalidate(file);
        if (entry !== pending.get(file)) continue;
        fs.rmSync(file + '.pending', { force: true });
        pending.delete(file);
        failures.delete(file);
        break;
      }
    }).catch(error => {
      failures.set(file, error);
      console.warn('[QQ] 历史写入失败，保留恢复记录', error.code);
      notify();
    }).finally(() => writes.delete(file));
    writes.set(file, write);
  }
  for (const name of fs.readdirSync(dir).filter(n => n.endsWith('.json.pending'))) {
    const file = path.join(dir, name.slice(0, -8));
    const changes = JSON.parse(fs.readFileSync(file + '.pending', 'utf8'));
    const rows = [...cache.read(file)];
    for (const [i, message] of Object.entries(changes)) {
      if (!/^\d+$/.test(i) || Number(i) > rows.length) throw Error('QQ 历史恢复记录不连续，已保留原文件。');
      rows[i] = message;
    }
    pending.set(file, { rows, changes });
    schedule(file);
  }
  return {
    read(file) { return pending.get(file)?.rows ?? cache.read(file); },
    // Native scoped file verification owns disk reads; this never opens a filename.
    peekPending(file) { return pending.get(file)?.rows ?? null; },
    write(file, rows, index = rows.length - 1) {
      const changes = { ...pending.get(file)?.changes, [index]: rows[index] };
      fs.writeFileSync(file + '.pending.tmp', JSON.stringify(changes), { flush: true });
      fs.renameSync(file + '.pending.tmp', file + '.pending');
      pending.set(file, { rows, changes });
      requestSnapshot(file);
    },
    get error() { return failures.size ? 'QQ 历史未写入，已保留恢复记录。请检查磁盘，退出时将重试。' : ''; },
    async flush() {
      for (const [file, timer] of timers) { clearTimeout(timer); schedule(file); }
      timers.clear();
      await Promise.all(writes.values());
      for (const f of pending.keys()) schedule(f);
      await Promise.all(writes.values());
      if (pending.size) throw Error(this.error || 'QQ 历史仍在写入。');
    },
  };
}
