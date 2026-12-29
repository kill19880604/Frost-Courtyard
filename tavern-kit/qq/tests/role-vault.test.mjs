import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {makePng,v2,v3} from './fixtures/card-transfer-fixtures.mjs';
import {exportRoleVault,previewRoleRestore,restoreRoleVault,readRoleVaultSelection,saveRoleVaultSelection} from '../../characters/role-vault.mjs';
import {revisionOf} from '../../core/session-repository.mjs';
import {readRoleAuxBindings,ROLE_AUX_FILE} from '../../core/role-world-bindings.mjs';

const j=(o)=>Buffer.from('\ufeff'+JSON.stringify(o,null,2)+'\r\n');
const rawChat=(text)=>Buffer.from('\ufeff{"chat_metadata":{"integrity":"fixture","unknown":90071992547409930033}}\r\n{ "name" : "Same", "mes" : '+JSON.stringify(text)+', "extra":{"media":[{"url":"user/images/Same/shared.png"}]},"original_avatar":"old.png"}\r\n');
function root(t){
    const p=fs.mkdtempSync(path.join(os.tmpdir(),'frost-role-vault-'));t.after(()=>fs.rmSync(p,{recursive:true,force:true}));
    const d={root:p};for(const k of ['characters','chats','groups','groupChats','worlds']){d[k]=path.join(p,k);fs.mkdirSync(d[k]);}return d;
}
function put(p,b){fs.writeFileSync(p,b);return b}
const co=(raw,world)=>raw.replace('"extensions":{','"extensions":{"world":'+JSON.stringify(world)+',');
function fixture(t){
    const d=root(t);
    const card=put(path.join(d.characters,'old.png'),makePng(co(v2,'Lore-V2'),co(v3,'Lore-V3')));
    const sidecar=put(path.join(d.characters,'old.json'),Buffer.from('\ufeff'+co(v3,'Lore-V3')+'\r\n'));
    const other=put(path.join(d.characters,'other.png'),makePng(v2,v3)); // same selected display name, different avatar identity
    const own=path.join(d.chats,'old');fs.mkdirSync(own);const a=put(path.join(own,'parent.jsonl'),rawChat('source message')),b=put(path.join(own,'other.jsonl'),rawChat('source second chat'));
    const otherChat=path.join(d.chats,'other');fs.mkdirSync(otherChat);put(path.join(otherChat,'parent.jsonl'),rawChat('NOT source'));
    const w2=put(path.join(d.worlds,'Lore-V2.json'),j({entries:{0:{id:10,content:'old V2 lore'}}}));
    const w3=put(path.join(d.worlds,'Lore-V3.json'),j({entries:{0:{id:20,content:'old V3 lore'}}}));
    put(path.join(d.groups,'solo.json'),j({id:'solo',members:['old.png'],chat_id:'solo-turn',chats:['solo-turn','overlap']}));
    put(path.join(d.groups,'shared.json'),j({id:'shared',members:['old.png','other.png'],chat_id:'shared-turn',chats:['shared-turn','overlap']}));
    put(path.join(d.groups,'notours.json'),j({id:'notours',members:['other.png'],chat_id:'other-turn',chats:['other-turn']}));
    put(path.join(d.groupChats,'solo-turn.jsonl'),rawChat('solo group'));
    put(path.join(d.groupChats,'shared-turn.jsonl'),rawChat('shared group'));
    put(path.join(d.groupChats,'overlap.jsonl'),rawChat('overlap'));
    put(path.join(d.groupChats,'other-turn.jsonl'),rawChat('other group'));
    return {d,card,sidecar,other,a,b,w2,w3};
}
function inventory(d){const out={};function walk(p){for(const v of fs.readdirSync(p,{withFileTypes:true})){const f=path.join(p,v.name);if(v.isDirectory())walk(f);else out[path.relative(d.root,f)]=revisionOf(fs.readFileSync(f));}}walk(d.root);return out;}
test('role archive preserves actual double card, sidecar, named worlds, same-display identities, owned chats, scoped group references and unknown bytes',t=>{
    const f=fixture(t),before=inventory(f.d);const v=exportRoleVault(f.d,'old.png');
    const get=(kind,n)=>Buffer.from(v.files.find(x=>x.kind===kind&&x.name===n).data,'base64');
    assert.deepEqual(get('card-png','old.png'),f.card);assert.deepEqual(get('card-json','old.json'),f.sidecar);
    assert.deepEqual(get('world','Lore-V2.json'),f.w2);assert.deepEqual(get('world','Lore-V3.json'),f.w3);
    assert.deepEqual(get('chat','parent.jsonl'),f.a);assert.deepEqual(get('chat','other.jsonl'),f.b);
    assert.deepEqual(v.files.filter(x=>x.kind==='group-index').map(x=>x.name).sort(),['shared.json','solo.json']);
    assert.deepEqual(v.files.filter(x=>x.kind==='group-chat').map(x=>x.name),['solo-turn.jsonl']);
    assert.ok(v.refs.groups.find(x=>x.name==='shared.json').sessions.every(x=>!x.archived&&x.shared));
    assert.ok(v.refs.attachments.includes('user/images/Same/shared.png'));
    assert.ok(!JSON.stringify(v).includes('NOT source'));assert.deepEqual(inventory(f.d),before);
    const p=previewRoleRestore(f.d,v);assert.ok(p.canRestore);assert.notEqual(p.targetAvatar,'old.png');assert.deepEqual(inventory(f.d),before);
    assert.deepEqual(p.worlds.map(x=>x.action),['reuse-identical','reuse-identical']);
    const r=restoreRoleVault(f.d,v,p.nonce,p.planSha);assert.equal(r.avatar,p.targetAvatar);
    const target=r.avatar.slice(0,-4);
    assert.deepEqual(fs.readFileSync(path.join(f.d.characters,r.avatar)),f.card);assert.deepEqual(fs.readFileSync(path.join(f.d.characters,target+'.json')),f.sidecar);
    assert.deepEqual(fs.readFileSync(path.join(f.d.chats,target,'parent.jsonl')),f.a);assert.deepEqual(fs.readFileSync(path.join(f.d.chats,target,'other.jsonl')),f.b);
    for(const [p,hash] of Object.entries(before))assert.equal(inventory(f.d)[p],hash,p);
    assert.throws(()=>restoreRoleVault(f.d,v,p.nonce,p.planSha),/冲突|变化/);
});
test('world reuse never overwrites same-name different bytes; dry-run collision and tampered archive leave files unchanged',t=>{
    const f=fixture(t),v=exportRoleVault(f.d,'old.png');const dest=root(t);
    put(path.join(dest.worlds,'Lore-V2.json'),j({entries:{0:{content:'another person'}}}));
    const before=inventory(dest),p=previewRoleRestore(dest,v);assert.equal(p.canRestore,false);assert.ok(p.blockers.some(x=>x.includes('同名')));
    assert.throws(()=>restoreRoleVault(dest,v,p.nonce,p.planSha));assert.deepEqual(inventory(dest),before);
    const tampered=structuredClone(v);tampered.files.find(x=>x.kind==='chat').data=Buffer.from('changed').toString('base64');
    assert.throws(()=>previewRoleRestore(dest,tampered),/校验/);assert.deepEqual(inventory(dest),before);
    const fresh=root(t);const p2=previewRoleRestore(fresh,v);
    put(path.join(fresh.characters,p2.targetAvatar),f.other);let state=inventory(fresh);
    assert.throws(()=>restoreRoleVault(fresh,v,p2.nonce,p2.planSha));assert.deepEqual(inventory(fresh),state);
});
test('fresh-account independent restore includes original missing worlds; failure injection rolls back only new owned files and keeps other roles',t=>{
    const f=fixture(t),v=exportRoleVault(f.d,'old.png'),dest=root(t);
    put(path.join(dest.characters,'existing.png'),f.other);const before=inventory(dest);
    const p=previewRoleRestore(dest,v);assert.ok(p.canRestore);assert.deepEqual(p.worlds.map(x=>x.action),['create-exclusive','create-exclusive']);
    assert.throws(()=>restoreRoleVault(dest,v,p.nonce,p.planSha,phase=>{if(phase==='before-card')throw Error('synthetic interrupted write');}),{code:'ROLE_VAULT_RESTORE_FAILED'});
    assert.deepEqual(inventory(dest),before);assert.deepEqual(fs.readdirSync(dest.chats),[]);
    const p2=previewRoleRestore(dest,v),r=restoreRoleVault(dest,v,p2.nonce,p2.planSha);
    assert.deepEqual(fs.readFileSync(path.join(dest.worlds,'Lore-V2.json')),f.w2);assert.deepEqual(fs.readFileSync(path.join(dest.worlds,'Lore-V3.json')),f.w3);
    assert.ok(fs.existsSync(path.join(dest.characters,r.avatar)));assert.deepEqual(fs.readdirSync(dest.groups),[]);assert.deepEqual(fs.readdirSync(dest.groupChats),[]);
});
test('missing world already referenced by another role or globally is not created as side effect',t=>{
    const f=fixture(t),v=exportRoleVault(f.d,'old.png'),shared=root(t);
    put(path.join(shared.characters,'other.png'),makePng(v2,co(v3,'Lore-V2')));
    put(path.join(shared.root,'settings.json'),j({world_info_settings:{world_info:{globalSelect:['Lore-V3']}}}));
    const before=inventory(shared),p=previewRoleRestore(shared,v);assert.equal(p.canRestore,false);assert.deepEqual(p.worlds.map(x=>x.action),['blocked-shared-reference','blocked-shared-reference']);
    assert.throws(()=>restoreRoleVault(shared,v,p.nonce,p.planSha));assert.deepEqual(inventory(shared),before);
});
test('read-only archive does not guess a malformed chat or copy an unrecognized future card into live role library',t=>{
    const d=root(t);const avatar='future.png',p=path.join(d.characters,avatar);
    const future=makePng(v2,v3.replace('chara_card_v3','chara_card_v4').replace('"3.0"','"4.0"'));
    put(p,future);const v=exportRoleVault(d,avatar);assert.equal(v.actor.recognized,false);assert.equal(previewRoleRestore(d,v).canRestore,false);assert.deepEqual(fs.readFileSync(p),future);
    fs.mkdirSync(path.join(d.chats,'future'));put(path.join(d.chats,'future','bad.jsonl'),Buffer.from('invalid'));
    const before=inventory(d);assert.throws(()=>exportRoleVault(d,avatar));assert.deepEqual(inventory(d),before);
});

test('restored role activity pointer CAS preserves PNG, accepts existing histories only, and remembers correct role on reopen',t=>{
    const f=fixture(t),archive=exportRoleVault(f.d,'old.png'),p=previewRoleRestore(f.d,archive),r=restoreRoleVault(f.d,archive,p.nonce,p.planSha);
    const before=fs.readFileSync(path.join(f.d.characters,r.avatar));
    const state=readRoleVaultSelection(f.d,r.avatar);assert.equal(state.activeChat,'other');
    const receipt=saveRoleVaultSelection(f.d,r.avatar,'parent',state.revision);assert.equal(receipt.ok,true);assert.equal(receipt.activeChat,'parent');
    assert.equal(readRoleVaultSelection(f.d,r.avatar).activeChat,'parent');
    assert.throws(()=>saveRoleVaultSelection(f.d,r.avatar,'other',state.revision),{code:'ROLE_VAULT_SELECTION_CHANGED'});
    assert.throws(()=>saveRoleVaultSelection(f.d,r.avatar,'missing',receipt.revision));
    assert.equal(readRoleVaultSelection(f.d,'old.png'),null);
    assert.deepEqual(fs.readFileSync(path.join(f.d.characters,r.avatar)),before);
    const again=exportRoleVault(f.d,r.avatar);assert.equal(again.actor.activeChat,'parent');
});

test('legacy extraBooks settings are archived by actual avatar stem with original bound world bytes and restored into independent binding repository',t=>{
    const f=fixture(t);const auxiliary=put(path.join(f.d.worlds,'Auxiliary.json'),Buffer.from(' { "entries": {"0":{"content":"extra original"}} }\r\n'));
    put(path.join(f.d.worlds,'OtherAux.json'),j({entries:{0:{content:'other role auxiliary'}}}));
    put(path.join(f.d.root,'settings.json'),j({world_info_settings:{world_info:{charLore:[{name:'old',extraBooks:['Auxiliary']},{name:'other',extraBooks:['OtherAux']}]}}}));
    const before=inventory(f.d),v=exportRoleVault(f.d,'old.png');
    assert.deepEqual(v.refs.auxiliaryWorlds,['Auxiliary']);assert.deepEqual(Buffer.from(v.files.find(x=>x.kind==='world'&&x.name==='Auxiliary.json').data,'base64'),auxiliary);
    assert.ok(!v.files.some(x=>x.name==='OtherAux.json'));const p=previewRoleRestore(f.d,v);assert.equal(p.canRestore,true);
    const restored=restoreRoleVault(f.d,v,p.nonce,p.planSha),state=readRoleAuxBindings(f.d,restored.avatar);assert.equal(state.source,'repository');assert.deepEqual(state.additional,['Auxiliary']);
    const after=inventory(f.d);for(const [k,digest] of Object.entries(before))assert.equal(after[k],digest,k);
    assert.deepEqual(readRoleAuxBindings(f.d,'other.png').additional,['OtherAux']);assert.equal(readRoleAuxBindings(f.d,'old.png').source,'legacy');
    const exported=exportRoleVault(f.d,restored.avatar);assert.deepEqual(exported.refs.auxiliaryWorlds,['Auxiliary']);
});
