import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { read as readCard, write as writeCard } from '../../SillyTavern/src/character-card-parser.js';
import { loadBackend } from './backend.mjs';
import { ENDPOINTS } from '../config/endpoints.mjs';
import { resolveTavernPaths } from '../config/paths.mjs';

export const base = path.dirname(fileURLToPath(import.meta.url));
export const root = path.resolve(base, '../..');
const paths = resolveTavernPaths({ root });
export const source = paths.webDataDir;
export const data = paths.qqRuntimeDataDir;
const children = new Map();
export const alive = name => Boolean(children.get(name) && children.get(name).exitCode === null);
export function launch(name, exe, args, cwd, env = process.env) {
  if (alive(name)) return;
  const out = fs.openSync(path.join(base, `${name}.log`), 'a');
  const child = spawn(exe, args, { cwd, env, windowsHide: true, stdio: ['ignore', out, out] });
  fs.closeSync(out);
  children.set(name, child);
  const forget = () => { if (children.get(name) === child) children.delete(name); };
  child.once('exit', forget);
  child.on('error', error => { fs.appendFileSync(path.join(base, `${name}.log`), `\n启动失败：${error.message}\n`); forget(); });
}
export async function stop(name) {
  const child = children.get(name);
  if (!child || child.exitCode !== null) return;
  await new Promise(resolve => {
    const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    killer.on('close', resolve); killer.on('error', resolve);
  });
  children.delete(name);
}
export async function stopAll() { for (const name of ['worker-browser', 'worker-server', 'qq-adapter']) await stop(name); }

let characterCache = { key: '', dirMtime: -1, checkedAt: 0, rows: [] };
export function characters() {
  const dir = path.join(source, 'characters');
  const now = Date.now();
  const dirMtime = fs.statSync(dir).mtimeMs;
  if (dirMtime === characterCache.dirMtime && now - characterCache.checkedAt < 1500) return characterCache.rows;
  const entries = fs.readdirSync(dir).filter(f => f.endsWith('.png'));
  const key = entries.map(file => { const s = fs.statSync(path.join(dir, file)); return `${file}:${s.size}:${s.mtimeMs}`; }).join('|');
  if (key === characterCache.key) { characterCache.dirMtime = dirMtime; characterCache.checkedAt = now; return characterCache.rows; }
  const rows = entries.flatMap(file => {
    try { const card = JSON.parse(readCard(fs.readFileSync(path.join(dir, file)))); return [{ file, name: card.data?.name || card.name || file }]; }
    catch { return []; }
  });
  characterCache = { key, dirMtime, checkedAt: now, rows }; return rows;
}

export function provisionBinding(binding) {
  const src = path.join(source, 'characters', binding.character);
  if (!fs.existsSync(src)) throw Error('这个酒馆角色已不存在，请重新选择。');
  const dir = path.join(data, 'characters'); fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, `${binding.id}.png`);
  // Each binding owns a snapshot; changing the original card cannot silently change another QQ persona.
  if (!fs.existsSync(target)) {
    const bytes = fs.readFileSync(src);
    const card = JSON.parse(readCard(bytes));
    card.chat = `QQ-${binding.id}`;
    fs.writeFileSync(target, writeCard(bytes, JSON.stringify(card)));
  }
}

const SECRET_KEYS_BY_SOURCE = {
  openai: ['api_key_openai'],
  claude: ['api_key_claude'],
  openrouter: ['api_key_openrouter'],
  makersuite: ['api_key_makersuite'],
  vertexai: ['api_key_vertexai'],
  mistralai: ['api_key_mistralai'],
  custom: ['api_key_custom'],
  cohere: ['api_key_cohere'],
  perplexity: ['api_key_perplexity'],
  groq: ['api_key_groq'],
  deepseek: ['api_key_deepseek'],
  xai: ['api_key_xai'],
  moonshot: ['api_key_moonshot'],
  siliconflow: ['api_key_siliconflow'],
  zai: ['api_key_zai'],
  fireworks: ['api_key_fireworks'],
};

export function syncWorkerSecrets(sourceDir = source, dataDir = data, settingsObj = null, bindings = null) {
  const srcFile = path.join(sourceDir, 'secrets.json');
  const dstFile = path.join(dataDir, 'secrets.json');
  if (!fs.existsSync(srcFile)) {
    const existed = fs.existsSync(dstFile);
    if (existed) fs.unlinkSync(dstFile);
    return { changed: existed, removed: existed };
  }
  fs.mkdirSync(dataDir, { recursive: true });
  const rawSecrets = JSON.parse(fs.readFileSync(srcFile, 'utf8'));
  const settings = settingsObj || (fs.existsSync(path.join(sourceDir, 'settings.json'))
    ? JSON.parse(fs.readFileSync(path.join(sourceDir, 'settings.json'), 'utf8'))
    : {});
  const chatSource = String(settings?.oai_settings?.chat_completion_source || '').toLowerCase();
  const needed = bindings === null ? [chatSource] : bindings.map(b => b.source && b.source !== 'inherit' ? b.source : chatSource);
  const scoped = {};
  for (const provider of new Set(needed)) {
    if (!Object.hasOwn(SECRET_KEYS_BY_SOURCE, provider)) continue;
    for (const key of SECRET_KEYS_BY_SOURCE[provider]) {
      const values = rawSecrets[key];
      if (Array.isArray(values)) scoped[key] = values.filter(entry => entry.active).slice(0, 1);
      else if (typeof values === 'string' && values) scoped[key] = values;
    }
  }
  const nextText = JSON.stringify(scoped);
  const prevText = fs.existsSync(dstFile) ? fs.readFileSync(dstFile, 'utf8') : null;
  if (prevText === nextText) return { changed: false, removed: false };
  fs.writeFileSync(dstFile + '.tmp', nextText);
  fs.renameSync(dstFile + '.tmp', dstFile);
  return { changed: true, removed: false };
}

let workerProvider;
export function authorizeWorker(binding) {
  const provider = binding.source === 'inherit' ? workerProvider : binding.source;
  if (!['custom','deepseek'].includes(provider)) throw Error('请在 QQ 会话设置中选择 Work 或 DeepSeek。');
  syncWorkerSecrets(source, data, {}, [{ source: provider }]);
  if (provider === 'deepseek') {
    const file = path.join(data, 'secrets.json');
    const secret = fs.existsSync(file) && JSON.parse(fs.readFileSync(file, 'utf8')).api_key_deepseek;
    if (!secret?.length) throw Error('DeepSeek 凭据不可用，请在酒馆连接设置中更新后继续处理。');
  }
}
export function releaseWorker() {
  fs.rmSync(path.join(data, 'secrets.json'), { force: true });
}

export async function prepareWorker(bindings, signal) {
  signal?.throwIfAborted();
  const settings = JSON.parse(fs.readFileSync(path.join(source, 'settings.json'), 'utf8'));
  if (alive('worker-browser') && alive('worker-server')) return;
  workerProvider = settings.oai_settings?.chat_completion_source;
  const secretSync = syncWorkerSecrets(source, data, settings, []);
  if (alive('worker-server')) {
    if (!secretSync.changed) { startBrowser(); return; }
    await stop('worker-browser');
    await stop('worker-server');
  }
  fs.mkdirSync(data, { recursive: true });
  settings.active_character = null; settings.active_group = null; settings.username = 'QQ 用户';
  settings.world_info_settings = { ...settings.world_info_settings, world_info: { globalSelect: [] } };
  Object.assign(settings.power_user, { auto_load_chat: false, persona_description: '', persona_description_lorebook: '', default_persona: null, personas: {}, persona_descriptions: {} });
  const ext = settings.extension_settings;
  ext.attachments = []; ext.character_attachments = {}; ext.variables = { global: {} };
  ext.courtyardWorkspace = { reasoningByModel: ext.courtyardWorkspace?.reasoningByModel || {} };
  ext.disabledExtensions = [...new Set([...(ext.disabledExtensions || []), 'tts', 'quick-reply', 'vectors', 'memory', 'stable-diffusion'])].filter(x => !x.includes('courtyard-workspace'));
  fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify(settings));
  // A provider is authorized only while its QQ job runs.
  for (const folder of ['worlds', 'OpenAI Settings', 'context', 'instruct', 'sysprompt', 'reasoning', 'user/workflows']) {
    if (fs.existsSync(path.join(source, folder))) fs.cpSync(path.join(source, folder), path.join(data, folder), { recursive: true });
  }
  const extensions = path.join(data, 'extensions'); fs.mkdirSync(extensions, { recursive: true });
  const link = path.join(extensions, 'courtyard-workspace');
  if (!fs.existsSync(link)) fs.symlinkSync(path.join(source, 'extensions/courtyard-workspace'), link, 'junction');
  for (const binding of bindings) provisionBinding(binding);
  launch('worker-server', process.execPath, [path.join(root, 'SillyTavern/server.js'), '--dataRoot', path.dirname(data), '--port', String(ENDPOINTS.workerPort), '--listen', 'false', '--browserLaunchEnabled', 'false'], path.join(root, 'SillyTavern'));
  let ready = false;
  for (let i = 0; i < 60; i++) {
    signal?.throwIfAborted();
    try { ready = (await fetch(`${ENDPOINTS.workerUrl}/`, { signal: AbortSignal.timeout(1000) })).ok; } catch { /* server importing */ }
    if (ready) break;
    await wait(1000, undefined, { signal });
  }
  if (!ready) throw Error('QQ 酒馆执行端未能启动，请查看执行端日志。');
  signal?.throwIfAborted();
  startBrowser();
}
function startBrowser() {
  const edge = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(fs.existsSync);
  if (!edge) throw Error('未找到 Edge，无法启动后台酒馆执行端。');
  launch('worker-browser', edge, ['--headless=new', '--disable-gpu', '--no-first-run', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', `--user-data-dir=${path.join(base, 'browser-profile')}`, `${ENDPOINTS.workerUrl}/?qq-worker=1`], base);
}

export function stripProxyEnv(sourceEnv = process.env) {
  const clean = { ...sourceEnv };
  for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']) {
    delete clean[key];
  }
  clean.NO_PROXY = '*';
  clean.no_proxy = '*';
  return clean;
}

export function prepareAdapter(token, backend = loadBackend(base)) {
  if (backend.mode === 'external' || backend.mode === 'napcat') return;
  if (alive('qq-adapter')) return;
  const dir = path.join(base, 'llbot-local-fork');
  const exe = backend.node;
  const entry = path.join(dir, 'dist-local/gateway.js');
  if (!fs.existsSync(exe) || !fs.existsSync(entry)) throw Error('本地 QQ 组件尚未构建，请检查本地后端安装。');
  launch('qq-adapter', exe, [entry], dir, { ...stripProxyEnv(process.env), TAVERN_QQ_ONEBOT_TOKEN: token,
    TAVERN_QQ_WS_PORT: new URL(backend.onebotUrl).port || '9192', TAVERN_QQ_UI_PORT: new URL(backend.controlUrl).port || '9191',
    TAVERN_QQ_FFMPEG: path.join(backend.mediaDir, 'ffmpeg.exe'), TAVERN_QQ_FFPROBE: path.join(backend.mediaDir, 'ffprobe.exe') });
}

export async function reloadWorker(bindings) { await stop('worker-browser'); await stop('worker-server'); await prepareWorker(bindings); }
