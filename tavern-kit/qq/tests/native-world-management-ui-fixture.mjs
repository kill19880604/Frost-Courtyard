// Test-only world lifecycle fixture. The standard fixture snapshot assumes all
// original files remain at their initial names. This workflow intentionally
// renames and deletes the synthetic original book; do not use that snapshot.
import readline from 'node:readline';import {createFixture,startFixture} from './native-workspace-fixture.mjs';
const fixture=createFixture({write:true});let service;
try{service=await startFixture(fixture);const info=()=>({origin:service.origin,ticket:service.ticket,runId:service.runId,synthetic:true});console.log(JSON.stringify(info()));
 const lines=readline.createInterface({input:process.stdin,terminal:false});for await(const command of lines){if(command==='restart'){await service.stop();service=await startFixture(fixture);console.log(JSON.stringify(info()));}else if(command==='stop')break;}
}finally{try{await service?.stop();}finally{fixture.cleanup();}}
