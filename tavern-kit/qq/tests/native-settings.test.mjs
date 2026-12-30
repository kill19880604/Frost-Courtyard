import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {createNativeSettings,readNativeSelection} from '../../native-workspace/native-settings.mjs';
const data=()=>({username:'Fixture',extension_settings:{courtyardWorkspace:{unknown:{keep:'frozen'}}},power_user:{context:{story_string:'{{#if original}}preserve{{/if}}'}},oai_settings:{chat_completion_source:'custom',custom_model:'gpt-6.2-sol',custom_url:'https://example.invalid/do-not-disclose?private=true',openai_max_tokens:512,openai_max_context:8192},opaque:['keep',{unknown:true}]});
function fixture(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'frost-native-config-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const f=path.join(dir,'settings.json'),d=data();fs.writeFileSync(f,JSON.stringify(d));return {dir,f,d,service:()=>createNativeSettings({settingsFile:()=>f})};}
test('settings uses exact old keys; only explicit saves write, reopen persists, secrets and other fields never returned',t=>{
 const {f,d,service}=fixture(t),a=service();let s=a('settings-read'),r=s.revision;assert.equal(s.tokenBudget,7680);assert.equal(s.theme,'openai');assert.ok(!JSON.stringify(s).includes('example.invalid'));assert.ok(!JSON.stringify(s).includes('unknown'));
 let next=a('settings-save',{revision:r,section:'connection',patch:{source:'deepseek',modelId:'deepseek-v4-pro',effort:'high'}});assert.equal(next.theme,'deepseek');
 assert.throws(()=>a('settings-save',{revision:r,section:'format',patch:{systemPrompt:'stale'}}),{status:409});
 next=a('settings-save',{revision:next.revision,section:'parameters',patch:{context:16384,output:1024,temperature:0.4,topP:0.85}});assert.equal(next.tokenBudget,15360);assert.deepEqual(next.params,{max_tokens:1024,temperature:0.4,top_p:0.85});
 next=a('settings-save',{revision:next.revision,section:'format',patch:{systemPrompt:'新指令',exampleSeparator:'开始示例',systemTemplate:'{{character}}\\n{{system}}'}});assert.equal(next.systemPrompt,'新指令');assert.equal(next.exampleSeparator,'开始示例');assert.deepEqual(service()('settings-read'),next);
 const out=JSON.parse(fs.readFileSync(f));assert.deepEqual(out.opaque,d.opaque);assert.deepEqual(out.power_user,d.power_user);assert.deepEqual(out.extension_settings.courtyardWorkspace.unknown,d.extension_settings.courtyardWorkspace.unknown);assert.equal(out.oai_settings.custom_url,d.oai_settings.custom_url);
});
test('four themes derive from selected real model id; implicit provider switches/unsafe or unsupported writes refused',t=>{
 const {f,service}=fixture(t),a=service();let s=a('settings-read');
 for(const [source,modelId,effort,theme]of [['custom','gpt-6.2-sol','high','openai'],['deepseek','deepseek-flash','auto','deepseek'],['agy','claude-opus-5.5-high','high','claude'],['agy','gemini-4-pro','auto','gemini']]){
  s=a('settings-save',{revision:s.revision,section:'connection',patch:{source,modelId,effort}});assert.equal(s.modelId,modelId);assert.equal(s.theme,theme);assert.equal(s.effort,effort);assert.deepEqual(readNativeSelection(JSON.parse(fs.readFileSync(f))).params,s.params);
 }
 const before=fs.readFileSync(f);for(const [section,patch]of [['parameters',{context:8192,output:8191}],['parameters',{context:8192,output:1000,temperature:.9}],['format',{systemTemplate:'{{external code}}'}],['connection',{modelId:'__proto__',source:'custom',effort:'auto'}],['connection',{source:'custom',modelId:'gpt-test',custom_url:'https://example.invalid',effort:'auto'}]])assert.throws(()=>a('settings-save',{revision:s.revision,section,patch}),{status:400});
 assert.deepEqual(fs.readFileSync(f),before);
});
test('restore actual legacy AGY model selection and keep unsupported foreign settings intact',t=>{
 const {f,d,service}=fixture(t);d.extension_settings.courtyardWorkspace.agyModel='claude-opus-5.5-max';d.extension_settings.courtyardWorkspace.reasoningByModel={'claude-opus-5.5-max':'max'};fs.writeFileSync(f,JSON.stringify(d));const old=fs.readFileSync(f);const a=service()('settings-read');assert.equal(a.source,'agy');assert.equal(a.modelId,'claude-opus-5.5-max');assert.deepEqual(fs.readFileSync(f),old);
});
test('explicit Work model and effort use native-owned marker, never replace legacy custom or secret settings',t=>{
 const {f,d,service}=fixture(t),a=service();let s=a('settings-read');
 s=a('settings-save',{revision:s.revision,section:'connection',patch:{source:'work',modelId:'gpt-6.2-sol',effort:'high'}});
 assert.equal(s.source,'work');assert.equal(s.modelId,'gpt-6.2-sol');assert.equal(s.effort,'high');assert.equal(s.theme,'openai');
 let native=JSON.parse(fs.readFileSync(f));assert.equal(native.extension_settings.courtyardWorkspace.nativeProviderSource,'work');assert.equal(native.oai_settings.work_model,'gpt-6.2-sol');
 assert.equal(native.oai_settings.custom_url,d.oai_settings.custom_url);assert.equal(native.oai_settings.chat_completion_source,d.oai_settings.chat_completion_source);
 s=a('settings-save',{revision:s.revision,section:'connection',patch:{source:'deepseek',modelId:'deepseek-v4-pro',effort:'medium'}});
 assert.equal(s.source,'deepseek');native=JSON.parse(fs.readFileSync(f));assert.equal(native.extension_settings.courtyardWorkspace.nativeProviderSource,undefined);
});

test('native chat tools are explicit saved narrow permissions, not a model-provided arbitrary capability',t=>{
 const {f,service}=fixture(t),a=service();let s=a('settings-read');assert.deepEqual(s.tools,{webSearch:false,imageMode:'off',voiceMode:'off'});
 s=a('settings-save',{revision:s.revision,section:'parameters',patch:{context:8192,output:512,webSearch:true,imageMode:'preview',voiceMode:'off'}});
 assert.deepEqual(s.tools,{webSearch:true,imageMode:'preview',voiceMode:'off'});
 assert.deepEqual(JSON.parse(fs.readFileSync(f)).extension_settings.courtyardWorkspace.nativeTurnTools,s.tools);
 assert.throws(()=>a('settings-save',{revision:s.revision,section:'parameters',patch:{context:8192,output:512,webSearch:true,imageMode:'shell',voiceMode:'off'}}),{status:400});
 assert.throws(()=>a('settings-save',{revision:s.revision,section:'parameters',patch:{context:8192,output:512,webSearch:'true',imageMode:'off',voiceMode:'off'}}),{status:400});
});


test('old quick search toggle writes only the current original tool bit, preserves media and unknown settings',t=>{
 const {f,d,service}=fixture(t),a=service(),cw=d.extension_settings.courtyardWorkspace;
 cw.nativeTurnTools={webSearch:false,imageMode:'quality',voiceMode:'preview',unknown:{keep:9}};fs.writeFileSync(f,JSON.stringify(d));
 const s=a('settings-read'),next=a('settings-save',{revision:s.revision,section:'searchToggle',patch:{webSearch:true}});
 assert.deepEqual(next.tools,{webSearch:true,imageMode:'quality',voiceMode:'preview'});
 assert.deepEqual(JSON.parse(fs.readFileSync(f)),{...d,extension_settings:{...d.extension_settings,courtyardWorkspace:{...cw,nativeTurnTools:{...cw.nativeTurnTools,webSearch:true}}}});
 assert.throws(()=>a('settings-save',{revision:next.revision,section:'searchToggle',patch:{webSearch:false,imageMode:'off'}}),{status:400});
 const before=fs.readFileSync(f);assert.throws(()=>a('settings-save',{revision:s.revision,section:'searchToggle',patch:{webSearch:false}}),{status:409});assert.deepEqual(fs.readFileSync(f),before);
 const off=service()('settings-save',{revision:next.revision,section:'searchToggle',patch:{webSearch:false}});assert.deepEqual(off.tools,{webSearch:false,imageMode:'quality',voiceMode:'preview'});
});
test('legacy display enums and after-onboarding locale use exact old fields; unknown settings and unrelated account data are preserved',t=>{
 const {f,d,service}=fixture(t),a=service();d.power_user.avatar_style=2;d.power_user.chat_display=1;d.power_user.media_display='gallery';d.extension_settings.courtyardWorkspace.nativeUiLanguage='ja-jp';fs.writeFileSync(f,JSON.stringify(d));
 let s=a('settings-read');assert.equal(s.appearance.avatar_style,2);assert.equal(s.appearance.chat_display,1);assert.equal(s.appearance.media_display,'gallery');assert.equal(s.uiLanguage,'ja-jp');assert.equal(s.uiLanguages.length,18);
 s=a('settings-save',{revision:s.revision,section:'format',patch:{appearance:{avatar_style:1,chat_display:2,media_display:'list'},uiLanguage:'en'}});
 assert.deepEqual(JSON.parse(fs.readFileSync(f)),{...d,power_user:{...d.power_user,avatar_style:1,chat_display:2,media_display:'list'},extension_settings:{...d.extension_settings,courtyardWorkspace:{...d.extension_settings.courtyardWorkspace,nativeUiLanguage:'en'}}});
 const again=service()('settings-read');assert.equal(again.uiLanguage,'en');assert.equal(again.appearance.avatar_style,1);const before=fs.readFileSync(f);
 for(const patch of [{uiLanguage:'../private'},{appearance:{avatar_style:'1'}},{appearance:{chat_display:9}},{appearance:{media_display:'arbitrary'}}])assert.throws(()=>a('settings-save',{revision:again.revision,section:'format',patch}),{status:400});
 assert.deepEqual(fs.readFileSync(f),before);
});
