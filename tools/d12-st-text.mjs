// Git stores canonical blobs. Freeze exact reviewed browser assets too, without embedding private source text.
import fs from 'node:fs';import path from 'node:path';import {createHash} from 'node:crypto';
const hash=b=>createHash('sha256').update(b).digest('hex');
const approvedTop=new Set(['package.json','package-lock.json','webpack.config.js','server.js','LICENSE']);
const allowed=n=>typeof n==='string'&&(approvedTop.has(n)||/^(?:public|src)\/[\w .@/+_-]+\.(?:c?js|mjs|html|css)$/i.test(n))&&!n.split('/').some(p=>!p||p==='.'||p==='..');
function file(root,n){if(!allowed(n))throw Error('Unexpected public ST text input');const f=path.resolve(root,n);if(!fs.lstatSync(f).isFile()||fs.realpathSync.native(f).toLowerCase()!==f.toLowerCase())throw Error('Non-ordinary ST text source: '+n);return f}
function canon(b){return Buffer.from(b.toString('latin1').replaceAll('\r\n','\n'),'latin1')}
export function capture(root,tracked,gitObjects){
 const rows={};for(const n of [...new Set(tracked)].filter(allowed).sort()){const f=file(root,n),b=fs.readFileSync(f);if(!b.includes(Buffer.from('\r\n')))continue;if(b.includes(0))throw Error('Binary file has a public text extension: '+n);
  const plain=canon(b),txt=b.toString('latin1'),lines=txt.split('\n'),crlf=[];for(let i=0;i<lines.length-1;i++)if(lines[i].endsWith('\r'))crlf.push(i);
  const obj=gitObjects.get(n);if(!/^[a-f0-9]{40}$/.test(obj||''))throw Error('Missing pinned Git blob: '+n);
  rows[n]={gitBlob:obj,canonical:hash(plain),reviewed:hash(b),endings:(crlf.length===lines.length-1?'CRLF':crlf)};
 }return {schema:1,encoding:'preserve all original bytes; recorded LF positions only',files:rows};
}
export function restore(root,policy,gitObjects){
 if(policy?.schema!==1||typeof policy.files!=='object'||!policy.files)throw Error('Invalid approved ST text policy');
 const staged=[];for(const [n,v] of Object.entries(policy.files)){const f=file(root,n),b=fs.readFileSync(f),raw=canon(b);
  if(!/^[a-f0-9]{40}$/.test(v.gitBlob||'')||gitObjects.get(n)!==v.gitBlob)throw Error('Wrong pinned original Git blob for '+n);
  if(!/^[a-f0-9]{64}$/.test(v.reviewed)||!(/^[a-f0-9]{64}$/).test(v.canonical)||hash(raw)!==v.canonical)throw Error('Restored ST text code differs from approved source: '+n);
  if(hash(b)===v.reviewed)continue;let text=raw.toString('latin1');
  if(v.endings==='CRLF')text=text.replaceAll('\n','\r\n');else{if(!Array.isArray(v.endings))throw Error('Invalid EOL policy');const lines=text.split('\n');const uniq=new Set(v.endings);if(uniq.size!==v.endings.length||[...uniq].some(i=>!Number.isSafeInteger(i)||i<0||i>=lines.length-1))throw Error('Invalid EOL positions');for(const i of v.endings)lines[i]+='\r';text=lines.join('\n')}
  const out=Buffer.from(text,'latin1');if(hash(out)!==v.reviewed)throw Error('Approved file-byte reconstruction failed: '+n);staged.push([f,out]);}
 // All targets/hashes validated before changing the first freshly checked out text asset.
 for(const [f,b] of staged)fs.writeFileSync(f,b);return {recorded:Object.keys(policy.files).length,restored:staged.length};
}
