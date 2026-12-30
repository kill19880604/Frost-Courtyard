// Check externally reviewed identity before trusting a package's manifest or copying a byte.
import fs from 'node:fs';import path from 'node:path';import {createHash} from 'node:crypto';import {fileURLToPath} from 'node:url';import {execFileSync} from 'node:child_process';
import {componentPaths,installComponents,writeBinding,refsForSlot} from './slot-components.mjs';
const moduleDir=path.dirname(fileURLToPath(import.meta.url)),sha=b=>createHash('sha256').update(b).digest('hex');
const ensure=(v,m)=>{if(!v)throw Error(m)};
export function readVerifiedDistribution(folder,expectedDigest){
 const root=fs.realpathSync.native(folder);ensure(/^[0-9a-f]{64}$/.test(expectedDigest||''),'Independently approved FROST_DISTRIBUTION_SHA256 required.');
 const ledger=path.join(root,'.frost-distribution.json');ensure(fs.lstatSync(ledger).isFile()&&fs.realpathSync.native(ledger).toLowerCase()===ledger.toLowerCase(),'Distribution ledger must be an ordinary file');
 const d=JSON.parse(fs.readFileSync(ledger,'utf8'));ensure(d.schema===1&&d.channel==='SignedRelease'&&d.digest===expectedDigest&&d.files&&typeof d.files==='object','Unexpected distribution/channel/digest.');
 const rows=Object.entries(d.files).sort(([a],[b])=>a.localeCompare(b,'en'));ensure(sha(Buffer.from(JSON.stringify(rows)))===expectedDigest,'Distribution ledger differs from approved digest.');
 for(const [rel,h] of rows){ensure(typeof rel==='string'&&!/[\\:]/.test(rel)&&!rel.split('/').some(n=>!n||n==='.'||n==='..')&&!path.isAbsolute(rel)&&/^[a-f0-9]{64}$/.test(h),'Invalid distribution file record');const p=path.join(root,rel);
  ensure(fs.lstatSync(p).isFile()&&fs.realpathSync.native(p).toLowerCase()===p.toLowerCase()&&sha(fs.readFileSync(p))===h,'Package does not match approved bytes: '+rel)}
 for(const k of ['Frost Courtyard.exe','node/node.exe','docs/RELEASE_MANIFEST.json'])ensure(k in d.files,'Missing program input: '+k);
 return d;
}
export function prepareSignedDistribution(root,next,distribution,contract){
 const dist=fs.realpathSync.native(distribution),d=readVerifiedDistribution(dist,process.env.FROST_DISTRIBUTION_SHA256);
 // Inspect the source executable AND actual receiving root even before populating Runtime.
 execFileSync('pwsh',['-NoProfile','-NonInteractive','-File',path.join(moduleDir,'release-trust.ps1'),'-Candidate',path.join(dist,'Frost Courtyard.exe'),'-Reference',path.join(root,'App','Frost Courtyard.exe'),'-DestinationParent',root,'-ExecutionRoot',root,'-ProgramRoot',dist,'-ExpectedThumbprint',process.env.FROST_PUBLISHER_THUMBPRINT||'','-RequireTrusted'],{windowsHide:true,stdio:['ignore','inherit','inherit']});
 const binding=installComponents(root,dist,d);fs.mkdirSync(next);writeBinding(next,binding);
 const skip=[...Object.values(componentPaths).map(n=>n+'/'),'SillyTavern/config.yaml','Initialize-Portable.ps1'];
 for(const [r,h] of Object.entries(d.files)){if(skip.some(s=>s.endsWith('/')?r.startsWith(s):r===s))continue;
  const p=path.join(next,r);fs.mkdirSync(path.dirname(p),{recursive:true});fs.copyFileSync(path.join(dist,r),p,fs.constants.COPYFILE_EXCL);ensure(sha(fs.readFileSync(p))===h,'Distribution changed while copying: '+r);}
 return refsForSlot(root,next,contract).spec;
}
