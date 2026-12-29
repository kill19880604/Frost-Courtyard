// An external independent review can authorize *exact private first-party source bytes*;
// it need not be on GitHub and the authoring tree does not become trusted. No source is run.
import path from 'node:path';import fs from 'node:fs';import {randomUUID} from 'node:crypto';
import {sha,hex,need,id,ordinary,safeRel,pathsEqual,within,hfile} from './files.mjs';
import {knownPrograms,requireProtected} from './boundary.mjs';
export function pinnedJson(f,pin){need(hex(pin),'Supply reviewer digest through an independent channel');ordinary(f);const b=fs.readFileSync(f);need(sha(b)===pin,'Document differs from its independently supplied SHA-256');need(b[0]!==0xef&&b.length>2,'Expected independent UTF-8 JSON without BOM');return JSON.parse(b.toString('utf8'));}
export const sourceDigest=files=>sha(Buffer.from(JSON.stringify(Object.entries(files).map(([n,v])=>[n,v.sha256,v.bytes]).sort(([a],[b])=>a.localeCompare(b,'en')))));
function allowFirstParty(n){safeRel(n);return !/(?:^|\/)(?:\.git|\.env(?:\.[^/]*)?|node_modules|__pycache__|target|credentials|secrets|private|browser-profile)(?:\/|$)|^(?:App|Data|Models|Engines|Library|Cache|Logs|Runtime|Settings|Temp|Backups|Release|Storage)(?:\/|$)|^SillyTavern\/(?:data|backups|config\.yaml)(?:\/|$)|^tavern-kit\/(?:data|logs|qq\/(?:store|runtime|llbot-local-fork)|voice\/models)(?:\/|$)|\.(?:exe|dll|node|pfx|key|p12|ckpt|safetensors|pt|pth|whl|wasm|py[cod])$/i.test(n);}
function checked(r){need(r?.schema===2&&r.kind==='independently-reviewed-local-source'&&id(r.snapshotId)&&id(r.component)&&hex(r.sourceDigest)&&r.ownerAuthorizedExistingWork===true&&r.review?.independent===true&&typeof r.review.auditor==='string'&&r.review.auditor.trim().length>=3&&Array.isArray(r.review.baselines)&&r.review.baselines.length>0&&r.review.baselines.every(x=>typeof x.reference==='string'&&x.reference.trim()&&hex(x.sha256))&&r.review.reviewedDelta===true&&r.review.noPrivatePayload===true&&r.files&&Object.keys(r.files).length,'Independent delta/closure and preserved history evidence is incomplete');
 need(['source-transfer-only','isolated-build-input','runtime-source-approval'].includes(r.purpose),'Explicit limited receipt purpose is required');
 if(r.purpose==='runtime-source-approval')need(r.runtimeApproved===true&&r.review.reviewedDynamicLoads===true&&['core-isolated','specified-full'].includes(r.runtimeScope),'Runtime approval requires independent dynamic-load review for a declared scope');
 else{need(r.runtimeApproved===false&&r.review.reviewedDynamicLoads!==true,'Source transfer or build does not authorize any application runtime');if(r.purpose==='isolated-build-input')need(r.review.reviewedBuildRecipe===true&&r.review.noPrivateRuntime===true&&hex(r.review.buildRecipeSha256)&&hex(r.review.toolchainReceiptSha256),'Isolated build approval must bind its executable recipe and real toolchain');}
 const seen=new Set();for(const [n,v] of Object.entries(r.files)){need(allowFirstParty(n)&&!seen.has(n.toLowerCase())&&hex(v.sha256)&&Number.isSafeInteger(v.bytes)&&v.bytes>=0&&v.bytes<=256*1024*1024,'Not eligible private first-party source: '+n);seen.add(n.toLowerCase());}need(r.sourceDigest===sourceDigest(r.files),'Reviewed source record does not bind each file');return r;}
function sourceFile(root,n){ordinary(root,true);let p=root;for(const part of n.split('/').slice(0,-1)){p=path.join(p,part);ordinary(p,true);}const f=path.join(root,n);ordinary(f);return f;}
export function takeApproved(f,row){ordinary(f);const fd=fs.openSync(f,fs.constants.O_RDONLY);try{const s=fs.fstatSync(fd,{bigint:true});need(s.isFile()&&s.nlink===1n&&s.size===BigInt(row.bytes)&&row.bytes<=256*1024*1024,'Approved file identity/size changed');const b=fs.readFileSync(fd);need(b.length===row.bytes&&sha(b)===row.sha256,'Bytes no longer match independent review: '+path.basename(f));return b;}finally{fs.closeSync(fd);}}
export function reviewLocalSource({record,pin,input,component,expected,fixture=null}){
 const r=checked(pinnedJson(record,pin));if(component)need(component===r.component,'Reviewed component mismatch');if(expected)need(expected===r.sourceDigest,'Wrong separately accepted source digest');
 const root=path.resolve(input);ordinary(root,true);need(!within(root,record),'Keep approval outside the reviewed source tree');for(const [n,row] of Object.entries(r.files)){const bytes=takeApproved(sourceFile(root,n),row);if(fixture)need(bytes.toString('utf8').startsWith('SYNTHETIC FROST B '),'Only fixtures allowed');}
 return {r,root,files:Object.keys(r.files).length};
}
export function acquireReviewedSource({record,pin,input,tools,toolDigests,fixture=null}){
 const {r,root,files}=reviewLocalSource({record,pin,input,fixture});need(!fixture,'Real acquisition requires protected tooling');
 // The operator pins the independent review, including the *actual* executing acquisition tools and Node.
 const required=Object.keys(tools);need(r.acquisitionTools&&Object.keys(r.acquisitionTools).length===required.length&&required.every(n=>r.acquisitionTools[n]===hfile(tools[n])),'Running acquisition tools differ from the independently reviewed versions');
 requireProtected(Object.values(tools));const local=path.dirname(knownPrograms());requireProtected([local]);
 let parent=local;for(const n of ['Frost Courtyard BuildInputs','snapshots']){parent=path.join(parent,n);if(!fs.existsSync(parent))fs.mkdirSync(parent);ordinary(parent,true);requireProtected([parent]);}
 const final=path.join(parent,r.snapshotId);need(!within(root,final)&&!within(final,root)&&!fs.existsSync(final),'Never overwrite a prior acquisition or nest in an input');
 const pend=path.join(parent,'.receiving-'+randomUUID());fs.mkdirSync(pend);ordinary(pend,true);requireProtected([pend]);const dirs=new Set([pend]);
 for(const [n,row] of Object.entries(r.files)){const b=takeApproved(sourceFile(root,n),row),parts=n.split('/');let d=pend;for(const sub of parts.slice(0,-1)){d=path.join(d,sub);if(!fs.existsSync(d))fs.mkdirSync(d);ordinary(d,true);dirs.add(d);}
 const out=path.join(pend,n);fs.writeFileSync(out,b,{flag:'wx',flush:true});ordinary(out);need(hfile(out)===row.sha256,'Protected filesystem write changed');}
 requireProtected([...dirs,...Object.keys(r.files).map(n=>path.join(pend,n))],{fullAncestors:false});fs.renameSync(pend,final);
 return {snapshotId:r.snapshotId,component:r.component,sourceDigest:r.sourceDigest,path:final,files,origin:'specifically reviewed local source',executed:false,programsWritten:false,originalChanged:false};
}

export function verifyBuildSource({record,pin,input,component,expected,fixture,protect,scope}){
 const proof=reviewLocalSource({record,pin,input,component,expected,fixture});
 need(proof.r.purpose==='runtime-source-approval'&&proof.r.runtimeApproved===true&&(proof.r.runtimeScope==='specified-full'||proof.r.runtimeScope===scope),'Limited source/build receipts cannot approve a runnable program');
 const boundary=fixture?path.join(fixture.top,'protected','BuildInputs','snapshots'):path.join(path.dirname(knownPrograms()),'Frost Courtyard BuildInputs','snapshots'),root=path.join(boundary,proof.r.snapshotId);
 need(pathsEqual(root,input),'The authoring directory is data for review, not an executable build origin. Acquire the single reviewed snapshot in the fixed build-input domain.');
 const expectedFiles=new Set(Object.keys(proof.r.files)),dirs=new Set(['']);for(const n of expectedFiles){const parts=n.split('/');for(let i=1;i<parts.length;i++)dirs.add(parts.slice(0,i).join('/'));}
 const check=[root];function visit(d,rel){for(const e of fs.readdirSync(d,{withFileTypes:true})){const n=rel?rel+'/'+e.name:e.name,p=path.join(d,e.name);if(e.isDirectory()){need(dirs.has(n),'Unknown directory in closed source input');ordinary(p,true);check.push(p);visit(p,n);}else{need(expectedFiles.has(n),'Unreviewed file in actual build input');ordinary(p);check.push(p);}}}visit(root,'');protect([root]);protect(check,{fullAncestors:false});return proof;
}
