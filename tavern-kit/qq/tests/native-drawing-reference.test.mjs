import {bindFixtureLoopback} from './test-loopback-ports.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import {randomUUID,createHash} from 'node:crypto';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createNativeDrawingReferenceBackplane} from '../../adapters/native-drawing-reference-backplane.mjs';
import {createNativeDrawingReferenceLink} from '../../adapters/native-drawing-reference-link.mjs';
import {createReferenceSources} from '../../drawing/reference-sources.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'frost-reference-qa-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const storageRoot=path.join(root,'fixture'),dataDir=path.join(storageRoot,'Data','Settings','Bridge'),webDataDir=path.join(storageRoot,'Data','Settings','Web','default-user');
 fs.mkdirSync(dataDir,{recursive:true});fs.mkdirSync(webDataDir,{recursive:true});fs.writeFileSync(path.join(storageRoot,'.frost-b-synthetic'),'FROST_SYNTHETIC_B_V2');fs.writeFileSync(path.join(dataDir,'workspace.json'),'{"fixture":"original"}'); 
 return {root,paths:{managed:true,managedProfile:'synthetic',storageRoot,dataDir,webDataDir}};
}
async function boot(t,f){
 const grant={token:sha(randomUUID()),runId:'reference-qa-'+randomUUID()};
 const port=createNativeDrawingReferenceBackplane({grant,synthetic:true,...f});
 const server=http.createServer(async(req,res)=>{if(req.url==='/_native-backend/v1/health'){res.writeHead(200,{'content-type':'application/json'});return res.end(JSON.stringify({appIdentity:'frost-native-bridge',protocol:1,runId:grant.runId,synthetic:true}));}if(!await port.handle(req,res)){res.statusCode=404;res.end();}});
 await bindFixtureLoopback(server);t.after(()=>new Promise(resolve=>server.close(resolve)));const number=server.address().port;
 return {grant,link:createNativeDrawingReferenceLink({grant,port:number,synthetic:true}),origin:'http://127.0.0.1:'+number};
}
const query={query:'Fixture Guide',sites:['danbooru','safebooru','pixiv','artstation'],character:'fixture_guide',artist:'fixture_artist',outfit:'blue_coat',pose:'front_view',confirmed:true};
test('ordinary native client contract boots from only its three pure modules, with no decoder, parser, vendor tree or actual provider',async t=>{
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'frost-reference-pure-'));t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));const kit=fileURLToPath(new URL('../../',import.meta.url));
 for(const n of ['adapters/native-drawing-reference-link.mjs','adapters/native-drawing-reference-contract.mjs','drawing/reference-site-contract.mjs']){const dest=path.join(temp,n);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.copyFileSync(path.join(kit,n),dest);}
 assert.equal(fs.existsSync(path.join(temp,'node_modules')),false);
 const pure=await import(pathToFileURL(path.join(temp,'adapters/native-drawing-reference-link.mjs')).href);
 assert.deepEqual(pure.nativeDrawingReferenceFields['tools-reference-select'],['key','previewSha256','confirmed']);
 assert.deepEqual(Object.keys(pure).sort(),['createNativeDrawingReferenceLink','nativeDrawingReferenceFields']);
 const grant={token:'a'.repeat(64),runId:'pure-fixture'},called=[];const link=pure.createNativeDrawingReferenceLink({grant,port:44444,synthetic:true,fetcher:async(url,opts)=>{called.push(url);assert.equal(opts.headers['X-Frost-Native-Backend'],grant.token);return new Response(JSON.stringify(url.endsWith('/health')?{appIdentity:'frost-native-bridge',protocol:1,runId:grant.runId,synthetic:true}:{runId:grant.runId,data:{synthetic:true,groups:[]}}));}});
 assert.deepEqual(await link('find',{query:'Fixture Guide',sites:['pixiv'],confirmed:true}),{synthetic:true,groups:[]});assert.equal(called.length,2);assert.ok(called.every(u=>u.startsWith('http://127.0.0.1:44444/')));
});
test('native reference: typed local grant, strict public four-source fake, explicit canonical selection',async t=>{
 const f=fixture(t),a=await boot(t,f),dir=path.join(f.paths.dataDir,'drawing-references');
 assert.equal(fs.existsSync(dir),false);
 await assert.rejects(()=>a.link('find',{...query,confirmed:false}),e=>e.status===400);
 await assert.rejects(()=>a.link('find',{...query,query:'https://example.com/private'}),e=>e.status===400);
 await assert.rejects(()=>a.link('find',{...query,query:'fixture rating:s'}),e=>e.status===400);
 await assert.rejects(()=>a.link('find',{...query,automatic:true}),e=>e.status===400);
 const bad=await fetch(a.origin+'/_native-backend/v1/drawing-reference/find',{method:'POST',headers:{'content-type':'application/json','origin':'http://127.0.0.1:11'},body:JSON.stringify(query)});assert.equal(bad.status,403);
 const data=await a.link('find',query);
 assert.equal(data.synthetic,true);assert.deepEqual(data.groups.map(g=>g.site),query.sites);
 assert.equal(fs.existsSync(dir),false,'search did not save artwork');
 assert.equal(data.groups[0].results.length,1,'Danbooru safe-only general, not sensitive fallback');
 assert.equal(data.groups[1].results.length,1,'Safebooru excluded explicit fixture row');
 assert.equal(data.groups[2].results.length,1);assert.equal(data.groups[3].results.length,1);
 const first=data.groups[0].results[0],preview=await a.link('preview',{key:first.key});assert.equal(preview.mimeType,'image/png');assert.equal(sha(Buffer.from(preview.base64,'base64')),preview.sha256);
 assert.equal(fs.existsSync(dir),false,'preview did not save artwork');
 await assert.rejects(()=>a.link('select',{key:first.key,previewSha256:preview.sha256,confirmed:false}),e=>e.status===400);
 await assert.rejects(()=>a.link('select',{key:first.key,confirmed:true,previewSha256:'b'.repeat(64)}),e=>e.status===409);assert.equal(fs.existsSync(dir),false);
 const selected=await a.link('select',{key:first.key,previewSha256:preview.sha256,confirmed:true});assert.equal(selected.sha256,preview.sha256);assert.equal(selected.id,preview.sha256+'.png');assert.equal(selected.synthetic,true);
 const disk=path.join(dir,selected.id);assert.deepEqual(fs.readFileSync(disk),Buffer.from(selected.base64,'base64'));assert.equal(fs.statSync(disk).nlink,1);
 const saved=await a.link('select',{key:first.key,previewSha256:preview.sha256,confirmed:true});assert.equal(saved.id,selected.id);assert.deepEqual(fs.readdirSync(dir),[selected.id]);
 const other=await boot(t,f);await assert.rejects(()=>other.link('preview',{key:first.key}),e=>e.status===404);await assert.rejects(()=>other.link('select',{key:first.key,previewSha256:preview.sha256,confirmed:true}),e=>e.status===404);
 await a.link('find',{...query,sites:['pixiv']});await assert.rejects(()=>a.link('preview',{key:first.key}),e=>e.status===404);
 assert.equal(fs.readFileSync(path.join(f.paths.dataDir,'workspace.json'),'utf8'),'{"fixture":"original"}');
});
test('strict public source does not use browser/relax rating; absent explicit site metadata is not accepted',async()=>{
 const seen=[],asset='https://cdn.donmai.us/test.png';let chrome=0;
 const source=createReferenceSources({strictPublic:true,search:{chrome:{connected:true,async search(){chrome++;throw Error('forbidden');}},exa:{async search(q){return {results:q.includes('artstation')?[{title:'Fixture Guide',url:'https://www.artstation.com/artwork/fixture'}]:[{title:'Fixture Guide',url:'https://www.pixiv.net/artworks/101'}]};}}},fetcher:async raw=>{
  const u=new URL(raw);seen.push(u.href);const out=v=>new Response(JSON.stringify(v));
  if(u.pathname==='/tags.json')return out([{name:'fixture_guide'}]);
  if(u.pathname==='/posts.json')return out([{id:1,rating:'s',file_url:asset,tag_string:'fixture_guide'}]);
  if(u.href==='https://www.artstation.com/projects/fixture.json')return out({title:'Fixture Guide',assets:[{image_url:'https://cdn.artstation.com/a.png'}]});
  if(u.href==='https://www.pixiv.net/artworks/101')return new Response('<meta property="og:title" content="Fixture Guide"><meta property="og:image" content="https://i.pximg.net/a.png">');
  return new Response('',{status:404});
 }});
 const groups=await source.find({query:'Fixture Guide',sites:['danbooru','pixiv','artstation'],character:'fixture_guide',chrome:true},new AbortController().signal);
 assert.equal(chrome,0);assert.deepEqual(groups.map(g=>g.results.length),[0,0,0]);assert.ok(seen.some(url=>url.includes('rating%3Ag')));assert.ok(!seen.some(url=>url.includes('rating%3As')));
 seen.length=0;await source.find({query:'Fixture Guide',sites:['pixiv'],chrome:false},new AbortController().signal);assert.ok(!seen.some(url=>new URL(url).hostname==='danbooru.donmai.us'));
});
test('strict source cache refuses changed physical reference and keeps original account document',async t=>{
 const f=fixture(t),a=await boot(t,f);const r=await a.link('find',{...query,sites:['danbooru']});const key=r.groups[0].results[0].key;
 const preview=await a.link('preview',{key}),picked=await a.link('select',{key,previewSha256:preview.sha256,confirmed:true}),file=path.join(f.paths.dataDir,'drawing-references',picked.id);fs.writeFileSync(file,'synthetic invalid');
 await assert.rejects(()=>a.link('select',{key,previewSha256:preview.sha256,confirmed:true}),e=>e.status===409);assert.equal(fs.readFileSync(file,'utf8'),'synthetic invalid');assert.equal(fs.readFileSync(path.join(f.paths.dataDir,'workspace.json'),'utf8'),'{"fixture":"original"}');
});
