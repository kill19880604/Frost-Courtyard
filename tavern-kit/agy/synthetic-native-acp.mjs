// ACP protocol fixture strictly selected only in the sealed local synthetic profile.
// Does not launch a process, contact a third party, or read authentic credentials.
import net from 'node:net';
import {once} from 'node:events';import {bindLocalLoopback} from '../adapters/local-loopback-listener.mjs';
import {randomBytes,randomUUID} from 'node:crypto';
const ack='合成 ACP 对话确认（无真实模型请求）。';
export function createSyntheticAcpTransport(){
 const sockets=new Set(),sessions=new Map(),cancel=new AbortController(),proof=randomBytes(32).toString('hex');
 let peer=null,start=null,port=0,closed=false;
 async function ready(){
  if(closed)throw Error('合成 ACP 已关闭。');if(start)return start;
  return start=(async()=>{peer=net.createServer(socket=>{
   sockets.add(socket);socket.once('close',()=>sockets.delete(socket));socket.on('error',()=>{});socket.setTimeout(20000,()=>socket.destroy());socket.setEncoding('utf8');
   let pending='',session=null,verified=false;const write=o=>socket.write(JSON.stringify({jsonrpc:'2.0',...o})+'\n');
   socket.on('data',data=>{try{pending+=data;if(pending.length>20*1024*1024)throw Error('limit');let i;
    while((i=pending.indexOf('\n'))>=0){const r=JSON.parse(pending.slice(0,i));pending=pending.slice(i+1);
     if(!verified){if(r.method!=='fixture/hello'||r.params?.proof!==proof)throw Error('denied');verified=true;write({id:r.id,result:{fixture:true}});continue;}
     if(r.method==='session/new'&&!session&&r.params?.permissionPolicy==='deny_all'&&Array.isArray(r.params?.mcpServers)&&!r.params.mcpServers.length){
      session=randomUUID();write({id:r.id,result:{sessionId:session,availableModels:[]}});
     }else if(r.method==='session/prompt'&&r.params?.sessionId===session&&Array.isArray(r.params?.prompt)){
      write({method:'session/update',params:{sessionId:session,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:ack}}}});
      write({id:r.id,result:{stopReason:'end_turn'}});
     }else if(r.method==='session/close'&&r.params?.sessionId===session){write({id:r.id,result:{}});socket.end();}
     else throw Error('unsupported');
    }
   }catch{socket.destroy();}});
  });port=await bindLocalLoopback(peer);})();
 }
 function check(signal){cancel.signal.throwIfAborted();signal?.throwIfAborted();}
 async function read(s){while(!s.pending.includes('\n')){const x=await s.rows.next();if(x.done)throw Error('合成 ACP 回执不完整。');s.pending+=String(x.value);if(s.pending.length>20*1024*1024)throw Error('合成 ACP 超限。');}
  const n=s.pending.indexOf('\n'),r=JSON.parse(s.pending.slice(0,n));s.pending=s.pending.slice(n+1);return r;}
 function send(s,id,method,params){s.client.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');}
 function forget(s){s.signal?.removeEventListener('abort',s.abort);cancel.signal.removeEventListener('abort',s.abort);s.client.destroy();}
 const client={get alive(){return !closed;},generation:1,
  async createSession(opts){check(opts.signal);if(opts.permissionPolicy!=='deny_all'||opts.mcpServers?.length)throw Error('合成 ACP 不含真实工具。');
   await ready();check(opts.signal);const conn=net.connect(port,'127.0.0.1');conn.setEncoding('utf8');const s={client:conn,rows:conn[Symbol.asyncIterator](),pending:'',signal:opts.signal};
   s.abort=()=>conn.destroy();opts.signal?.addEventListener('abort',s.abort,{once:true});cancel.signal.addEventListener('abort',s.abort,{once:true});
   try{check(opts.signal);await once(conn,'connect');send(s,1,'fixture/hello',{proof});if(!(await read(s)).result?.fixture)throw Error('合成握手未完成。');
    send(s,2,'session/new',{modelId:opts.modelId,thoughtLevel:opts.thoughtLevel,systemPromptAppend:opts.systemPromptAppend,permissionPolicy:opts.permissionPolicy,mcpServers:[]});
    const r=(await read(s)).result;if(!r?.sessionId)throw Error('合成 ACP 会话未建立。');sessions.set(r.sessionId,s);return r;
   }catch(e){forget(s);throw e;}
  },
  async prompt(id,blocks,{signal,onChunk}={}){check(signal);const s=sessions.get(id);if(!s)throw Error('不是本地合成会话。');send(s,3,'session/prompt',{sessionId:id,prompt:blocks});let text='';
   while(true){const r=await read(s);check(signal);if(r.method==='session/update'&&r.params?.sessionId===id&&r.params.update?.sessionUpdate==='agent_message_chunk'){
    const delta=r.params.update.content?.text;if(typeof delta!=='string')throw Error('合成 ACP 帧错误。');text+=delta;onChunk?.(delta);continue;}
    if(r.id===3&&r.result?.stopReason==='end_turn')return {text,stopReason:'end_turn'};throw Error('合成 ACP 缺少正常完成回执。');}
  },
  async closeSession(id){const s=sessions.get(id);if(!s)return;sessions.delete(id);try{if(!s.client.destroyed){send(s,4,'session/close',{sessionId:id});await read(s);}}catch{}finally{forget(s);}},
  close(){if(closed)return;closed=true;cancel.abort();for(const s of sessions.values())forget(s);sessions.clear();for(const s of sockets)s.destroy();peer?.close();}
 };
 let generation=1,account=new AbortController(),config={groupEnabled:false,defaultModel:'gemini-synthetic-interface',manualFuse:false};
 const quota={get config(){return {...config};},captureAccount(){return {generation,signal:account.signal};},
  invalidateAccount(){account.abort();account=new AbortController();generation++;},refresh:async()=>{},evaluate:()=>({allowed:true,summary:'合成额度，不接触真实账号。'}),
  recordRuntimeQuotaError(){},clearRuntimeFuse(){},updateConfig(){return {config:{...config}};},snapshot(){return {config:{...config},gemini:{tripped:false},thirdParty:{tripped:false},usage:null,synthetic:true};}};
 return {client,quota};
}
