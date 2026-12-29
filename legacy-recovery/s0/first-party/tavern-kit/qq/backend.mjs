import { onebotName } from '../../extensions/courtyard-workspace/qq-provider.js';
import fs from 'node:fs';
import { resolveTavernPaths } from '../config/paths.mjs';
import path from 'node:path';
import { localConnection } from './connection.mjs';
import { ENDPOINTS } from '../config/endpoints.mjs';

function readTokenFile(base, tokenFile) {
  if (!tokenFile) return '';
  const target = path.resolve(base, tokenFile);
  if (!fs.existsSync(target)) return '';
  return fs.readFileSync(target, 'utf8').trim();
}

// Backend selection belongs here; chat, memory and queue code only use OneBot v11.
export function loadBackend(base, env = process.env) {
  const file = path.join(base, 'backend.json');
  const config = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) : {};
  const selected = env.TAVERN_QQ_BACKEND || config.mode || 'local';
  const mode = selected === 'upstream' ? 'external' : selected;
  if (!['local', 'external', 'napcat'].includes(mode)) throw Error('QQ backend.mode 必须为 local、external 或 napcat。');
  const transport = env.TAVERN_QQ_TRANSPORT || config.transport || (mode === 'napcat' ? 'reverse' : 'forward');
  if (!['forward', 'reverse'].includes(transport)) throw Error('QQ backend.transport 必须为 forward 或 reverse。');
  const defaultUrl = transport === 'reverse' ? ENDPOINTS.onebotReverseUrl : ENDPOINTS.onebotForwardUrl;
  const url = new URL(env.TAVERN_QQ_ONEBOT_URL || config.onebotUrl || defaultUrl);
  if (!['ws:', 'wss:'].includes(url.protocol) || url.username || url.password) throw Error('OneBot 地址必须为 ws/wss，访问令牌使用独立环境变量或令牌文件。');
  if (url.searchParams.has('access_token')) throw Error('请将 OneBot 令牌设置为 TAVERN_QQ_ONEBOT_TOKEN 环境变量或 tokenFile，不写入地址。');
  if (transport === 'forward' && ['/api', '/event'].includes(url.pathname.replace(/\/$/, ''))) {
    throw Error('OneBot 需要同时收发的正向 WebSocket 地址，不能使用 /api 或 /event。');
  }
  if ((mode === 'local' || transport === 'reverse') && !['127.0.0.1', 'localhost'].includes(url.hostname)) {
    throw Error('托管的本地 QQ 组件或反向 WebSocket 服务端只监听回环地址。');
  }
  const provider = config.provider || (mode === 'napcat' ? 'napcat' : mode === 'external' ? 'llbot' : 'local');
  const tokenFile = config.tokenFile === '../data/qq-onebot.token'
    ? resolveTavernPaths({ root: path.resolve(base, '../..'), env }).onebotTokenFile : config.tokenFile;
  const token = env.TAVERN_QQ_ONEBOT_TOKEN || readTokenFile(base, tokenFile);
  const rawLauncher = (config.launcher && typeof config.launcher === 'object') ? config.launcher : (config.napcat && typeof config.napcat === 'object' ? config.napcat : null);
  const defaultWebui = provider === 'napcat' ? 'http://127.0.0.1:6099/webui' : provider === 'llbot' ? 'http://127.0.0.1:3080' : '';
  const launcher = rawLauncher
    ? {
        exe: rawLauncher.exe ? path.resolve(base, rawLauncher.exe) : '',
        args: Array.isArray(rawLauncher.args) ? rawLauncher.args.map(String) : [],
        cwd: rawLauncher.cwd ? path.resolve(base, rawLauncher.cwd) : '',
        webuiUrl: String(rawLauncher.webuiUrl || defaultWebui),
        autoStart: rawLauncher.autoStart !== false,
      }
    : { exe: '', args: [], cwd: '', webuiUrl: defaultWebui, autoStart: mode === 'napcat' };
  return {
    mode,
    provider,
    transport,
    onebotUrl: url.href,
    token: token || undefined,
    tokenFile: tokenFile ? path.resolve(base, tokenFile) : '',
    launcher,
    napcat: launcher,
    node: path.resolve(base, env.TAVERN_QQ_NODE || config.node || '../../../Tools/QQ-Local/node-v24.20.0-win-x64/node.exe'),
    controlUrl: config.controlUrl || ENDPOINTS.controlUrl,
    mediaDir: path.resolve(base, config.mediaDir || 'media-tools'),
  };
}

export class AccountControl {
  constructor(backend, token, bot, running, fetcher = fetch) { Object.assign(this, { backend, token, bot, running, fetcher }); }
  async request(route, body) {
    const { mode, provider, transport, onebotUrl, launcher } = this.backend;
    const napcat = mode === 'napcat' || provider === 'napcat';
    if (napcat || mode === 'external') {
      const name = onebotName(this.backend);
      if (route !== '/api/status') throw Error(`外部 OneBot 的登录、扫码和授权由 ${name} 自身管理，请在其控制页面完成。`);
      const reverse = transport === 'reverse';
      return {
        backend: napcat ? 'napcat-onebot' : 'external-onebot',
        provider: napcat ? 'napcat' : provider || 'llbot',
        transport, onebotUrl, webuiUrl: launcher?.webuiUrl || '',
        tokenConfigured: Boolean(this.token), tokenPreview: '',
        managedLogin: false, state: 'running',
        connected: this.bot.online, nativeReady: this.bot.online,
        message: `请在${name}完成登录和授权，${reverse ? '将反向 WS 客户端指向' : '开启正向 WS 服务'} ${onebotUrl}。`,
      };
    }
    if (route === '/api/status' && !this.running()) return { state: 'stopped', connected: false, nativeReady: false, managedLogin: true };
    return localConnection(this.token, route, body, this.fetcher, this.backend.controlUrl);
  }
}
