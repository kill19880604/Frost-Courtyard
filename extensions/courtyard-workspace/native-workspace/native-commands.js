// The original command palette owns keyboard/search/IME/focus. Native only
// supplies actions already present in the current workspace and its lock gate.
import {setupCommandPalette} from './command-palette.js';

const nav = page => document.querySelector('button[data-page="'+page+'"]');
const command = name => document.querySelector('[data-native-command="'+name+'"]');
// The restored compact original rail leaves contextual actions in explicit
// domain route ports. Palette availability still uses the same live lock and
// profile gate; an arbitrary hidden control is never treated as a command.
const routePort=el=>Boolean(el?.matches('button[data-page]')&&el.closest('#cw-frost-route-ports')&&!el.hidden);
const viable = el => Boolean(el && el.isConnected && !el.disabled && (routePort(el)||!el.closest('[hidden],[inert]')&&el.getClientRects().length));
const first = (...els) => els.find(viable);
const definitions = [
 ['切回聊天主页','回到当前对话窗口',['聊天','主页','chat'],()=>nav('home')],
 ['切换角色与聊天记录','打开角色与最近聊天列表',['切换','角色','会话','聊天'],()=>nav('roles')],
 ['切换对话模型','打开主模型与思考强度配置',['模型','切换','gemini','claude','gpt','deepseek'],()=>first(command('quick-model'),nav('settings'))],
 ['打开绘图工作台','进入多引擎绘图',['绘图','画图','生图','对照'],()=>first(command('drawing'),nav('tools'))],
 ['朗读上一条回复','使用当前会话既有朗读动作',['朗读','语音','tts','念出来'],()=>command('voice-last'),['chat']],
 ['打开统一记忆中心与本地资料','管理固定记忆、历史版本和本地文档',['记忆','摘要','资料','memory','docs'],()=>first(command('memory'),nav('memory'))],
 ['定位运行任务与模型管理','查看队列、分步重试与模型状态',['任务','模型','管理','诊断','tasks'],()=>first(command('tasks'),nav('tasks'))],
 ['打开 QQ 会话工作区','管理 QQ 好友、群回复与策略',['qq','好友','群聊'],()=>nav('qq')],
 ['打开素材库','按已有索引查看图音素材',['素材','图片','标签','library'],()=>nav('media')],
 ['打开角色预设','管理角色级默认模型、音色与风格',['预设','配置','presets'],()=>first(command('presets'),nav('presets'))],
 ['打开空间清理','查看已有空间检查与可恢复操作',['空间','清理','存储'],()=>first(command('space-cleanup'),nav('space'))],
 ['打开最近与群聊','继续已选会话或查看群聊',['最近','历史','群聊'],()=>nav('recents')],
 ['打开世界书','查看或编辑原位世界书',['世界书','设定','lore'],()=>nav('worlds')],
 ['打开角色卡工作台','独立处理角色卡',['角色卡','导入','编辑'],()=>nav('cards')],
 ['打开角色备份与恢复','管理本机角色备份',['备份','恢复'],()=>nav('vault')],
 ['打开我的设定','查看当前人设与身份',['人设','身份','persona'],()=>nav('persona')],
];
let palette;
export function setupNativeCommands({getScope=()=> 'chat',canNavigate=()=>true,say=()=>{}}={}){
 if(palette)return palette;
 const permitted=()=>canNavigate()&&!document.querySelector('dialog[open]');
 const blocked=()=>say('当前有未保存的内容、生成或确认操作；请先完成或取消。',true);
 const getCommands=()=>definitions.flatMap(([title,hint,keywords,resolve,scopes],index)=>{
  const el=resolve();if(!viable(el))return [];
  // Resolve again at execution time: no retained stale page buttons or lock bypass.
  return [{title,hint,keywords,scopes,searchOnly:index>=10,available:()=>viable(resolve()),run(){
   const target=resolve();if(!permitted()||!viable(target)){blocked();return;}
   if(!routePort(target))target.focus({preventScroll:true});target.click();
  }}];
 });
 palette=setupCommandPalette({getScope,getCommands,canOpen:permitted,canExecute:c=>permitted()&&c.available(),
  onBlocked:blocked,trapFocus:true,registerEscape:()=>{}});
 return palette;
}
