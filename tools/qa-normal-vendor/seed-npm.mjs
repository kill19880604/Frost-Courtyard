// Data-only npm cache seed into a new lane using only the already verified official SDK npm cacache.
import fs from 'node:fs';import path from 'node:path';import {createHash} from 'node:crypto';import {createRequire} from 'node:module';
const need=(x,m)=>{if(!x)throw Error(m)},sha=b=>createHash('sha256').update(b).digest('hex');
const same=(a,b)=>path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase();
function physical(p,dir=false){const s=fs.lstatSync(p);need((dir?s.isDirectory():s.isFile()&&s.nlink===1)&&!s.isSymbolicLink()&&same(fs.realpathSync.native(p),p),'Unexpected nonordinary npm input');}
const lane=path.resolve(process.argv[2]||'');need(process.argv.length===3&&!process.env.NODE_PATH&&!process.env.NODE_OPTIONS,'Only one fresh runner lane');physical(lane,true);
const sdk=path.join(lane,'sdk'),node=path.join(sdk,'node.exe'),npmRoot=path.join(sdk,'node_modules','npm');
need(same(process.execPath,node)&&sha(fs.readFileSync(node))==='5c976096e04e5c2c1f091938926234cc9fbebfe9787ddd149351b3b0ecc707b5','Cannot use an ambient Node');physical(npmRoot,true);
const npmCli=path.join(npmRoot,'bin','npm-cli.js');physical(npmCli);need(sha(fs.readFileSync(npmCli))==='3ce7cba6f5128dd5f54c98b6a5036b0f850496878cc2e21044b675fe3c594e3e','Pinned npm CLI differs');
const cache=path.join(lane,'npm-cache-native-f11');physical(cache,true);need(fs.readdirSync(cache).length===0,'No prior npm cache');
const lock=path.join(lane,'source','tavern-kit','package-lock.json');physical(lock);const lockBytes=fs.readFileSync(lock);need(sha(lockBytes)==='6b08e13dad1e371641ef725e6a53e9448a9b02c8eab220ce378b8abef0087c73','Exact npm lock differs');
const requested=new Map(Object.entries(JSON.parse(lockBytes).packages).filter(([n])=>n).map(([,v])=>[v.resolved,v.integrity]));need(requested.size===25,'Lock population differs');
const ledgerPath=path.join(lane,'archives','npm.json');physical(ledgerPath);const ledger=JSON.parse(fs.readFileSync(ledgerPath));need(ledger.schema===1&&ledger.lock===sha(lockBytes)&&ledger.files.length===25,'Archive receipt mismatch');
const req=createRequire(path.join(npmRoot,'package.json')),resolved=req.resolve('cacache');need(resolved.toLowerCase().startsWith(npmRoot.toLowerCase()+path.sep)&&same(fs.realpathSync.native(resolved),resolved),'Wrong SDK cache implementation');
const cc=req('cacache'),stamp='Tue, 29 Dec 2026 00:00:00 GMT',seen=new Set();let bytes=0;
for(const z of ledger.files){const u=new URL(z.url);need(u.protocol==='https:'&&u.hostname==='registry.npmjs.org'&&!u.username&&!u.password&&!u.search&&!u.hash&&!u.port&&requested.get(u.href)===z.integrity&&!seen.has(u.href)&&/^npm-\d{2}\.tgz$/.test(z.leaf),'Unexpected npm archive identity');seen.add(u.href);
 const f=path.join(lane,'archives',z.leaf);physical(f);const b=fs.readFileSync(f);need(b.length===z.bytes&&sha(b)===z.sha256&&'sha512-'+createHash('sha512').update(b).digest('base64')===z.integrity,'Locked vendor npm archive bytes differ');
 const key='make-fetch-happen:request-cache:'+u.href,db=path.join(cache,'_cacache'),metadata={time:Date.parse(stamp),url:u.href,reqHeaders:{},resHeaders:{'content-type':'application/octet-stream','cache-control':'public, max-age=31536000, immutable','date':stamp,'content-length':String(b.length)},options:{compress:true}};
 await cc.put(db,key,b,{integrity:z.integrity,metadata});const back=await cc.get(db,key);need(back.data.equals(b),'Seeded cache readback differs');bytes+=b.length;
}
need(seen.size===25&&bytes===14672220,'Incomplete locked npm input');
console.log(JSON.stringify({schema:1,archives:seen.size,bytes,lock:sha(lockBytes),cacheReadBack:true,packageScripts:false}));

