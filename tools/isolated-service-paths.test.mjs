// No account, network, subprocess or production profile is used in this regression.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { resolveTavernPaths } from '../tavern-kit/config/paths.mjs';
import { loadBackend } from '../tavern-kit/qq/backend.mjs';
import { createAgyService } from '../tavern-kit/agy/service.mjs';
function sample(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(),'frost-path-contract-'));
  t.after(() => fs.rmSync(base,{recursive:true,force:true}));
  const program = path.join(base,'App'), qa = path.join(base,'synthetic');
  fs.mkdirSync(program); fs.writeFileSync(path.join(program,'frost-layout-v1'),'1\n');
  return {base,program,qa};
}
test('setting only the data root isolates web history as well as QQ and bridge state', t => {
  const {program,qa}=sample(t);
  const p=resolveTavernPaths({root:program,env:{TAVERN_DATA_DIR:qa}});
  assert.equal(p.webDataDir,path.join(qa,'web','default-user'));
  assert.equal(p.qqStoreDir,path.join(qa,'qq-store'));
  assert.equal(p.agyConfigFile,path.join(qa,'data','agy-config.json'));
  const explicit=path.join(qa,'explicit');
  assert.equal(resolveTavernPaths({root:program,env:{TAVERN_DATA_DIR:qa,TAVERN_WEB_DATA_DIR:explicit}}).webDataDir,path.join(explicit,'default-user'));
  assert.equal(resolveTavernPaths({root:program,env:{}}).webDataDir,path.join(program,'SillyTavern','data','default-user'));
});
test('isolated lookup cannot fall back to another profile’s bot configuration or private media', t => {
  const {program,qa}=sample(t);
  const backend=path.join(program,'tavern-kit','qq');
  fs.mkdirSync(backend,{recursive:true});
  fs.writeFileSync(path.join(backend,'backend.json'),JSON.stringify({mode:'external',provider:'sentinel-fixture'}));
  fs.mkdirSync(path.join(program,'tavern-kit','data','k2-editorial','presets'),{recursive:true});
  const env={TAVERN_DATA_DIR:qa}, isolated=resolveTavernPaths({root:program,env});
  assert.equal(isolated.k2Dir,path.join(qa,'data','k2-editorial'));
  assert.notEqual(loadBackend(backend,env).provider,'sentinel-fixture');
  fs.mkdirSync(path.join(qa,'qq-config'),{recursive:true});
  fs.writeFileSync(path.join(qa,'qq-config','backend.json'),JSON.stringify({mode:'external',provider:'synthetic-config'}));
  assert.equal(loadBackend(backend,env).provider,'synthetic-config');
  assert.equal(loadBackend(backend,{}).provider,'sentinel-fixture');
});
test('the installed container is not the program: reject rather than mint a second tavern-kit/data', t => {
  const {base}=sample(t);
  assert.throws(()=>resolveTavernPaths({root:base,env:{}}),{code:'FROST_PROGRAM_ROOT_REQUIRED'});
  assert.equal(fs.existsSync(path.join(base,'tavern-kit')),false);
});
test('AGY constructor uses the isolated data root; creating it never writes into the program tree', async t => {
  const {program,qa}=sample(t);
  const previous=process.env.TAVERN_DATA_DIR; process.env.TAVERN_DATA_DIR=qa;
  try {
    const service=createAgyService({root:program, agyBin:'synthetic-unused', quota:{}, workspaceStore:{}});
    await service.close();
    assert.equal(fs.existsSync(path.join(qa,'data','agy-sandbox')),true);
    assert.equal(fs.existsSync(path.join(program,'tavern-kit')),false);
  } finally { if(previous===undefined) delete process.env.TAVERN_DATA_DIR; else process.env.TAVERN_DATA_DIR=previous; }
});