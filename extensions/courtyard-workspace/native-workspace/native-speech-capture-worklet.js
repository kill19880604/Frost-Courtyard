// The local capture worklet forwards only bounded mono samples to its owner.
// Its output is always silent; there is no monitor/playback or external channel.
class FrostSpeechCapture extends AudioWorkletProcessor {
 constructor(){super();this.buffer=new Float32Array(1024);this.used=0;this.active=true;
  this.port.onmessage=e=>{if(e.data==='stop'){this.active=false;this.flush();this.port.postMessage({end:true});}};}
 flush(){if(!this.used)return;const data=this.buffer.slice(0,this.used);this.used=0;this.port.postMessage({samples:data},[data.buffer]);}
 process(inputs){if(!this.active)return true;const input=inputs[0]?.[0];if(!input)return true;
  for(const sample of input){this.buffer[this.used++]=sample;if(this.used===this.buffer.length)this.flush();}return true;}
}
registerProcessor('frost-native-speech-capture',FrostSpeechCapture);
