// Hash the entire actual normal-vendor QA package, including its frozen distribution receipt; no release claim.
import fs from 'node:fs';import path from 'node:path';import {createHash} from 'node:crypto';import {pathToFileURL} from 'node:url';
const [source,root,out]=process.argv.slice(2).map(p=>path.resolve(p));
const {scan}=await import(pathToFileURL(path.join(source,'deployment','Programs-B','files.mjs')).href);
const sha=b=>createHash('sha256').update(b).digest('hex'),need=(x,m)=>{if(!x)throw Error(m)};
const book=JSON.parse(fs.readFileSync(path.join(root,'.frost-distribution.json'))),graph=JSON.parse(fs.readFileSync(path.join(root,'tavern-kit','native-workspace','source-inventory.json')));
need(book.desktopTopology==='native-no-st'&&book.channel==='QA'&&Object.keys(book.files).length===2722&&graph.sourceDigest==='dca2981f83db50298b6dfa05ac2e44421d28078f91bc02bc30a79817ad74ea07'&&Object.keys(graph.files).length===213&&Object.keys(graph.servedRoutes).length===21,'Frozen native graph/package scope differs');
const scanned=scan(root).files,keys=Object.keys(scanned).sort((a,b)=>a<b?-1:a>b?1:0),rows=Object.fromEntries(keys.map(k=>[k,scanned[k]]));
need(keys.length===2723&&keys.every(n=>!/^SillyTavern\//i.test(n))&&Object.entries(book.files).every(([k,h])=>scanned[k]?.sha256===h),'Actual QA package bytes do not match native distribution');
const nativeDigest=sha(JSON.stringify(Object.entries(book.files).sort(([a],[b])=>a.localeCompare(b,'en'))));need(nativeDigest===book.digest,'Native distribution digest differs');
const ledger={schema:1,scope:'actual cloud normal-vendor core native QA package only; no official local installation or normal Shell proof',distributionDigest:book.digest,distributionReceiptSha256:rows['.frost-distribution.json'].sha256,graphDigest:graph.sourceDigest,hostSha256:rows['Frost Courtyard.exe'].sha256,hostBytes:rows['Frost Courtyard.exe'].bytes,nodeSha256:rows['node/node.exe'].sha256,count:keys.length,bytes:Object.values(rows).reduce((sum,v)=>sum+v.bytes,0),physicalLedgerDigest:sha(JSON.stringify(Object.entries(rows).map(([n,v])=>[n,v.sha256,v.bytes]))),files:rows};
fs.writeFileSync(out,JSON.stringify(ledger,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({count:ledger.count,bytes:ledger.bytes,hostSha256:ledger.hostSha256,distributionDigest:ledger.distributionDigest,physicalLedgerDigest:ledger.physicalLedgerDigest}));

