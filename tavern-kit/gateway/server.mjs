import { resolveTavernPaths } from '../config/paths.mjs';
import http from 'node:http';
import os from 'node:os';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { AuthStore } from './auth.mjs';
import { consumeResponse, toResponses } from './core.mjs';
import { inferWithRetry } from './inference.mjs';
import { createCodexQuotaGuard, isCodexQuotaError, parseCodexRateHeaders, readLocalCodexQuota } from './quota.mjs';
import fs from 'node:fs';
import { CHAT_IMAGE_TOTAL } from '../adapters/frozen-vision-1_19/vision-input.mjs';

const escapeHtml = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
const sameSecret = (a,b) => { const x=Buffer.from(a||''), y=Buffer.from(b||''); return x.length===y.length && timingSafeEqual(x,y); };
async function bodyJson(req, limit = 2 * 1024 * 1024) {
  let size=0, chunks=[];
  for await (const chunk of req) { size+=chunk.length; if(size>limit) throw new Error('请求过大，请减少图片或文字长度。'); chunks.push(chunk); }
  return JSON.parse(Buffer.concat(chunks).toString() || '{}');
}
const json = (res, code, value) => { res.writeHead(code, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}); res.end(JSON.stringify(value)); };

function panel(store, authOk = false) {
  const current = store.active();
  const statusHtml = authOk
    ? '<p><strong>授权已完成！</strong>现在可以关闭此浏览器标签页，返回「霜庭酒馆 → 连接」继续使用。</p>'
    : `<p>当前账号状态：<strong>${current?.access_token ? '已连接 ChatGPT 套餐' : '尚未连接'}</strong>。</p><p>为保护本机访问密钥与管理令牌安全，请直接在「霜庭酒馆」桌面端左侧「连接 → ChatGPT Work（Codex）」面板完成登录授权、同步连接与额度管理。</p>`;
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>霜庭酒馆订阅网关</title>
  <style>body{font:16px/1.7 system-ui,"Microsoft YaHei";max-width:680px;margin:56px auto;padding:0 24px;background:#f6f4ee;color:#232822}h1{font-size:26px}section{background:white;border:1px solid #dce0d8;border-radius:16px;padding:24px;margin:20px 0}a{color:#284e40}</style>
  <h1>霜庭酒馆 · 本机订阅网关</h1>
  <section>${statusHtml}<p><a href="https://chatgpt.com/codex/settings/usage" target="_blank" rel="noreferrer">查看 ChatGPT 官方用量</a></p></section>
  </html>`;
}

// The legacy, ordinary, in-place app may use its optional local CLI reference.
// Protected B installations (including all synthetic data) deliberately use only
// the account-scoped upstream headers and the app's own authenticated cache.
export function quotaReferenceSource(paths,home=()=>os.homedir()){
  if(!paths || paths.managed || paths.customDataDir || paths.managedProfile)return null;
  return path.join(home(),'.codex','sessions');
}
export function takeNativeGatewayGrant(env=process.env){const proof=env.FROST_NATIVE_GATEWAY_PROOF,runId=env.FROST_NATIVE_GATEWAY_RUN_ID;delete env.FROST_NATIVE_GATEWAY_PROOF;if(proof===undefined&&runId===undefined)return null;if(!/^[a-f0-9]{64}$/.test(proof||'')||!/^[A-Za-z0-9_.-]{1,128}$/.test(runId||''))throw Error('原生网关启动证明无效。');return {proof,runId};}
export async function createGateway({ directory, store, port=9090, quota,paths,nativeGrant=null }={}) {
  const native=paths?.managed===true&&paths?.desktopTopology==='native-no-st';if(native&&!nativeGrant||nativeGrant&&!native)throw Error('原生网关必须由本次已验证的宿主启动。');
  const adminToken=randomBytes(32).toString('hex');
  const synthetic=paths?.managedProfile==='synthetic';
  if(synthetic&&paths.accountDir&&(!directory||path.resolve(directory)!==path.resolve(paths.accountDir)))throw Error('合成网关账号目录不匹配，已停止。');
  // In an isolated QA launch credentials are not just unused: do not even open
  // credentials.json or an injected provider/store. Local health remains usable.
  if(synthetic)store={data:{active:'',profiles:{},localKey:randomBytes(32).toString('hex')},active:()=>null};
  else store ??= await new AuthStore(directory, fetch).init();
  const shutdown = new AbortController();
  const quotaGuard = (!synthetic&&quota) || createCodexQuotaGuard({
    configFile: directory ? path.join(directory, 'codex-config.json') : undefined,
    allowLocalReference:Boolean(paths && !paths.managed && !paths.managedProfile && !paths.customDataDir),
    account: () => {
      const p = store.active?.();
      return p?.access_token ? p.subject || p.client_id || store.data?.active : '';
    },
    fetchUsage: async () => {
      if(synthetic)return null;
      const signal = AbortSignal.any([shutdown.signal, AbortSignal.timeout(3500)]);
      try {
        const res = await store.api('/models', { signal, observeQuota: false });
        const headers = parseCodexRateHeaders(res.headers);
        await res.body?.cancel();
        if (headers) return headers;
      } catch (err) {
        if (!quotaGuard.config.readLocalCodexCache || !paths || paths.managed || paths.customDataDir || paths.managedProfile || shutdown.signal.aborted) throw err;
      }
      const sessionsDir=quotaGuard.config.readLocalCodexCache ? quotaReferenceSource(paths) : null;
      return sessionsDir ? readLocalCodexQuota({sessionsDir}) : null;
    },
  });
  store.onResponseHeaders ??= h => quotaGuard.observeHeaders(h);
  const warmQuota = () => { if(synthetic)return; void quotaGuard.refresh().catch(() => {}); };
  const adminTokenFile = directory ? path.join(directory, '.gateway-admin.token') : '';
  if (adminTokenFile) {
    try {
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      fs.writeFileSync(adminTokenFile, adminToken, { mode: 0o600 });
    } catch {}
  }
  const cleanupAdminToken = () => {
    if (adminTokenFile) {
      try { fs.unlinkSync(adminTokenFile); } catch {}
    }
  };
  let busy=false;
  let identityRevision = 0;
  const instanceId=randomUUID();
  const credentialRevision=()=>instanceId+':'+identityRevision;
  function bindProviderRequest() {
    const revision = identityRevision, profile = store.active?.(), active = store.data?.active;
    const assertCurrent = () => {
      if (revision !== identityRevision || store.data?.active !== active ||
          (store instanceof AuthStore && store.active() !== profile)) {
        throw Object.assign(Error('请求期间已切换授权账号，本轮已停止，请在当前账号重新发起。'), { statusCode: 409 });
      }
    };
    return { assertCurrent, api: async (endpoint, options) => {
      assertCurrent();
      const response = await store.api(endpoint, {...options,assertCurrent});
      try { assertCurrent(); } catch (err) { await response.body?.cancel(); throw err; }
      return response;
    } };
  }
  const replay = new Map();
  function remember(model, result) {
    if (!result.toolCalls?.length) return;
    replay.set(result.toolCalls[0].id, { model, items: result.responseOutput.filter(item => item.type === 'reasoning') });
    while (replay.size > 128) replay.delete(replay.keys().next().value);
  }
  const server=http.createServer(async(req,res)=>{
    const address=server.address();const origin='http://127.0.0.1:'+address.port;
    res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Frame-Options','DENY');
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'none'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    if(req.headers.host!==new URL(origin).host || (req.headers.origin && req.headers.origin!==origin)) return json(res,403,{error:{message:'仅允许本机同源请求，请使用 127.0.0.1 地址'}});
    const url=new URL(req.url,origin);
    try {
      if(req.method==='GET' && url.pathname==='/') {res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});return res.end(panel(store, url.searchParams.get('auth') === 'ok'));}
      if(req.method==='GET' && url.pathname==='/health'){if(native&&!sameSecret(req.headers['x-frost-native-gateway-proof'],nativeGrant.proof))return json(res,403,{error:{message:'缺少本轮正式宿主启动证明。'}});return json(res,200,native?{status:'ok',appIdentity:'frost-native-gateway',protocol:1,runId:nativeGrant.runId,proof:nativeGrant.proof,synthetic,pid:process.pid}:{status:'ok',authenticated:!!store.active()?.access_token,subscriptionOnly:true,quota:quotaGuard.snapshot()});}
      if(req.method==='POST' && url.pathname==='/admin/shutdown') {
        const expectedShutdown = process.env.TAVERN_SHUTDOWN_TOKEN || '';
        const providedShutdown = String(req.headers['x-tavern-shutdown-token'] || '');
        const okAdmin = sameSecret(req.headers['x-admin-token'], adminToken);
        const okHost = Boolean(expectedShutdown) && sameSecret(providedShutdown, expectedShutdown);
        if (!okAdmin && !okHost) return json(res, 403, { error: { message: '未经授权的退出请求' } });
        json(res, 200, { ok: true, busy });
        setImmediate(() => {
          cleanupAdminToken();
          server.close(() => process.exit(0));
          setTimeout(() => process.exit(0), 1500).unref();
        });
        return;
      }
      const isolated=()=>json(res,503,{error:{code:'synthetic_provider_offline',message:'合成验收资料不连接模型供应商，也不读取已保存的账号。'}});
      if(synthetic && (url.pathname==='/auth/callback' || url.pathname.startsWith('/v1/')))return isolated();
      if(req.method==='GET' && url.pathname==='/auth/callback') {
        try {await store.callback(url.searchParams);identityRevision++;store.invalidateModelDirectory?.();replay.clear();warmQuota();res.writeHead(303,{Location:'/?auth=ok'});return res.end();}
        catch(e){res.writeHead(400,{'Content-Type':'text/html; charset=utf-8'});return res.end('<meta charset="utf-8"><h1>登录尚未完成</h1><p>'+escapeHtml(e.message)+'</p><a href="/">返回说明页</a>');}
      }
      if(url.pathname.startsWith('/admin/')) {
        if(!sameSecret(req.headers['x-admin-token'],adminToken)) return json(res,403,{error:{message:'请从本机控制面板操作'}});
        if(synthetic&&!['/admin/state','/admin/quota','/admin/fuse'].includes(url.pathname))return isolated();
        if(req.method==='GET' && url.pathname==='/admin/state') {
          const current = store.active();
          const profiles = Object.values(store.data.profiles).map(p => ({ client_id: p.client_id, email: p.email || p.client_id, authorized: Boolean(p.access_token), active: p.client_id === store.data.active }));
          return json(res,200,{
            credentialRevision:credentialRevision(),
            authenticated: Boolean(current?.access_token),
            email: current?.email || '',
            active: store.data.active || '',
            profiles,
            baseUrl: origin + '/v1',
            localKey: store.data.localKey,
            quota: quotaGuard.snapshot(),
          });
        }
        if(req.method==='GET' && url.pathname==='/admin/quota') {
          await quotaGuard.refresh({ force: url.searchParams.get('refresh') === '1' });
          return json(res,200,quotaGuard.snapshot());
        }
        if(req.method!=='POST') return json(res,405,{error:{message:'请求方法不支持'}});
        const adminBinding=['/admin/test','/admin/models'].includes(url.pathname) ? bindProviderRequest() : null;
        const body=await bodyJson(req);
        adminBinding?.assertCurrent();
        if(url.pathname==='/admin/fuse') return json(res,200,quotaGuard.updateConfig(body||{}));
        if(url.pathname==='/admin/login') return json(res,200,{url:store.start(origin+'/auth/callback',body.clientId||'')});
        if(url.pathname==='/admin/select') {if(busy)throw Error('推理期间不能切换账号');if(!store.data.profiles[body.clientId]?.access_token)throw Error('该账号尚未授权');store.data.active=body.clientId;identityRevision++;store.invalidateModelDirectory?.();replay.clear();warmQuota();await store.save();return json(res,200,{ok:true});}
        if(url.pathname==='/admin/logout') {if(busy)throw Error('请先等待当前推理完成');const revoked=await store.logout();identityRevision++;store.invalidateModelDirectory?.();replay.clear();quotaGuard.snapshot();return json(res,200,{revoked});}
        if(url.pathname==='/admin/models'){const data=await store.models();adminBinding.assertCurrent();return json(res,200,{data,credentialRevision:credentialRevision()});}
        if(url.pathname==='/admin/test') {
          quotaGuard.assertAllowed();
          if(busy)return json(res,429,{error:{message:'已有推理任务，请稍后重试'}});busy=true;
          try {const response=await adminBinding.api('/responses',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(toResponses({model:body.model,messages:[{role:'user',content:'请只回复：订阅连接成功。'}]}))});const result=await consumeResponse(response.body,adminBinding.assertCurrent);adminBinding.assertCurrent();return json(res,200,{...result,credentialRevision:credentialRevision()});}
          catch(err){adminBinding.assertCurrent();if(isCodexQuotaError(err)) quotaGuard.recordRuntimeQuotaError(err.message); throw err;}
          finally{busy=false;}
        }
        return json(res,404,{error:{message:'未找到操作'}});
      }
      if(native&&(!sameSecret(req.headers['x-frost-native-gateway-proof'],nativeGrant.proof)||req.headers['x-frost-credential-revision']!==credentialRevision()))return json(res,409,{error:{message:'Work 当前授权账号或受管宿主已更换。'}});
      if(!sameSecret(req.headers.authorization,'Bearer '+store.data.localKey)) return json(res,401,{error:{message:'请填写控制面板显示的本地访问密钥'}});
      if(req.method==='GET' && url.pathname==='/v1/models'){const binding=bindProviderRequest();const data=await store.models();binding.assertCurrent();return json(res,200,{object:'list',data});}
      if(req.method==='POST' && url.pathname==='/v1/chat/completions') {
        const binding = bindProviderRequest();
        const admission = {
          channel: req.headers['x-tavern-channel'] === 'qq' ? 'qq' : 'web',
          kind: req.headers['x-tavern-kind'] === 'group' ? 'group' : 'private',
        };
        quotaGuard.assertAllowed(admission);
        const body=await bodyJson(req, 2 * 1024 * 1024 + Math.ceil(CHAT_IMAGE_TOTAL * 4 / 3));binding.assertCurrent(); const payload=toResponses(body,{replay});
        if(busy)return json(res,429,{error:{message:'已有生成任务，请等候完成；不要并行请求'}});
        busy=true;
        const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),300000);
        res.on('close',()=>{if(!res.writableEnded)controller.abort();});
        try {
          if(payload.reasoning) await store.validateReasoning(payload.model,payload.reasoning.effort);
          binding.assertCurrent(); quotaGuard.assertAllowed(admission);
          const id='chatcmpl-'+randomUUID(),created=Math.floor(Date.now()/1000);
          const chunk=(delta,finish=null)=>({id,object:'chat.completion.chunk',created,model:payload.model,choices:[{index:0,delta,finish_reason:finish}]});
          if(body.stream) {
            res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-store','Connection':'keep-alive'});
            const send=b=>res.write('data: '+JSON.stringify(b)+'\n\n');send(chunk({role:'assistant'}));
            const result=await inferWithRetry(binding,payload,{signal:controller.signal,onDelta:delta=>{binding.assertCurrent();send(chunk({content:delta}));}}); binding.assertCurrent();
            remember(payload.model,result);
            if(result.toolCalls?.length) send(chunk({tool_calls:result.toolCalls.map((call,index)=>({index,...call}))}));
            send(chunk({},result.toolCalls?.length?'tool_calls':'stop'));res.end('data: [DONE]\n\n');
          } else {
            const result=await inferWithRetry(binding,payload,{signal:controller.signal});binding.assertCurrent();remember(payload.model,result);
            const {text,usage,toolCalls}=result;
            json(res,200,{id,object:'chat.completion',created,model:payload.model,choices:[{index:0,message:{role:'assistant',content:text||null,...(toolCalls?{tool_calls:toolCalls}:{})},finish_reason:toolCalls?.length?'tool_calls':'stop'}],...(usage?{usage:{prompt_tokens:usage.input_tokens||0,completion_tokens:usage.output_tokens||0,total_tokens:usage.total_tokens||0}}:{})});
          }
        } catch(err) {
          binding.assertCurrent();
          if(isCodexQuotaError(err)) quotaGuard.recordRuntimeQuotaError(err.message);
          throw err;
        } finally {clearTimeout(timer);busy=false;}
        return;
      }
      return json(res,404,{error:{message:'接口不存在；酒馆地址应填写 http://127.0.0.1:'+address.port+'/v1'}});
    } catch(e) {
      // 不记录请求正文、授权 URL 或任何令牌。
      if(res.headersSent){if(!res.destroyed)res.end('data: '+JSON.stringify({error:{message:e.message}})+'\n\n');}
      else json(res,e.statusCode||400,{error:{message:e.message,fused:Boolean(e.fused)}});
    }
  });
  server.on('close', () => { shutdown.abort(); cleanupAdminToken(); });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});
  if(!native)warmQuota();
  return {server,store,quota:quotaGuard,adminToken};
}

if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const major=Number(process.versions.node.split('.')[0]);if(major<24)throw Error('请安装 Node.js 24 LTS 或更新 LTS 版本');
  const paths=resolveTavernPaths(),directory=paths.accountDir;
  const port=Number(process.env.TAVERN_GATEWAY_PORT||9090);
  if(!Number.isInteger(port)||port<1024||port>65535)throw Error('端口必须是 1024 到 65535 之间的整数');
  const nativeGrant=takeNativeGatewayGrant(process.env);
  const {server}=await createGateway({directory,port,paths,nativeGrant});
  console.log('本机控制面板：http://127.0.0.1:'+server.address().port);
  console.log('先在面板登录、读取模型并测试；不要关闭此窗口。按 Ctrl+C 停止。');
}
