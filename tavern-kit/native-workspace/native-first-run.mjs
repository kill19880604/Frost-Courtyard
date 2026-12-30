// The native host reuses the original Frost profile-onboarding decision. All
// reads/writes stay on the same installed account's already existing settings.
import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {withSessionLock} from '../core/session-repository.mjs';
import {commitFirstRun,FirstRunError} from '../core/profile-onboarding.mjs';
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const equal=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const fail=(status,code,message)=>{throw Object.assign(Error(message),{status,code});};
const hash=b=>createHash('sha256').update(b).digest('hex');
// Original ST language selector: Default, English, and public locale IDs (1.19).
// The Frost-specific interface, as before, is Chinese. This is the exact saved
// compatibility-language preference and never a claim to translate all Frost UI.
export const firstRunLanguages=Object.freeze([
 ['','默认'],['en','English'],['ar-sa','عربي (Arabic)'],['zh-cn','简体中文'],['zh-tw','繁體中文'],
 ['nl-nl','Nederlands (Dutch)'],['de-de','Deutsch (German)'],['fr-fr','Français (French)'],['is-is','íslenska (Icelandic)'],
 ['it-it','Italiano (Italian)'],['ja-jp','日本語 (Japanese)'],['ko-kr','한국어 (Korean)'],['pt-pt','Português'],
 ['ru-ru','Русский (Russian)'],['es-es','Español (Spanish)'],['uk-ua','Українська (Ukrainian)'],['vi-vn','Tiếng Việt (Vietnamese)'],['th-th','ไทย (Thai)']
].map(([id,label])=>Object.freeze({id,label})));
const validLanguage=x=>typeof x==='string'&&firstRunLanguages.some(v=>v.id===x);
export function nativeLocalePreference(d){const v=d?.extension_settings?.courtyardWorkspace?.nativeUiLanguage;return validLanguage(v)?v:null;}
const validAvatar=v=>typeof v==='string'&&v.length>0&&v.length<=240&&!/[\\/:\x00-\x1f<>|"*?]/.test(v)&&!/[. ]$/.test(v)&&!['.','..'].includes(v);
const errors={'invalid-name':'请使用 1 至 64 个字符的单行称呼。','profile-changed':'原位头像或账号已经变化。请重新载入。','profile-unavailable':'当前账号不可用。','unreadable-profile':'现有资料不能无损更新，原件未改。'};
function fileSnapshot(file){
 const p=path.resolve(file),st=fs.lstatSync(p,{throwIfNoEntry:false,bigint:true});
 if(path.basename(p)!=='settings.json'||!st?.isFile()||st.isSymbolicLink()||st.nlink!==1n||st.size>16n*1024n*1024n||!equal(fs.realpathSync.native(p),p))fail(422,'unreadable-profile',errors['unreadable-profile']);
 const fd=fs.openSync(p,'r');let bytes;try{const a=fs.fstatSync(fd,{bigint:true});bytes=fs.readFileSync(fd);const z=fs.fstatSync(fd,{bigint:true}),last=fs.lstatSync(p,{bigint:true}),key=x=>[x.dev,x.ino,x.size,x.mtimeNs,x.ctimeNs,x.nlink].join(':');
  if(key(a)!==key(z)||key(z)!==key(last)||!equal(fs.realpathSync.native(p),p))fail(409,'profile-changed',errors['profile-changed']);
 }finally{fs.closeSync(fd);}
 let text,d;try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);d=JSON.parse(text,(_,v)=>{if(typeof v==='number'&&(!Number.isFinite(v)||Number.isInteger(v)&&!Number.isSafeInteger(v)))throw Error();return v;});}catch{fail(422,'unreadable-profile',errors['unreadable-profile']);}
 if(!object(d))fail(422,'unreadable-profile',errors['unreadable-profile']);
 return {d,text,revision:hash(bytes),bom:bytes.subarray(0,3).equals(Buffer.from([239,187,191]))};
}
function currentAvatar(s,avatarDir){
 const id=s.user_avatar;if(!validAvatar(id))fail(422,'missing-avatar','原位头像标识无效，未创建另一份资料。');
 const root=avatarDir(),p=path.join(root,id),st=fs.lstatSync(p,{throwIfNoEntry:false});
 if(!st?.isFile()||st.isSymbolicLink()||!equal(fs.realpathSync.native(p),path.resolve(p)))fail(422,'missing-avatar','原位头像不存在或不可核验。请先恢复原资料。');
 return id;
}
function inspect(s,avatarDir){
 const avatarId=currentAvatar(s.d,avatarDir),power=s.d.power_user??{},personas=power.personas??{},desc=power.persona_descriptions??{};
 if(!object(power)||!object(personas)||!object(desc))fail(422,'unreadable-profile',errors['unreadable-profile']);
 const bound=Object.hasOwn(personas,avatarId)?personas[avatarId]:undefined;
 if(bound!=null&&typeof bound!=='string')fail(422,'unreadable-profile',errors['unreadable-profile']);
 const locked=typeof bound==='string'&&!!bound.trim();
 return {avatarId,locked,initialName:locked?bound:typeof s.d.username==='string'?s.d.username:'',revision:s.revision,language:nativeLocalePreference(s.d),languages:firstRunLanguages};
}
function writeExact(file,s,next){
 const tmp=path.join(path.dirname(file),'.frost-first-run-'+randomUUID()+'.tmp'),out=Buffer.from((s.bom?'\ufeff':'')+JSON.stringify(next,null,4)+'\n','utf8');let fd;
 try{fd=fs.openSync(tmp,'wx');fs.writeFileSync(fd,out);fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;
  if(fileSnapshot(file).revision!==s.revision)fail(409,'profile-changed',errors['profile-changed']);
  fs.renameSync(tmp,file);
 }finally{if(fd!==undefined)fs.closeSync(fd);if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
 const final=fileSnapshot(file);if(final.revision!==hash(out)||final.d.firstRun!==false)fail(409,'first-run-receipt','未收到保存确认，请重新读取原资料。');
 return final.d;
}
export function createNativeFirstRun({account,settingsFile,avatarDir}){
 return Object.freeze({
  read(){const s=fileSnapshot(settingsFile());return s.d.firstRun===true?inspect(s,avatarDir):null;},
  save(input){
   if(input?.account!==account||input.version!==1||!validAvatar(input.avatarId)||!validLanguage(input.language)||! /^[0-9a-f]{64}$/.test(input.revision??''))fail(400,'invalid-first-run','首次设置请求无效。');
   const file=settingsFile();
   return withSessionLock(file,()=>{const s=fileSnapshot(file),avatar=currentAvatar(s.d,avatarDir);
    if(avatar!==input.avatarId)fail(409,'profile-changed',errors['profile-changed']);
    if(s.d.firstRun!==true)return {state:'already-complete'};
    if(s.revision!==input.revision)fail(409,'profile-changed',errors['profile-changed']);
    const expected=inspect(s,avatarDir);
    let persisted;
    try{const result=commitFirstRun({account,file,input,read:()=>s.text,write:(_target,content)=>{
       const next=JSON.parse(content);
       // The old completion falls back to the already bound identity if a
       // migrated profile has no usable username; do not rename its persona.
       if(expected.locked&&(typeof next.username!=='string'||!next.username.trim()))next.username=expected.initialName;
       if(next.extension_settings===undefined)next.extension_settings={};
       if(!object(next.extension_settings))fail(422,'unreadable-profile',errors['unreadable-profile']);
       const ext=next.extension_settings;if(ext.courtyardWorkspace===undefined)ext.courtyardWorkspace={};
       if(!object(ext.courtyardWorkspace))fail(422,'unreadable-profile',errors['unreadable-profile']);
       ext.courtyardWorkspace.nativeUiLanguage=input.language;
       persisted=writeExact(file,s,next);
      }});
      if(result.state==='saved'&&(!persisted||typeof persisted.username!=='string'||!persisted.username.trim()))fail(409,'first-run-receipt','未收到有效原位身份确认。');
      return result.state==='saved'?{...result,username:persisted.username,language:input.language}:result;
    }catch(e){if(e instanceof FirstRunError)fail(e.status,e.message,errors[e.message]??'首次设置无法确认，原资料未改。');throw e;}
   });
  }
 });
}
