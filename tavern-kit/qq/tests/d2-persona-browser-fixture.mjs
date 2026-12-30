// Synthetic loopback server for browser acceptance of real Frost panel + bridge + profile core.
import {bindFixtureLoopback} from './test-loopback-ports.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {fileURLToPath} from 'node:url';
import {readPersonas,writePersona,guardLegacyPersonaSave,PersonaProfileError} from '../../core/persona-profile.mjs';

const base=fileURLToPath(new URL('../../../extensions/courtyard-workspace/',import.meta.url));
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'cw-persona-browser-synthetic-'));
const account='fixture-a', other='fixture-b', profiles=new Map();
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+YTuoAAAAASUVORK5CYII=','base64');
const defaultAvatar=path.join(tmp,'stock.png');fs.writeFileSync(defaultAvatar,png);
for(const handle of [account,other]){
    const dir=path.join(tmp,handle),avatarsDir=path.join(dir,'User Avatars'),file=path.join(dir,'settings.json');
    fs.mkdirSync(avatarsDir,{recursive:true});fs.writeFileSync(path.join(avatarsDir,'fixture-long.png'),png);fs.writeFileSync(path.join(avatarsDir,'backup.png'),png);
    const data={username:'合成 '+handle,user_avatar:'fixture-long.png',unknown:{keep:true},power_user:{personas:{'fixture-long.png':'合成 '+handle,'backup.png':'备用身份'},persona_descriptions:{
        'fixture-long.png':{description:'原始合成资料 '+handle,title:'很长的合成标题 '.repeat(7),position:0,depth:2,role:0,lorebook:'示例世界书',connections:[{type:'character',id:'fixture-actor'}],future:{keep:true}},
        'backup.png':{description:'备用资料',title:'',position:1,depth:2,role:0,lorebook:'',connections:[]}
    },default_persona:'backup.png',persona_description:'原始合成资料 '+handle,persona_description_position:0,persona_description_depth:2,persona_description_role:0}};
    fs.writeFileSync(file,JSON.stringify(data)); const options={account:handle,avatarsDir,file,defaultAvatar,write(f,s,enc){fs.writeFileSync(f+'.tmp',s,enc);fs.renameSync(f+'.tmp',f);}};
    profiles.set(handle,options);
}
let failNext=false,lostNext=false,writes=0;
const html='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Synthetic persona fixture</title><style>body{font:15px/1.5 system-ui;margin:8px;color:#342f43;background:#faf8ff}button{font:inherit;background:#ddd6ef;border:1px solid #9284aa;border-radius:8px}main{max-width:600px;margin:auto;display:grid;gap:12px}section,details{padding:10px;border:1px solid #a6a1b0;border-radius:12px}textarea,input,select{border:1px solid #aaa;border-radius:7px;background:white}p{margin:0}</style><main><nav>对话配置 · 合成浏览器验证</nav><section id="host"></section><details id="cw-persona-compat"><summary>兼容管理</summary><p>旧入口 fixture（非真实宿主）</p></details></main><script type="module">import {mountPersonaPanel} from "/persona-profile-panel.js";import {createPersonaProfileBridge} from "/persona-profile-bridge.js";mountPersonaPanel(document.querySelector("#host"),{api:createPersonaProfileBridge(),compatibility:document.querySelector("details")});</script></html>';
const modules={
    '/script.js': "export const event_types={PERSONA_UPDATED:'persona_updated',PERSONA_CREATED:'persona_created'};export const eventSource={async emit(){}};export const getRequestHeaders=()=>({'Content-Type':'application/json','X-CSRF-Token':'fixture-only'});let tail=Promise.resolve();export function queuePersonaSettingsWrite(task){const p=tail.then(task);tail=p.catch(()=>{});return p;}export let epoch=window.fixtureState.courtyardPersonaEpoch||'';export function getPersonaSettingsEpoch(){return epoch;}export function acknowledgePersonaEpoch(value){epoch=value;}",
    '/scripts/user.js':"export const getCurrentUserHandle=()=>window.fixtureAccount;",
    '/scripts/power-user.js':"export const power_user=window.fixtureState.power_user;",
    '/scripts/personas.js':"export const user_avatar=window.fixtureState.user_avatar;export async function getUserAvatars(){};export function setPersonaDescription(){window.fixtureRefreshed=true;}",
};
function send(res,status,body,type='application/json'){if(res.destroyed)return;res.writeHead(status,{'Content-Type':type,'Cache-Control':'no-store'});res.end(type==='application/json'?JSON.stringify(body):body);}
const server=http.createServer(async(req,res)=>{
    try{
        const u=new URL(req.url,'http://127.0.0.1');
        const handle=u.searchParams.get('account')||account, profile=profiles.get(handle);
        if(u.pathname==='/'){
            if(!profile)return send(res,404,{});
            return send(res,200,html.replace('<main>','<script>window.fixtureAccount='+JSON.stringify(handle)+';window.fixtureState='+fs.readFileSync(profile.file,'utf8')+';</script><main>'),'text/html; charset=utf-8');
        }
        if(u.pathname in modules)return send(res,200,modules[u.pathname],'text/javascript');
        if(['/persona-profile-panel.js','/persona-profile-bridge.js'].includes(u.pathname))return send(res,200,fs.readFileSync(path.join(base,u.pathname.slice(1))),'text/javascript');
        if(u.pathname.startsWith('/User%20Avatars/'))return send(res,200,png,'image/png');
        if(u.pathname==='/fixture-control'){
            if(u.searchParams.has('fail'))failNext=true;
            if(u.searchParams.has('lost'))lostNext=true;
            return send(res,200,{writes,profiles:Object.fromEntries([...profiles].map(([handle,p])=>[handle,JSON.parse(fs.readFileSync(p.file,'utf8'))]))});
        }
        if(req.method!=='POST'||!['/api/settings/courtyard-persona/read','/api/settings/courtyard-persona/write'].includes(u.pathname))return send(res,404,{});
        if(req.headers['x-csrf-token']!=='fixture-only')return send(res,403,{});
        const bytes=[];for await(const chunk of req)bytes.push(chunk);
        const input=JSON.parse(Buffer.concat(bytes)),selected=profiles.get(input.account);
        // Fixture allows either synthetic profile, production route never trusts input.account for this.
        if(!selected)return send(res,403,{});
        if(u.pathname.endsWith('/read'))return send(res,200,readPersonas({...selected,input}));
        writes++;
        if(failNext){failNext=false;return send(res,500,{error:'fixture-write-failure'});}
        const result=writePersona({...selected,input});
        if(lostNext){lostNext=false;return send(res,502,{error:'fixture-receipt-lost-after-commit'});}
        return send(res,200,result);
    }catch(error){return send(res,error instanceof PersonaProfileError?error.status:500,{error:error instanceof PersonaProfileError?error.message:'fixture-failure'});}
});
await bindFixtureLoopback(server);console.log(server.address().port);
let cleaned=false;
const cleanup=()=>{if(cleaned)return;cleaned=true;server.close();fs.rmSync(tmp,{recursive:true,force:true});};
process.on('SIGINT',()=>{cleanup();process.exit();});process.on('SIGTERM',()=>{cleanup();process.exit();});
process.stdin.resume();process.stdin.on('data',()=>{cleanup();process.exit();});process.on('exit',cleanup);
