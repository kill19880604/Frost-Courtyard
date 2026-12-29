// Host-side contract; no model import or GPU load on construction, health or selection polling.
import {assertManagedProtocol,managedInstallation} from '../config/managed-execution.mjs';
export function createGptSovitsClient({ origin, root,env=process.env,fetcher = fetch, readToken = () => process.env.TAVERN_VOICE_TOKEN || '' }) {
  const base = new URL(origin);
  if (!['http:', 'https:'].includes(base.protocol) || !['localhost','127.0.0.1','[::1]'].includes(base.hostname)) throw Error('语音引擎须使用本机地址。');
  async function call(route, body, signal, binary=false) {
    assertManagedProtocol('voice',base.origin,{root,env});
    const token = String(readToken()).trim();
    const r = await fetcher(new URL(route, base).href, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...(body === undefined ? {} : { 'Content-Type':'application/json' }), ...(token ? {'X-Tavern-Token':token} : {}) },
      body: body === undefined ? undefined : JSON.stringify(body), signal: signal || AbortSignal.timeout(body === undefined ? 2500 : 10000),
      redirect: 'error',
    });
    if (!r.ok) {
      const reason = (await r.json().catch(()=>({}))).detail;
      throw Object.assign(Error(typeof reason === 'string' ? reason : '语音引擎未能确认操作。'), {statusCode: r.status || 503,definitiveRejection:[400,401,403,404,422].includes(r.status)});
    }
    return binary ? r : r.json();
  }
  return {
    id: 'gpt-sovits',
    describe: () => ({kind:'speech',id:'gpt-sovits',contractMajor:1,features:['reference','synthesize','stop','unload']}),
    async health(signal) {
      const result=await call('/health',undefined,signal);
      if(managedInstallation(root,env)&&(result?.appIdentity!=='frost-native-voice'||result?.protocol!==1||result?.runId!==env.TAVERN_RUN_ID||result?.synthetic!==false))throw Object.assign(Error('未取得本轮原生语音服务证明。'),{statusCode:503});
      return result;
    },
    async selectProfile({id, audio, text, signal}) {
      const receipt = await call('/reference', {profile_id:id, audio, text}, signal);
      if (receipt?.ok !== true || receipt.applied_profile_id !== id) throw Object.assign(Error('未收到对应音色的切换回执，原样本会继续保留。'),{statusCode:409});
      return {appliedId:id};
    },
    synthesize: (request, signal) => call('/synthesize',request,signal,true),
    cancel: signal => call('/stop',{},signal),
    free: signal => call('/unload',{},signal),
  };
}

