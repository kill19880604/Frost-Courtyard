import { onebotName } from '../../extensions/courtyard-workspace/qq-provider.js';
import fs from 'node:fs';
import { resolveTavernPaths } from '../config/paths.mjs';
import {managedInstallation,requireManagedEngine} from '../config/managed-execution.mjs';
import path from 'node:path';
import { localConnection } from './connection.mjs';
import { ENDPOINTS } from '../config/endpoints.mjs';

function readTokenFile(base, tokenFile) {
  if (!tokenFile) return '';
  const target = path.resolve(base, tokenFile);
  if (!fs.existsSync(target)) return '';
  return fs.readFileSync(target, 'utf8').trim();
}

const samePath=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const syntheticReason='隔离测试资料：真实 QQ/OneBot 网络与客户端启动均已禁用。';
function managedRegularFile(root,file,{read=false,maxBytes=1_000_000}={}) {
  const target=path.resolve(file), relative=path.relative(root,target);
  if(path.isAbsolute(relative)||relative==='..'||relative.startsWith('..'+path.sep)||!relative)throw Error('托管 OneBot 文件不属于当前资料。');
  let current=root, stat;
  for(const part of relative.split(path.sep)) {
    current=path.join(current,part);stat=fs.lstatSync(current,{throwIfNoEntry:false});if(!stat)return null;
    if(stat.isSymbolicLink()||!samePath(fs.realpathSync.native(current),path.resolve(current))|| (samePath(current,target)?!stat.isFile():!stat.isDirectory()))throw Error('托管 OneBot 文件必须位于已核验的普通目录，不能经过链接。');
  }
  if(!read)return stat;
  const fd=fs.openSync(target,'r');try {
    const opened=fs.fstatSync(fd);
    if(!opened.isFile()||opened.dev!==stat.dev||opened.ino!==stat.ino||opened.size>maxBytes||!samePath(fs.realpathSync.native(target),target))throw Error('托管 OneBot 文件已变化或超出可读范围。');
    return fs.readFileSync(fd,'utf8');
  }finally{fs.closeSync(fd);}
}
export function disabledSyntheticBackend(backend={}) {
  const launcher={exe:'',cwd:'',args:[],webuiUrl:'',autoStart:false,execution:'disabled',reason:syntheticReason};
  return {mode:['local','external','napcat'].includes(backend.mode)?backend.mode:'external',provider:['llbot','napcat','local','custom'].includes(backend.provider)?backend.provider:'synthetic',transport:backend.transport==='reverse'?'reverse':'forward',onebotUrl:'ws://127.0.0.1:1/frost-synthetic-disabled',token:undefined,tokenFile:'',launcher,napcat:launcher,node:'',controlUrl:'',mediaDir:'',synthetic:true,transportEnabled:false,disabledReason:syntheticReason};
}
// Backend selection belongs here; chat, memory and queue code only use OneBot v11.
export function loadBackend(base, env = process.env) {
  const paths = resolveTavernPaths({root: path.resolve(base, '../..'), env});
  const file = paths.managed || paths.customDataDir ? paths.qqBackendFile : path.join(base, 'backend.json');
  const configBase = path.dirname(file);
  const synthetic=paths.managed&&paths.managedProfile==='synthetic';
  const rawConfig=paths.managed?managedRegularFile(paths.storageRoot,file,{read:true}):fs.existsSync(file)?fs.readFileSync(file,'utf8'):null;
  const config=rawConfig===null?{}:JSON.parse(rawConfig.replace(/^\uFEFF/,''));
  const selected = env.TAVERN_QQ_BACKEND || config.mode || 'local';
  const mode = selected === 'upstream' ? 'external' : selected;
  if (!['local', 'external', 'napcat'].includes(mode)) throw Error('QQ backend.mode 必须为 local、external 或 napcat。');
  const transport = env.TAVERN_QQ_TRANSPORT || config.transport || (mode === 'napcat' ? 'reverse' : 'forward');
  if (!['forward', 'reverse'].includes(transport)) throw Error('QQ backend.transport 必须为 forward 或 reverse。');
  const provider = config.provider || (mode === 'napcat' ? 'napcat' : mode === 'external' ? 'llbot' : 'local');
  const tokenFile = config.tokenFile === '../data/qq-onebot.token' ? paths.onebotTokenFile : config.tokenFile;
  let managedTokenPath=null;
  if(paths.managed && tokenFile) {
    if(typeof tokenFile!=='string')throw Error('托管 OneBot tokenFile 必须为当前资料规范路径。');
    managedTokenPath=path.resolve(configBase,tokenFile);
    if(!samePath(managedTokenPath,path.resolve(paths.onebotTokenFile)))throw Error('托管 OneBot tokenFile 只能使用当前资料 Data/Accounts/qq-onebot.token。');
    managedRegularFile(paths.storageRoot,managedTokenPath);
  }
  // Synthetic mode never reads token bytes, inherits credentials/URLs or prepares a real transport.
  if(synthetic)return disabledSyntheticBackend({mode,provider,transport});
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
  const token = env.TAVERN_QQ_ONEBOT_TOKEN || (paths.managed?(managedTokenPath?managedRegularFile(paths.storageRoot,managedTokenPath,{read:true,maxBytes:65536})?.trim()||'':''):readTokenFile(configBase,tokenFile));
  const rawLauncher = (config.launcher && typeof config.launcher === 'object') ? config.launcher : (config.napcat && typeof config.napcat === 'object' ? config.napcat : null);
  const defaultWebui = provider === 'napcat' ? 'http://127.0.0.1:6099/webui' : provider === 'llbot' ? 'http://127.0.0.1:3080' : '';
  let launcher = rawLauncher
    ? {
        exe: rawLauncher.exe ? path.resolve(base, rawLauncher.exe) : '',
        args: Array.isArray(rawLauncher.args) ? rawLauncher.args.map(String) : [],
        cwd: rawLauncher.cwd ? path.resolve(base, rawLauncher.cwd) : '',
        webuiUrl: String(rawLauncher.webuiUrl || defaultWebui),
        autoStart: rawLauncher.autoStart !== false,
      }
    : { exe: '', args: [], cwd: '', webuiUrl: defaultWebui, autoStart: mode === 'napcat' };
  const programRoot=path.resolve(base,'../..');
  const managed=managedInstallation(programRoot,env);
  if(managed){
    try{
      const spec=requireManagedEngine('qq-external-launcher',{root:programRoot,env});
      launcher={exe:spec.exe,cwd:spec.cwd,args:[...spec.args],webuiUrl:launcher.webuiUrl,autoStart:launcher.autoStart!==false,execution:'verified-slot'};
    }catch(error){
      // Retain external OneBot protocol configuration but never treat its custom launcher as executable.
      launcher={exe:'',cwd:'',args:[],webuiUrl:launcher.webuiUrl,autoStart:false,execution:'disabled',reason:error.message};
    }
  }
  return {
    mode,
    provider,
    transport,
    onebotUrl: url.href,
    token: token || undefined,
    tokenFile: managedTokenPath || (tokenFile ? path.resolve(base, tokenFile) : ''),
    launcher,
    napcat: launcher,
    node: managed?'':path.resolve(base, env.TAVERN_QQ_NODE || config.node || '../../../Tools/QQ-Local/node-v24.20.0-win-x64/node.exe'),
    controlUrl: config.controlUrl || ENDPOINTS.controlUrl,
    mediaDir: managed?'':path.resolve(base, config.mediaDir || 'media-tools'),
  };
}

export class AccountControl {
  constructor(backend, token, bot, running, fetcher = fetch) { Object.assign(this, { backend, token, bot, running, fetcher }); }
  async request(route, body) {
    const { mode, provider, transport, onebotUrl, launcher } = this.backend;
    if(this.backend.synthetic || this.backend.transportEnabled===false) {
      if(route!=='/api/status')throw Error(syntheticReason);
      return {backend:'synthetic-disabled',provider,transport,onebotUrl,webuiUrl:'',tokenConfigured:false,tokenPreview:'',managedLogin:false,state:'disabled',connected:false,nativeReady:false,message:syntheticReason};
    }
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
