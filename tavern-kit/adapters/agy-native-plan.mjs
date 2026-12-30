// ACP has systemPrompt.append and user content blocks, not arbitrary chat-completion roles.
// This bounded mapping is opt-in; non-leading system/depth, prior media or unknown roles
// require the original AGY compatibility path and are never silently flattened.
const bad=message=>Object.assign(Error(message),{code:'unsupported_critic',statusCode:422});
export function encodeNativeAgyPlan(messages) {
 if(!Array.isArray(messages)||!messages.length||messages.length>20000)throw bad('ACP 独立提示方案为空或超限。');
 const leading=[],prior=[];let historyStarted=false,latest;
 for(let i=0;i<messages.length;i++){
  const m=messages[i];if(!m||Object.keys(m).some(k=>!['role','content','name'].includes(k)))throw bad('ACP 尚未验证这些消息字段。');
  if(m.role==='system'){
   if(historyStarted||typeof m.content!=='string'||(m.name && !['example_user','example_assistant'].includes(m.name)))throw bad('ACP 尚不支持此深度或角色系统消息。');
   leading.push(m.name?`[${m.name}] ${m.content}`:m.content);
  }else{
   historyStarted=true;
   if(i===messages.length-1&&m.role==='user'){if(m.name)throw bad('ACP 本轮发送者应由已绑定资料确定。');latest=m.content;continue;}
   if(!['user','assistant'].includes(m.role)||typeof m.content!=='string')throw bad('ACP 历史多媒体或其他角色尚未有等价视图。');
   prior.push({role:m.role,...(m.name?{name:m.name}:{}),content:m.content});
  }
 }
 const current=typeof latest==='string'?[{type:'text',text:latest}]:Array.isArray(latest)?latest.map(p=>{
  if(p?.type==='text'&&typeof p.text==='string'&&Object.keys(p).every(k=>['type','text'].includes(k)))return {type:'text',text:p.text};
  const match=p?.type==='image_url' && Object.keys(p).every(k=>['type','image_url'].includes(k)) && Object.keys(p.image_url||{}).every(k=>k==='url') && typeof p.image_url?.url==='string' && /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/.exec(p.image_url.url);
  if(match)return {type:'image',mimeType:match[1],data:match[2]};
  throw bad('ACP 独立提示仅接受已核验的有序本地图文，未尝试读取外部地址。');
 }):null;
 if(!current?.length||!current.some(x=>x.type==='image'||x.text?.trim()))throw bad('ACP 本轮消息为空。');
 return {systemPrompt:leading.join('\n\n'),prior:JSON.stringify(prior),current};
}


// ACP has no arbitrary role array. This explicitly owned wire format marks
// order, separates host instruction slots from historical user/assistant data,
// and sends actual historical image blocks, not base64 descriptions or URLs.
export function encodeOwnedAgyPlan(messages,currentMessageIndex){
 if(!Array.isArray(messages)||!messages.length||messages.length>20000||!Number.isInteger(currentMessageIndex)||messages[currentMessageIndex]?.role!=='user')throw bad('本次用户输入的原生顺序边界未知。');
 const system=[],prior=[],priorMedia=[];
 for(const [i,m] of messages.entries()){
  if(!m||Object.keys(m).some(k=>!['role','content','name'].includes(k))||m.name!=null&&(typeof m.name!=='string'||m.name.length>256))throw bad('ACP 收到未核验消息字段。');
  if(i===currentMessageIndex)continue;
  if(m.role==='system'||m.role==='developer'){
   if(typeof m.content!=='string')throw bad('ACP 系统层必须为文字。');
   system.push({index:i,role:m.role,...(m.name?{name:m.name}:{}),text:m.content});continue;
  }
  if(!['user','assistant'].includes(m.role))throw bad('ACP 原生顺序不支持此角色。');
  if(typeof m.content==='string'){prior.push({index:i,role:m.role,...(m.name?{name:m.name}:{}),content:m.content});continue;}
  if(m.role!=='user')throw bad('助手历史中的未知多模态类型不能当用户附件。');
  const parts=encodeNativeAgyPlan([{role:'user',content:m.content}]).current;
  prior.push({index:i,role:'user',content:parts.map(p=>{if(p.type==='text')return {text:p.text};const id='history-image-'+priorMedia.length;priorMedia.push({id,block:p});return {image:id};})});
 }
 const current=encodeNativeAgyPlan([{role:'user',content:messages[currentMessageIndex].content}]).current;
 // An owned system transport is independent of the old chat-completions wire;
 // timing/depth is explicit even when ACP accepts only a system appendix.
 return {systemPrompt:'本机原生消息顺序；下列仅为已绑定角色、世界书、示例与上下文设置。当前用户消息序号 '+currentMessageIndex+'。\n'+JSON.stringify(system),
  prior:JSON.stringify(prior),priorMedia,current};
}
