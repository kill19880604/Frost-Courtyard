import { acceptMessage } from './core.mjs';
import { tools } from '../agent/catalog.mjs';
import { validateScope } from '../core/contracts.mjs';
import { isDeepStrictEqual } from 'node:util';

// OneBot has no standardized end-to-end idempotent send/query contract.
// Once send() crosses the transport, an absent receipt stays uncertain.
export function createOneBotChannel(bot) {
  return Object.freeze({
    describe: () => ({ id:'onebot-v11', apiMajor:1, capabilities:['private','group','text','image','record'], queryByOperationId:false }),
    connect: () => bot.connect(), disconnect: () => bot.stop(),
    getSelfInfo: () => ({ verified: Boolean(bot.online && bot.account), account: bot.online ? bot.account : '' }),
    health: () => ({ online: bot.online, error: bot.error || '' }),
    normalizeIncoming(event, settings, isEnabled) {
      if (!bot.online || String(event?.self_id) !== bot.account) return null;
      return acceptMessage(event, settings, isEnabled);
    },
    async send({ account, kind, target, segments }) {
      if (!bot.online || account !== bot.account || !['group','private'].includes(kind) || !/^[1-9]\d{4,12}$/.test(String(target))) throw Error('QQ 投递的账号或目标未核验。');
      return bot.call(kind === 'group' ? 'send_group_msg' : 'send_private_msg', { [kind === 'group' ? 'group_id' : 'user_id']:Number(target), message:segments });
    },
    queryReceipt: () => ({ status:'uncertain', supported:false }),
    cancel: () => ({ confirmed:false, reason:'已提交给 OneBot 的动作不能撤回或假称未送达。' }),
  });
}

// No network API can enable migration. The host supplies a frozen rollout for an
// explicitly verified account, role and provider, with an independently verified
// prompt/tools release. Misconfiguration fails closed; it never switches on error.
export function createQQCorePilot(config) {
  if (!config) return null;
  if (config.enabled !== true || !/^[1-9]\d{4,12}$/.test(config.account || '') || !config.character ||
      !['custom','deepseek','agy'].includes(config.source) || !/^[a-z0-9_.-]+$/i.test(config.providerId || '') ||
      !config.releaseId || config.parityVerified !== true || typeof config.referencePlan !== 'function' || (typeof config.nativeProfileResolver!=='function'&&typeof config.resolveInput !== 'function') || (typeof config.nativeProfileResolver==='function'&&typeof config.resolveAccountRef!=='function') || (config.source==='agy'&&(typeof config.nativeProfileResolver!=='function'||config.providerId!=='agy-native'))) throw Error('QQ 独立试点缺少固定账号/角色/来源/版本或已验证的对照合同。');
  const toolContract=config.toolContract||null;
  if(toolContract!==null && toolContract!=='shared-agent-v1')throw Error('QQ 独立试点工具合同没有独立验收。');
  const nativeProfile=typeof config.nativeProfileResolver==='function',nativeKinds=nativeProfile?(config.verifiedKinds||['private']):[];
  if(!Array.isArray(nativeKinds)||nativeKinds.some(v=>!['private','group'].includes(v))||new Set(nativeKinds).size!==nativeKinds.length||nativeKinds.includes('group')&&config.groupParityVerified!==true)throw Error('QQ 群聊原生范围尚未独立验收。');
  if(config.historyImages===true && (!nativeProfile||config.source==='agy'||config.historyVisionVerified!==true))throw Error('当前提供方历史视觉合同未独立验收。');
  const frozen=Object.freeze({account:config.account,character:config.character,source:config.source,providerId:config.providerId,releaseId:config.releaseId,toolContract,nativeProfile,nativeKinds:Object.freeze([...nativeKinds]),historyImages:config.historyImages===true});
  return { config:frozen, selects(binding,account) {
    if(!binding || account!==frozen.account || binding.character!==frozen.character || binding.source!==frozen.source)return false;
    if(frozen.nativeProfile&&!frozen.nativeKinds.includes(binding.kind))return false;
    // No tool-capable migration is implied by text/prompt parity.
    const toolsEnabled=binding.webSearch===true || binding.imageMode!=='off' || binding.voiceMode!=='off';
    return !toolsEnabled || toolContract==='shared-agent-v1';
  } };
}

// This port carries capabilities, never credentials or caller-specified scopes.
// All execution and persistence remain in the existing AgentService.
export function createScopedToolPort({agent,resolveContext,signal,scope}) {
  const bound=scope?validateScope(scope):null;
  const assertScope=value=>{signal?.throwIfAborted();if(!bound || !isDeepStrictEqual(bound,validateScope(value)))throw Error('工具端口不属于本轮已核验的账号、角色或联系人。');};
  function context(){
    signal?.throwIfAborted();
    const c=resolveContext();
    if(bound && (!c || c.channel!==bound.channel || (bound.channel==='qq' &&
      (String(c.origin?.account || '')!==bound.accountId || String(c.origin?.bindingId || '')!==bound.conversationId ||
       (bound.roleId && c.origin?.characterAvatar!==bound.roleId)))))throw Error('宿主工具会话与已固定的账号、联系人或角色不一致。');
    return c;
  }
  function check(c,step){
    if(step==='search' && c.config.webSearch!==true)throw Error('本会话未授权搜索。');
    if(step==='image' && c.config.imageMode==='off')throw Error('本会话未授权绘图。');
    if(step==='speech' && c.config.voiceMode==='off')throw Error('本会话未授权语音。');
  }
  const invoke=async({name,arguments:input,callId,signal:turnSignal})=>{
    const combined=turnSignal?(signal?AbortSignal.any([signal,turnSignal]):turnSignal):signal;
    combined?.throwIfAborted();
    const c=context(), r=tools.find(x=>x.name===name);
    if(!r || typeof callId!=='string' || !callId || callId.length>160)throw Error('当前工具合同没有此操作或调用编号。');
    const args=r.schema.parse(input);
    const step={tavern_search:'search',tavern_image:'image',tavern_speech:'speech'}[name];
    if(step)check(c,step);
    if(name==='tavern_plan')for(const planned of args.steps)check(c,planned);
    if(name==='tavern_search' && c.channel==='qq' && args.requiresLogin)throw Error('QQ 工具仅允许公开检索。');
    combined?.throwIfAborted();
    return agent.invoke(c,name,args,callId,combined);
  };
  const finalize=output=>{
    const c=context(), report=agent.report(c);
    if(!c.state.plan || report.missing.length || report.runs.some(r=>r.status==='running'||r.status==='cancelled'))throw Error('本轮工具计划未确认完成，未发送回复。');
    const own=report.artifacts.map(({type,url})=>({type,url}));
    if(own.some(a=>!['image','audio'].includes(a.type)||typeof a.url!=='string'||!a.url))throw Error('工具带回的产物格式无法验收。');
    const declared=output.filter(o=>o.type!=='text');
    if(declared.some(o=>!own.some(a=>a.type===o.type&&a.url===o.url)))throw Error('提供方报告了非本轮工具产物，未外发。');
    // Authoritative media sequence is the ordered shared-agent plan, not
    // provider-supplied arbitrary paths or duplicate declarations.
    return [...output.filter(o=>o.type==='text'),...own];
  };
  return Object.freeze({invoke,catalog:()=>agent.catalog(),finalize,assertScope});
}
