import {bindFixtureLoopback} from './test-loopback-ports.mjs';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createWorldbookService} from '../../core/worldbook-service.mjs';
import {createWorldbookRepository,WorldbookError,WORLD_REVISION_HEADER} from '../../core/worldbook-repository.mjs';
const base=fileURLToPath(new URL('../../../extensions/courtyard-workspace/',import.meta.url));
const root=fs.mkdtempSync(path.join(os.tmpdir(),'cw-world-browser-synthetic-')),profiles={};
const names=['主世界书','附加库','全局库','聊天库','我的库','未绑定库','另一角色库'];
for(const account of ['a','b']){
    const dir=path.join(root,account);fs.mkdirSync(dir);
    for(const name of names)fs.writeFileSync(path.join(dir,name+'.json'),'{"future":{"big":900719925474099312345},"entries":{"0":{"uid":0,"comment":"测试标题 '+account+' '+name+'","content":"原始资料 '+account+' '+name+'","key":["触发词","/a\\\\b/"],"keysecondary":["次"],"disable":false,"groupWeight":71,"order":99,"future":{"keep":"yes"}},"9":{"uid":9,"comment":"备用","content":"另一个条目","key":["备用词"],"keysecondary":[],"disable":true}}}');
    profiles[account]={dir,repo:createWorldbookRepository({directory:dir}),service:createWorldbookService({authenticatedProfile:{account,worldsDirectory:dir}})};
}
const html='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Synthetic worldbook fixture</title><style>body{font:15px/1.5 system-ui;margin:8px;color:#342f43;background:#faf8ff}button{font:inherit;background:#ddd6ef;border:1px solid #9284aa;border-radius:8px}main{max-width:650px;margin:auto;display:grid;gap:12px}section,details{padding:10px;border:1px solid #a6a1b0;border-radius:12px}textarea,input,select{border:1px solid #aaa;border-radius:7px;background:white}p{margin:0}</style><main id="WorldInfo"><nav>对话配置 · 世界书 · 合成测试</nav><section id="host"></section><details id="cw-world-compat"><summary>兼容管理</summary>旧高级编辑 fixture</details></main><script type="module">import {mountWorldbookPanel} from "/worldbook-panel.js";import {createWorldbookBridge} from "/worldbook-bridge.js";mountWorldbookPanel(document.querySelector("#host"),{api:createWorldbookBridge(),compatibility:document.querySelector("details")});</script></html>';
const modules={
    '/script.js':"export const getRequestHeaders=()=>({'Content-Type':'application/json','X-CSRF-Token':'fixture-only'});export const chat_metadata={world_info:'聊天库'};export const getCurrentChatId=()=>window.fixtureChat;export const event_types={CHAT_CHANGED:'chat',SETTINGS_UPDATED:'settings',PERSONA_CHANGED:'persona',WORLDINFO_UPDATED:'world',CHARACTER_EDITED:'character'};const callbacks=new Map();export const eventSource={on(k,f){if(!callbacks.has(k))callbacks.set(k,[]);callbacks.get(k).push(f);},async emit(k,...args){for(const f of callbacks.get(k)||[])await f(...args);}};window.fixtureEvent=(k)=>eventSource.emit(k);",
    '/scripts/extensions.js':"export const getContext=()=>window.fixtureContext;",
    '/scripts/user.js':"export const getCurrentUserHandle=()=>window.fixtureAccount;",
    '/scripts/utils.js':"export const getCharaFilename=id=>window.fixtureContext.characters[id].avatar.replace(/\\.png$/,'');",
    '/scripts/power-user.js':"export const power_user={persona_description_lorebook:'我的库'};",
    '/scripts/world-info.js':"export const world_info={charLore:[{name:'actor-one',extraBooks:['附加库']}]};export const selected_world_info=['全局库'];export const hasPendingWorldWrite=()=>false;export function invalidateWorldbook(name){window.fixtureInvalidated=name;}export async function loadWorldInfo(name){const res=await fetch('/api/worldinfo/get',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':'fixture-only'},body:JSON.stringify({name})});window.fixturePromptSource=await res.json();return window.fixturePromptSource;}",
};
let failNext=false,delayNext=false,writes=0;
function send(res,status,body,type='application/json',headers={}){if(res.destroyed)return;res.writeHead(status,{'Content-Type':type,'Cache-Control':'no-store',...headers});res.end(type==='application/json'?JSON.stringify(body):body);}
const server=http.createServer(async(req,res)=>{
    try{
        const u=new URL(req.url,'http://127.0.0.1');
        if(u.pathname==='/'){
            const account=u.searchParams.get('account')||'a';if(!profiles[account])return send(res,404,{});
            const init="<script>window.fixtureAccount="+JSON.stringify(account)+";window.fixtureChat='chat-one';window.fixtureContext={characterId:0,groupId:null,characters:[{avatar:'actor-one.png',data:{extensions:{world:'主世界书'}}},{avatar:'actor-two.png',data:{extensions:{world:'另一角色库'}}}]};</script>";
            return send(res,200,html.replace('<main',init+'<main'),'text/html; charset=utf-8',{'Set-Cookie':'fixtureAccount='+account+'; HttpOnly; SameSite=Strict; Path=/'});
        }
        if(u.pathname in modules)return send(res,200,modules[u.pathname],'text/javascript');
        if(['/worldbook-panel.js','/worldbook-bridge.js'].includes(u.pathname))return send(res,200,fs.readFileSync(path.join(base,u.pathname.slice(1))),'text/javascript');
        if(u.pathname==='/fixture-control'){
            if(u.searchParams.has('fail'))failNext=true;if(u.searchParams.has('delay'))delayNext=true;
            return send(res,200,{writes,raw:Object.fromEntries(Object.entries(profiles).map(([account,p])=>[account,Object.fromEntries(names.map(n=>[n,fs.readFileSync(path.join(p.dir,n+'.json'),'utf8')]))]))});
        }
        const match=/(?:^|;\s*)fixtureAccount=([ab])(?:;|$)/.exec(req.headers.cookie||''), profile=match&&profiles[match[1]];
        if(!profile||req.headers['x-csrf-token']!=='fixture-only')return send(res,401,{error:'fixture-auth'});
        if(req.method!=='POST')return send(res,404,{});
        const chunks=[];for await(const chunk of req)chunks.push(chunk);const body=JSON.parse(Buffer.concat(chunks));
        if(u.pathname.startsWith('/api/worldinfo/courtyard-world/')){
            const action=u.pathname.split('/').at(-1);
            if(action==='write'){writes++;if(failNext){failNext=false;return send(res,500,{message:'合成磁盘故障'});}}
            const result=profile.service(action,body);
            if(action==='read'&&delayNext){delayNext=false;await new Promise(resolve=>setTimeout(resolve,650));}
            return send(res,200,result);
        }
        if(u.pathname==='/api/worldinfo/get'){const r=profile.repo.read(body.name);return send(res,200,r.data,'application/json',{[WORLD_REVISION_HEADER]:r.revision});}
        if(u.pathname==='/api/worldinfo/edit'){const r=profile.repo.legacyReplace(body.name,req.headers[WORLD_REVISION_HEADER.toLowerCase()],body.data);return send(res,200,{ok:true},'application/json',{[WORLD_REVISION_HEADER]:r.revision});}
        return send(res,404,{});
    }catch(error){return send(res,error instanceof WorldbookError?error.status:500,{error:error.code,message:error instanceof WorldbookError?error.message:'fixture failure'});}
});
console.log(await bindFixtureLoopback(server));
let cleaned=false;const cleanup=()=>{if(cleaned)return;cleaned=true;server.close();fs.rmSync(root,{recursive:true,force:true});};
process.stdin.resume();process.stdin.on('data',()=>{cleanup();process.exit();});process.on('SIGINT',()=>{cleanup();process.exit();});process.on('SIGTERM',()=>{cleanup();process.exit();});process.on('exit',cleanup);
