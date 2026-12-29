import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { write as writeCard } from '../../SillyTavern/src/character-card-parser.js';
import { discardArtifacts } from './cleanup.mjs';

export function createDiagnostics({ root, data, state, workspace, persist, prepare }) {
  return {
    async start(binding) {
      if (state.jobs.some(j => j.operation === 'agent-test' && ['queued', 'working'].includes(j.status))) throw Error('已有本机自检在运行，请先等待完成。');
      await prepare();
      const id = randomUUID(), temporary = randomBytes(10).toString('hex');
      const avatar = path.join(data, 'characters', temporary + '.png');
      if (fs.existsSync(avatar)) throw Error('自检角色编号冲突，请重试。');
      const original = fs.readFileSync(path.join(data, 'characters', binding.id + '.png'));
      // Never forward the original persona or history during provider checks.
      const profile = { name: '工具自检', description: '按明确要求依次使用工具。', first_mes: '', personality: '', scenario: '', mes_example: '' };
      fs.writeFileSync(avatar, writeCard(original, JSON.stringify({ ...profile, chat: 'QQ-diagnostic-' + temporary, spec: 'chara_card_v2', spec_version: '2.0', data: profile })));
      const text = '这是本机工具自检，不向 QQ 发消息。先搜索 Google Chrome 官方帮助资料，再用快速模式画一张 512×768 的白色玫瑰放在淡紫桌上的二次元插画，最后用快速语音说：这是酒馆 QQ 工具链验收。';
      state.jobs.push({ id, operation: 'agent-test', status: 'queued', created: Date.now(), account: 'diagnostic', kind: 'private', nickname: '本机自检', text, rawText: text, binding: { ...binding, id: temporary, label: '本机工具自检', enabled: false, webSearch: true, imageMode: 'preview', voiceMode: 'preview' }, output: [], sent: [] });
      await persist(); return { id };
    },
    async clear(job) {
      if (!job || job.operation !== 'agent-test' || !/^[a-f0-9]{20}$/.test(job.binding.id)) throw Error('自检任务不存在。');
      if (['queued', 'working', 'sending'].includes(job.status)) throw Error('请先等待自检完成或停止任务。');
      const artifacts = (job.agent?.runs || []).filter(r => r.result?.artifact).map(r => r.result.artifact);
      await discardArtifacts(root, 'qq', workspace, artifacts);
      const avatar = path.join(data, 'characters', job.binding.id + '.png');
      const folder = path.join(data, 'chats', job.binding.id), chat = path.join(folder, `QQ-diagnostic-${job.binding.id}.jsonl`);
      for (const file of [avatar, chat, path.join(data, 'thumbnails/avatar', job.binding.id + '.png')]) if (fs.existsSync(file)) fs.unlinkSync(file);
      if (fs.existsSync(folder) && !fs.readdirSync(folder).length) fs.rmdirSync(folder);
      const backups = path.join(data, 'backups');
      if (fs.existsSync(backups)) for (const name of fs.readdirSync(backups)) if (name.startsWith('chat_' + job.binding.id + '_') && name.endsWith('.jsonl')) fs.unlinkSync(path.join(backups, name));
      state.jobs = state.jobs.filter(j => j.id !== job.id); await persist(); return { ok: true };
    },
  };
}
