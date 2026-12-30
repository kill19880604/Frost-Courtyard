import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createWorldbookRepository,worldbookTemplate} from '../../core/worldbook-repository.mjs';
import {createWorldbookService} from '../../core/worldbook-service.mjs';
import {withSessionLock} from '../../core/session-repository.mjs';
import {loadBoundWorldbookEntries} from '../../core/worldbook-bindings.mjs';
import {evaluateFrozenWorldInfo} from '../../adapters/frozen-lore-1_19/index.mjs';

const raw='\ufeff{\r\n "future": {"big":900719925474099312345, "repeat":1, "repeat":2},\r\n "entries": {"2":{"uid":2,"comment":"初始","content":"原文","key":["foo,bar","/a\\\\b/"],"keysecondary":["次"],"disable":false,"order":23,"groupWeight":77,"future":{"precise":123456789012345678901}}, "5":{"uid":5,"comment":"另一个","content":"保留","key":[],"keysecondary":[],"disable":true,"opaque":{"id":55555555555555555555555}}},\r\n "originalData":{"entries":[{"id":2,"uid":2,"keys":["foo,bar","/a\\\\b/"],"secondary_keys":["次"],"content":"原文","enabled":true,"comment":"初始","extensions":{"group_weight":77,"future":98765432109876543210}},{"id":0,"content":"旧孤立镜像"}],"future":"stay"}\r\n}\r\n';
function fixture(t){
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'cw-worldbook-synthetic-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const worlds={};for(const account of ['a','b']){
        const dir=path.join(root,account);fs.mkdirSync(dir);
        const file=path.join(dir,'用户世界书.json');fs.writeFileSync(file,account==='a'?raw:raw.replace('原文','B 私有'));
        const repo=createWorldbookRepository({directory:dir});
        const service=createWorldbookService({authenticatedProfile:{account,worldsDirectory:dir}});
        worlds[account]={dir,file,repo,service,bytes:()=>fs.readFileSync(file,'utf8'),read:()=>service('read',{version:1,account,name:'用户世界书'}),write:(input)=>service('write',{version:1,account,name:'用户世界书',...input})};
    }return worlds;
}
const edit=(s,patch,id=2)=>({action:'edit',id,revision:s.revision,patch});
test('original list/read no mutation; actual UID, keys, activation, weights, mirror-reserved IDs',t=>{
    const a=fixture(t).a;assert.deepEqual(a.repo.list(),['用户世界书']);const s=a.read();
    assert.equal(s.nextId,1);assert.equal(s.entries[0].id,'2');assert.equal(s.entries[0].values.content,'原文');assert.deepEqual(s.entries[0].values.key,['foo,bar','/a\\b/']);
    assert.equal(s.entries[0].advanced.groupWeight,77);assert.equal(s.entries[1].values.disable,true);assert.equal(a.bytes(),raw);
});
test('targeted edit is raw-text surgery: unknown precision, duplicate unrelated keys, weights, formatting and untouched entry identical; imported mirror updates',t=>{
    const a=fixture(t).a,s=a.read(),r=a.write(edit(s,{comment:'新标题',content:'新正文',key:['触发','/a\\b/'],keysecondary:['次新'],disable:true}));
    const expected=raw
        .replace('"comment":"初始","content":"原文","key":["foo,bar","/a\\\\b/"],"keysecondary":["次"],"disable":false','"comment":"新标题","content":"新正文","key":["触发","/a\\\\b/"],"keysecondary":["次新"],"disable":true')
        .replace('"keys":["foo,bar","/a\\\\b/"],"secondary_keys":["次"],"content":"原文","enabled":true,"comment":"初始"','"keys":["触发","/a\\\\b/"],"secondary_keys":["次新"],"content":"新正文","enabled":false,"comment":"新标题"');
    assert.equal(a.bytes(),expected);assert.notEqual(r.revision,s.revision);
    assert.equal(createWorldbookRepository({directory:a.dir}).inspect('用户世界书').entries[0].values.content,'新正文');
});
test('create disabled/ordinary entries use frozen default semantic template, mirror old book and no duplicate; stale create cannot replay',t=>{
    const a=fixture(t).a,s=a.read(),x=a.write({action:'create',id:s.nextId,revision:s.revision,patch:{comment:'禁用',content:'内容',key:['命中'],disable:true}});
    assert.equal(x.savedId,'1');let data=a.repo.read('用户世界书').data;
    assert.deepEqual(data.entries[1],{uid:1,...worldbookTemplate(),comment:'禁用',content:'内容',key:['命中'],disable:true});
    const mirror=data.originalData.entries.find(e=>e.id===1);assert.equal(mirror.enabled,false);assert.deepEqual(mirror.keys,['命中']);
    assert.throws(()=>a.write({action:'create',id:s.nextId,revision:s.revision,patch:{disable:true}}),/已被其他窗口更新/);
    const r=a.read();a.write({action:'create',id:r.nextId,revision:r.revision,patch:{comment:'普通',disable:false}});data=a.repo.read('用户世界书').data;
    assert.equal(data.entries[r.nextId].disable,false);assert.equal(data.originalData.entries.find(x=>x.id===r.nextId).enabled,true);
});
test('trusted resolver fixes account directory; body cannot point at another account or path; same book ID isolated',t=>{
    const {a,b}=fixture(t),old=b.bytes(),s=a.read();
    assert.throws(()=>a.service('read',{version:1,account:'b',name:'用户世界书'}),/登录账号已改变/);
    assert.throws(()=>b.service('write',{version:1,account:'a',name:'用户世界书',...edit(s,{content:'坏'})}),/登录账号已改变/);
    assert.throws(()=>a.service('read',{version:1,account:'a',name:'../b/用户世界书'}),/名称无效/);
    a.write(edit(s,{content:'仅 A'}));assert.equal(b.bytes(),old);
});
test('legacy get/edit/delete/import share original-byte CAS and preserve unchanged opaque values',t=>{
    const a=fixture(t).a,old=a.repo.read('用户世界书');a.write(edit(a.read(),{content:'自有保存'}));
    assert.throws(()=>a.repo.legacyReplace('用户世界书',old.revision,old.data),/其他窗口更新/);
    assert.throws(()=>a.repo.remove('用户世界书',old.revision),/其他窗口更新/);
    assert.throws(()=>a.repo.import('用户世界书',Buffer.from('{"entries":{}}')),/其他窗口更新/);
    assert.throws(()=>a.repo.legacyReplace('用户世界书',undefined,old.data),/其他窗口更新/);
    const current=a.repo.read('用户世界书');current.data.entries[2].groupWeight=25;
    const result=a.repo.legacyReplace('用户世界书',current.revision,current.data);
    assert.equal(result.data.entries[2].groupWeight,25);assert.match(a.bytes(),/900719925474099312345/);assert.match(a.bytes(),/"repeat":1, "repeat":2/);assert.match(a.bytes(),/123456789012345678901/);
    const imported=Buffer.from('{"entries": {"1":{"uid":1,"content":"import","disable":true}}}');
    const i=a.repo.import('合成导入',imported);assert.deepEqual(fs.readFileSync(path.join(a.dir,'合成导入.json')),imported);
    a.repo.remove('合成导入',i.revision);assert.equal(a.repo.read('合成导入',{allowMissing:true}).revision,'missing');
});
test('cross-process directory writer lock refuses live competing writer, no silent old overwrite',t=>{
    const a=fixture(t).a,s=a.read();
    withSessionLock(a.file,()=>{
        const script="import {createWorldbookRepository} from "+JSON.stringify(new URL('../../core/worldbook-repository.mjs',import.meta.url).href)+";try{createWorldbookRepository({directory:process.argv[1]}).patch('用户世界书',process.argv[2],{action:'edit',id:2,patch:{content:'outside'}});process.exit(3)}catch(e){console.log(e.code);process.exit(e.code==='world-busy'?0:4)}";
        const child=spawnSync(process.execPath,['--input-type=module','-e',script,a.dir,s.revision],{encoding:'utf8'});
        assert.equal(child.status,0,child.stderr);assert.match(child.stdout,/world-busy/);
    });
    assert.equal(a.bytes(),raw);
});
test('write failure, corrupt/ambiguous targeted properties and invalid patches keep originals unchanged',t=>{
    const a=fixture(t).a,s=a.read(),fail=createWorldbookRepository({directory:a.dir,write(){throw Error('disk denied')}});
    assert.throws(()=>fail.patch('用户世界书',s.revision,edit(s,{content:'x'})),/disk denied/);assert.equal(a.bytes(),raw);
    assert.throws(()=>a.write(edit(s,{groupWeight:0})),/只能修改/);
    fs.writeFileSync(a.file,raw.replace('"comment":"初始"','"comment":"初始","comment":"repeat"'));
    const dup=a.read();assert.equal(dup.entries[0].editable,false);const before=a.bytes();
    assert.throws(()=>a.write(edit(dup,{content:'x'})),/无法无损编辑/);assert.equal(a.bytes(),before);
    fs.writeFileSync(a.file,'{"entries":');assert.throws(()=>a.read(),/JSON 无效/);assert.equal(a.bytes(),'{"entries":');
});
test('native template defaults match frozen old source exactly, daily route declarations exist',()=>{
    const root=new URL('../../../',import.meta.url);
    const src=fs.readFileSync(new URL('SillyTavern/public/scripts/world-info.js',root),'utf8');
    const start=src.indexOf('export const newWorldInfoEntryDefinition = {'),end=src.indexOf('\n};',start);
    const defs=src.slice(start,end).matchAll(/^\s*(\w+):\s*\{\s*default:\s*([^,}]+),.*$/gm);
    const expected={};
    for(const m of defs){if(m[0].includes('excludeFromTemplate: true'))continue;let value=m[2].trim();
        if(value==='DEFAULT_DEPTH')value='4';if(value==='DEFAULT_WEIGHT')value='100';if(value==='world_info_logic.AND_ANY')value='0';
        expected[m[1]]=Function('return ('+value+')')();
    }
    assert.deepEqual(worldbookTemplate(),expected);
    const workspace=fs.readFileSync(new URL('extensions/courtyard-workspace/workspace.js',root),'utf8');
    const routes=fs.readFileSync(new URL('SillyTavern/src/endpoints/worldinfo.js',root),'utf8');
    assert.ok(workspace.includes('mountWorldbookPanel('));assert.ok(routes.includes('createWorldbookService'));assert.ok(routes.includes('WORLD_REVISION_HEADER'));
});

test('actual independent bound file reader reproduces old priority, decorator/hash and feeds frozen scanner without ST',async t=>{
    const a=fixture(t).a;
    const entries=(label,order,body=label)=>({entries:{0:{uid:0,...worldbookTemplate(),key:['命中'],content:body,order}}});
    for(const [name,order,body] of [['Global',50,'global'],['Main',30,'main'],['Extra',60,'@@unknown\n@@@activate\nextra'],['Chat',20,'chat'],['Persona',10,'persona']]){
        a.repo.import(name,Buffer.from(JSON.stringify(entries(name,order,body))));
    }
    const bindings={global:['Global'],primary:'Main',additional:['Global','Extra','Chat','Persona','Extra'],chat:'Chat',persona:'Persona'};
    const root=new URL('../../../',import.meta.url);
    const oldSource=fs.readFileSync(new URL('SillyTavern/public/scripts/world-info.js',root),'utf8');
    const oldUtils=fs.readFileSync(new URL('SillyTavern/public/scripts/utils.js',root),'utf8');
    const decoratorSrc=oldSource.slice(oldSource.indexOf('function parseDecorators(content)'),oldSource.indexOf('\n}',oldSource.indexOf('function parseDecorators(content)'))+2);
    const hashStart=oldUtils.indexOf('export function getStringHash'),hashEnd=oldUtils.indexOf('\n}',hashStart)+2;
    const oldDecorators=Function('const KNOWN_DECORATORS=["@@activate","@@dont_activate"];'+decoratorSrc+';return parseDecorators;')();
    const oldHash=Function(oldUtils.slice(hashStart,hashEnd).replace('export ','')+';return getStringHash;')();
    for(const [strategy,order] of [[0,['Chat','Persona','Extra','Global','Main']],[1,['Chat','Persona','Extra','Main','Global']],[2,['Chat','Persona','Global','Extra','Main']]]){
        const loaded=loadBoundWorldbookEntries(a.repo,{...bindings,strategy});
        assert.deepEqual(loaded.entries.map(e=>e.world),order);
        for(const e of loaded.entries){
            const raw=a.repo.read(e.world).data.entries[0],{uid,...rest}=raw;
            const [decorators,content]=oldDecorators(raw.content);
            const expected={uid,world:e.world,...rest,decorators,content};
            assert.deepEqual(e,{...expected,hash:oldHash(JSON.stringify(expected))});
        }
    }
    const result=loadBoundWorldbookEntries(a.repo,{...bindings,strategy:1});
    const out=await evaluateFrozenWorldInfo({scope:{channel:'web',conversationId:'synthetic-chat',accountId:'a'},modelId:'fixture',conversation:['命中'],sortedEntries:result.entries,maxContext:1024,options:{budgetPercent:80},countTokens:async text=>Math.ceil(text.length/4),substituteParams:x=>x,rng:()=>0});
    assert.equal(out.activeIds.length,5);assert.ok(out.before.includes('main'));assert.ok(out.before.includes('extra'));
});

test('legacy editor retains its own opened byte revision even when prompt reader sees a newer file',async t=>{
    const a=fixture(t).a,src=fs.readFileSync(new URL('../../../SillyTavern/public/scripts/world-info.js',import.meta.url),'utf8');
    const origin=src.slice(src.indexOf('function rememberWorldOrigin'),src.indexOf('export const hasPendingWorldWrite'));
    const save=src.slice(src.indexOf('async function _save(name, {data,origin})'),src.indexOf('\nfunction flushWorld'));
    const api=Function('repo',`
        const worldOrigins=new WeakMap(),worldRevisions=new Map(),WORLD_REVISION_HEADER='X-Frost-World-Revision';
        const touchWorld=()=>{},getRequestHeaders=()=>({}),toastr={error(){}},eventSource={async emit(){}},event_types={WORLDINFO_UPDATED:'updated'};
        const fetch=async(url,request)=>{const body=JSON.parse(request.body);try{const result=repo.legacyReplace(body.name,request.headers[WORLD_REVISION_HEADER],body.data);return new Response('{}',{status:200,headers:{[WORLD_REVISION_HEADER]:result.revision}});}catch(e){return new Response('{}',{status:e.status??500});}};
        ${origin}
${save}
return{rememberWorldOrigin,worldOrigin,_save,worldRevisions};
    `)(a.repo);
    const old=a.repo.read('用户世界书'),stale=api.rememberWorldOrigin('用户世界书',old.data,old.revision);
    a.write(edit(a.read(),{content:'另一窗口已保存'}));
    const fresh=a.repo.read('用户世界书');api.worldRevisions.set('用户世界书',fresh.revision);api.rememberWorldOrigin('用户世界书',fresh.data,fresh.revision);
    stale.entries[2].content='晚到旧编辑';
    await assert.rejects(api._save('用户世界书',{data:structuredClone(stale),origin:stale}),/HTTP 409/);
    assert.equal(a.repo.read('用户世界书').data.entries[2].content,'另一窗口已保存');
    fresh.data.entries[2].comment='合法新编辑';await api._save('用户世界书',{data:structuredClone(fresh.data),origin:fresh.data});
    assert.equal(a.repo.read('用户世界书').data.entries[2].comment,'合法新编辑');
    const result=a.repo.read('用户世界书');assert.deepEqual(a.repo.read('用户世界书',{ifRevision:result.revision}),{revision:result.revision,notModified:true});
});

test('new world book, advanced entry controls and legacy mirror feed actual frozen AND/NOT and preserve opaque raw bytes',async t=>{
 const {a,b}=fixture(t),other=b.bytes();
 const created=a.service('create',{version:1,account:'a',name:'独立新世界书'});assert.equal(created.state,'created');assert.equal(created.nextId,0);assert.deepEqual(created.entries,[]);
 const output=path.join(a.dir,'独立新世界书.json');assert.equal(fs.readFileSync(output,'utf8'),'{"entries":{}}\n');
 assert.throws(()=>a.service('create',{version:1,account:'a',name:'独立新世界书'}),/已被其他窗口更新/);assert.throws(()=>a.service('create',{version:1,account:'a',name:'../b/非法'}),{code:'invalid-world-name'});assert.throws(()=>a.service('create',{version:1,account:'b',name:'跨账号'}),/账号已改变/);
 const advanced={constant:false,selective:true,selectiveLogic:3,order:15,position:4,depth:2,role:1,ignoreBudget:false,excludeRecursion:true,preventRecursion:true,delayUntilRecursion:0,probability:100,useProbability:true,scanDepth:6,sticky:null,cooldown:null,delay:null};
 const e=a.service('write',{version:1,account:'a',name:created.name,revision:created.revision,action:'create',id:0,patch:{content:'实际 AND 内容',key:['主词'],keysecondary:['甲','乙'],...advanced}});assert.deepEqual(Object.fromEntries(Object.keys(advanced).map(k=>[k,e.entries[0].advancedValues[k]])),advanced);
 async function scan(text){const loaded=loadBoundWorldbookEntries(a.repo,{primary:created.name});return evaluateFrozenWorldInfo({scope:{channel:'web',conversationId:'synthetic',accountId:'a'},modelId:'fixture',conversation:[text],sortedEntries:loaded.entries,maxContext:8192,options:{budgetPercent:80},countTokens:async x=>Math.ceil(x.length/4),substituteParams:x=>x,rng:()=>0});}
 assert.deepEqual((await scan('主词 甲')).activeIds,[]);const yes=await scan('主词 甲 乙');assert.equal(yes.activeIds.length,1);assert.ok(JSON.stringify(yes).includes('实际 AND 内容'));
 const edited=a.service('write',{version:1,account:'a',name:created.name,revision:e.revision,action:'edit',id:0,patch:{selectiveLogic:2}});assert.equal((await scan('主词')).activeIds.length,1);assert.deepEqual((await scan('主词 甲')).activeIds,[]);assert.throws(()=>a.service('write',{version:1,account:'a',name:created.name,revision:e.revision,action:'edit',id:0,patch:{constant:true}}),/其他窗口/);
 const source=a.read();const changed=a.write(edit(source,{...advanced,constant:true,sticky:2,cooldown:3,delay:4}));const book=a.repo.read('用户世界书').data,mirror=book.originalData.entries.find(x=>x.id===2);assert.equal(mirror.constant,true);assert.equal(mirror.selectiveLogic,3);assert.equal(mirror.extensions.selectiveLogic,3);assert.equal(mirror.insertion_order,15);assert.equal(mirror.extensions.position,4);assert.equal(mirror.extensions.depth,2);assert.equal(mirror.extensions.role,1);assert.equal(mirror.extensions.exclude_recursion,true);assert.equal(mirror.extensions.sticky,2);assert.equal(mirror.extensions.cooldown,3);assert.equal(mirror.extensions.delay,4);assert.match(a.bytes(),/98765432109876543210/);assert.match(a.bytes(),/'?"repeat":1, "repeat":2/);assert.match(a.bytes(),/55555555555555555555555/);assert.equal(changed.entries[0].advancedValues.constant,true);assert.equal(b.bytes(),other);assert.equal(a.repo.inspect(created.name).revision,edited.revision);
});
test('original advanced field choices reopen with exact nullable states, user-selected role/tag IDs, position and mirror values',t=>{
 const {a,b}=fixture(t),before=a.read(),other=b.bytes();
 const patch={group:'互斥 A, 互斥 B',groupOverride:true,groupWeight:357,caseSensitive:true,matchWholeWords:null,useGroupScoring:false,matchPersonaDescription:true,matchCharacterDescription:true,matchCharacterPersonality:true,matchCharacterDepthPrompt:true,matchScenario:true,matchCreatorNotes:true,position:7,outletName:'合成出口',vectorized:true,automationId:'合成原扩展ID',characterFilter:{isExclude:true,names:['actor-a'],tags:['tag-fixture']},triggers:['normal','regenerate'],addMemo:true};
 const changed=a.write(edit(before,patch)),reopened=a.repo.inspect('用户世界书');
 for(const [k,v] of Object.entries(patch))assert.deepEqual(reopened.entries[0].advancedValues[k],v,k);
 assert.equal(reopened.revision,changed.revision);const m=a.repo.read('用户世界书').data.originalData.entries.find(r=>r.id===2);
 assert.equal(m.position,'after_char');assert.deepEqual(m.character_filter,patch.characterFilter);assert.equal(m.extensions.position,7);assert.equal(m.extensions.outlet_name,patch.outletName);assert.equal(m.extensions.group_weight,357);assert.equal(m.extensions.case_sensitive,true);assert.equal(m.extensions.match_whole_words,null);assert.equal(m.extensions.use_group_scoring,false);assert.equal(m.extensions.match_character_depth_prompt,true);assert.equal(m.extensions.match_creator_notes,true);assert.equal(m.extensions.vectorized,true);assert.deepEqual(m.extensions.triggers,['normal','regenerate']);assert.equal(m.extensions.automation_id,patch.automationId);
 assert.throws(()=>a.write(edit(reopened,{triggers:['unknown']})),/只能修改/);assert.throws(()=>a.write(edit(reopened,{characterFilter:{isExclude:false,names:[],tags:[],unknown:'invalid'}})),/只能修改/);
 assert.equal(a.repo.inspect('用户世界书').revision,reopened.revision);assert.equal(b.bytes(),other);assert.match(a.bytes(),/98765432109876543210/);
});
