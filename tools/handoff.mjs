import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const folder = fileURLToPath(new URL('../docs/Handoff/', import.meta.url));
const statuses = { claim: '进行中', takeover: '进行中', update: '进行中', submit: '待验收', accept: '已通过', return: '待修改', release: '待认领', plan: '待认领' };
export function handoff(dir, [action = 'status', author, rev, ...rest]) {
  const names = fs.readdirSync(dir).filter(n => /^\d{6}\.json$/.test(n)).sort();
  const read = n => JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'));
  const now = read(names.at(-1));
  if (action === 'status') return now;
  if (action === 'history') return names.map(read);
  const note = rest.join(' ').trim();
  if (!Object.hasOwn(statuses, action) || !author?.trim() || !note || String(now.revision) !== rev)
    throw Error('请先执行 status，并提供操作、姓名、当前版本号和说明。');
  // A user-directed reassignment must name the previous owner as well as the
  // exact revision. It remains visible in the immutable journal, never aliases
  // the old maintainer. This is cooperation metadata, not authentication.
  if (action === 'takeover' && (now.state !== '进行中' || rest.length < 2 ||
      rest[0] !== now.owner || author.trim().toLowerCase() === now.owner?.toLowerCase()))
    throw Error('接手须有用户授权，并明确原负责人、版本和原因。');
  const same = name => name?.trim().toLowerCase() === author.trim().toLowerCase();
  if (action === 'plan' && now.state !== '已通过') throw Error('上一项尚未验收');
  if (action === 'claim' && !['待认领','待修改'].includes(now.state)) throw Error('任务不可认领');
  if (['update','release','submit'].includes(action) && (now.state !== '进行中' || !same(now.owner))) throw Error('仅当前负责人可以操作');
  if (['accept','return'].includes(action) && (now.state !== '待验收' || same(now.owner))) throw Error('请由其他维护者验收提交');
  const next = {
    revision: now.revision + 1, time: new Date().toISOString(), action, author,
    task: action === 'plan' ? note : now.task, state: statuses[action],
    owner: ['claim','takeover'].includes(action) ? author : ['submit','update'].includes(action) ? now.owner : null,
    note,
  };
  // Publish the full event under a short, exclusive per-revision lock.
  const tmp = path.join(dir, randomUUID() + '.tmp');
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', {flag:'wx', flush:true});
  const dest = path.join(dir, String(next.revision).padStart(6,'0') + '.json');
  const lock = dest + '.lock';
  try {
    fs.mkdirSync(lock);
    try {
      if (fs.existsSync(dest)) throw Error('版本已更新，请重新读取 status');
      fs.renameSync(tmp, dest);
    } finally { fs.rmdirSync(lock); }
  }
  catch (e) { if (e.code === 'EEXIST') throw Error('任务已被其他人更新，请重新读取 status'); throw e; }
  finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
  return next;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(JSON.stringify(handoff(folder, process.argv.slice(2)), null, 2)); }
  catch(error) { console.error(error.message); process.exitCode = 1; }
}

