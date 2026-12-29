import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { revisionOf, withSessionLock } from '../core/session-repository.mjs';

const bad = () => Object.assign(Error('配置文件不可解析，原文件未改动。'), { code: 'CONFIG_INVALID', statusCode: 409 });
export function readJsonRecord(file) {
  let bytes;
  try { bytes = fs.readFileSync(file); }
  catch (error) { if (error.code === 'ENOENT') return { revision: 'missing', value: {} }; throw error; }
  let value;
  try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { throw bad(); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw bad();
  return { revision: revisionOf(bytes), value };
}

// Every cooperating writer compares the bytes under the same short-lived directory lock.
// A partial, busy or unreadable file is never treated as a new profile.
export function writeJsonRecord(file, value, expected) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw bad();
  return withSessionLock(file, () => {
    const current = readJsonRecord(file);
    if (expected !== current.revision) throw Object.assign(Error('配置已被其他窗口更新，请重新读取后再保存。'), {
      code: 'CONFIG_CONFLICT', statusCode: 409,
    });
    const bytes = Buffer.from(JSON.stringify(value, null, 2), 'utf8');
    const tmp = file + '.' + randomUUID() + '.tmp';
    let fd;
    try {
      fd = fs.openSync(tmp, 'wx', 0o600); fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); fs.closeSync(fd); fd = undefined;
      fs.renameSync(tmp, file);
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
      try { fs.unlinkSync(tmp); } catch (err) { if (err.code !== 'ENOENT') throw err; }
    }
    return revisionOf(bytes);
  });
}
