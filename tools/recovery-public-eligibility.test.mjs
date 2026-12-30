import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import {fileReasons} from './recovery-public-eligibility.mjs';
const r=(p,s='',known=false)=>fileReasons(p,Buffer.from(s),known);
test('ordinary source, docs and public equality do not expand scope',()=>{assert.deepEqual(r('tavern-kit/data/serializer.mjs','export const version=2;'),[]);assert.deepEqual(r('a.png','abc',true),[]);assert.ok(r('Data/A/a.json','',true).includes('exclude-private-or-generated-path'));});
test('pending by design for binaries, caches, user roots and embedded binary git diff',()=>{for(const p of ['a/__pycache__/a.pyc','Models/latest.gguf','runtime/tool.exe','.git/config','tavern-kit/browser-profile/foo','test/.env.local','secrets.json'])assert.ok(r(p).includes('exclude-private-or-generated-path'),p);assert.ok(r('icons/new.png','PNG').includes('manual-binary-distribution-rights-and-metadata'));assert.ok(r('deployment/patch','x\nGIT binary patch\n').includes('embedded-binary-diff-needs-rights-and-metadata-review'));});
test('local keys, user paths, private chat references and addresses reduce to categories, not matched text',()=>{const b=['C:'+String.fromCharCode(92)+'Users'+String.fromCharCode(92)+'fixture-name','https://fixture:pass@example.invalid','fixture@example.invalid','codex:'+'//threads/12345678-abcd-1234-abcdefabcdef','ghp_'+'A'.repeat(28),'-----BEGIN '+'PRIVATE KEY-----'].join('\n');assert.deepEqual(r('work.mjs',b).sort(),['credential-in-url','email-contact','known-token-format','local-home-path','private-id-reference','private-key'].sort());});
test('existing public voice profile is not exempt from neutral source projection',()=>{
 const p='tavern-kit/voice/profile.json';
 assert.ok(r(p,JSON.stringify({name:'legacy example',version:'v5turbo'}),true).includes('exclude-private-or-generated-path'));
 assert.ok(r(p,JSON.stringify({name:'neutral fixture',version:'fixture-only',fixtureOnly:true}),true).includes('exclude-private-or-generated-path'));
 const approved=fs.readFileSync(new URL('../tavern-kit/voice/profile.public.fixture.json',import.meta.url),'utf8');assert.deepEqual(r(p,approved,true),['public-voice-placeholder-review']);
});
