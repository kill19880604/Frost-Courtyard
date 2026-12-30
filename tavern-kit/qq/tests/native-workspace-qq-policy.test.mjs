import test from 'node:test';import assert from 'node:assert/strict';import {spawn} from 'node:child_process';import readline from 'node:readline';import {fileURLToPath} from 'node:url';
import {resolvePolicyModel,createDailyBudgetTracker} from '../policy.mjs';
const fixture=fileURLToPath(new URL('./native-workspace-qq-fixture.mjs',import.meta.url));
const policy={enabled:true,reasoningEffort:'max',visionFallback:{source:'agy',model:'fixture-vision',effort:'medium'},quotaFallbacks:[{source:'work',model:'fixture-work',effort:'max'},{source:'deepseek',model:'fixture-deepseek',effort:'none'},{source:'custom',model:'fixture-three',effort:'high'},{source:'agy',model:'fixture-claude',effort:'low'}],dailyImageLimit:3,dailyVoiceLimit:4};
test('ordinary saved QQ policy discloses actual default and candidates before CAS; no model/transport on reopen',async t=>{
 const p=spawn(process.execPath,[fixture,'--policy'],{stdio:['pipe','pipe','pipe'],windowsHide:true});let err='';p.stderr.on('data',x=>err+=x);const lines=readline.createInterface({input:p.stdout})[Symbol.asyncIterator]();
 t.after(async()=>{if(p.exitCode===null){p.stdin.write('stop\n');await Promise.race([new Promise(r=>p.once('exit',r)),new Promise(r=>setTimeout(r,3000))]);if(p.exitCode===null&&p.signalCode===null)p.kill();}});
 async function next(){for(;;){const x=await lines.next();assert.ok(!x.done,err);try{return JSON.parse(x.value);}catch{}}}
 const i=await next(),ask=async x=>{p.stdin.write(x+'\n');return next();},probe=(op,body)=>ask('login-probe '+JSON.stringify({op,body}));
 assert.ok(i.origin);assert.equal((await probe('prepare',{confirmed:true})).status,200);let state;
 for(let n=0;n<40;n++){state=await ask('binding-state');if(state.online)break;await new Promise(r=>setTimeout(r,50));}assert.equal(state.online,true);
 const b={account:state.preferenceAccount,revision:state.revision,kind:'private',target:'20001',character:'A.png',label:'fixture policy',enabled:false,source:'custom',model:'fixture-policy-model',effort:'high',policy};
 const preview=await probe('policy-preview',b);assert.equal(preview.status,200);assert.deepEqual(preview.value.policy,policy);
 assert.deepEqual(preview.value.default,{source:'custom',model:'fixture-policy-model',effort:'high'});assert.deepEqual(preview.value.providers.map(x=>x.source),['custom','agy','work','deepseek','agy']);
 assert.equal((await ask('binding-state')).bindings.length,0);
 assert.equal((await probe('bind',{...b,policyReceipt:preview.value.policyReceipt,policy:{...policy,dailyVoiceLimit:5}})).status,409);
 const saved=await probe('bind',{...b,policyReceipt:preview.value.policyReceipt});assert.equal(saved.status,200,JSON.stringify(saved));assert.equal(saved.value.state.bindings.length,1);const savedBinding=saved.value.state.bindings[0];assert.deepEqual(savedBinding.policy,policy);
 assert.equal((await probe('bind',{...b,policyReceipt:preview.value.policyReceipt})).status,409);
 const reopen=await ask('restart');assert.ok(reopen.origin);state=await ask('binding-state');assert.equal(state.online,false);assert.equal(state.preferenceAccount,b.account);assert.deepEqual(state.bindings[0].policy,policy);
 const stats=await ask('snapshot');assert.equal(stats.transportStarts,1);assert.equal(stats.workerStarts,0);assert.equal(stats.sends,0);assert.deepEqual(stats.modelCalls,[]);
});
test('canonical policy implementation still applies ordered fallback, explicit vision and day cap',async()=>{
 const binding={source:'custom',model:'fixture-policy-model',effort:'high',policy},seen=[];
 const r=await resolvePolicyModel({binding,userText:'请仔细推理',checkCandidate:async c=>{seen.push([c.model,c.effort]);return c.model==='fixture-deepseek'?{available:true}:{available:false,reasonCode:'quota_exceeded'};}});
 assert.deepEqual(seen,[['fixture-policy-model','max'],['fixture-work','max'],['fixture-deepseek','none']]);assert.equal(r.model,'fixture-deepseek');
 const vision=await resolvePolicyModel({binding,hasImages:true,checkCandidate:async c=>c.model===policy.visionFallback.model?{available:true}:{available:false,reasonCode:'image_unsupported'}});assert.equal(vision.model,'fixture-vision');
 let date=new Date(2026,11,30,12).getTime();const tracker=createDailyBudgetTracker({}, {now:()=>date}),budget={account:'10001',bindingId:'fixture',kind:'image',limit:3};
 for(let i=0;i<3;i++){const r=tracker.reserve({...budget,stepKey:String(i)});assert.equal(r.allowed,true);assert.equal(tracker.settle({...budget,date:r.date,token:r.token,success:true}),true);}
 assert.equal(tracker.reserve({...budget,stepKey:'over'}).allowed,false);date=new Date(2026,11,31,12).getTime();assert.equal(tracker.reserve({...budget,stepKey:'next-day'}).allowed,true);
});
