// Original chat truncation controls visible history, not canonical source or model context.
// Keep the independently tested 32-row/one-revision service limits; aggregate contiguous
// immutable pages for larger saved preferences. Unlimited uses progressive 1000-row views.
export function conversationPreference(value=globalThis.document?.body?.dataset?.cwChatTruncation){
 const n=value===null||value===undefined||value===''?100:Number(value);
 return Number.isSafeInteger(n)&&n>=0&&n<=1000&&(n===0||n>=5&&n%5===0)?n:100;
}
export const conversationPageSize=(value=undefined)=>conversationPreference(value)||1000;
export const conversationFocusEnd=(total,line,value=undefined)=>Math.min(total,line+Math.min(10,conversationPageSize(value)-1));
export async function readConversationWindow(request,{end,revision,wanted,alive=()=>true}={}){
 const size=conversationPageSize(wanted),limit=Math.min(32,size);
 if(!alive())return null;
 const latest=await request({limit,...(revision?{revision}:{}),...(end!==undefined?{end}:{})});
 if(!alive())return null;
 if(!latest||typeof latest.revision!=='string'||!Number.isSafeInteger(latest.total)||!Number.isSafeInteger(latest.start)||!Number.isSafeInteger(latest.end)||latest.end<latest.start||!Array.isArray(latest.rows)||revision&&latest.revision!==revision)throw Error('原会话分页版本无效，请重新读取。');
 const target=Math.max(0,latest.end-size),pages=[latest.rows];let start=latest.start;
 let bytes=Number(latest.windowBytes)||0,cold=Number(latest.coldBytes)||0;
 while(start>target){
  const page=await request({limit:Math.min(32,start-target),revision:latest.revision,end:start});if(!alive())return null;
  if(!page||page.revision!==latest.revision||page.total!==latest.total||page.end!==start||!Number.isSafeInteger(page.start)||page.start>=start||page.start<target||!Array.isArray(page.rows))throw Error('原会话在翻页时发生变化，请重新读取。');
  pages.unshift(page.rows);start=page.start;bytes+=Number(page.windowBytes)||0;cold+=Number(page.coldBytes)||0;
 }
 return {...latest,start,rows:pages.flat(),windowBytes:bytes,coldBytes:cold,configuredPageSize:size};
}
// Old streaming FPS is presentation-only. The newest cumulative delta is kept,
// the terminal/error paint is synchronous, and stale departed views never mutate.
export function createConversationStreamPainter({paint,alive=()=>true,fps=()=>globalThis.document?.body?.dataset?.cwStreamingFps}={}){
 let timer=null,last=0,pending,closed=false;
 const now=()=>globalThis.performance?.now?.()??Date.now();
 const flush=()=>{if(timer!==null){clearTimeout(timer);timer=null;}if(!closed&&pending!==undefined&&alive()){paint(pending);pending=undefined;last=now();}};
 return {push(value){if(closed||typeof value!=='string'||!alive())return;pending=value;if(timer!==null)return;const n=Number(fps()),rate=Number.isFinite(n)&&n>=5&&n<=100?n:30;const delay=1000/rate-(now()-last);if(!last||delay<=0)flush();else timer=setTimeout(flush,delay);},flush,close(){flush();closed=true;}};
}
