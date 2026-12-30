import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { read as readCard, write as writeCard } from '../characters/card.mjs';
import { loadBackend } from './backend.mjs';
import { ENDPOINTS } from '../config/endpoints.mjs';
import { resolveTavernPaths } from '../config/paths.mjs';
import {managedInstallation,requireManagedEngine} from '../config/managed-execution.mjs';

export const base = path.dirname(fileURLToPath(import.meta.url));
export const root = path.resolve(base, '../..');
const paths = resolveTavernPaths({ root });
export const source = paths.webDataDir;
export const data = paths.qqRuntimeDataDir;
const children = new Map();
export const alive = name => Boolean(children.get(name) && children.get(name).exitCode === null);
export function launch(name, exe, args, cwd, env = process.env) {
  if(managedInstallation(root))throw Object.assign(Error('托管版本不能由桥接服务直接启动旧 Worker 或任意程序；请使用已验收的宿主执行入口。'),{code:'ENGINE_UNVERIFIED',statusCode:503});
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
  if(managedInstallation(root)){child.kill();children.delete(name);return;}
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
let workerLaunchToken = '';
function childEnv() {
  const env = { ...process.env };
  for (const name of ['TAVERN_BRIDGE_TOKEN','TAVERN_SHUTDOWN_TOKEN','TAVERN_VOICE_TOKEN']) delete env[name];
  if (workerLaunchToken) env.TAVERN_BRIDGE_TOKEN = workerLaunchToken;
  return env;
}
export function authorizeWorker(binding) {
  if(managedInstallation(root))throw Object.assign(Error('托管版本旧 Worker 尚未接管独立程序及插件来源，未复制授权资料。'),{code:'ENGINE_UNVERIFIED',statusCode:503});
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
  if(managedInstallation(root))return;
  fs.rmSync(path.join(data, 'secrets.json'), { force: true });
}

export async function prepareWorker(bindings, signal, credential = '') {
  signal?.throwIfAborted();
  if(managedInstallation(root)){
    requireManagedEngine('qq-worker-server',{root});requireManagedEngine('qq-worker-browser',{root});
    throw Object.assign(Error('托管版本旧 ST Worker 与用户扩展目录的执行隔离尚未验收，暂不启动。'),{code:'ENGINE_UNVERIFIED',statusCode:503});
  }
  workerLaunchToken = credential;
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
  launch('worker-server', process.execPath, [path.join(root, 'SillyTavern/server.js'), '--dataRoot', path.dirname(data), '--port', String(ENDPOINTS.workerPort), '--listen', 'false', '--browserLaunchEnabled', 'false'], path.join(root, 'SillyTavern'), { ...childEnv(), TAVERN_THUMBNAIL_WORKERS: '0' });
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
  const btok = workerLaunchToken;
  const workerUrl = btok
    ? `${ENDPOINTS.workerUrl}/?qq-worker=1&bridgeToken=${encodeURIComponent(btok)}`
    : `${ENDPOINTS.workerUrl}/?qq-worker=1`;
  launch('worker-browser', edge, ['--headless=new', '--disable-gpu', '--no-first-run', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', `--user-data-dir=${path.join(base, 'browser-profile')}`, workerUrl], base, childEnv());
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

export function prepareAdapter(_token, backend = loadBackend(base)) {
  if (backend.mode === 'external' || backend.mode === 'napcat') return;
  throw Error('内置 QQ 适配器已退役，请改用外部 LuckyLilliaBot / OneBot v11 反向 WebSocket 接入。');
}

export async function reloadWorker(bindings, credential = '') { await stop('worker-browser'); await stop('worker-server'); await prepareWorker(bindings, undefined, credential); }
