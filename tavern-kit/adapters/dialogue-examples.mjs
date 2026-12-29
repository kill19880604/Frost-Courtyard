// OpenAI chat-completion dialogue examples, implemented against the pinned ST 1.19 behavior.
// No ST runtime, object files, browser globals, tokenizer fallback, credential access, or model calls.
import {isDeepStrictEqual} from 'node:util';
import {validateScope} from '../core/contracts.mjs';
const reject=m=>Object.assign(Error(m),{code:'unsupported_examples_profile',statusCode:422});
const check=(v,m)=>{if(!v)throw reject(m)};
const string=v=>typeof v==='string'&&v.length<=1024*1024;
function blocks(value){
 if(!value||value==='<START>')return [];
 if(!value.startsWith('<START>'))value='<START>\n'+value.trim();
 return value.split(/<START>/gi).slice(1).map(x=>'<START>\n'+x.trim()+'\n');
}
function turns(block,names,group){
 const lines=block.replace(/<START>/i,'{Example Dialogue:}').replace(/\r/g,'').split('\n').slice(1),out=[],team=group.map(n=>n+':');
 let user=false,bot=false,speaker=names.char,parts=[];
 function flush(n,who){let content=parts.join('\n').replace(n+':','').trim();if(names.isGroup)content=n+': '+content;out.push({role:'system',content,name:who});parts=[];}
 for(const line of lines){
  if(line.startsWith(names.user+':')){user=true;if(bot)flush(speaker,'example_assistant');bot=false;}
  else if(line.startsWith(names.char+':')||team.some(s=>line.startsWith(s))){if(!line.startsWith(names.char+':')&&team.length)speaker=line.split(':')[0];bot=true;if(user)flush(names.user,'example_user');user=false;}
  parts.push(line);
 }
 if(user)flush(names.user,'example_user');else if(bot)flush(speaker,'example_assistant');
 return out;
}
export async function assembleChatCompletionExamples(profile,{names,scope,modelId,loreExamples=[],substitute,countExampleTokens,signal}={}){
 check(profile&&profile.version===1&&profile.format==='st-1.19-openai'&&typeof profile.dialogueMarkerEnabled==='boolean','未确认示例所在的对话模板。');
 if(!scope||!profile.scope||!isDeepStrictEqual(validateScope(profile.scope),validateScope(scope)))throw Object.assign(Error('示例资料不属于当前账号与会话。'),{code:'scope_mismatch',statusCode:403});
 const allowed=new Set(['scope','version','format','dialogueMarkerEnabled','characterExamples','newChatSeparator','groupNames','isGroup','availableExampleTokens']);
 check(!Object.keys(profile).some(k=>!allowed.has(k)),'未知示例模板选项需要冻结兼容路径。');
 if(!profile.dialogueMarkerEnabled)return [];
 check(string(profile.characterExamples)&&string(profile.newChatSeparator)&&typeof profile.isGroup==='boolean'&&Array.isArray(profile.groupNames)&&profile.groupNames.length<=300&&profile.groupNames.every(n=>string(n)&&n.length&&n.length<=200),'示例角色或输入无效。');
 check(typeof names?.user==='string'&&names.user&&typeof names?.char==='string'&&names.char&&!/[\r\n]/.test(names.user+names.char),'示例必须使用相同作用域的角色名与用户名。');
 check(typeof substitute==='function'&&typeof countExampleTokens==='function'&&modelId&&Number.isSafeInteger(profile.availableExampleTokens)&&profile.availableExampleTokens>=0,'需要当前模型的消息计数器和该模板的真实剩余示例预算。');
 check(Array.isArray(loreExamples)&&loreExamples.length<=10000,'世界书示例无效。');
 let total=profile.characterExamples.length+profile.newChatSeparator.length;
 const rawBlocks=blocks(substitute(profile.characterExamples).replace(/\r/g,''));
 for(const item of loreExamples){check(item&&[0,1].includes(item.position)&&string(item.content),'未知的世界书示例位置或内容。');if(!item.content)continue;total+=item.content.length;check(total<=2*1024*1024,'示例资料过大，未发送。');const add=blocks(substitute(item.content).replace(/\r/g,''));if(item.position===0)rawBlocks.unshift(...add);else rawBlocks.push(...add);}
 const sep=substitute(profile.newChatSeparator);let left=profile.availableExampleTokens;const result=[];
 for(const block of rawBlocks){signal?.throwIfAborted();const group=[{role:'system',content:sep},...turns(block,{...names,isGroup:profile.isGroup},profile.groupNames)];
  const costs=[];for(const msg of group){signal?.throwIfAborted();const n=msg.content||msg.name?await countExampleTokens({...msg},{modelId}):0;check(Number.isSafeInteger(n)&&n>=0,'所选模型不能为这个示例计算 token。');costs.push(n);}
  if(costs.reduce((a,b)=>a+b,0)>left)break;
  for(const [i,msg] of group.entries()){if(msg.content){result.push(msg);left-=costs[i];}}
 }
 return result;
}
