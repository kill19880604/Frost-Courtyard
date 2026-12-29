import fs from 'node:fs';
import { createHash } from 'node:crypto';
import writeFileAtomic from 'write-file-atomic';

// Atomic header-only update, with a prefix check against the actual on-disk history.
export function saveCompaction(filename, value) {
    if (!value || typeof value.summary !== 'string' || !value.summary.trim() || value.summary.length > 40000 || !Number.isInteger(value.through) || value.through < 1 || !/^[a-f0-9]{64}$/.test(value.hash || '')) {
        throw Error('上下文摘要格式无效。');
    }
    const original = fs.readFileSync(filename, 'utf8'), newline = original.indexOf('\n');
    if (newline < 0) throw Error('聊天记录尚未完整保存。');
    const header = JSON.parse(original.slice(0, newline)), tail = original.slice(newline + 1);
    const messages = tail.split('\n').filter(line => line.trim()).map(line => JSON.parse(line)).filter(m => !m.is_system);
    const prefix = JSON.stringify(messages.slice(0, value.through).map(m => [m.is_user === true ? 1 : 0, String(m.name || ''), String(m.mes || '')]));
    if (value.through > messages.length || createHash('sha256').update(prefix).digest('hex') !== value.hash) {
        throw Object.assign(Error('旧消息已变化，未保存过期摘要；请重新压缩。'), { status: 409 });
    }
    const memory = { summary: value.summary, through: value.through, hash: value.hash, before: Number(value.before) || 0, after: Number(value.after) || 0, budget: Number(value.budget) || 0, threshold: Number(value.threshold) || 262144, updated: Date.now() };
    header.chat_metadata = { ...header.chat_metadata, courtyardCompaction: memory };
    writeFileAtomic.sync(filename, `${JSON.stringify(header)}\n${tail}`);
    return memory;
}
