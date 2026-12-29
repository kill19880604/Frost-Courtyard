// Sealed synthetic native profile only: real local files and canonical agent
// receipts, never public search or a physical GPU/voice engine.
import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';
import {fixtureTile,silentFixture} from './tools.mjs';
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
export function createSyntheticWebAgentExecutors({source,storageRoot}){
 function put(type,bytes){const folder=type==='image'?'images':'files',expected=path.join(storageRoot,'Library',type==='image'?'Images':'Audio','Web'),actual=path.join(source,'user',folder);
  if(!same(fs.realpathSync.native(actual),expected)||!same(fs.realpathSync.native(expected),expected)||!fs.lstatSync(expected).isDirectory())throw Error('合成媒体路径未获批准。');
  const name='agent-'+randomUUID()+(type==='image'?'.png':'.wav');fs.writeFileSync(path.join(expected,name),bytes,{flag:'wx'});return {artifact:{type,url:'/user/'+folder+'/'+name,title:'合成工具回执（实际本机文件，不是生成模型）'}};}
 function check(ctx,signal){signal?.throwIfAborted();if(ctx.channel!=='web')throw Error('合成工具只能用于独立 Web 资料。');}
 return {async search(args,ctx,{signal}={}){check(ctx,signal);if(args.requiresLogin||args.url!==null)throw Error('合成仅测试公开关键词。');return {provider:'exa',sources:[{title:'合成公开资料（未实际联网）',url:'https://example.invalid/frost-fixture',text:'用于验收实际工具计划回执的本机合成资料。'}]};},
 async image(args,ctx,{signal}={}){check(ctx,signal);return put('image',fixtureTile(Number(args.seed)||12));},
 async speech(args,ctx,{signal}={}){check(ctx,signal);return put('audio',silentFixture());}};
}
