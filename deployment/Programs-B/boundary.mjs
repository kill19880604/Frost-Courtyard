// Read-only Windows trust observations. Actual origins/independent approval are checked separately.
import {runSystemPS} from './system-windows.mjs';import fs from 'node:fs';import path from 'node:path';import {execFileSync} from 'node:child_process';import {fileURLToPath} from 'node:url';import {need,pathsEqual} from './files.mjs';
const here=path.dirname(fileURLToPath(import.meta.url));
export const reader=path.resolve(here,'../Operations/release-trust.ps1');
export function knownPrograms(){need(process.platform==='win32','Windows-only installation');const out=runSystemPS(['-Command',"[Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)"],{encoding:'utf8',windowsHide:true}).trim();need(out&&path.isAbsolute(out),'Windows Known Folder unavailable');return path.join(out,'Programs');}
export function ancestors(p){const out=[];let d=path.resolve(p);for(;;){out.push(d);const par=path.dirname(d);if(d===par)break;d=par}return out;}
export function facts(paths){if(!paths.length)return [];const out=runSystemPS(['-File',reader,'-BoundaryBatch'],{input:JSON.stringify({paths}),encoding:'utf8',windowsHide:true,maxBuffer:32*1024*1024,stdio:['pipe','pipe','pipe']});const a=JSON.parse(out).rows;need(a.length===paths.length,'Incomplete Windows boundary results');return a;}
export function inspectBoundaries(paths,{fullAncestors=true}={}){
 const flat=[...new Set((fullAncestors?paths.flatMap(ancestors):paths).map(p=>path.resolve(p)))],unknown=[],checks=[];
 for(const p of flat)if(!fs.existsSync(p))unknown.push(p);
 const known=flat.filter(p=>fs.existsSync(p));
 for(let from=0;from<known.length;from+=384){const part=known.slice(from,from+384),r=facts(part);for(const [j,p] of part.entries()){
   const f=r[j],volume=pathsEqual(p,path.parse(p).root);
   const ok=!f.reparse&&f.zone===0&&f.noWriteUp&&!f.possibleLowWriter&&['Medium','Medium (implicit)','MediumPlus','High','System'].includes(f.integrity)&&(!f.broadWrite||(volume&&['High','System'].includes(f.integrity)));
   checks.push({path:p,ok,...f});
 }}return {ok:!unknown.length&&checks.every(r=>r.ok),unknown,checks};
}
export function requireProtected(paths,opts){const r=inspectBoundaries(paths,opts);need(r.ok,'B_BOUNDARY: unverified/missing, reparse, nonlocal, low-integrity or broadly writable object(s): '+[...r.unknown,...r.checks.filter(x=>!x.ok).map(x=>x.path)].slice(0,4).map(p=>path.basename(p)||'volume').join(', '));return r;}
export function vendorSignatures(rows){
 if(!rows.length)return;const cmd=`$ErrorActionPreference='Stop';$x=[Console]::In.ReadToEnd()|ConvertFrom-Json;foreach($v in $x.rows){$s=Get-AuthenticodeSignature -LiteralPath $v.path;if($s.Status -ne 'Valid' -or $s.SignatureType -ne 'Authenticode' -or !$s.TimeStamperCertificate -or $s.SignerCertificate.Thumbprint -ne $v.thumbprint){throw ('Vendor certificate rejected: '+[IO.Path]::GetFileName($v.path))}};`;
 runSystemPS(['-Command',cmd],{input:JSON.stringify({rows}),windowsHide:true,stdio:['pipe','pipe','pipe']});
}
