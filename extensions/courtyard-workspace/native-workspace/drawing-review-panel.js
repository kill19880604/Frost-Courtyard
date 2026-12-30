// Native local display of the old format/conflict contract. No automatic
// model request or draft save: every mutation is an explicit clicked action.
const el=(tag,text='')=>{const n=document.createElement(tag);if(text)n.textContent=text;return n;};
const guide={mossyume:'建议 130–190 词','anima-3.8b':'建议 110–175 词（上限 190）','anima-aesthetic':'建议 90–155 词（上限 185）','anima-turbo':'建议 65–125 词（上限 155）','krea2-turbo':'支持白垩光长文（220–2,400 词）','krea2-raw':'支持白垩光长文（240–2,400 词）'};
const words=text=>{const s=String(text||'').replace(/"[^"]*"/g,' quoted_text ').trim();return s?s.split(/\s+/).length:0;};
export function mountNativeDrawingReview({host,api,alive,button,getReview,applyCommand,onRepair,say,markInvalid=()=>{},context=null}){
 const box=el('section');box.className='cw-native-card';(context??box).dataset.nativeDrawingReview='v1';const count=el('p'),status=el('p'),results=el('div');status.setAttribute('role','status');status.dataset.drawingReviewStatus='';results.dataset.drawingReviewResults='';count.setAttribute('aria-label','提示词字数');if(!context)box.append(el('h3','提示词字数、格式与冲突'));box.append(count,status,results);host.append(box);let last=null,seq=0,closed=false,busy=false;
 const current=()=>!closed&&box.isConnected&&alive(),identity=v=>JSON.stringify(v);
 function snapshot(){return getReview();}
 function refreshCounter(){const d=snapshot().draft;count.textContent=words(d.prompt)+' 词 · '+(guide[d.engine]||guide.mossyume);}
 function invalidate(){if(!current())return;let v;try{v=snapshot();refreshCounter();}catch{if(last){last=null;seq++;results.replaceChildren();markInvalid(false);status.textContent='请先完成或取消当前档案编辑，再重新检查。';}return;}if(last&&last.identity!==identity(v)){last=null;seq++;results.replaceChildren();markInvalid(false);status.textContent='草稿或选择已变化，请重新检查提示词。';}}
 const btn=(label,fn)=>button(label,fn);
 const check=btn('检查提示词',async()=>{await checkNow();});box.insertBefore(check,status);
 async function checkNow(){if(busy||!current())return;const v=snapshot(),stamp=identity(v),n=++seq;busy=true;status.textContent='正在用原本地规则检查当前草稿…';
  try{const r=await api('tools-drawing-check',v);if(!current()||n!==seq)return;if(identity(snapshot())!==stamp){last=null;status.textContent='草稿已变化，请重新检查。';return;}
   last={data:r,identity:stamp};count.textContent=r.wordCount+' 词 · '+r.guide;count.toggleAttribute('data-over',r.over===true);markInvalid(r.blocking.length>0);render(r);status.textContent=r.blocking.length?'发现 '+r.blocking.length+' 项阻断问题；未运行生成。':'检查完成；没有启动推理或保存草稿。';return r;
  }catch(e){if(current()&&n===seq){last=null;results.replaceChildren();markInvalid(false);status.textContent=e.message;}}finally{busy=false;}
 }
 function render(r){results.replaceChildren();const used=new Set(r.conflicts.map(c=>c.title+'：'+c.detail));for(const message of [...r.blocking,...r.warnings].filter(x=>!used.has(x)))results.append(el('p',message));
   r.conflicts.forEach((c,i)=>{const card=el('section');card.className='cw-native-card';card.dataset.severity=c.severity;card.append(el('h4',({error:'阻断',warn:'冲突',info:'建议'}[c.severity]||'提醒')+' · '+c.title),el('p',c.detail));for(const a of c.actions||[]){const b=btn(a.label,()=>fix(i,a.id));b.dataset.action=a.id;card.append(b);}results.append(card);});
 }
 async function fix(conflictIndex,actionId){if(busy||!last||!current())return;const input=snapshot(),stamp=identity(input);if(stamp!==last.identity){invalidate();return;}const revision=last.data.reviewRevision;busy=true;
  try{const r=await api('tools-drawing-fix',{...input,reviewRevision:revision,conflictIndex,actionId});if(!current())return;if(identity(snapshot())!==stamp||r.reviewRevision!==revision){last=null;throw Error('当前草稿已变化，未应用。');}
   if(r.command.kind==='repair'){await onRepair({draft:input.draft,reviewRevision:revision,conflictIndex,actionId});status.textContent='已明确提交定点修复，不会覆盖原稿。';return;}
   await applyCommand(r.command);if(!current())return;last=null;refreshCounter();markInvalid(false);status.textContent=r.command.summary||'已明确修改本轮草稿，未保存或执行。';say?.(status.textContent);results.replaceChildren();
  }catch(e){if(current())status.textContent=e.message;}finally{busy=false;}
  if(current()&&actionId!=='rewrite-conflicts')await checkNow();
 }
 try{refreshCounter();}catch{}return {invalidate,check:checkNow,checkButton:check,wordCount:count,dispose(){closed=true;seq++;last=null;}};
}

