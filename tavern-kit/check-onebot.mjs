import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { OneBot } from './qq/onebot.mjs';
import { loadBackend } from './qq/backend.mjs';
import { inspectContract } from './qq/contract.mjs';

const base = path.dirname(fileURLToPath(import.meta.url)), backend = loadBackend(path.join(base, 'qq'));
const state = JSON.parse(fs.readFileSync(path.join(base, 'qq/store/state.json'), 'utf8'));
const bot = new OneBot(backend.token || state.token, () => {}, { url: backend.onebotUrl, timeoutMs: 10000 });
const checks = [];
try {
  bot.connect();
  for (let i = 0; i < 50 && !bot.online; i++) await new Promise(resolve => setTimeout(resolve, 200));
  if (!bot.online) throw Error('QQ 未连接，请先在酒馆完成登录。');
  for (const action of ['get_status', 'get_login_info', 'get_friend_list', 'get_group_list']) {
    const value = await bot.call(action), ok = inspectContract(action, value);
    checks.push({ action, ok, ...(Array.isArray(value) ? { count: value.length } : {}) });
  }
  console.log(JSON.stringify({ compatible: checks.every(c => c.ok), checks, note: '只读核验，未发送任何消息。' }, null, 2));
  if (checks.some(c => !c.ok)) process.exitCode = 1;
} catch (error) { console.error(error.message); process.exitCode = 1; }
finally { bot.stop(); }
