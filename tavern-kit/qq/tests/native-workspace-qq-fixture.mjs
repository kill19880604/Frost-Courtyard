// Actual native Web HTTP host + separate canonical Bridge over one-run backend link.
// Only an in-process synthetic OneBot transport; no sockets to QQ, no real credentials.
import fs from 'node:fs';import path from 'node:path';import {once} from 'node:events';import {randomBytes} from 'node:crypto';import readline from 'node:readline';
import {fileURLToPath} from 'node:url';import {createNativeWorkspaceServer} from '../../native-workspace/server.mjs';import {createNativeReadonlyRepository} from '../../native-workspace/repository.mjs';import {createNativeQQLink} from '../../adapters/native-qq-link.mjs';import {startQQServer} from '../server.mjs';import {bindingId,sessionKey} from '../core.mjs';import {createFixture} from './native-workspace-fixture.mjs';
const root=fileURLToPath(new URL('../../../',import.meta.url)),grant={token:randomBytes(32).toString('hex'),runId:'qa-native-ui-'+randomBytes(6).toString('hex')};
const f=createFixture({write:true}),d=path.join(f.base,'qq');fs.mkdirSync(d);fs.mkdirSync(path.join(d,'characters'));fs.mkdirSync(path.join(d,'worlds'));const src=fs.readFileSync(path.join(f.roles,'native-fixture.png'));
fs.writeFileSync(path.join(d,'characters','A.png'),src);fs.copyFileSync(path.join(f.worlds,'Lore.json'),path.join(d,'worlds','Lore.json'));

if(process.argv.includes('--history')){
 const store=path.join(d,'store');fs.mkdirSync(store);const account='10001',other='10002',kind='group',target='30123',id=bindingId(kind,target,account),old=bindingId(kind,target);
 const b={id,scopedId:id,legacyHistoryId:old,bindingVersion:2,account,kind,target,character:'A.png',label:'已保存的Work群',enabled:false,source:'work',model:'gpt-6.2-astra',effort:'max',imageMode:'off',voiceMode:'off',voiceSpeed:1,webSearch:false,split:true,segmentLength:300,contextK:64};
 const bindings=[b,{...b,id:bindingId(kind,target,other),scopedId:bindingId(kind,target,other),account:other,label:'另一账号绑定'}];
 fs.writeFileSync(path.join(store,'state.json'),JSON.stringify({enabled:false,token:randomBytes(32).toString('hex'),bindings,jobs:[],seen:[],replyPreferences:{account,revision:1,accounts:{[account]:{enabled:false,sessions:{[sessionKey(account,kind,target)]:false}}}},runGuard:{clean:true,version:1}}));
 const images=path.join(d,'user','images','qq-incoming',account,old);fs.mkdirSync(images,{recursive:true});const name='11111111-1111-4111-8111-111111111111.png';fs.writeFileSync(path.join(images,name),src);
 const rows=[{role:'user',text:'已关联的原群历史一',time:'2026-12-29T10:00:00.000Z',imageCount:1,inputMedia:[{type:'image',source:'upload',vision_input:true,url:'/user/images/qq-incoming/'+account+'/'+old+'/'+name}]},{role:'assistant',text:'旧群的历史回复',time:'2026-12-29T10:01:00.000Z'}];
 fs.writeFileSync(path.join(store,account+'-'+old+'.json'),JSON.stringify(rows));fs.writeFileSync(path.join(store,other+'-'+old+'.json'),JSON.stringify([{role:'user',text:'另一账号历史不可见'}]));
}
let socket=null,transportStarts=0,workerStarts=0,sends=0;
const runtime={root,base:d,data:d,source:d,characters:()=>[{file:'A.png',name:'合成角色 A'}],
 provisionBinding(b){const p=path.join(d,'characters',b.id+'.png');if(!fs.existsSync(p))fs.writeFileSync(p,src);},
 prepareAdapter(){transportStarts++;},prepareWorker:async()=>{workerStarts++;throw Error('Legacy worker forbidden');},alive:n=>n==='worker-browser'?false:true,
 stopAll:async()=>{},authorizeWorker(){},releaseWorker(){}};
class Socket extends EventTarget{readyState=1;
 payload(v){if(this.readyState===1)this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(v)}));}
 send(body){const{echo,action}=JSON.parse(body);if(action.startsWith('send_'))sends++;const receipt=action==='get_login_info'?{user_id:'10001'}:action==='get_friend_list'?[{user_id:'20001',nickname:'合成好友'}]:action==='get_group_list'?[{group_id:'30123',group_name:'合成群'}]:{message_id:'local-only'};queueMicrotask(()=>this.payload({status:'ok',echo,data:receipt}));}
 close(){this.readyState=3;this.dispatchEvent(new Event('close'));}}
let bridge,web,link;let port;
async function start(){
 bridge=startQQServer({runtime,port:0,backend:{mode:'external',onebotUrl:'ws://127.0.0.1:1/fixture'},workspaceFile:path.join(d,'workspace.json'),
   oneBotOptions:{socketFactory:()=>{socket=new Socket();queueMicrotask(()=>socket.dispatchEvent(new Event('open')));return socket;},retryMs:10,timeoutMs:90},monitorMs:12,sendPacing:false,
   nativeCandidate:{owned:true,backendGrant:grant,syntheticAcp:true,checkEligibility:async()=>({available:false,reasonCode:'quota_exceeded',reason:'合成禁用请求'})}});
 await once(bridge.server,'listening');port=bridge.server.address().port;
 const qqLink=createNativeQQLink({grant,port,synthetic:true});link=qqLink;
 const paths={managed:true,managedProfile:'synthetic',storageRoot:f.storage,webDataDir:f.web,workspaceFile:path.join(f.storage,'Data','Settings','Bridge','workspace.json')};
 const repository=createNativeReadonlyRepository(paths,{writeEnabled:true,qqLink});
 const ticket=randomBytes(32).toString('hex');
 web=createNativeWorkspaceServer({repository,bootToken:ticket,probeToken:randomBytes(32).toString('hex'),shutdownToken:randomBytes(32).toString('hex'),runId:grant.runId});
 web.listen(0,'127.0.0.1');await once(web,'listening');
 return {origin:'http://127.0.0.1:'+web.address().port,ticket};
}
const counts=()=>({transportStarts,workerStarts,sends});
try{
 console.log(JSON.stringify(await start()));let tick=0;
 for await(const cmd of readline.createInterface({input:process.stdin,terminal:false})){
  if(cmd==='fixture-message'){socket.payload({post_type:'message',message_type:'private',self_id:'10001',user_id:'20001',message_id:'native-ui-qq-'+(++tick),time:Math.floor(Date.now()/1000),message:[{type:'text',data:{text:'隔离等待任务'}}]});console.log(JSON.stringify(counts()));}
  else if(cmd==='seed-work'){const state=await link.state();const r=await link.bind({account:state.preferenceAccount,revision:state.revision,kind:'group',target:'30123',character:'A.png',label:'已保存的Work群',enabled:false,source:'work',model:'gpt-6.2-astra',effort:'max',imageMode:'off',voiceMode:'off',webSearch:false,split:true,segmentLength:300,contextK:64});console.log(JSON.stringify(r));}
  else if(cmd==='binding-state'){console.log(JSON.stringify(await link.state()));}
  else if(cmd.startsWith('login-probe ')){try{const b=JSON.parse(cmd.slice(12));const value=await link.request(b.op,b.body);console.log(JSON.stringify({status:200,value}));}catch(e){console.log(JSON.stringify({status:e.statusCode||503}));}}
  else if(cmd==='snapshot')console.log(JSON.stringify({...counts(),state:fs.existsSync(path.join(d,'store','state.json'))?JSON.parse(fs.readFileSync(path.join(d,'store','state.json'),'utf8')).replyPreferences??{}:{}}));
  else if(cmd==='stop')break;
 }
}finally{if(web){web.closeAllConnections();await new Promise(r=>web.close(r));}await bridge?.close();f.cleanup();}

