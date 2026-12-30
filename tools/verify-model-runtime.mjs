// Run from Source with Node 22+ and the existing development dependencies. No downloads.
import child from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'frost-model-fixture-'));
const env={...process.env,TAVERN_DATA_DIR:tmp,TAVERN_WEB_DATA_DIR:path.join(tmp,'web'),TAVERN_STORAGE_ROOT:tmp,TAVERN_QQ_STORE_DIR:path.join(tmp,'qq-store')};
const files=['model-runtime-d3','model-runtime-d11','agy-napcat','architecture-6.0','codex-models','recovery-quota','live-services','tasks','media-handoff','round4-experience','rework-d1-d9','d11b-transport-contracts'].map(x=>'tavern-kit/qq/tests/'+x+'.test.mjs');
let ok=true;
for(const args of [['tools/sync-frozen-lore.mjs','--check'],['--test','--test-reporter=spec',...files]]){
  const r=child.spawnSync(process.execPath,args,{cwd:root,env,stdio:'inherit',windowsHide:true});if(r.error)throw r.error;
  if(r.status!==0){ok=false;break;}
}
if(!ok)process.exitCode=1;
