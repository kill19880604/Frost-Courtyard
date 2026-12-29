import { resolveTavernPaths } from '../config/paths.mjs';
import http from 'node:http';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { AuthStore } from './auth.mjs';
import { consumeResponse, toResponses } from './core.mjs';
import { inferWithRetry } from './inference.mjs';
import { createCodexQuotaGuard, isCodexQuotaError, parseCodexRateHeaders, readLocalCodexQuota } from './quota.mjs';
import fs from 'node:fs';
import { CHAT_IMAGE_TOTAL } from '../../SillyTavern/public/scripts/vision-input.js';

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

export async function createGateway({ directory, store, port=9090, quota }={}) {
  const adminToken=randomBytes(32).toString('hex');
  store ??= await new AuthStore(directory, fetch).init();
  const shutdown = new AbortController();
  const quotaGuard = quota || createCodexQuotaGuard({
    configFile: directory ? path.join(directory, 'codex-config.json') : undefined,
    account: () => {
      const p = store.active?.();
      return p?.access_token ? p.subject || p.client_id || store.data?.active : '';
    },
    fetchUsage: async () => {
      const signal = AbortSignal.any([shutdown.signal, AbortSignal.timeout(3500)]);
      try {
        const res = await store.api('/models', { signal, observeQuota: false });
        const headers = parseCodexRateHeaders(res.headers);
        await res.body?.cancel();
        if (headers) return headers;
      } catch (err) {
        if (!quotaGuard.config.readLocalCodexCache || shutdown.signal.aborted) throw err;
      }
      return quotaGuard.config.readLocalCodexCache ? readLocalCodexQuota() : null;
    },
  });
  store.onResponseHeaders ??= h => quotaGuard.observeHeaders(h);
  const warmQuota = () => { void quotaGuard.refresh().catch(() => {}); };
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
      if(req.method==='GET' && url.pathname==='/health') return json(res,200,{status:'ok',authenticated:!!store.active()?.access_token,subscriptionOnly:true,quota:quotaGuard.snapshot()});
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
      if(req.method==='GET' && url.pathname==='/auth/callback') {
        try {await store.callback(url.searchParams);replay.clear();warmQuota();res.writeHead(303,{Location:'/?auth=ok'});return res.end();}
        catch(e){res.writeHead(400,{'Content-Type':'text/html; charset=utf-8'});return res.end('<meta charset="utf-8"><h1>登录尚未完成</h1><p>'+escapeHtml(e.message)+'</p><a href="/">返回说明页</a>');}
      }
      if(url.pathname.startsWith('/admin/')) {
        if(!sameSecret(req.headers['x-admin-token'],adminToken)) return json(res,403,{error:{message:'请从本机控制面板操作'}});
        if(req.method==='GET' && url.pathname==='/admin/state') {
          const current = store.active();
          const profiles = Object.values(store.data.profiles).map(p => ({ client_id: p.client_id, email: p.email || p.client_id, authorized: Boolean(p.access_token), active: p.client_id === store.data.active }));
          return json(res,200,{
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
        const body=await bodyJson(req);
        if(url.pathname==='/admin/fuse') return json(res,200,quotaGuard.updateConfig(body||{}));
        if(url.pathname==='/admin/login') return json(res,200,{url:store.start(origin+'/auth/callback',body.clientId||'')});
        if(url.pathname==='/admin/select') {if(busy)throw Error('推理期间不能切换账号');if(!store.data.profiles[body.clientId]?.access_token)throw Error('该账号尚未授权');store.data.active=body.clientId;replay.clear();warmQuota();await store.save();return json(res,200,{ok:true});}
        if(url.pathname==='/admin/logout') {if(busy)throw Error('请先等待当前推理完成');const revoked=await store.logout();replay.clear();quotaGuard.snapshot();return json(res,200,{revoked});}
        if(url.pathname==='/admin/models') return json(res,200,{data:await store.models()});
        if(url.pathname==='/admin/test') {
          quotaGuard.assertAllowed();
          if(busy)return json(res,429,{error:{message:'已有推理任务，请稍后重试'}});busy=true;
          try {const response=await store.api('/responses',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(toResponses({model:body.model,messages:[{role:'user',content:'请只回复：订阅连接成功。'}]}))});return json(res,200,await consumeResponse(response.body));}
          catch(err){if(isCodexQuotaError(err)) quotaGuard.recordRuntimeQuotaError(err.message); throw err;}
          finally{busy=false;}
        }
        return json(res,404,{error:{message:'未找到操作'}});
      }
      if(!sameSecret(req.headers.authorization,'Bearer '+store.data.localKey)) return json(res,401,{error:{message:'请填写控制面板显示的本地访问密钥'}});
      if(req.method==='GET' && url.pathname==='/v1/models') return json(res,200,{object:'list',data:await store.models()});
      if(req.method==='POST' && url.pathname==='/v1/chat/completions') {
        quotaGuard.assertAllowed({
          channel: req.headers['x-tavern-channel'] === 'qq' ? 'qq' : 'web',
          kind: req.headers['x-tavern-kind'] === 'group' ? 'group' : 'private',
        });
        const body=await bodyJson(req, 2 * 1024 * 1024 + Math.ceil(CHAT_IMAGE_TOTAL * 4 / 3));const payload=toResponses(body,{replay});
        if(busy)return json(res,429,{error:{message:'已有生成任务，请等候完成；不要并行请求'}});
        busy=true;
        const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),300000);
        res.on('close',()=>{if(!res.writableEnded)controller.abort();});
        try {
          if(payload.reasoning) await store.validateReasoning(payload.model,payload.reasoning.effort);
          const id='chatcmpl-'+randomUUID(),created=Math.floor(Date.now()/1000);
          const chunk=(delta,finish=null)=>({id,object:'chat.completion.chunk',created,model:payload.model,choices:[{index:0,delta,finish_reason:finish}]});
          if(body.stream) {
            res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-store','Connection':'keep-alive'});
            const send=b=>res.write('data: '+JSON.stringify(b)+'\n\n');send(chunk({role:'assistant'}));
            const result=await inferWithRetry(store,payload,{signal:controller.signal,onDelta:delta=>send(chunk({content:delta}))});
            remember(payload.model,result);
            if(result.toolCalls?.length) send(chunk({tool_calls:result.toolCalls.map((call,index)=>({index,...call}))}));
            send(chunk({},result.toolCalls?.length?'tool_calls':'stop'));res.end('data: [DONE]\n\n');
          } else {
            const result=await inferWithRetry(store,payload,{signal:controller.signal});remember(payload.model,result);
            const {text,usage,toolCalls}=result;
            json(res,200,{id,object:'chat.completion',created,model:payload.model,choices:[{index:0,message:{role:'assistant',content:text||null,...(toolCalls?{tool_calls:toolCalls}:{})},finish_reason:toolCalls?.length?'tool_calls':'stop'}],...(usage?{usage:{prompt_tokens:usage.input_tokens||0,completion_tokens:usage.output_tokens||0,total_tokens:usage.total_tokens||0}}:{})});
          }
        } catch(err) {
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
  warmQuota();
  return {server,store,quota:quotaGuard,adminToken};
}

if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const major=Number(process.versions.node.split('.')[0]);if(major<24)throw Error('请安装 Node.js 24 LTS 或更新 LTS 版本');
  const directory=resolveTavernPaths().accountDir;
  const port=Number(process.env.TAVERN_GATEWAY_PORT||9090);
  if(!Number.isInteger(port)||port<1024||port>65535)throw Error('端口必须是 1024 到 65535 之间的整数');
  const {server}=await createGateway({directory,port});
  console.log('本机控制面板：http://127.0.0.1:'+server.address().port);
  console.log('先在面板登录、读取模型并测试；不要关闭此窗口。按 Ctrl+C 停止。');
}
