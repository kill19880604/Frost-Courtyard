import { resolveTavernPaths } from '../config/paths.mjs';
import http from 'node:http';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { AuthStore } from './auth.mjs';
import { consumeResponse, toResponses } from './core.mjs';
import { inferWithRetry } from './inference.mjs';
import { CHAT_IMAGE_TOTAL } from '../../SillyTavern/public/scripts/vision-input.js';

const escapeHtml = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
const sameSecret = (a,b) => { const x=Buffer.from(a||''), y=Buffer.from(b||''); return x.length===y.length && timingSafeEqual(x,y); };
async function bodyJson(req, limit = 2 * 1024 * 1024) {
  let size=0, chunks=[];
  for await (const chunk of req) { size+=chunk.length; if(size>limit) throw new Error('请求过大，请减少图片或文字长度。'); chunks.push(chunk); }
  return JSON.parse(Buffer.concat(chunks).toString() || '{}');
}
const json = (res, code, value) => { res.writeHead(code, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}); res.end(JSON.stringify(value)); };

function panel(store, adminToken) {
  const current = store.active();
  const profiles = Object.values(store.data.profiles).map(p => `<option value="${escapeHtml(p.client_id)}" ${p.client_id===store.data.active?'selected':''}>${escapeHtml(p.email)}${p.access_token?'':'（需授权）'}</option>`).join('');
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>酒馆订阅连接</title>
  <style>body{font:16px/1.7 system-ui,"Microsoft YaHei";max-width:850px;margin:44px auto;padding:0 24px;background:#f6f4ee;color:#232822}h1{font-size:30px}section{background:white;border:1px solid #dce0d8;border-radius:16px;padding:24px;margin:20px 0}button,a.btn{padding:11px 16px;border:0;border-radius:8px;background:#284e40;color:white;cursor:pointer;font:inherit;display:inline-block;text-decoration:none;margin:5px 5px 5px 0}input,select{font:inherit;padding:9px;max-width:100%;box-sizing:border-box}code{word-break:break-all}#result{white-space:pre-wrap}small{color:#526056}</style>
  <h1>酒馆订阅连接</h1><p>个人本机适配器 · 尚需真实账号验证 · 不使用另行计费的 OpenAI API Key</p>
  <section><h2>1. 连接 ChatGPT 套餐</h2><p>当前账号：<strong>${escapeHtml(current?.email || '尚未连接')}</strong>。${current?.access_token?'已保存套餐授权；实际可用性仍以完整推理成功为准。':'请登录符合条件的 ChatGPT Plus / Pro 账号并允许使用套餐。'}</p>
  <select id="profile"><option value="">添加账号 / 新授权</option>${profiles}</select><br>
  <button id="login">Continue with ChatGPT</button><button id="use">切换到所选已授权账号</button><button id="logout">退出当前连接</button>
  <p>本地保存账号授权、管理自动续期；使用套餐内的 Codex / ChatGPT Work 额度，与其他使用共享限制。</p>
  <a href="https://chatgpt.com/#settings" target="_blank" rel="noreferrer">管理用量：ChatGPT 设置 → Usage</a>
  </section><section><h2>2. 接入酒馆</h2><p>Chat Completion → Custom / 自定义兼容接口</p>
  <p>服务器地址：<code id="base"></code></p><p>本地访问密钥：<code>${escapeHtml(store.data.localKey)}</code></p><small>这串密钥仅用于酒馆访问本机适配器，不是 OpenAI API Key，也不会触发 API Key 计费。不要复制 credentials.json 的内容到聊天。</small>
  <p><button id="models">读取实际模型列表</button></p><select id="model"><option value="">先读取模型列表</option></select> <button id="test">用所选模型测试一句话</button>
  <p>测试会消耗少量套餐额度；只在点击后发送。支持文字与函数工具调用，实际工具由酒馆本机执行。保持单次生成，不发送图片输入或启用自动连续配图。</p>
  </section><section><h2>结果</h2><div id="result">等待操作。</div></section>
  <script>const admin=${JSON.stringify(adminToken)};document.getElementById('base').textContent=location.origin+'/v1';
  async function api(route,data){const r=await fetch(route,{method:'POST',headers:{'Content-Type':'application/json','X-Admin-Token':admin},body:JSON.stringify(data||{})});const b=await r.json();if(!r.ok)throw Error(b.error?.message||'请求失败');return b;}
  const out=t=>document.getElementById('result').textContent=t;const handle=fn=>async()=>{try{out('处理中…');await fn();}catch(e){out(e.message);}};
  document.getElementById('login').onclick=handle(async()=>{const b=await api('/admin/login',{clientId:document.getElementById('profile').value});location.assign(b.url);});
  document.getElementById('use').onclick=handle(async()=>{await api('/admin/select',{clientId:document.getElementById('profile').value});location.reload();});
  document.getElementById('logout').onclick=handle(async()=>{const b=await api('/admin/logout');alert(b.revoked?'已退出并确认撤销本次会话。':'已退出本机；未确认远端撤销，请到 ChatGPT 设置中断开应用。');location.reload();});
  document.getElementById('models').onclick=handle(async()=>{const b=await api('/admin/models');const s=document.getElementById('model');s.replaceChildren();for(const m of b.data){const o=document.createElement('option');o.value=m.id;o.textContent=m.display_name+' · '+m.id;s.append(o);}out('已读取 '+b.data.length+' 个模型；列表出现不等于推理权限验证，请继续测试。');});
  document.getElementById('test').onclick=handle(async()=>{const model=document.getElementById('model').value;if(!model)throw Error('请先读取并选择模型');const b=await api('/admin/test',{model});out('完整推理成功（收到 response.completed）：\\n'+b.text+'\\n\\n请把模型 ID 填入酒馆：'+model);});
  </script></html>`;
}

export async function createGateway({ directory, store, port=9090 }={}) {
  store ||= await new AuthStore(directory).init();
  const adminToken=randomBytes(32).toString('hex');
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
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    if(req.headers.host!==new URL(origin).host || (req.headers.origin && req.headers.origin!==origin)) return json(res,403,{error:{message:'仅允许本机同源请求，请使用 127.0.0.1 地址'}});
    const url=new URL(req.url,origin);
    try {
      if(req.method==='GET' && url.pathname==='/') {res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});return res.end(panel(store,adminToken));}
      if(req.method==='GET' && url.pathname==='/health') return json(res,200,{status:'ok',authenticated:!!store.active()?.access_token,subscriptionOnly:true});
      if(req.method==='GET' && url.pathname==='/auth/callback') {
        try {await store.callback(url.searchParams);res.writeHead(303,{Location:'/'});return res.end();}
        catch(e){res.writeHead(400,{'Content-Type':'text/html; charset=utf-8'});return res.end('<meta charset="utf-8"><h1>登录尚未完成</h1><p>'+escapeHtml(e.message)+'</p><a href="/">返回控制面板重试</a>');}
      }
      if(url.pathname.startsWith('/admin/')) {
        if(req.method!=='POST' || !sameSecret(req.headers['x-admin-token'],adminToken)) return json(res,403,{error:{message:'请从本机控制面板操作'}});
        const body=await bodyJson(req);
        if(url.pathname==='/admin/login') return json(res,200,{url:store.start(origin+'/auth/callback',body.clientId||'')});
        if(url.pathname==='/admin/select') {if(busy)throw Error('推理期间不能切换账号');if(!store.data.profiles[body.clientId]?.access_token)throw Error('该账号尚未授权');store.data.active=body.clientId;await store.save();return json(res,200,{ok:true});}
        if(url.pathname==='/admin/logout') {if(busy)throw Error('请先等待当前推理完成');return json(res,200,{revoked:await store.logout()});}
        if(url.pathname==='/admin/models') return json(res,200,{data:await store.models()});
        if(url.pathname==='/admin/test') {
          if(busy)return json(res,429,{error:{message:'已有推理任务，请稍后重试'}});busy=true;
          try {const response=await store.api('/responses',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(toResponses({model:body.model,messages:[{role:'user',content:'请只回复：订阅连接成功。'}]}))});return json(res,200,await consumeResponse(response.body));}finally{busy=false;}
        }
        return json(res,404,{error:{message:'未找到操作'}});
      }
      if(!sameSecret(req.headers.authorization,'Bearer '+store.data.localKey)) return json(res,401,{error:{message:'请填写控制面板显示的本地访问密钥'}});
      if(req.method==='GET' && url.pathname==='/v1/models') return json(res,200,{object:'list',data:await store.models()});
      if(req.method==='POST' && url.pathname==='/v1/chat/completions') {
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
        } finally {clearTimeout(timer);busy=false;}
        return;
      }
      return json(res,404,{error:{message:'接口不存在；酒馆地址应填写 http://127.0.0.1:'+address.port+'/v1'}});
    } catch(e) {
      // 不记录请求正文、授权 URL 或任何令牌。
      if(res.headersSent){if(!res.destroyed)res.end('data: '+JSON.stringify({error:{message:e.message}})+'\n\n');}
      else json(res,400,{error:{message:e.message}});
    }
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});
  return {server,store};
}

if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const major=Number(process.versions.node.split('.')[0]);if(major<24)throw Error('请安装 Node.js 24 LTS 或更新 LTS 版本');
  const directory=resolveTavernPaths().dataDir;
  const port=Number(process.env.TAVERN_GATEWAY_PORT||9090);
  if(!Number.isInteger(port)||port<1024||port>65535)throw Error('端口必须是 1024 到 65535 之间的整数');
  const {server}=await createGateway({directory,port});
  console.log('本机控制面板：http://127.0.0.1:'+server.address().port);
  console.log('先在面板登录、读取模型并测试；不要关闭此窗口。按 Ctrl+C 停止。');
}
