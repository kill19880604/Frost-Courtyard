// Read-only local preflight. NEVER pushes, publishes, stages, copies or redacts files.
// The caller supplies one complete, approved-source snapshot, NOT the user's live working tree.
import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';
import {execFileSync} from 'node:child_process';import {pathToFileURL} from 'node:url';
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const normalized=s=>process.platform==='win32'?s.toLowerCase():s;
const relative=s=>typeof s==='string'&&s.length>0&&!s.includes('\\')&&!/[:\u0000-\u001f]/.test(s)&&s.split('/').every(x=>x&&x!=='.'&&x!=='..');
const markers=[
 ['local-home-path', /(?:[a-z]:[\\/]+(?:users|documents and settings)[\\/]+|\/(?:home|Users)\/)(?!<|%|\$|\*|\{)[\w.\-\u0080-\uffff]+/i],
 ['private-key',/-----BEGIN (?:RSA |OPENSSH |EC |DSA |PGP )?PRIVATE KEY(?: BLOCK)?-----/i],
 ['known-token-format',/\b(?:github_pat_[A-Za-z0-9_]{35,}|gh[pousr]_[A-Za-z0-9]{20,}|sk-(?:proj-|ant-)?[A-Za-z0-9_-]{24,}|AKIA[A-Z0-9]{16}|AIza[A-Za-z0-9_-]{34,}|ya29\.[A-Za-z0-9_-]{25,})/],
 ['credential-in-url',/https?:\/\/[^/\s:@]{1,96}:[^/@\s]{1,256}@/i],
 ['literal-credential',/(?:\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|authorization)\b["']?\s*[:=]\s*["'])(?:bearer\s+)?[A-Za-z0-9+/_.=-]{14,}["']/i],
 ['email-contact',/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i],
 ['private-id-reference',/\b(?:codex:\/\/threads\/|libfile_[a-z0-9_-]{12,}|chatgpt\.com\/(?:c|share)\/[a-z0-9-]{12,})/i],
];
const binaryExt=/\.(?:png|webp|jpe?g|gif|ico|bmp|zip|gz|tar|7z|exe|dll|pyd|pdb|pyc|onnx|ckpt|pt|safetensors|mp[34]|wav|woff2?)$/i;
const unsafeSegments=/(?:^|\/)(?:\.git(?:\/|$)|\.env(?:\.|$)|__pycache__\/|node_modules\/|\.ssh\/|\.aws\/|cookies(?:\.|\/|$)|credentials(?:\.json|\.db)$|secrets\.json$|browser-profile\/|default-user\/|accounts\/credentials|release-signing\/)|\.(?:pfx|p12|pem|key|pyc|pyo|sqlite3?|gguf|ckpt|safetensors)$/i;
// Feature source under tavern-kit/data is NOT equivalent to a local user's top-level Data.
const unsafeRoot=/^(?:App|Data|Cache|Models|Library|Logs|Engines|Runtime|Backup|\.git)(?:\/|$)/i;
function regular(root,rel){if(!relative(rel))throw Error('invalid manifest path');let p=root;for(const name of rel.split('/')){p=path.join(p,name);const st=fs.lstatSync(p);if(st.isSymbolicLink()||normalized(fs.realpathSync.native(p))!==normalized(p))throw Error('snapshot contains a redirected path');}if(!fs.lstatSync(p).isFile()||fs.lstatSync(p).nlink!==1)throw Error('file is not standalone and ordinary');return p;}
// The reviewed placeholder bytes are intentionally non-deployable and not a source copy of the local speaker.
export const isPublicVoicePlaceholder=bytes=>sha(bytes)==='082d328f0ae05da188373def6f4fdaacfa10be77ce64d42491705fdbce74fcf9';
export function fileReasons(rel,bytes,alreadyPublic=false){
 const out=new Set();if(!relative(rel)||unsafeRoot.test(rel)||unsafeSegments.test(rel))out.add('exclude-private-or-generated-path');
 if(['tavern-kit/voice/profile.json','tavern-kit/voice/profile.public.fixture.json'].includes(rel)){if(!isPublicVoicePlaceholder(bytes))out.add('exclude-private-or-generated-path');else out.add('public-voice-placeholder-review');}
 if(alreadyPublic)return [...out].sort();
 if(binaryExt.test(rel)||bytes.subarray(0,8192).includes(0)){out.add('manual-binary-distribution-rights-and-metadata');return [...out].sort();}
 const raw=bytes.toString('utf8');for(const [cat,re] of markers)if(re.test(raw))out.add(cat);
 const account=process.env.USERNAME||process.env.USER||'';if(account.length>=3&&!/^(?:user|root|admin|administrator|runner|system)$/i.test(account)&&raw.toLowerCase().includes(account.toLowerCase()))out.add('local-account-name');
 if(/(?:^|\n)GIT binary patch(?:\r?\n)/.test(raw))out.add('embedded-binary-diff-needs-rights-and-metadata-review');
 if(rel.endsWith('package-lock.json')&&/"resolved"\s*:\s*"(?!(?:https:\/\/registry\.npmjs\.org\/|https:\/\/github\.com\/))[^"]+"/i.test(raw))out.add('lock-has-other-sources-review');
 return [...out].sort();
}
export function audit(snapshot,bare,base,git){
 if(!/^[0-9a-f]{40}$/i.test(base))throw Error('pin the public base SHA');
 snapshot=fs.realpathSync.native(snapshot);bare=fs.realpathSync.native(bare);const run=a=>execFileSync(git,['--git-dir',bare,...a],{maxBuffer:48*1024*1024,windowsHide:true});if(run(['rev-parse','--is-bare-repository']).toString().trim()!=='true'||run(['rev-parse','refs/heads/main']).toString().trim()!==base)throw Error('wrong public base or not a separate bare clone');
 const tree=new Map();for(const s of run(['ls-tree','-rz',base]).toString().split('\0').filter(Boolean)){const m=/^100(?:644|755) blob ([0-9a-f]{40})\t(.*)$/s.exec(s);if(m)tree.set(m[2],m[1]);}
 const j=JSON.parse(fs.readFileSync(regular(snapshot,'.frost-source.json')));if(j.schema!==1||!j.files||typeof j.files!=='object'||Array.isArray(j.files)||sha(Buffer.from(JSON.stringify(j.files)))!==j.sourceDigest)throw Error('wrong source receipt or canonical digest');const issues=[], counts={unchanged:0,changed:0,new:0}, seen=new Set();let checks=0;
 for(const [p,expected] of Object.entries(j.files).sort(([a],[b])=>a.localeCompare(b))){if(!relative(p)||seen.has(p.toLowerCase()))throw Error('unsafe or duplicate manifest path');seen.add(p.toLowerCase());const bytes=fs.readFileSync(regular(snapshot,p));if(sha(bytes)!==expected)throw Error('source changed after freeze');const id=crypto.createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex'),state=tree.get(p)===id?'unchanged':tree.has(p)?'changed':'new';counts[state]++;const reasons=fileReasons(p,bytes,state==='unchanged');if(p==='tavern-kit/voice/profile.json'){const neutral='tavern-kit/voice/profile.public.fixture.json';if(!Object.hasOwn(j.files,neutral)||!bytes.equals(fs.readFileSync(regular(snapshot,neutral)))){if(!reasons.includes('exclude-private-or-generated-path'))reasons.push('exclude-private-or-generated-path');reasons.sort();}}if(reasons.length)issues.push({p,state,sha256:expected,reasons});checks++;}
 return {schema:1,scope:'allowlisted source-only candidate vs clean cloud main; findings are categories without matched text. Does not authorize publication.',publicBase:base,sourceDigest:j.sourceDigest,checks,counts,reviewCount:issues.length,issues};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){const [snap,bare,base,git,out]=process.argv.slice(2);if(!out||!git)throw Error('usage: node recovery-public-eligibility.mjs SNAPSHOT SEPARATE_PUBLIC_BARE BASE_SHA GIT NEW_LOCAL_REPORT.json');const r=audit(snap,bare,base,git);fs.writeFileSync(out,JSON.stringify(r,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({checks:r.checks,counts:r.counts,reviewCount:r.reviewCount}));}