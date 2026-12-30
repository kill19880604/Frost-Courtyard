// SPDX-License-Identifier: AGPL-3.0-only
// Focused source extraction of SillyTavern 1.19 OpenAI prompt positioning.
// See NOTICE.md and LICENSE. No DOM, mutable PromptManager, runtime or network.
const extension_prompt_types={NONE:-1,IN_PROMPT:0,IN_CHAT:1,BEFORE_PROMPT:2};
const extension_prompt_roles={SYSTEM:0,USER:1,ASSISTANT:2};
// Exact upstream openai.js getPromptPosition, getPromptRole declarations.
export function getPromptPosition(position) {
    if (position == extension_prompt_types.BEFORE_PROMPT) {
        return 'start';
    }

    if (position == extension_prompt_types.IN_PROMPT) {
        return 'end';
    }

    return false;
}
export function getPromptRole(role) {
    switch (role) {
        case extension_prompt_roles.SYSTEM:
            return 'system';
        case extension_prompt_roles.USER:
            return 'user';
        case extension_prompt_roles.ASSISTANT:
            return 'assistant';
        default:
            return 'system';
    }
}
// Exact upstream PromptManager.getPromptOrderForCharacter body; explicit DTO.
function getPromptOrderForCharacter(character) {
    return !character ? [] : (this.serviceSettings.prompt_order.find(list => String(list.character_id) === String(character.id))?.order ?? []);
}
// Upstream PromptManager.js canonical default entries.
export const promptManagerDefaultPromptOrder = [
    {'identifier':'main','enabled':true},
    {'identifier':'worldInfoBefore','enabled':true},
    {'identifier':'personaDescription','enabled':true},
    {'identifier':'charDescription','enabled':true},
    {'identifier':'charPersonality','enabled':true},
    {'identifier':'scenario','enabled':true},
    {'identifier':'enhanceDefinitions','enabled':false},
    {'identifier':'nsfw','enabled':true},
    {'identifier':'worldInfoAfter','enabled':true},
    {'identifier':'dialogueExamples','enabled':true},
    {'identifier':'chatHistory','enabled':true},
    {'identifier':'jailbreak','enabled':true},
];
const upstreamMain='Write {{char}}\'s next reply in a fictional chat between {{charIfNotGroup}} and {{user}}.';
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const err=m=>Object.assign(Error(m),{code:'native-relative-main',status:422,statusCode:422});
const check=(v,m)=>{if(!v)throw err(m);};
const text=v=>typeof v==='string'&&v.length<=131072&&!v.includes('\0');
// Solo branch of public/script.js getGroupValue, explicit authenticated name.
export function soloCharIfNotGroup(name2){return name2;}
// Source-adapted ChatCompletion.insert start/end branch, with explicit collection
// and compiler's own actual wire token budget. No ST message classes needed.
export function injectIntoMain(collection,message,position){
 check(Array.isArray(collection)&&object(message)&&typeof message.content==='string'&&['system','user','assistant'].includes(message.role)&&['start','end'].includes(position),'相对作者注缺少可核对的主提示集合。');
 if(message.content){
  if('start'===position)collection.unshift(message);
  else if('end'===position)collection.push(message);
 }
 return collection;
}
function canonicalOrder(settings){
 const raw=settings.prompt_order??[];
 check(Array.isArray(raw)&&raw.length<=4096&&raw.every(object),'旧 PromptManager 顺序不是可核对对象。');
 const roots=raw.filter(x=>String(x.character_id)==='100001');check(roots.length<=1,'旧全局 PromptManager 存在多个主顺序。');
 if(roots.length&&roots[0].order!==undefined)check(Array.isArray(roots[0].order),'旧全局顺序的 order 字段无效。');
 const stored=getPromptOrderForCharacter.call({serviceSettings:{...settings,prompt_order:raw}},{id:100001});
 const order=stored.length?stored:promptManagerDefaultPromptOrder;
 check(order.length===promptManagerDefaultPromptOrder.length&&order.every((x,i)=>object(x)&&x.identifier===promptManagerDefaultPromptOrder[i].identifier&&typeof x.enabled==='boolean'&&(i===0||x.enabled===promptManagerDefaultPromptOrder[i].enabled)),'旧 PromptManager 不是官方固定顺序或其他项被自定义；未猜测主提示位置。');
 return order;
}
function canonicalMain(settings,order,roleMain){
 const entries=settings.prompts??[];
 check(Array.isArray(entries)&&entries.length<=4096&&entries.every(object),'旧 PromptManager prompts 结构未核对。');
 const active=new Set(order.filter(x=>x.enabled||x.identifier==='main').map(x=>x.identifier));
 for(const id of active){
  const rows=entries.filter(x=>x.identifier===id);check(rows.length<=1,'旧 PromptManager 同一生效标识有多份记录。');
  const p=rows[0];if(!p)continue;
  check((p.injection_position??0)===0&&(!p.injection_trigger||Array.isArray(p.injection_trigger)&&!p.injection_trigger.length),'旧 PromptManager 含绝对位置或代际触发；当前不移动其顺序。');
  if(id==='main')check((p.role??'system')==='system'&&p.system_prompt!==false&&p.marker!==true,'旧 main 不是标准 system 主提示。');
  else {
   check(p.role==null||p.role==='system','旧标准提示存在自定义角色顺序，未重排。');
   if(id==='nsfw'||id==='jailbreak')check(!p.content,'旧辅助或尾部提示非空，当前不能精确还原额外配置。');
  }
 }
 const main=entries.find(x=>x.identifier==='main'),legacyMain=main?.content??settings.main;
 if(legacyMain!==undefined)check(text(legacyMain),'旧主提示不是可核对文本。');
 const nativeMain=settings.main_prompt;
 if(nativeMain!==undefined)check(text(nativeMain),'原生主提示不是可核对文本。');
 check(legacyMain===undefined||nativeMain===undefined||legacyMain===nativeMain,'旧 PromptManager 主提示与已保存原生主提示不同；需先明确采用哪一份，不会自行替换。');
 const raw=nativeMain??legacyMain??upstreamMain;
 check(!roleMain,'当前角色另有旧 main override；未将角色系统提示重复或伪装成另一个主提示。');
 return {mainText:order[0].enabled?raw:'',mainEnabled:order[0].enabled,mainSource:nativeMain!==undefined?'native-explicit':legacyMain!==undefined?'legacy-explicit':'upstream-default'};
}
function canonicalTemplate(template){
 if(template===undefined||template===null||template==='')return {mode:'legacy-canonical'};
 check(text(template),'原生系统模板不是可核对文本。');
 const matches=[...template.matchAll(/\{\{\s*system\s*\}\}/gi)];
 check(matches.length===1,'系统模板的主提示占位符缺失或重复，无法确定旧相对位置。');
 const m=matches[0],i=m.index,end=i+m[0].length,before=template.slice(0,i),after=template.slice(end);
 check((!before.length||/\n[ \t]*$/.test(before))&&(!after.length||/^[ \t]*\r?\n/.test(after)),'{{system}} 必须独立占一行，才可在不重写其它内容时确定作者注位置。');
 return {mode:'native-template',templateBefore:before,templateAfter:after};
}
export function resolveCanonicalRelativeMain({settings,position,template,roleMain}={}){
 check(object(settings)&&[0,2].includes(position),'作者注相对主提示位置无效。');
 check(settings.squash_system_messages!==true,'旧 PromptManager 开启了 system 合并，当前不冒充该输出顺序。');
 const order=canonicalOrder(settings),main=canonicalMain(settings,order,roleMain),placement=getPromptPosition(position);
 return {...main,...canonicalTemplate(template),placement};
}
