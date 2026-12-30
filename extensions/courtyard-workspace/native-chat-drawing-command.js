import {parseImageRequest} from './image-requests.js';
import {chatImageMode,CHAT_IMAGES} from './media-profiles.js';
// Only the explicitly retained old Frost controls, never arbitrary ST script.
export function parseNativeChatDrawingCommand(value){
 if(typeof value!=='string')return null;const text=value.trim();
 if(/^\/icw(?:\s|$)/i.test(text)){const m=/^\/icw\s+(anima-(?:preview|quality)\.json)$/i.exec(text);return m?{kind:'mode',mode:chatImageMode(m[1].toLowerCase())}:{kind:'invalid'};}
 if(/^\/sd(?:\s|$)/i.test(text)){const m=/^\/sd\s+(last|you|face|background)$/i.exec(text);return m?{kind:'draw',target:m[1].toLowerCase(),natural:false}:{kind:'invalid'};}
 const old=parseImageRequest(text);return old?{kind:'draw',target:'last',natural:true,description:old.text,...(old.mode?{mode:old.mode}:{})}:null;
}
export const nativeChatImageEngine=mode=>CHAT_IMAGES[mode]?.engine;
export function nativeChatDrawingDescription(command,{role,rows}){
 const subject=({last:'为当前对话中最近的场景配图',you:'绘制当前选定角色的肖像',face:'绘制当前选定角色的面部特写',background:'绘制当前场景背景，画面不包含人物'})[command.target];
 const recent=rows.slice(1).filter(r=>typeof r?.mes==='string'&&r.is_system!==true&&typeof r.is_user==='boolean'&&r.mes.trim()).slice(-8).map(r=>(r.is_user?'用户：':'角色：')+r.mes.slice(0,800)).join('\n');
 return [subject,command.natural?command.description.slice(0,1800):'',role?.name?'当前选定角色：'+String(role.name).slice(0,120):'',role?.description?'角色原设：'+String(role.description).slice(0,1000):'',recent?'仅当前会话最近场景：\n'+recent:''].filter(Boolean).join('\n').slice(0,10000);
}
