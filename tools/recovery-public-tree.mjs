// OFFLINE Git tree construction only. Never sets remote URLs, refs, tags, commits or pushes.
// The disposable bare database must have been cloned from the confirmed public main exclusively.
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import crypto from 'node:crypto';
import {execFileSync} from 'node:child_process';import {pathToFileURL} from 'node:url';
import {audit} from './recovery-public-eligibility.mjs';
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const expected=p=>fs.realpathSync.native(p).toLowerCase()===path.resolve(p).toLowerCase();
export function preparePublicTree({snapshot,bare,git,base,review}){
 if(!/^[a-f0-9]{40}$/.test(base)||!path.isAbsolute(git)||!expected(snapshot)||!expected(bare))throw Error('noncanonical input');
 const manifest=JSON.parse(fs.readFileSync(path.join(snapshot,'.frost-source.json')));
 const check=audit(snapshot,bare,base,git);
 if(review?.schema!==1||review.publicBase!==base||review.sourceDigest!==check.sourceDigest||!Array.isArray(review.decisions)||!Number.isInteger(review.reviewedFiles)||review.reviewedFiles!==check.checks)throw Error('review must cover this exact full source and public base');
 const flags=new Map(check.issues.map(x=>[x.p,x]));
 if(review.decisions.length!==flags.size)throw Error('each flag needs one explicit decision');
 for(const d of review.decisions){
   const x=flags.get(d.path);
   if(!x||x.sha256!==d.sha256||JSON.stringify([...x.reasons].sort())!==JSON.stringify([...(d.reasons||[])].sort())||d.decision!=='approved-for-public'||typeof d.basis!=='string'||d.basis.trim().length<12)throw Error('missing, duplicate or stale per-file decision');
   if(x.reasons.some(z=>['exclude-private-or-generated-path','local-account-name','private-key','known-token-format','private-id-reference'].includes(z)))throw Error('release must be sanitized first, not waived');
   flags.delete(d.path);
 }
 if(flags.size)throw Error('unreviewed path');
 const gitEnv=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('GIT_')));
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'frost-public-index-')),env={...gitEnv,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:path.join(tmp,'empty.cfg'),GIT_TERMINAL_PROMPT:'0',GIT_INDEX_FILE:path.join(tmp,'index')};
 fs.writeFileSync(path.join(tmp,'empty.cfg'),'');fs.mkdirSync(path.join(tmp,'no-hooks'));
 const call=(args,input)=>execFileSync(git,['-c','core.hooksPath='+path.join(tmp,'no-hooks'),'--git-dir='+bare,...args],{input,env,windowsHide:true,maxBuffer:64<<20});
 try{
   if(call(['rev-parse','--is-bare-repository']).toString().trim()!=='true'||call(['rev-parse','refs/heads/main^{commit}']).toString().trim()!==base)throw Error('requires isolated, exact public main base');
   call(['read-tree',base]);const original=new Map(call(['ls-tree','-rz',base]).toString().split('\0').filter(Boolean).map(x=>{const i=x.indexOf('\t');return[x.slice(i+1),x.slice(0,i).split(' ')];}));
   const updates=[];
   for(const [p,hash] of Object.entries(manifest.files)){
     const target=path.join(snapshot,...p.split('/'));if(!expected(target)||!fs.lstatSync(target).isFile()||fs.lstatSync(target).nlink!==1)throw Error('input lost physical identity');
     const bytes=fs.readFileSync(target);if(sha(bytes)!==hash)throw Error('file changed after review');
     const previous=original.get(p),mode=previous?.[0]??'100644';
     if(mode!=='100644'&&mode!=='100755')throw Error('not a regular public file');
     const id=call(['hash-object','-w','--stdin'],bytes).toString().trim();updates.push(mode+' '+id+'\t'+p+'\0');
   }
   call(['update-index','-z','--index-info'],Buffer.from(updates.join('')));
   const tree=call(['write-tree']).toString().trim();
   // Verify exact public-tree bytes, including that unrelated prior public files remain unchanged.
   const actual=new Map(call(['ls-tree','-rz',tree]).toString().split('\0').filter(Boolean).map(x=>{const i=x.indexOf('\t');return[x.slice(i+1),x.slice(0,i).split(' ')];}));
   for(const [p,entry] of original)if(!Object.hasOwn(manifest.files,p)&&JSON.stringify(actual.get(p))!==JSON.stringify(entry))throw Error('existing public file changed outside reviewed set');
   const verified=new Map();for(const [p,v] of Object.entries(manifest.files)){const entry=actual.get(p);if(!entry)throw Error('tree missing path');const id=entry[2];if(!verified.has(id))verified.set(id,sha(call(['cat-file','blob',id])));if(verified.get(id)!==v)throw Error('public tree bytes mismatch');}
   if(actual.size!==new Set([...original.keys(),...Object.keys(manifest.files)]).size)throw Error('tree contains unreviewed additional paths');
   return {schema:1,publicBase:base,tree,sourceDigest:check.sourceDigest,verifiedFiles:check.checks,reviewedFlags:check.reviewCount,newFiles:check.counts.new,changedFiles:check.counts.changed,remoteChanged:false,scope:'offline Git object tree only; not a remote recovery receipt'};
 }finally{for(const name of ['index','index.lock','empty.cfg']){try{fs.unlinkSync(path.join(tmp,name));}catch(e){if(e.code!=='ENOENT')throw e;}}fs.rmdirSync(path.join(tmp,'no-hooks'));fs.rmdirSync(tmp);}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
 const [snapshot,bare,git,base,reviewFile,receipt]=process.argv.slice(2);if(!receipt)throw Error('SNAPSHOT DISPOSABLE_PUBLIC_BARE ABS_GIT PUBLIC_MAIN REVIEW_JSON NEW_RECEIPT');
 const r=preparePublicTree({snapshot,bare,git,base,review:JSON.parse(fs.readFileSync(reviewFile))});fs.writeFileSync(receipt,JSON.stringify(r,null,2)+'\n',{flag:'wx'});console.log(r);
}
