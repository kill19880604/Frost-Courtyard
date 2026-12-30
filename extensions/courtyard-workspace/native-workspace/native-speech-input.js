// Browser capture is explicit; use our authenticated, verified local Windows
// PCM recognizer instead of browser/cloud recognition or a user-supplied URL.
export function encodeSpeechWav(chunks,sourceRate){
 if(!Number.isFinite(sourceRate)||sourceRate<8000||sourceRate>192000)throw Error('本机语音采样率不支持。');
 const count=chunks.reduce((n,c)=>n+c.length,0);if(!count||count>sourceRate*31)throw Error('没有可转写的本次语音。');
 const input=new Float32Array(count);let at=0;for(const c of chunks){input.set(c,at);at+=c.length;}
 const length=Math.min(480000,Math.floor(count*16000/sourceRate)),b=new ArrayBuffer(44+length*2),v=new DataView(b);
 if(length<1)throw Error('语音太短，未转写。');
 const tag=(i,s)=>{for(let j=0;j<s.length;j++)v.setUint8(i+j,s.charCodeAt(j));};
 tag(0,'RIFF');v.setUint32(4,b.byteLength-8,true);tag(8,'WAVE');tag(12,'fmt ');v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,1,true);v.setUint32(24,16000,true);v.setUint32(28,32000,true);v.setUint16(32,2,true);v.setUint16(34,16,true);tag(36,'data');v.setUint32(40,length*2,true);
 // Linear downsampling keeps the old speech-only 16 kHz contract and avoids a
 // separate unsigned native decoder. Average each input interval as a low-pass.
 for(let i=0;i<length;i++){const first=i*sourceRate/16000,last=Math.min(count,(i+1)*sourceRate/16000);let total=0,weight=0;for(let j=Math.floor(first);j<last;j++){const w=Math.min(last,j+1)-Math.max(first,j);if(w>0){total+=(Number.isFinite(input[j])?input[j]:0)*w;weight+=w;}}const value=Math.max(-1,Math.min(1,weight?total/weight:0));v.setInt16(44+i*2,Math.round(value*(value<0?32768:32767)),true);}
 return new Uint8Array(b);
}
const base64=bytes=>{let text='';for(let i=0;i<bytes.length;i+=0x6000)text+=String.fromCharCode(...bytes.subarray(i,i+0x6000));return btoa(text);};
export function createNativeSpeechRecognizer({transcribe}){
 const supported=typeof globalThis.AudioContext==='function'&&typeof globalThis.AudioWorkletNode==='function'&&!!navigator.mediaDevices?.getUserMedia&&typeof transcribe==='function';
 let stream=null,context=null,source=null,worklet=null,sink=null,chunks=[],sampleCount=0,started=false,stopping=false,finalizing=false,discarded=false,ended=false,seenVoice=false,lastVoice=0,callbacks={},controller=null,limitTimer=0,flushTimer=0;
 function end(){if(ended)return;ended=true;clearTimeout(limitTimer);clearTimeout(flushTimer);callbacks.onEnd?.();}
 function closeAudio(){clearTimeout(limitTimer);stream?.getTracks().forEach(t=>t.stop());stream=null;try{source?.disconnect();worklet?.disconnect();sink?.disconnect();}catch{}source=null;worklet=null;sink=null;const c=context;context=null;if(c)void c.close().catch(()=>{});}
 function error(e){if(!discarded&&!ended)callbacks.onError?.(e instanceof Error?e:Error(String(e)));closeAudio();end();}
 async function finalize(){
  if(ended||discarded||finalizing)return;finalizing=true;clearTimeout(flushTimer);const rate=context?.sampleRate;closeAudio();if(!started||!sampleCount){error(Error('本次没有捕获语音。'));return;}
  const ctl=controller=new AbortController();try{const wav=encodeSpeechWav(chunks,rate);chunks=[];callbacks.onInterim?.('正在用本机中文识别转写…');const r=await transcribe(base64(wav),ctl.signal);
   if(discarded||ctl.signal.aborted||ended)return;if(r?.engine!=='windows-desktop-sapi-zh-CN'||r.local!==true||typeof r.text!=='string')throw Error('没有收到核验的本机中文转写。');
   if(r.text.trim())callbacks.onFinal?.(r.text.trim());else callbacks.onError?.(Error('未识别到清晰语音，请重新说。'));
  }catch(e){if(!discarded&&!ctl.signal.aborted)callbacks.onError?.(e);}finally{if(controller===ctl)controller=null;end();}
 }
 function stop({discard=false}={}){
  if(ended)return;
  if(discard||!started){discarded=true;controller?.abort();chunks=[];closeAudio();end();return;}
  if(stopping)return;stopping=true;stream?.getTracks().forEach(t=>t.stop());stream=null;clearTimeout(limitTimer);
  if(worklet){worklet.port.postMessage('stop');flushTimer=setTimeout(()=>void finalize(),500);}else void finalize();
 }
 return {id:'native-windows-sapi-zh-CN',available:supported,async start(options={}){
  if(ended||!supported){options.onError?.(Error('当前窗口没有本机语音采集支持。'));options.onEnd?.();return;}callbacks=options;
  try{
   context=new AudioContext();const originalContext=context;await context.resume();
   if(discarded||ended){closeAudio();return;}
   const capture=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true}});
   if(discarded||ended){capture.getTracks().forEach(t=>t.stop());return;}stream=capture;
   await context.audioWorklet.addModule('/native/native-speech-capture-worklet.js');if(discarded||ended||context!==originalContext){closeAudio();return;}
   source=context.createMediaStreamSource(stream);worklet=new AudioWorkletNode(context,'frost-native-speech-capture',{numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[1],channelCount:1});sink=context.createGain();sink.gain.value=0;
   const max=context.sampleRate*30,silence=context.sampleRate*1.35;started=true;
   worklet.port.onmessage=e=>{
    if(ended||discarded||finalizing)return;if(e.data?.end){if(stopping)void finalize();return;}
    const samples=e.data?.samples;if(!(samples instanceof Float32Array))return;const remaining=Math.floor(max-sampleCount);if(remaining<=0){stop();return;}
    const copy=samples.length>remaining?samples.slice(0,remaining):samples;chunks.push(copy);sampleCount+=copy.length;
    if(callbacks.continuous&&!stopping){let energy=0;for(const x of copy)energy+=x*x;if(Math.sqrt(energy/copy.length)>.015){seenVoice=true;lastVoice=sampleCount;}if(seenVoice&&sampleCount-lastVoice>=silence){stop();return;}if(!seenVoice&&sampleCount>=context.sampleRate*10){stop();return;}}
    if(sampleCount>=max&&!stopping)stop();
   };
   stream.getTracks().forEach(t=>t.addEventListener('ended',()=>{if(!stopping&&!discarded)error(Error('麦克风已断开，未发送语音。'));},{once:true}));
   source.connect(worklet);worklet.connect(sink);sink.connect(context.destination);limitTimer=setTimeout(()=>stop(),30100);
  }catch(e){if(!discarded&&!ended)error(e?.name==='NotAllowedError'?Error('麦克风权限被拒绝；请在系统设置中允许本窗口。'):Error('无法开始本机语音采集。'));}
 },stop};
}
