// Remove a named disposable test directory without following NTFS reparse points
// (including Global-device junctions returned by embedded Windows runtimes).
import {execFileSync} from 'node:child_process';import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
export function removeFixture(root){
 root=path.resolve(root);
 if(path.dirname(root).toLowerCase()!==path.resolve(os.tmpdir()).toLowerCase() || !path.basename(root).startsWith('frost-'))throw Error('Not a temporary Frost test directory');
 if(process.platform==='win32'){
  const ps=`$ErrorActionPreference='Stop';$root=[IO.Path]::GetFullPath($env:FROST_TEMP_FIXTURE);$base=[IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd([IO.Path]::DirectorySeparatorChar);if([IO.Path]::GetDirectoryName($root) -ne $base -or ![IO.Path]::GetFileName($root).StartsWith('frost-')){throw 'Not a fixture'};function Clear-Fixture([IO.FileSystemInfo]$entry){$x=$entry.FullName;if($x -ne $root -and !$x.StartsWith($root+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)){throw 'outside fixture'};if(($entry.Attributes -band [IO.FileAttributes]::Directory) -ne 0){if(($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0){foreach($child in $entry.GetFileSystemInfos()){Clear-Fixture $child}};[IO.Directory]::Delete($x,$false)}else{[IO.File]::Delete($x)}};if([IO.Directory]::Exists($root)){Clear-Fixture ([IO.DirectoryInfo]::new($root))}`;
  execFileSync('powershell.exe',['-NoProfile','-Command',ps],{windowsHide:true,env:{...process.env,FROST_TEMP_FIXTURE:root}});return;
 }
 function visit(p){
  let st;try{st=fs.lstatSync(p)}catch(e){if(e.code==='ENOENT')return;throw e}
  if(!st.isDirectory()&&!st.isSymbolicLink()){fs.unlinkSync(p);return}
  let actual='';try{actual=fs.realpathSync.native(p)}catch(e){if(e.code!=='ENOENT')throw e}
  if(st.isSymbolicLink()||actual.toLowerCase()!==p.toLowerCase()){try{fs.rmdirSync(p)}catch(e){if(e.code==='ENOTDIR')fs.unlinkSync(p);else throw e};return}
  for(const n of fs.readdirSync(p))visit(path.join(p,n));fs.rmdirSync(p);
 }
 if(fs.existsSync(root))visit(root);
}
