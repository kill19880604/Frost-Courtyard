import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';import {setTimeout as wait} from 'node:timers/promises';
import {createFixture,startFixture} from './native-workspace-fixture.mjs';
import {createNativeTools} from '../../native-workspace/tools.mjs';
import {readNativeDrawingModelCatalog} from '../../native-workspace/native-drawing-model-catalog.mjs';
import {legacyDrawingState,safeDrawingAssetName} from '../../../extensions/courtyard-workspace/drawing-preferences.js';
import {DRAWING_ENGINES} from '../../drawing/workflow.mjs';
import {remapAspectForEngine,getDrawingAspects} from '../../../extensions/courtyard-workspace/drawing-motifs.js';
const legacy={pipelineRev:7,engine:'anima-turbo',width:'832',height:'1216',steps:'10',cfg:'1',sampler:'euler',scheduler:'simple',seed:'42',model:'anima-turbo-v1.1.safetensors',device:'cpu',anima2bDevice:'default',negativePrompt:'原来快速负词',negativeByEngine:{'anima-aesthetic':'原精画负词',mossyume:'原Moss负词','anima-turbo':'原来快速负词'},unknown:'原值留存'};
const models=['diffusion_models/MossYume_v01_int8_convrot.safetensors','diffusion_models/anima-turbo-v1.1.safetensors','diffusion_models/anima-aesthetic-v1.1.safetensors','diffusion_models/krea2_turbo_int8_convrot.safetensors','diffusion_models/krea2_raw_int8_convrot.safetensors','diffusion_models/krea2_turbo_raw_ambiguous.safetensors','diffusion_models/krea2_custom.safetensors','text_encoders/qwen3.5_9b_bf16.safetensors','text_encoders/qwen3vl_4b_fp8_scaled.safetensors','text_encoders/qwen_3_06b_base.safetensors','vae/qwen_image_vae.safetensors','vae/flux2-vae.safetensors'];
function setup(f){const file=path.join(f.web,'settings.json'),settings=JSON.parse(fs.readFileSync(file));settings.extension_settings={courtyardDrawing:structuredClone(legacy),unrelated:{keep:'原其他扩展'}};fs.writeFileSync(file,JSON.stringify(settings));const root=path.join(f.storage,'Models','Image');for(const n of models){const p=path.join(root,n);fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,'synthetic filename fixture, not model payload');}return{file,root,paths:{storageRoot:f.storage,webDataDir:f.web,comfyModelsDir:root,managed:true,managedProfile:'synthetic',desktopTopology:'native-no-st'}};}
test('original legacy drawing prefs read-only once, native draft CAS cross-engine prefs & existing native draft precedence, explicit Krea CPU compilation',async t=>{
 const f=createFixture({write:true});t.after(f.cleanup);const {file,paths}=setup(f),old=fs.readFileSync(file),opts={paths,settingsFile:()=>file};let run=createNativeTools(opts),state=await run('tools-state',{}),first=state.drafts.image;
 assert.equal(first.origin,'legacy-account-read-only');assert.equal(first.recipe.engine,'anima-turbo');assert.equal(first.recipe.seed,42);assert.equal(first.recipe.device,'default');assert.equal(first.recipe.negativePrompt,'原来快速负词');assert.equal(first.preferences.negativeByEngine['anima-aesthetic'],'原精画负词');assert.equal(first.preferences.anima2bDevice,'default');
 assert.deepEqual(fs.readFileSync(file),old);assert.equal(fs.existsSync(path.join(f.web,'frost-tools-v1')),false);
 const prefs={negativeByEngine:{...first.preferences.negativeByEngine,'anima-aesthetic':'新精画负词'},anima2bDevice:'cpu'};
 const recipe={...first.recipe,engine:'anima-aesthetic',model:'anima-aesthetic-v1.1.safetensors',steps:32,cfg:4,sampler:'er_sde',scheduler:'beta',negativePrompt:'新精画负词',device:'cpu'};
 const saved=await run('tools-draft',{kind:'image',recipe,revision:'missing',preferences:prefs});assert.deepEqual(saved.preferences,prefs);assert.deepEqual(fs.readFileSync(file),old);
 await assert.rejects(run('tools-draft',{kind:'image',recipe,revision:'missing',preferences:prefs}),{status:409});
 await assert.rejects(run('tools-draft',{kind:'image',recipe,revision:saved.revision,preferences:{negativeByEngine:{'unknown-lane':'bad'}}}),{status:400});await assert.rejects(run('tools-draft',{kind:'voice',recipe:{mode:'preview',text:'x',speed:1},revision:'missing',preferences:prefs}),{status:400});
 for(const name of ['../unknown.safetensors','C:\\outside.safetensors','CON.safetensors','nested//x.safetensors','name\u0001.safetensors']){assert.equal(safeDrawingAssetName(name),false);await assert.rejects(run('tools-draft',{kind:'image',recipe:{...recipe,model:name},revision:saved.revision,preferences:prefs}),{status:400});}
 assert.equal(safeDrawingAssetName('nested/anima-aesthetic-v1.1.safetensors'),true);
 // A concurrent explicit legacy preference change (fixture only) cannot
 // displace the already saved Native draft on a fresh service.
 const copy=JSON.parse(old);copy.extension_settings.courtyardDrawing.negativePrompt='外部旧设置修改';copy.extension_settings.courtyardDrawing.anima2bDevice='default';fs.writeFileSync(file,JSON.stringify(copy));const changed=fs.readFileSync(file);
 run=createNativeTools(opts);state=await run('tools-state',{});assert.equal(state.drafts.image.origin,'native-draft');assert.deepEqual(state.drafts.image.recipe,recipe);assert.deepEqual(state.drafts.image.preferences,prefs);assert.deepEqual(fs.readFileSync(file),changed);
 const id=randomUUID(),k={engine:'krea2-turbo',width:832,height:1248,prompt:'synthetic neutral scene',seed:8,model:'krea2_turbo_int8_convrot.safetensors',encoder:'qwen3vl_4b_fp8_scaled.safetensors',vae:'qwen_image_vae.safetensors',device:'cpu'};
 await run('tools-run',{kind:'image',mode:'prepare',recipe:k,requestId:id});let result;for(let i=0;i<50;i++){const j=(await run('tools-state',{})).recent.find(x=>x.id===id);if(j?.status==='done'){result=(await run('tools-result',{requestId:id})).result;break;}await wait(40);}
 assert.ok(result);assert.equal(result.inference,false);assert.ok(Object.values(result.payload.workflow).some(n=>n.class_type==='UNETLoader'&&n.inputs.unet_name===k.model));assert.deepEqual(fs.readFileSync(file),changed);
 assert.deepEqual(remapAspectForEngine(832,1216,'krea2-turbo'),{width:832,height:1248,orientation:'portrait'});assert.deepEqual(remapAspectForEngine(832,1248,'anima-turbo'),{width:832,height:1216,orientation:'portrait'});assert.equal(getDrawingAspects('mossyume').length,5);
});
test('managed image catalog metadata only; Krea raw/turbo exact incompatible and ambiguous excluded, ordinary nested names, original model payload unchanged',t=>{
 const f=createFixture({write:true});t.after(f.cleanup);const {paths,root}=setup(f),counts=Object.fromEntries(models.map(n=>[n,fs.readFileSync(path.join(root,n))]));
 const source=path.join(f.base,'outside-model-fixture.safetensors');fs.writeFileSync(source,'synthetic other data');const linked=path.join(root,'diffusion_models','krea2_turbo_linked.safetensors');fs.linkSync(source,linked);
 const c=readNativeDrawingModelCatalog(paths);assert.equal(c.available,true);assert.equal(c.partial,true);assert.equal(c.engineStarted,false);assert.equal(c.source,'managed-filenames-only');
 const names=id=>c.engines[id].model.map(x=>x.name);
 assert.ok(names('krea2-turbo').includes('krea2_turbo_int8_convrot.safetensors'));assert.ok(!names('krea2-turbo').includes('krea2_raw_int8_convrot.safetensors'));assert.ok(names('krea2-raw').includes('krea2_raw_int8_convrot.safetensors'));assert.ok(!names('krea2-raw').includes('krea2_turbo_int8_convrot.safetensors'));
 for(const id of ['krea2-turbo','krea2-raw']){assert.ok(!names(id).some(n=>/ambiguous|linked/.test(n)));assert.equal(c.engines[id].model.find(x=>x.name==='krea2_custom.safetensors').variant,'unclassified');}
 assert.equal(c.engines.mossyume.model.find(x=>x.name.includes('MossYume')).registered,true);assert.equal(c.engines['anima-turbo'].encoder[0].name,'qwen_3_06b_base.safetensors');
 for(const n of models)assert.deepEqual(fs.readFileSync(path.join(root,n)),counts[n]);assert.equal(fs.readFileSync(source,'utf8'),'synthetic other data');assert.equal(readNativeDrawingModelCatalog({...paths,comfyModelsDir:f.base}).available,false);
});
test('legacy absent current native default, old migrated prefs never mutate input, explicit empty negative remains valid independent override',()=>{
 const raw={extension_settings:{courtyardDrawing:{pipelineRev:7,engine:'mossyume',negativePrompt:'',negativeByEngine:{'anima-turbo':''}}}},before=JSON.stringify(raw),state=legacyDrawingState(raw);
 assert.equal(state.recipe.negativePrompt,'');assert.equal(state.preferences.negativeByEngine.mossyume,'');assert.equal(state.preferences.negativeByEngine['anima-turbo'],undefined);assert.equal(JSON.stringify(raw),before);assert.equal(legacyDrawingState({}).recipe.engine,'anima-aesthetic');assert.notEqual(DRAWING_ENGINES.mossyume.negativePrompt,'');
});
