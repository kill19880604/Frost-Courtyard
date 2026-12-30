// Frozen ST v1.19 explicit persona and in-chat Author's Note planning from the current Web account.
// Reference: public/scripts/personas.js positions; script.js addPersonaDescriptionExtensionPrompt;
// public/scripts/authors-note.js setFloatingPrompt. No data writes, plugin execution, or other account read.
import {resolveCanonicalRelativeMain} from '../adapters/frozen-prompt-relative-1_19/index.mjs';
const fail=m=>Object.assign(Error(m),{status:422,statusCode:422,code:'native-persona-note'});
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const content=(v,max=131072)=>typeof v==='string'&&v.length<=max&&!v.includes('\0');
const integer=(v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
const roles=['system','user','assistant'];
export function resolveNativePersonaNote({persona,meta={},settings={},roleId,userMessages,roleMain}={}){
 if(!object(persona)||!object(persona.values)||!object(meta)||!integer(userMessages,0,10000000)||typeof roleId!=='string'||!/\.png$/i.test(roleId))throw fail('当前人设/作者注原始作用域无效。');
 const {description='',position=0,depth=2,role=0}=persona.values;
 if(!content(description)||![0,1,2,3,4,9].includes(position))throw fail('当前人设位置或内容未取得旧版语义核对。');
 const profile={personaScanDescription:description};
 // Deprecated AFTER_CHAR (1) is migrated to IN_PROMPT by the pinned ST UI; preserve
 // bytes and consume the same effective position here without writing old settings.
 if(position===0||position===1)profile.persona={description};
 if(position===4&&description){
  if(!integer(depth,0,9999)||!integer(role,0,2))throw fail('当前人设聊天深度或角色无效。');
  profile.personaDepth={content:description,depth,role:roles[role]};
 }
 const x=settings.extension_settings?.note??{};
 if(!object(x))throw fail('旧作者注设置不是已知对象，未请求模型。');
 let note=meta.note_prompt??x.default??'',interval=meta.note_interval??x.defaultInterval??1,
   notePosition=meta.note_position??x.defaultPosition??1,noteDepth=meta.note_depth??x.defaultDepth??4,noteRole=meta.note_role??x.defaultRole??0;
 if(!content(note)||!integer(interval,0,1000000)||![-1,0,1,2].includes(notePosition)||!integer(noteDepth,0,10000)||!integer(noteRole,0,2))throw fail('旧作者注的间隔、位置或角色无效。');
 if(interval===0||userMessages===0&&interval!==1||interval!==1&&userMessages%interval!==0)return profile;
 if(x.chara!==undefined){
  if(!Array.isArray(x.chara)||x.chara.length>4096)throw fail('旧角色作者注索引格式未核对。');
  const matches=x.chara.filter(e=>e?.name===roleId.slice(0,-4));
  if(matches.length>1)throw fail('当前角色有多个旧作者注定义。');
  const c=matches[0];if(c?.useChara===true){
   if(!content(c.prompt)||![0,1,2].includes(c.position??0))throw fail('当前角色作者注内容或位置无效。');
   note=c.position===1?c.prompt+'\n'+note:c.position===2?note+'\n'+c.prompt:c.prompt;
  }
 }
 const personaAN=(position===2||position===3)&&description?description:'';
 if(notePosition===-1)return profile;
 const relativeMain=notePosition===1?null:resolveCanonicalRelativeMain({settings:settings.oai_settings??{},position:notePosition,template:settings.extension_settings?.courtyardWorkspace?.nativeFormattingV1?.systemTemplate,roleMain});
 profile.authorNote={content:note,depth:noteDepth,role:noteRole,...(relativeMain?{relativeMain}:{}),...(personaAN?{personaPosition:position===2?'top':'bottom',personaContent:personaAN}:{})};
 if(x.allowWIScan===true&&note)profile.authorNoteScan=note;
 return profile;
}
