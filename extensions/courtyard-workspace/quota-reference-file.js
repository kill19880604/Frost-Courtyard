// Explicit user-selected LOCAL reference. Never serializes the file, transcript or account to a service.
const MAX_BYTES=512*1024,DAY=86400000;
const pct=v=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=100?Math.round((100-v)*100)/100:null;
function timestamp(v){if(typeof v==='number'&&Number.isFinite(v))return v>1e12?v:v*1000;return typeof v==='string'?Date.parse(v):NaN;}
function windowValue(w,seen,now){
 if(!w||typeof w!=='object')return null;const remaining=pct(w.used_percent);
 if(remaining===null)return null;let reset=timestamp(w.resets_at??w.reset_at);
 if(!Number.isFinite(reset)&&typeof w.reset_after_seconds==='number'&&w.reset_after_seconds>0)reset=seen+w.reset_after_seconds*1000;
 if(Number.isFinite(reset)&&(reset<=seen||reset>seen+32*DAY))return null;
 return {remaining,reset:Number.isFinite(reset)?reset:null,expired:Number.isFinite(reset)?reset<=now:now-seen>15*60000};
}
export async function parseChosenQuotaFile(file,now=Date.now()){
 if(!file||typeof file.slice!=='function'||!Number.isSafeInteger(file.size)||file.size<1)throw Error('请选择一个有额度事件的本地 JSONL 文件。');
 const offset=Math.max(0,file.size-MAX_BYTES);const raw=await file.slice(offset,file.size).text(),rows=raw.split(/\r?\n/);if(offset)rows.shift();
 let best=null;
 for(const line of rows){
  if(!line.includes('"rate_limits"'))continue;
  let x;try{x=JSON.parse(line.replace(/^\ufeff/,''));}catch{continue;}
  // Only structured token-count events count. Chat, tool output and prompt text cannot set a reading.
  if(x?.type!=='event_msg'||x?.payload?.type!=='token_count')continue;
  const r=x.payload.rate_limits,seen=timestamp(x.timestamp??x.payload.timestamp);
  if(!r||typeof r!=='object'||(r.limit_id&&r.limit_id!=='codex')||!Number.isFinite(seen)||seen<0||seen>now+60000||best&&best.observedAt>=seen)continue;
  const ws=[r.primary_window??r.primary,r.secondary_window??r.secondary];
  const minutes=w=>w?.window_minutes??(typeof w?.limit_window_seconds==='number'?w.limit_window_seconds/60:null);
  const short=windowValue(ws.find(w=>minutes(w)===300),seen,now),week=windowValue(ws.find(w=>minutes(w)===10080),seen,now);
  if(short||week)best={observedAt:seen,fiveHour:short,weekly:week};
 }
 if(!best)throw Error('文件末尾 512 KiB 没有可识别的 Codex 5 小时或 7 天额度事件。');
 return best;
}
export function mountLocalQuotaReference(parent,{parse=parseChosenQuotaFile}={}){
 const box=document.createElement('section');box.className='cw-local-quota-reference';box.hidden=true;
 const choose=document.createElement('button');choose.type='button';choose.className='cw-button';choose.textContent='查看我选择的本机额度记录';choose.style.minHeight='44px';
 const input=document.createElement('input');input.type='file';input.accept='.jsonl,application/jsonl';input.hidden=true;
 const note=document.createElement('p');note.textContent='只在本窗口读取你选定文件的末尾；不上传、不保存，也不据此解除限额。不能确认文件属于当前账号。';
 const status=document.createElement('p');status.setAttribute('role','status');
 const clear=document.createElement('button');clear.type='button';clear.className='cw-button';clear.textContent='清除参考读数';clear.style.minHeight='44px';clear.hidden=true;
 box.append(choose,input,note,status,clear);parent.append(box);
 let allowed=false,seq=0,identity=null;const reset=()=>{seq++;input.value='';status.textContent='';clear.hidden=true;};
 const summary=w=>!w?'未提供':w.expired?'已过期':'剩余 '+w.remaining+'%';
 clear.onclick=reset;choose.onclick=()=>{if(allowed)input.click();};
 input.onchange=async()=>{const f=input.files?.[0];input.value='';if(!allowed||!f)return;const n=++seq;
  try{const r=await parse(f);if(n!==seq||!allowed||!box.isConnected)return;status.textContent='文件内参考 · '+new Date(r.observedAt).toLocaleString()+' · 5 小时：'+summary(r.fiveHour)+'，7 天：'+summary(r.weekly)+'。';clear.hidden=false;}
  catch(e){if(n===seq&&allowed)status.textContent=e.message;}
 };
 return {available(value){if(allowed!==Boolean(value))reset();allowed=Boolean(value);box.hidden=!allowed;},account(value){if(identity!==value){identity=value;reset();}},reset};
}
