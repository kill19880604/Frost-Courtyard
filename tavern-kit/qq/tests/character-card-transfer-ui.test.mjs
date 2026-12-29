import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { characterCardTransfer, CARD_BYTES_MAX } from '../../characters/card-transfer-routes.mjs';
import { read } from '../../characters/card.mjs';
import { makePng, nonCards, rows, v2,v3,future } from './fixtures/card-transfer-fixtures.mjs';
const pack=(bytes,format='png')=>({format,data:bytes.toString('base64')});
const preview=b=>characterCardTransfer('/api/character-card/preview',b);
const save=(b,p,changes)=>characterCardTransfer('/api/character-card/export',{...b,originalSha256:p.sha256,changes});
test('actual transfer API reads V3, defaults to no modification, edits only chosen field and preserves both conflicting role records and pixels',t=>{
 const d=fs.mkdtempSync(path.join(os.tmpdir(),'frost-p01-ui-test-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));
 const original=makePng(),file=path.join(d,'original.png');fs.writeFileSync(file,original);
 const req=pack(fs.readFileSync(file)),p=preview(req);
 assert.equal(p.version,'v3');assert.equal(p.editable,true);assert.equal(p.fields.name,'雪羽 · 预览样品');assert.deepEqual(p.counts,{alternateGreetings:1,loreEntries:1,extensions:2,assets:1});
 const same=save(req,p,{});assert.equal(same.changed,false);assert.deepEqual(Buffer.from(same.data,'base64'),original);
 const edited=save(req,p,{name:'编辑副本'}),output=Buffer.from(edited.data,'base64');
 assert.equal(edited.changed,true);const meta=rows(output).filter(r=>r.card).map(r=>r.card);
 assert.deepEqual(meta,[v2.replace('旧版本的霜庭角色','编辑副本'),v3.replace('雪羽 · 预览样品','编辑副本')]);
 assert.deepEqual(nonCards(output),nonCards(original));assert.deepEqual(fs.readFileSync(file),original);
 assert.equal(JSON.parse(read(output)).data.name,'编辑副本');
});
test('unknown versions read-only, raw original export, explicit edit rejected; malformed cards reported without changing original',()=>{
 const original=makePng(v2,future),req=pack(original),p=preview(req);
 assert.equal(p.editable,false);assert.equal(p.version,'unknown');assert.deepEqual(Buffer.from(save(req,p,{}).data,'base64'),original);
 assert.throws(()=>save(req,p,{name:'not allowed'}),/仅可原样导出/);
 const malformed=Buffer.from(original);malformed[malformed.indexOf(Buffer.from('IDAT'))+4]^=1;
 assert.throws(()=>preview(pack(malformed)),/原件未修改/);
 assert.throws(()=>preview(pack(Buffer.from('{oops'),'json')),/原件未修改/);
});
test('JSON BOM and byte preservation, safe field bounds and stale original SHA require a new preview',()=>{
 const raw=Buffer.from('\uFEFF'+v3+'\r\n');const req=pack(raw,'json'),p=preview(req);
 assert.deepEqual(Buffer.from(save(req,p,{}).data,'base64'),raw);
 assert.equal(Buffer.from(save(req,p,{first_mes:'新开场'}).data,'base64').toString('utf8'),raw.toString('utf8').replace('欢迎回到霜庭。','新开场'));
 assert.throws(()=>save(req,{sha256:'0'.repeat(64)},{name:'new'}),{statusCode:409});
 assert.throws(()=>save(req,p,{assets:'bad'}),/只能修改/);
 assert.throws(()=>save(req,p,{name:'x'.repeat(201)}),/超出/);
 assert.throws(()=>preview({format:'png',data:'A'.repeat(Math.ceil(CARD_BYTES_MAX/3)*4+4)}),{statusCode:413});
});
test('candidate app mounts at native role toolbar, authenticated server route registration follows shared bridge guard',()=>{
 const app=fs.readFileSync(new URL('../../../extensions/courtyard-workspace/app.js',import.meta.url),'utf8'),entry=fs.readFileSync(new URL('../../../extensions/courtyard-workspace/character-card-transfer.js',import.meta.url),'utf8'),server=fs.readFileSync(new URL('../server.mjs',import.meta.url),'utf8'),index=fs.readFileSync(new URL('../../../SillyTavern/public/index.html',import.meta.url),'utf8');
 assert(index.includes('id="rm_button_bar"')&&index.includes('id="character_import_button"'));
 assert(app.includes("import('./character-card-transfer.js')")&&app.includes('setupCharacterCardTransfer()'));
 assert(entry.includes("anchor.insertAdjacentElement('afterend',entry)"));
 const gate=server.indexOf('if (!hasValidBridgeToken(req, url, allowQueryToken))'),route=server.indexOf('if (CHARACTER_CARD_ROUTES.has(url.pathname))');
 assert(gate>=0&&route>gate);assert(server.slice(route,route+280).includes('webOrigins.has(origin)'));
 assert(server.includes('isCharacterCard ? CARD_REQUEST_MAX'));assert(!entry.includes('character_import_button.click'));
});
