import test,{after} from 'node:test';import {removeFixture} from './cleanup-fixture.mjs';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import {createHash} from 'node:crypto';
import {copyVerified} from '../deployment/Operations/verified-copy.mjs';import {inspect,promote,recover,freezeCode} from '../deployment/Operations/release-slots.mjs';
const digest=s=>createHash('sha256').update(s).digest('hex');
const made=new Set();after(()=>{for(const p of made)removeFixture(p)});const make=()=>{const r=fs.mkdtempSync(path.join(os.tmpdir(),'frost-演练 test-'));made.add(r);return r};
const put=(p,t)=>{fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,t)};
function sample(){const r=make(),a=path.join(r,'旧 工程'),b=path.join(r,'新 存储');fs.mkdirSync(a);fs.mkdirSync(b);const rows=['角色/资料.txt','对话/历史.txt'].map((name,i)=>{const t='合成样例'+i;put(path.join(a,name),t);return{name,sha:digest(t),size:Buffer.byteLength(t)}});return {a,b,rows}}
test('copy publication, interruption, resume and repeat are content-idempotent',async()=>{const {a,b,rows}=sample();await assert.rejects(copyVerified(a,b,rows,{after:n=>{if(n===1)throw Error('interruption')}}));assert.deepEqual(await copyVerified(a,b,rows),{copied:1,identical:1,bytes:rows[1].size});assert.equal((await copyVerified(a,b,rows)).identical,2)});
test('different duplicate stops entire preflight before copying another item',async()=>{const {a,b,rows}=sample();put(path.join(b,rows[1].name),'用户新写入');await assert.rejects(copyVerified(a,b,rows),/conflict/);assert.ok(!fs.existsSync(path.join(b,rows[0].name)));assert.equal(fs.readFileSync(path.join(b,rows[1].name),'utf8'),'用户新写入')});
test('space shortage and changed source digest leave no destination file',async()=>{const {a,b,rows}=sample();await assert.rejects(copyVerified(a,b,rows,{available:()=>0}),/space/);const bad=[{...rows[0],sha:digest('other')}];await assert.rejects(copyVerified(a,b,bad),/snapshot/);assert.ok(!fs.existsSync(path.join(b,rows[0].name)))});
test('separate source/target roots and no implicit directory junction traversal',async()=>{const{a,b,rows}=sample();fs.symlinkSync(path.join(a,'角色'),path.join(b,'角色'),'junction');await assert.rejects(copyVerified(a,b,rows),/link/);await assert.rejects(copyVerified(a,a,rows),/Overlapping/)});
const spec={directories:{'App/storage':'Data/Records'},files:{'App/settings.json':'Data/Settings/main.json'}};
function upgrade(){
 const r=make(),data=path.join(r,'Data/Records'),dataFile=path.join(data,'内容.txt'),cfg=path.join(r,'Data/Settings/main.json');
 put(path.join(r,'.frost-synthetic-fixture'),'synthetic no executables');put(dataFile,'old');put(cfg,'{}');fs.mkdirSync(path.join(r,'Runtime/Releases'),{recursive:true});
 for(const [rel,v] of [['App','v1'],['Runtime/Releases/v2','v2']]){
  const x=path.join(r,rel);fs.mkdirSync(x);fs.symlinkSync(data,path.join(x,'storage'),'junction');fs.linkSync(cfg,path.join(x,'settings.json'));put(path.join(x,'frost-layout-v1'),'1');put(path.join(x,'Frost Courtyard.exe'),v);put(path.join(x,'module.txt'),v);
  put(path.join(x,'docs/RELEASE_MANIFEST.json'),JSON.stringify({runtimeRequired:[{path:'module.txt',sha256:digest(v)}],desktop:{executable:{path:'Frost Courtyard.exe',sha256:digest(v)}}}));
  freezeCode(x,spec);
 }return{r,dataFile};
}
test('upgrade and rollback replace only App; post-cutover data survives',()=>{const{r,dataFile}=upgrade();const opts={offline:true,contractSpec:spec};const v2=promote(r,'v2',opts);assert.equal(fs.readFileSync(path.join(r,'App/module.txt'),'utf8'),'v2');put(dataFile,'cutover writes');const v1=promote(r,v2.previous,opts);assert.ok(v1.previous);assert.equal(fs.readFileSync(path.join(r,'App/module.txt'),'utf8'),'v1');assert.equal(fs.readFileSync(path.join(r,'App/storage/内容.txt'),'utf8'),'cutover writes');assert.deepEqual(inspect(r,path.join(r,'App'),{contractSpec:spec}),{dirs:1,files:1,code:2,packaged:4})});
test('invalid candidate or active writers cannot replace runnable App',()=>{const{r}=upgrade();assert.throws(()=>promote(r,'v2',{contractSpec:spec}),/offline/);put(path.join(r,'Runtime/Releases/v2/module.txt'),'unexpected');assert.throws(()=>promote(r,'v2',{offline:true,contractSpec:spec}),/mismatch/);assert.equal(fs.readFileSync(path.join(r,'App/module.txt'),'utf8'),'v1')});


test('interrupted App rename restores original without replacing post-cutover user data',()=>{
 const {r,dataFile}=upgrade(),slots=path.join(r,'Runtime/Releases'),prev='prev-synthetic';
 fs.renameSync(path.join(r,'App'),path.join(slots,prev));put(path.join(slots,'switch.json'),JSON.stringify({previous:prev,candidate:'v2'}));put(dataFile,'new data');
 assert.deepEqual(recover(r,{offline:true,contractSpec:spec}),{recovered:true,dataRestored:false});
 assert.equal(fs.readFileSync(path.join(r,'App/module.txt'),'utf8'),'v1');assert.equal(fs.readFileSync(dataFile,'utf8'),'new data');
});

test('resumed copy detects later same-size source edits even when old target matches original inventory',async()=>{
 const {a,b,rows}=sample();await copyVerified(a,b,rows);const p=path.join(a,rows[0].name);put(p,'合成样例9');
 await assert.rejects(copyVerified(a,b,rows),/snapshot/);assert.equal(fs.readFileSync(p,'utf8'),'合成样例9');
 assert.equal(fs.readFileSync(path.join(b,rows[0].name),'utf8'),'合成样例0');
});
