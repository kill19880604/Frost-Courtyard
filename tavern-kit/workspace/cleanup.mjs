import { createHash } from 'node:crypto';
import { lstat, readdir, realpath, unlink } from 'node:fs/promises';
import path from 'node:path';
import { resolveTavernPaths } from '../config/paths.mjs';
import { inspectMediaRetention, requireMediaUnretained, retentionName } from './media-retention.mjs';
import { referenceId } from '../drawing/workflow.mjs';
import {resolveS0RoleDataDirectories} from '../core/s0-role-data-roots.mjs';

const day = 86400000;
const comfy = 'ComfyUI_windows_portable/ComfyUI';
const logPattern = /^(.+)-(\d{8}-\d{6})\.(?:err|out)\.log$/;
const drawingTemp = /^drawing-[a-f0-9-]{36}\.png\.tmp$/i;

function inside(root, file) {
  const relative = path.relative(root, file);
  return relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

function physicalStamp(stat) {
  if (!stat?.isFile() || stat.nlink !== 1n || stat.ino === 0n || stat.size > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs, stat.birthtimeNs].join(':');
}

export function createGlobalCleanup({ root, source, resolvedPaths, getProtected, now = Date.now }) {
  const paths = resolvedPaths??resolveTavernPaths({ root }),managed=paths.managed===true&&paths.desktopTopology==='native-no-st';
  const referenceDir = path.join(paths.dataDir, 'drawing-references');
  const known = [
    { key: 'preview', name: 'ComfyUI 临时预览', directory: managed?path.join(paths.storageRoot,'Cache','ComfyUI','Managed','temp'):path.join(root, comfy, 'temp'), age: day, matches: name => !paths.customDataDir && /\.(png|jpe?g|webp)$/i.test(name) },
    ...(managed?[{key:'preview',name:'ComfyUI 临时预览',directory:path.join(paths.storageRoot,'Cache','ComfyUI','Managed','Previews'),age:day,matches:name=>/\.(png|jpe?g|webp)$/i.test(name)}]:[]),
    { key: 'references', name: '未引用的识图参考图', directory: referenceDir, age: 7 * day, matches: referenceId },
    { key: 'logs', name: '历史运行日志', directory: paths.logsDir, age: 7 * day, matches: name => logPattern.test(name) },
    { key: 'staging', name: '中断的图片写入', directory: path.join(paths.drawingOutputDir,'Drawing'), age: day / 4, matches: name => drawingTemp.test(name) },
    { key: 'staging', name: '中断的图片写入', directory: managed?path.join(paths.storageRoot,'Library','Images','Web'):path.join(source, 'user', 'images'), age: day / 4, matches: name => drawingTemp.test(name) },
    { key: 'staging', name: '中断的参考图导入', directory: referenceDir, age: day / 4,
      matches: name => /^[a-f0-9]{64}\.(?:png|jpg|webp)\.[a-f0-9-]{36}\.tmp$/i.test(name) },
  ];
  function trustedRetention(){if(!managed)return undefined;const d=resolveS0RoleDataDirectories({root:source,chats:path.join(source,'chats'),groupChats:path.join(source,'group chats')},{storageRoot:paths.storageRoot,channel:'Web',kinds:['chats','groupChats']});return {trustedRoots:{chats:d.chats,'group chats':d.groupChats,backups:path.join(source,'backups')},qqJournalDir:paths.qqStoreDir};}

  async function collect() {
    const knownRoot = await realpath(managed?paths.storageRoot:root), protectedFiles = getProtected(), time = now();
    const result = [];
    for (const group of known) {
      const folder = await realpath(group.directory).catch(error => { if (error.code !== 'ENOENT') throw error; });
      if (!folder || !inside(knownRoot, folder)||managed&&path.resolve(folder).toLowerCase()!==path.resolve(group.directory).toLowerCase()) continue;
      const entries = (await readdir(folder, { withFileTypes: true })).filter(entry => entry.isFile() && group.matches(entry.name));
      const newestLogs = new Map();
      if (group.key === 'logs') {
        for (const entry of entries) {
          const [, service, stamp] = logPattern.exec(entry.name);
          const stamps = newestLogs.get(service) || new Set();
          stamps.add(stamp); newestLogs.set(service, stamps);
        }
        for (const [service, stamps] of newestLogs) newestLogs.set(service, new Set([...stamps].sort().slice(-2)));
      }
      for (const entry of entries) {
        if (protectedFiles[group.key]?.has(entry.name)) continue;
        if (group.key === 'logs') {
          const [, service, stamp] = logPattern.exec(entry.name);
          if (newestLogs.get(service).has(stamp)) continue;
        }
        const file = path.join(folder, entry.name);
        const stat = await lstat(file, { bigint: true }).catch(error => { if (error.code !== 'ENOENT') throw error; });
        const stamp = physicalStamp(stat);
        if (!stamp || Number(stat.mtimeNs) / 1e6 > time - group.age) continue;
        const relative = path.relative(knownRoot, file);
        const id = createHash('sha256').update(JSON.stringify([relative, stamp])).digest('hex');
        result.push({ id, category: group.key, label: group.name, name: entry.name, path: relative,
          bytes: Number(stat.size), modified: Number(stat.mtimeNs) / 1e6, file, folder, stamp });
      }
    }
    const candidates=result.filter(r=>r.category==='references'||r.category==='preview');
    if(candidates.length){
      const names=candidates.map(r=>r.name);
      let retained;try{retained=managed?[await inspectMediaRetention(source,names,trustedRetention())]:await Promise.all([...new Set([source,paths.qqRuntimeDataDir])].map(dir=>inspectMediaRetention(dir,names)));}catch{retained=[{complete:false,uses:new Map()}];}
      for(const row of candidates){
        if(retained.some(view=>!view.complete))row.keepReason='会话和备份引用未能核全，仅供预览';
        else if(retained.some(view=>view.uses.has(retentionName(row.name))))row.keepReason='仍有会话或备份引用，保留原件';
      }
    }
    return result.sort((a, b) => b.bytes - a.bytes);
  }
  async function scan() {
    const rows = await collect();
    return { files: rows.slice(0, 400).map(({ file, folder, stamp, ...row }) => row), total: rows.length,
      bytes: rows.reduce((size, row) => size + row.bytes, 0) };
  }
  async function remove(ids) {
    if (!Array.isArray(ids) || !ids.length || ids.length > 400 ||
        ids.some(id => typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id))) throw Error('请从检查结果选择文件。');
    const listed = new Map((await collect()).map(row => [row.id, row]));
    let bytes = 0, removed = 0;
    const skipped = [];
    for (const id of new Set(ids)) {
      const row = listed.get(id);
      if (!row || row.keepReason || getProtected()[row.category]?.has(row.name)) { skipped.push({ name:row?.name || '文件清单已更新', reason:row?.keepReason }); continue; }
      try {
        if (row.category==='preview'||row.category==='references'){if(managed)await requireMediaUnretained(source,row.name,{retentionLimits:trustedRetention()});else for(const dir of new Set([source,paths.qqRuntimeDataDir])) await requireMediaUnretained(dir,row.name);}
        const stat = await lstat(row.file, { bigint: true });
        if (physicalStamp(stat) !== row.stamp ||
            !inside(row.folder, await realpath(row.file))) throw Error('文件状态已变化');
        await unlink(row.file);
        bytes += row.bytes;
        removed++;
      } catch (error) { skipped.push({ name: row.name, reason: error.code || error.message }); }
    }
    return { removed, bytes, skipped };
  }
  return { scan, remove };
}
