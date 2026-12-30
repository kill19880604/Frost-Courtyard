// Reuse is allowed only for two independent, byte-identical cold-built PEs AND identical complete desktop inputs.
import fs from 'node:fs';import path from 'node:path';import {createHash} from 'node:crypto';
const hash=b=>createHash('sha256').update(b).digest('hex');const must=(v,m)=>{if(!v)throw Error(m)};
export function desktopInputDigest(run){
 const base=fs.realpathSync.native(run),receipt=JSON.parse(fs.readFileSync(path.join(base,'.frost-source.json'))),lock=JSON.parse(fs.readFileSync(path.join(base,'deployment/release-inputs/build-inputs.lock.json')));
 const found=Object.keys(receipt.files).filter(n=>n.startsWith('desktop-app/')).sort();must(found.includes('desktop-app/src-tauri/Cargo.lock')&&found.includes('desktop-app/src-tauri/Cargo.toml')&&found.includes('desktop-app/src-tauri/app.manifest')&&found.includes('desktop-app/splash/index.html'),'Incomplete desktop input inventory');
 const rows=found.map(n=>{const f=path.join(base,n);must(fs.lstatSync(f).isFile()&&fs.realpathSync.native(f).toLowerCase()===f.toLowerCase(),'Linked build input '+n);const d=hash(fs.readFileSync(f));must(d===receipt.files[n],'Cold build input changed: '+n);return[n,d]});
 // The full desktop source, splash, resources, lock, and pinned compiler/production profile must match.
 const recipe=fs.readFileSync(path.join(base,'tools/d12-rehearsal.ps1'),'utf8');
 must(recipe.includes("'build','--release','--features','custom-protocol','--offline','--locked'")&&recipe.includes('link-arg=/Brepro')&&recipe.includes('--remap-path-prefix='),'Unsupported prior compilation recipe');
 must(recipe.includes('native-path-policy-v2')&&recipe.includes("tools/d12-native-privacy.mjs"),'Old host build with no private-path gate cannot be reused');const privacy=hash(fs.readFileSync(path.join(base,'tools/d12-native-privacy.mjs')));
 const cfg={privacyPolicy:'native-path-policy-v2',privacy,rust:lock.rust,target:lock.target,stEpochSource:lock.st.upstream,profile:'release/custom-protocol;offline;locked;/Brepro;remap-to-/frost'};
 return {files:found.length,digest:hash(JSON.stringify({cfg,rows})),cfg};
}
export function verifyColdPair(prior,current){
 const dirs=['first','second'].map(n=>fs.realpathSync.native(path.join(prior,n))),a=desktopInputDigest(dirs[0]),b=desktopInputDigest(dirs[1]),c=desktopInputDigest(current);
 must(dirs[0]!==dirs[1]&&a.digest===b.digest&&a.digest===c.digest,'Frozen desktop source, toolchain or build recipe changed: must compile again');
 const paths=['first','second'].map(n=>path.join(prior,n+'-target/release/frost-courtyard.exe')); const stats=paths.map(p=>fs.statSync(p,{bigint:true}));
 must(stats[0].ino!==0n&&stats[1].ino!==0n&&(stats[0].dev!==stats[1].dev||stats[0].ino!==stats[1].ino),'The two host outputs must be independent physical files');
 const hashes=paths.map(p=>hash(fs.readFileSync(p)));must(hashes[0]===hashes[1],'Cold host binaries differ; reuse refused');
 return {sourceInputs:c.files,sourceDigest:c.digest,hostSha256:hashes[0],separateFiles:true,feature:'custom-protocol'};
}
if(import.meta.main)console.log(JSON.stringify(verifyColdPair(process.argv[2],process.argv[3]),null,2));
