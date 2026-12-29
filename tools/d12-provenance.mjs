// Sidecar ties independently checked source and binary inventories. Never modify the package it attests.
import fs from 'node:fs';import path from 'node:path';import {execFileSync} from 'node:child_process';import {createHash} from 'node:crypto';
const sha=b=>createHash('sha256').update(b).digest('hex');
const [src,dist,output]=process.argv.slice(2).map(v=>path.resolve(v));
const lockPath=path.join(src,'deployment/release-inputs/build-inputs.lock.json'),lock=JSON.parse(fs.readFileSync(lockPath));
const receipt=JSON.parse(fs.readFileSync(path.join(dist,'.frost-distribution.json')));
const local=path.join(src,'.frost-source.json'),snapshot=fs.existsSync(local)?JSON.parse(fs.readFileSync(local)):null;
const git=fs.existsSync('C:/Program Files/Git/cmd/git.exe')?'C:/Program Files/Git/cmd/git.exe':'git';
const commit=snapshot?snapshot.head:execFileSync(git,['-C',src,'rev-parse','HEAD'],{encoding:'utf8',windowsHide:true}).trim();
if(!/^[a-f0-9]{40,64}$/.test(commit)||(!snapshot&&process.env.GITHUB_SHA&&commit!==process.env.GITHUB_SHA))throw Error('Unverified primary source identity');
const rust=execFileSync('rustc',['-vV'],{encoding:'utf8',windowsHide:true}).trim().split(/\r?\n/);
if(!rust.includes('release: '+lock.rust)||!rust.includes('host: '+lock.target))throw Error('Attestation compiler differs from lock.');
const host=fs.readFileSync(path.join(dist,'Frost Courtyard.exe'));if(receipt.files['Frost Courtyard.exe']!==sha(host))throw Error('Host differs from inventory');
const note={schema:1,channel:receipt.channel,source:{kind:snapshot?'full-frozen-inventory':'git-checkout',commit,workingSourceDigest:snapshot?.sourceDigest||null,sourceFileCount:snapshot?Object.keys(snapshot.files).length:null,stUpstream:lock.st.upstream,stPatchedTree:lock.st.tree,stPatchSha256:lock.st.patchSha256,releaseInputsLockSha256:sha(fs.readFileSync(lockPath))},toolchain:{pinnedNode:lock.node,nodeWindowsX64Sha256:lock.nodeWindowsX64Sha256,pinnedNpm:lock.npm,rust,target:lock.target},binary:{hostSha256:sha(host),allFiles:Object.keys(receipt.files).length,inventoryDigest:receipt.digest,components:receipt.components}};
if(output===dist||output.toLowerCase().startsWith(dist.toLowerCase()+path.sep))throw Error('Write outside the frozen distribution');
fs.writeFileSync(output,JSON.stringify(note,null,2)+'\n',{flag:'wx'});console.log(note.binary.allFiles,note.binary.inventoryDigest);
