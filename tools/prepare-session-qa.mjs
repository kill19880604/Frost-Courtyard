// Copy only frozen program bytes. Release slots themselves link to live data.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {inspect} from '../deployment/Operations/release-slots.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const id = process.argv[2] ?? '';
assert.match(id,/^[A-Za-z0-9_-]{1,80}$/);
const slot = path.join(root,'Runtime/Releases',id);
const verified = inspect(root,slot,{full:false});
const dest = path.join(root,'Cache/S0-QA',id);
const physical = p => assert.equal(fs.realpathSync.native(p).toLowerCase(), path.resolve(p).toLowerCase());
physical(path.dirname(dest));
const read = p => JSON.parse(fs.readFileSync(p,'utf8'));
const sha = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const frozen = read(path.join(slot,'.frost-code-files.json'));
fs.mkdirSync(dest);
const program = path.join(dest,'App');
function copy(rel, hash) {
    const base=rel.startsWith('tavern-kit/search/chrome-extension/') ? path.join(root,'Cache/ReleaseSeeds',id) : slot;
    const from=path.resolve(base,rel==='SillyTavern/config.yaml'?'SillyTavern/default/config.yaml':rel), to=path.resolve(program,rel);
    assert.ok(from.startsWith(base+path.sep) && to.startsWith(program+path.sep));
    fs.mkdirSync(path.dirname(to),{recursive:true});
    physical(path.dirname(to));
    fs.copyFileSync(from,to,fs.constants.COPYFILE_EXCL);
    assert.equal(sha(to),hash,rel);
}
for (const [rel,hash] of Object.entries(frozen)) copy(rel,hash);
for (const [name,kind] of [['SillyTavern','Web'],['tavern-kit','Bridge']]) {
    const deps=path.join(root,'Cache/DevelopmentDependencies',kind,'node_modules');
    physical(deps);
    const link=path.join(program,name,'node_modules');
    fs.symlinkSync(deps,link,'junction');
    assert.equal(fs.realpathSync.native(link),deps);
}
copy('node/node.exe',sha(path.join(slot,'node/node.exe')));
copy('SillyTavern/config.yaml',sha(path.join(program,'SillyTavern/default/config.yaml')));
const manifest=read(path.join(program,'docs/RELEASE_MANIFEST.json'));
for (const row of [...manifest.runtimeRequired,...manifest.testFiles,manifest.desktop.executable]) {
    if (row.path.startsWith('tavern-kit/search/chrome-extension/')) copy(row.path,row.sha256);
    assert.equal(sha(path.join(program,row.path)),row.sha256,row.path);
}
const receipt={id,verified,host:sha(path.join(program,'Frost Courtyard.exe')),index:sha(path.join(slot,'.frost-code-files.json'))};
fs.writeFileSync(path.join(dest,'qa-candidate.json'),JSON.stringify(receipt,null,2));
console.log(receipt);
