import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root=fileURLToPath(new URL('../../',import.meta.url));
const inventory=JSON.parse(fs.readFileSync(path.join(root,'Data/Settings/Migration/inventory.json'),'utf8'));
const keys=['credentials.json','codex-config.json','codex-quota-cache.json','agy-config.json','qq-onebot.token'];
let count=0,bytes=0,errors=0;
for (const f of inventory) {
 const rel=f.name.replaceAll('\\','/');
 let file=path.join(root,'App',rel);
 if(keys.some(k=>rel==='tavern-kit/data/'+k))file=path.join(root,'Data/Accounts',path.basename(rel));
 try {
  if(!fs.realpathSync(file).toLowerCase().startsWith(root.toLowerCase()))throw Error('outside');
  if(fs.statSync(file).size!==f.size)throw Error('length');
  const h=createHash('sha256');
  for await(const buffer of fs.createReadStream(file,{highWaterMark:2**22}))h.update(buffer);
  if(h.digest('hex').toLowerCase()!==f.sha.toLowerCase())throw Error('hash');
  count++;bytes+=f.size;
 }catch(e){errors++;if(errors<=10)console.error('row',inventory.indexOf(f),e.code||e.message)}
}
console.log({count,bytes,errors});process.exitCode=errors?1:0;
