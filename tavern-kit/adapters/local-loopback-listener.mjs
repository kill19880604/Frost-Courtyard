// First-party owned local listener allocation. Do not alter operating-system
// dynamic port settings or HTTP client restricted-port checks. The IANA
// dynamic/private range avoids low restricted HTTP ports for our loopback host.
import {randomInt} from 'node:crypto';

export const LOCAL_LOOPBACK_MIN=49152;
export const LOCAL_LOOPBACK_MAX=65535;
const MAX_ATTEMPTS=128;
const transient=new Set(['EADDRINUSE','EACCES']);
export const isSafeLocalLoopbackPort=p=>Number.isInteger(p)&&p>=LOCAL_LOOPBACK_MIN&&p<=LOCAL_LOOPBACK_MAX;
export function verifiedLocalLoopbackAddress(server){
 const a=server.address();
 if(!a||typeof a==='string'||a.address!=='127.0.0.1'||!['IPv4',4].includes(a.family)||!Number.isInteger(a.port)||a.port<1||a.port>65535)throw Error('Owned listener is not a verified IPv4 loopback socket');
 return a;
}
export function assertOwnedLocalServer(server){
 if(!server||typeof server.listen!=='function'||typeof server.close!=='function'||typeof server.address!=='function'||typeof server.getConnections!=='function')throw TypeError('Expected the caller-owned local server instance');
}
function listen(server,port){
 return new Promise((resolve,reject)=>{
  const cleanup=()=>{server.removeListener('error',onError);server.removeListener('listening',onListening);};
  const onError=error=>{cleanup();reject(error);};
  const onListening=()=>{cleanup();resolve();};
  server.once('error',onError);server.once('listening',onListening);
  try{server.listen({port,host:'127.0.0.1',exclusive:true});}catch(error){cleanup();reject(error);}
 });
}
function close(server){return new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}

/**
 * Bind the passed, not-yet-listening owned server, returning the actual IPv4
 * loopback port. A caller may request the first candidate only within the
 * same safe band (useful for a real collision test); there is no host, port
 * range, or unrestricted fallback parameter.
 */
export async function bindLocalLoopback(server,{initialPort}={}){
 assertOwnedLocalServer(server);
 if(server.listening||server.address()!==null)throw Error('Owned local server already bound');
 if(initialPort!==undefined&&!isSafeLocalLoopbackPort(initialPort))throw RangeError('Initial loopback port is outside IANA dynamic/private band');
 let last;
 for(let i=0;i<MAX_ATTEMPTS;i++){
  const port=i===0&&initialPort!==undefined?initialPort:randomInt(LOCAL_LOOPBACK_MIN,LOCAL_LOOPBACK_MAX+1);
  try{await listen(server,port);}
  catch(error){
   // An unexpected error is not an allocation collision; don't mask it.
   if(!transient.has(error?.code)||server.listening||server.address()!==null)throw error;
   last=error;continue;
  }
  try{
   const actual=verifiedLocalLoopbackAddress(server);
   if(actual.port!==port||!isSafeLocalLoopbackPort(actual.port))throw Error('Owned socket differs from requested safe loopback port');
   return actual.port;
  }catch(error){
   // Only our own socket, just allocated above, may be closed.
   if(server.listening)await close(server);
   throw error;
  }
 }
 const error=Error('No safe owned loopback port available after '+MAX_ATTEMPTS+' attempts',{cause:last});
 error.code=last?.code??'EADDRINUSE';throw error;
}
