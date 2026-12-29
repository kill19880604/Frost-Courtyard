// Sign-off evidence only: every comparison is raw bytes. Does not install, modify source, or approve publication.
import fs from 'node:fs';import path from 'node:path';import {createHash} from 'node:crypto';import {fileURLToPath} from 'node:url';import {compare as matchesCandidate} from './qa-source-equivalence.mjs';import {verifyColdPair} from './d12-host-inputs.mjs';import {compare as diffFiles} from './d12-receipt.mjs';
const [qaDir,work,cold,report]=process.argv.slice(2).map(x=>path.resolve(x));
const sha=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex'),json=p=>JSON.parse(fs.readFileSync(p,'utf8')),need=(v,s)=>{if(!v)throw Error(s)};
const before=json(path.join(qaDir,'qa-candidate.json'));need(before.releaseEligible===false,'Use a frozen isolated QA candidate only');
const source=json(path.join(work,'freeze','.frost-source.json')),stPolicy=json(path.join(work,'freeze','deployment/release-inputs/st-text-bytes.json')),bases={},sets=[];
for(const r of ['first','second']){
 const pkg=path.join(work,r+'-package'),d=json(path.join(pkg,'.frost-distribution.json')),g2=matchesCandidate(pkg,qaDir),host=verifyColdPair(cold,path.join(work,r));need(d.channel==='QA'&&g2.sourceAndCandidateAgree,'Actual package source does not match the G2 candidate.');
 const exe='Frost Courtyard.exe',extra=[exe,'extensions/courtyard-workspace/index.js','extensions/courtyard-workspace/bundle.css','SillyTavern/dist/prebuilt/current/lib.js','SillyTavern/dist/prebuilt/current/lib.js.gz'];
 const assets={};for(const n of extra){const h=sha(path.join(pkg,n));need(h===sha(path.join(qaDir,'App',n)),'Visible runtime differs: '+n);assets[n]=h;}
 const m='SillyTavern/dist/prebuilt/current/manifest.json',a=json(path.join(qaDir,'App',m)),b=json(path.join(pkg,m)),different=[...new Set([...Object.keys(a),...Object.keys(b)])].filter(k=>JSON.stringify(a[k])!==JSON.stringify(b[k]));
 need(different.every(k=>k==='builtAt')&&a.inputFingerprint===b.inputFingerprint,'Prebuilt identity differs beyond its deterministic timestamp');
 const log=fs.readFileSync(path.join(work,r+'.log'),'utf8'),step5=log.split('[verify] 5/6 Run full unit test suite...')[1]?.split('[verify] 6/6')[0];
 need(log.includes('[verify] ALL CHECKS PASSED.')&&log.includes('Privacy, secret & compliance boundary gate passed (0 findings).')&&step5&&/\./.test(step5),'Full local verify not proven');
 const passes=step5.split(/\r?\n/).filter(s=>/^\.+$/.test(s.trim())).join('').length;
 bases[r]={sourceRows:g2.rows,actualPackageMatchesG2:g2.sourceAndCandidateAgree,sourceDiffs:g2.different.length,assetSHA256:assets,prebuiltInputFingerprint:b.inputFingerprint,metadataDifference:different,hostProof:host,fullSuitePassedDots:passes,privacyFindings:0,distributionFiles:Object.keys(d.files).length,distributionDigest:d.digest,components:d.components};sets.push(d.files);
}
const delta=diffFiles(...sets);need(delta.same&&bases.first.distributionDigest===bases.second.distributionDigest,'Two independent real packages differ');
const c=fs.readFileSync(path.join(work,'verified-compare.log'),'utf8');
need(c.includes('"different": []')&&c.split(/\r?\n/).filter(s=>/^Verified\s+\d+\s+[a-f0-9]{64}/.test(s)).length===2,'Run Compare to rescan both real package directories first');
const out={schema:1,qualified:'local QA build, not a production installation',baseCommit:source.head,sourceFiles:Object.keys(source.files).length,sourceDigest:source.sourceDigest,reviewedCRLFEntries:Object.keys(stPolicy.files).length,uiCandidate:before.id,uiIndex:before.index,independentByteDifferenceCount:delta.changed.length,runs:bases,notPerformed:['public issuance or signing','remote hosted CI','install or shortcut cutover','online QQ send, paid model call, or GPU render']};fs.writeFileSync(report,JSON.stringify(out,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({files:bases.first.distributionFiles,digest:bases.first.distributionDigest,rows:bases.first.sourceRows,tests:bases.first.fullSuitePassedDots,byteDifferences:0}));
