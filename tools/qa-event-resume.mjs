// QA fixture: production bus + actual browser SDK. Loopback-local, authenticated synthetic control only.
import http from 'node:http';import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';import {randomBytes} from 'node:crypto';import {EventEmitter} from 'node:events';
import {createEventBus} from '../tavern-kit/core/event-bus.mjs';
import {bindLocalLoopback} from '../tavern-kit/adapters/local-loopback-listener.mjs';
const src=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../extensions/courtyard-workspace'),secret=randomBytes(16).toString('hex');
let generation=1,bus=make(),active=null,ids=[],resync=0;
function make(){return createEventBus({instanceId:'run'+generation,maxReplay:4,maxClientFrames:3,maxClientBytes:4096});}
const markup='<meta charset=utf-8><h2>合成任务状态</h2><output id=o></output><script>window.COURTYARD_ENDPOINTS={bridgeUrl:location.origin,bridgeToken:'+JSON.stringify(secret)+'};window.events=[];</script><script type=module>import {subscribe} from "./bridge-client.js";for(const k of ["history","qq","drawing","resync"]){subscribe(k,p=>{events.push({k,p});o.textContent=p.label||p.reason||"快照";});}for(const n of ["cw:bridge-resync","cw:bridge-restarted","cw:bridge-connected","cw:bridge-offline"])document.addEventListener(n,e=>events.push({k:n,p:e.detail}));</script>';
const server=http.createServer((req,res)=>{
 const u=new URL(req.url,'http://127.0.0.1');if(req.headers.host!=='127.0.0.1:'+server.address().port){res.writeHead(403).end();return;}
 if(req.method==='GET'&&u.pathname==='/'){res.writeHead(200,{'content-type':'text/html;charset=utf-8'}).end(markup);return;}
 if(req.method==='GET'&&['/bridge-client.js','/endpoints.js'].includes(u.pathname)){res.writeHead(200,{'content-type':'text/javascript'}).end(fs.readFileSync(path.join(src,u.pathname.slice(1))));return;}
 if(req.method==='GET'&&u.pathname==='/api/events'&&[...u.searchParams.values()].includes(secret)){
   res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache','connection':'keep-alive'});res.write('retry: 300\n\n');const remove=bus.addStream(res);active=res;
   const id=req.headers['last-event-id']||'';ids.push(id);const replay=bus.replaySince(id),current='run'+generation+':'+bus.seq;
   if(replay.resyncRequired){resync++;bus.sendFrame(res,'id: '+current+'\nevent: resync\ndata: '+JSON.stringify({reason:replay.reason})+'\n\n');}
   else for(const e of replay.events)bus.sendFrame(res,'id: '+e.instanceId+':'+e.seq+'\nevent: '+e.topic+'\ndata: '+JSON.stringify(e.payload)+'\n\n');
   bus.sendFrame(res,'id: '+current+'\nevent: qq\ndata: '+JSON.stringify({serverId:'run'+generation,label:'快照 '+bus.seq})+'\n\n');
   req.on('close',()=>{remove();if(active===res)active=null;});return;
 }
 if(req.method==='POST'&&req.headers['x-qa-secret']===secret&&u.pathname.startsWith('/test/')){
  const act=u.pathname.slice(6);let t={};if(act==='normal')bus.publish('history',{label:'起点'});
  else if(act==='recover'){active?.destroy();bus.publish('history',{label:'错过甲'});bus.publish('history',{label:'错过乙'});}
  else if(act==='overflow'){active?.destroy();for(let i=0;i<10;i++)bus.publish('history',{label:'间隙'+i});}
  else if(act==='restart'){active?.destroy();bus.closeAll();generation++;bus=make();}
  else if(act==='slow'){
   const mock=new EventEmitter();let writes=0,dropped=false;mock.write=()=>{writes++;return false;};mock.destroy=()=>{dropped=true;mock.emit('close');};bus.addStream(mock);
   for(let i=0;i<7;i++)bus.publish('drawing',{id:'fixed',status:i<4?'running':'done',label:'受压事件'+i});
   t={writes,dropped,drains:mock.listenerCount('drain')};
  }else if(act!=='state'){res.writeHead(404).end();return;}
  res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({...t,ids,resync,seq:bus.seq}));return;
 }
 res.writeHead(404).end();
});
const port=await bindLocalLoopback(server);console.log(JSON.stringify({port,secret}));
process.stdin.resume();process.stdin.on('end',()=>{bus.closeAll();server.closeAllConnections();server.close();});
