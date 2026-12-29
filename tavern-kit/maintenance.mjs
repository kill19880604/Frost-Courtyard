import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { loadBackend } from './qq/backend.mjs';
import { ENDPOINTS } from './config/endpoints.mjs';
import { resolveTavernPaths } from './config/paths.mjs';
import { createAgyQuotaGuard, resolveAgyBinary } from './agy/quota.mjs';

function bridgeAuthHeaders(extra = {}) {
  const envTok = String(process.env.TAVERN_BRIDGE_TOKEN || '').trim();
  let tok = envTok;
  if (!tok) {
    try {
      const tokenFile = path.join(resolveTavernPaths().dataDir, '.bridge-session.token');
      if (fs.existsSync(tokenFile)) tok = fs.readFileSync(tokenFile, 'utf8').trim();
    } catch {}
  }
  return { Origin: ENDPOINTS.webUrl, ...(tok ? { 'X-Tavern-Token': tok } : {}), ...extra };
}

const base = path.dirname(fileURLToPath(import.meta.url));
const fork = path.join(base, 'qq/llbot-local-fork');
const policy = JSON.parse(fs.readFileSync(path.join(base, 'compatibility.json'), 'utf8'));
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const show = result => console.log(JSON.stringify(result, null, 2));
function check() {
  const checks = [];
  const record = (name, actual, expected) => checks.push({ name, ok: actual === expected, actual, expected });
  const backend = loadBackend(path.join(base, 'qq'));
  record('bridge.ws', createRequire(import.meta.url)('ws/package.json').version, read(path.join(base, 'package.json')).dependencies.ws);
  if (backend.mode === 'napcat' || backend.mode === 'external') {
    record('onebot.transport', ['reverse', 'forward'].includes(backend.transport), true);
    if (backend.launcher?.exe) record('onebot.executable', fs.existsSync(backend.launcher.exe), true);
  }
  if (backend.mode === 'local') {
    const packages = path.join(fork, 'local-qq-component/node_modules');
    record('local.node', execFileSync(backend.node, ['--version'], { windowsHide: true, encoding: 'utf8' }).trim(), `v${policy.localQQ.node}`);
    for (const [name, version] of [[policy.localQQ.sdkPackage, policy.localQQ.sdkVersion], [policy.localQQ.platformPackage, policy.localQQ.platformVersion]]) {
      record(name, read(path.join(packages, name, 'package.json')).version, version);
    }
    record('QQ.bundle', read(path.join(packages, policy.localQQ.platformPackage, 'manifest.json')).id, policy.localQQ.manifestId);
    const gitOptions = { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] };
    const gitPrefix = ['-c', `safe.directory=${fork.replaceAll('\\', '/')}`, '-C', fork];
    let candidates = [process.env.TAVERN_GIT || 'git'];
    if (!process.env.TAVERN_GIT && process.platform === 'win32') {
      try { candidates = execFileSync('where.exe', ['git.exe'], gitOptions).trim().split(/\r?\n/); } catch {}
    }
    const gitExecutable = candidates.find(file => { try { return execFileSync(file, [...gitPrefix, 'rev-parse', '--is-inside-work-tree'], gitOptions).trim() === 'true'; } catch { return false; } });
    if (!gitExecutable) throw Error('未找到支持当前仓库的新版本 Git；请安装新版 Git 或设置 TAVERN_GIT。');
    const git = args => execFileSync(gitExecutable, [...gitPrefix, ...args], gitOptions).trim();
    record('LLBot.base', git(['merge-base', policy.llbot.baseCommit, 'HEAD']), policy.llbot.baseCommit);
    record('LLBot.forkRevision', git(['rev-parse', 'HEAD']), policy.llbot.forkCommit || policy.llbot.baseCommit);
    const unexpected = git(['diff', '--name-only']).split(/\r?\n/).filter(file => file && !policy.llbot.trackedChanges.includes(file));
    record('LLBot.unexpectedTrackedChanges', unexpected.join(', '), '');
    const incomingImagesRel = 'local-qq-component/incoming-images.mjs';
    record('local.incomingImagesFile', fs.existsSync(path.join(fork, incomingImagesRel)), true);
    let incomingTracked = false;
    try { git(['ls-files', '--error-unmatch', incomingImagesRel]); incomingTracked = true; } catch {}
    record('local.incomingImagesTracked', incomingTracked, true);
    for (const file of ['ffmpeg.exe', 'ffprobe.exe']) record(`media.${file}`, fs.existsSync(path.join(backend.mediaDir, file)), true);
    record('local.gatewayBuild', fs.existsSync(path.join(fork, 'dist-local/gateway.js')), true);
    if (fs.existsSync(path.join(fork, 'dist-local/gateway.js'))) {
      const built = fs.statSync(path.join(fork, 'dist-local/gateway.js')).mtimeMs;
      record('local.gatewayBuildFresh', ['src/localqq/gateway.ts', 'src/localqq/client.ts', 'src/localqq/contract.ts', 'vite.local.config.ts'].every(file => fs.statSync(path.join(fork, file)).mtimeMs <= built), true);
    }
  }
  show({ mode: backend.mode, compatible: checks.every(c => c.ok), checks });
  if (checks.some(c => !c.ok)) process.exitCode = 1;
}
async function updates() {
  const sources = [
    ['LuckyLilliaBot release', `https://api.github.com/repos/${policy.llbot.repository}/releases/latest`],
    ['LuckyLilliaBot main', `https://api.github.com/repos/${policy.llbot.repository}/commits/main`],
  ];
  const rows = await Promise.all(sources.map(async ([name, url]) => {
    try {
      const response = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': 'courtyard-maintenance' }, signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw Error(`HTTP ${response.status}`);
      const data = await response.json();
      return { name, url, version: data.tag_name || data.version, commit: data.sha, published: data.published_at || data.commit?.committer?.date };
    } catch (error) { return { name, url, error: error.message }; }
  }));
  show({ checkedAt: new Date().toISOString(), installed: policy, upstream: rows, note: '仅检查，不下载或更新。发布版、开发分支和原生 QQ 包分别评估，版本号不能代替兼容验证。' });
  if (rows.some(row => row.error)) process.exitCode = 1;
}
async function reload() {
  const response = await fetch(`${ENDPOINTS.bridgeUrl}/api/reload-worker`, { method: 'POST', headers: bridgeAuthHeaders({ 'Content-Type': 'application/json' }), body: '{}', signal: AbortSignal.timeout(15000) });
  const result = await response.json(); if (!response.ok) throw Error(result.error);
  for (let i = 0; i < 60; i++) {
    const state = await fetch(`${ENDPOINTS.bridgeUrl}/api/state`, { headers: bridgeAuthHeaders(), signal: AbortSignal.timeout(3000) }).then(r => r.json());
    if (state.workerReady) { show({ workerReady: true, online: state.online, enabled: state.enabled }); return; }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw Error('执行端尚未恢复心跳，请查看 qq/worker-browser.log。');
}
async function probeUrl(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(1500) });
    return { url, online: res.ok, status: res.status };
  } catch {
    return { url, online: false, status: 0 };
  }
}

async function doctor() {
  const root = path.resolve(base, '..');
  const paths = resolveTavernPaths({ root });
  if(paths.managedProfile==='synthetic'){
    // No real MCP file, CLI probe, default loopback service or external process.
    return show({scope:'managed-synthetic',node:process.versions.node,externalProbes:false,homeFilesRead:false,detail:'合成资料诊断不访问用户目录、QQ、推理或上游服务。'});
  }
  const backend = loadBackend(path.join(base, 'qq'));
  const agyBin = resolveAgyBinary();
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: Boolean(ok), detail });

  add('node.version', Number(process.versions.node.split('.')[0]) >= 24, `v${process.versions.node}`);

  const voiceCfgPath = path.join(paths.voiceEnvDir, 'pyvenv.cfg');
  if (fs.existsSync(voiceCfgPath)) {
    const cfg = fs.readFileSync(voiceCfgPath, 'utf8');
    const home = (/^home\s*=\s*(.+)$/m.exec(cfg)?.[1] || '').trim();
    const selfContained = home.toLowerCase().startsWith(root.toLowerCase());
    add('voice.portable', selfContained, selfContained ? `独立运行时：${home}` : `依赖外部 Python：${home}`);
  } else {
    add('voice.portable', true, '未安装可选语音模块');
  }

  add('comfyui.present', fs.existsSync(path.join(paths.comfyDir, 'ComfyUI/main.py')), fs.existsSync(paths.comfyDir) ? '已安装' : '未安装（可选）');
  add('qq.backend', backend.mode === 'local' || !backend.launcher?.exe || fs.existsSync(backend.launcher.exe), `${backend.mode}/${backend.provider}/${backend.transport} -> ${backend.onebotUrl}`);

  const agyInstalled = Boolean(agyBin && (fs.existsSync(agyBin) || !path.isAbsolute(agyBin)));
  let agyQuotaSummary = '未检测到 agy CLI';
  if (agyInstalled) {
    const guard = createAgyQuotaGuard({ agyBin, configFile: paths.agyConfigFile });
    await guard.refresh({ force: true });
    const snap = guard.snapshot();
    agyQuotaSummary = snap.gemini.fiveHourPct !== null
      ? `Gemini 5h=${snap.gemini.fiveHourPct}% / 周=${snap.gemini.weeklyPct}% (${snap.gemini.allowed ? '正常' : snap.gemini.summary})`
      : (snap.lastError || '等待登录');
  }
  add('agy.cli', agyInstalled, agyQuotaSummary);

  const desktopMcp = path.join(os.homedir(), '.gemini', 'antigravity', 'mcp_config.json');
  let mcpOk = false;
  if (fs.existsSync(desktopMcp)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(desktopMcp, 'utf8').replace(/^\uFEFF/, ''));
      mcpOk = Boolean(parsed?.mcpServers?.['tavern-memory']);
    } catch {}
  }
  add('mcp.desktop', mcpOk, mcpOk ? 'tavern-memory 已注册' : '未注册到桌面 AGY');

  const services = await Promise.all([
    probeUrl(`${ENDPOINTS.gatewayUrl}/health`),
    probeUrl(`${ENDPOINTS.webUrl}/`),
    probeUrl(`${ENDPOINTS.bridgeUrl}/health`),
    probeUrl(`${ENDPOINTS.comfyUrl}/system_stats`),
    probeUrl(`${ENDPOINTS.voiceUrl}/health`),
  ]);

  show({
    checkedAt: new Date().toISOString(),
    root,
    customDataDir: paths.customDataDir,
    healthy: checks.every(c => c.ok),
    checks,
    liveServices: services,
  });
  if (checks.some(c => !c.ok)) process.exitCode = 1;
}

try {
  const command = process.argv[2] || 'check';
  if (['updates','reload'].includes(command) && resolveTavernPaths().managedProfile==='synthetic')throw Error('合成资料不执行外部更新或重载现有服务。');
  if (command === 'check') check();
  else if (command === 'updates') await updates();
  else if (command === 'reload') await reload();
  else if (command === 'doctor') await doctor();
  else throw Error('可用命令：check、updates、reload、doctor');
} catch (error) { console.error(error.message); process.exitCode = 1; }
