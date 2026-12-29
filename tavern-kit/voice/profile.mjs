import { readFileSync } from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {managedInstallation} from '../config/managed-execution.mjs';

// A display label is not proof of an installed voice and must never import another
// profile's metadata. The old file is optional, local to the *unmanaged* voice service.
export function resolveVoiceDisplayName({managed=false,isolated=false,legacyDirectory,read=readFileSync}={}){
  const fallback='本机音色';
  if(managed||isolated||!legacyDirectory)return fallback;
  try{const name=JSON.parse(read(path.join(legacyDirectory,'profile.json'),'utf8')).name;
    return typeof name==='string'&&name.trim()?name.trim().slice(0,120):fallback;
  }catch{return fallback;}
}
function currentDisplayName(){
  if(process.env.FROST_MANAGED_INSTALL==='1'||process.env.FROST_MANAGED_STORAGE||process.env.TAVERN_DATA_DIR)return '本机音色';
  const here=path.dirname(fileURLToPath(import.meta.url));
  if(path.basename(here)!=='voice'||path.basename(path.dirname(here))!=='tavern-kit')return '本机音色';
  return resolveVoiceDisplayName({managed:managedInstallation(path.resolve(here,'../..')),legacyDirectory:here});
}
export const voiceName=currentDisplayName();
