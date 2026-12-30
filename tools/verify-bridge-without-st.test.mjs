import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyBridgeWithoutST} from './verify-bridge-without-st.mjs';
test('P08/D2 real coordinator health and natural close in Frost-only disposable tree', {timeout:90000},async()=>{
 const r=await verifyBridgeWithoutST();
 assert.equal(r.status,'passed',JSON.stringify(r.failure || {}));
 assert.equal(r.noST,true);assert.equal(r.noSTNodeModules,true);assert.equal(r.ready.noST,true);
 assert.equal(r.ready.nodePathEmpty,true);assert.equal(r.ready.pathModuleSpawnGuard,true);
 assert.equal(r.health.httpStatus,200);assert.equal(r.health.status,'ok');assert.equal(r.health.buildId,r.health.diskBuildId);
 assert.equal(r.health.staleDisk,false);assert.equal(r.exitCode,0);assert.equal(r.portClosed,true);assert.equal(r.fixtureCleanup,'removed');
 for(const key of ['outboundAttempts','externalFilesystemAttempts','externalModuleAttempts','subprocessAttempts','legacyWorkerAttempts','jobs'])assert.equal(r.closed[key],0,key);
 assert.equal(r.closed.runGuardClean,true);assert.equal(r.closed.disconnectedSocketInstances,1);
 assert.deepEqual(r.packages.filter(x=>x.direct).map(x=>x.name).sort(),['@modelcontextprotocol/node','@modelcontextprotocol/server','cheerio','image-size','pngjs','tiktoken','ws','zod']);
});
test('P08/D2 removing an approved new role-card module only in the synthetic copy blocks actual coordinator import', {timeout:90000},async()=>{
 const r=await verifyBridgeWithoutST({omit:'tavern-kit/characters/card.mjs'});
 assert.equal(r.status,'failed');assert.equal(r.failure.code,'ERR_MODULE_NOT_FOUND');assert.match(r.failure.error,/characters[\\/]+card\.mjs/);assert.equal(r.ready,undefined);assert.equal(r.fixtureCleanup,'removed');
});
