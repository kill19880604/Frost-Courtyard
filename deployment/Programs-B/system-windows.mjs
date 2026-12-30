// This dedicated Windows target uses its inbox system host. PATH, PowerShell profiles,
// user modules, external commands and the caller's current directory never choose an interpreter.
import fs from 'node:fs';import path from 'node:path';import {execFileSync} from 'node:child_process';
const windows='C:\\Windows',sys=path.join(windows,'System32'),pshome=path.join(sys,'WindowsPowerShell','v1.0');
export const systemShell=path.join(pshome,'powershell.exe');
export function runSystemPS(args,ops={}) {
 if(process.platform!=='win32'||!fs.existsSync(systemShell))throw Error('This machine requires the independently reviewed, fixed Windows system interpreter. No PATH fallback.');
 const temp=ops.temp||process.env.TEMP;
 const env={SystemRoot:windows,WINDIR:windows,ComSpec:path.join(sys,'cmd.exe'),Path:[sys,windows,pshome].join(';'),PSModulePath:path.join(pshome,'Modules'),TEMP:temp,TMP:temp,USERPROFILE:process.env.USERPROFILE,LOCALAPPDATA:process.env.LOCALAPPDATA,...Object.fromEntries(Object.entries(ops.env||{}).filter(([k])=>k.startsWith('FROST_B_')))};
 return execFileSync(systemShell,['-NoLogo','-NoProfile','-NonInteractive',...args],{cwd:sys,encoding:'utf8',windowsHide:true,env,input:ops.input,maxBuffer:ops.maxBuffer||32*1024*1024,stdio:['pipe','pipe','pipe']});
}
