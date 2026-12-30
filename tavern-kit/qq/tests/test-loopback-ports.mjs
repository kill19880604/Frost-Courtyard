// Test-only wrappers around the same actual safe loopback allocator used by
// native synthetic Work/ACP. No global patch or OS/network configuration.
import net from 'node:net';
import {bindLocalLoopback,verifiedLocalLoopbackAddress,assertOwnedLocalServer,isSafeLocalLoopbackPort,LOCAL_LOOPBACK_MIN,LOCAL_LOOPBACK_MAX} from '../../adapters/local-loopback-listener.mjs';

export const FIXTURE_PORT_MIN=LOCAL_LOOPBACK_MIN;
export const FIXTURE_PORT_MAX=LOCAL_LOOPBACK_MAX;
function close(server){return new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
function connections(server){return new Promise((resolve,reject)=>server.getConnections((error,count)=>error?reject(error):resolve(count)));}

/** Own the passed not-yet-listening server; optional initial candidate is high-only. */
export const bindFixtureLoopback=(server,options)=>bindLocalLoopback(server,options);

/** A cross-child handoff only. The child must still bind and verify this port. */
export async function reserveFixturePort(){
 const leaf=net.createServer();const port=await bindFixtureLoopback(leaf);
 await close(leaf);return port;
}

/**
 * A few fixture service constructors listen before they return. Use ONLY
 * BEFORE any client request. If OS port=0 was low, verify exact IPv4 loopback,
 * no active clients, stop only that caller-owned socket, and bind the same
 * server/handlers into the safe band. Unexpected errors remain errors.
 */
export async function awaitFixtureLoopback(server){
 assertOwnedLocalServer(server);
 if(!server.listening){
  await new Promise((resolve,reject)=>{
   let timer;const cleanup=()=>{clearTimeout(timer);server.removeListener('error',onError);server.removeListener('listening',onListening);};
   const onError=error=>{cleanup();reject(error);};const onListening=()=>{cleanup();resolve();};
   server.once('error',onError);server.once('listening',onListening);
   timer=setTimeout(()=>{cleanup();reject(Error('Started fixture never reported listening'));},10000);
  });
 }
 const a=verifiedLocalLoopbackAddress(server);
 if(isSafeLocalLoopbackPort(a.port))return a.port;
 if(await connections(server)!==0)throw Error('Cannot rebind fixture while a client is connected');
 await close(server);return bindFixtureLoopback(server);
}
