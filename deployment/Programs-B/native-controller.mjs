// Ordinary Programs B native QA orchestration. It uses the same independently
// reviewed installer and fixed Windows protection checks; no alternative shell,
// signature workaround, user data or automatic launch is implemented here.
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {need,id,hex} from './files.mjs';
import {planB,prepareB,verifyB} from './installer.mjs';
import {nativeUI} from './authority.mjs';
export function checkNativePlan(plan,{release,content}){
 const p=plan?.admit?.p;
 need(p?.profile==='synthetic'&&p.desktopTopology==='native-no-st'&&p.releaseId===release&&hex(content)&&p.contentDigest===content,'Expected a separately approved, exact native-no-ST QA installation');
 need(p.files[nativeUI]?.sha256&&p.files['Frost Courtyard.exe']?.sha256,'Exact host and native UI are required');
 return p;
}
function parse(argv){
 const [action,...rest]=argv;need(['inspect','stage-qa'].includes(action),'Expected inspect or stage-qa; never production or automatic launch');
 const opts={};for(let i=0;i<rest.length;i+=2){const raw=rest[i],key=raw?.slice(2);need(raw?.startsWith('--')&&['storage','authority','pin','first','second','release','content'].includes(key)&&rest[i+1]&&!rest[i+1].startsWith('--')&&!Object.hasOwn(opts,key),'Missing or invalid option');opts[key]=rest[i+1];}
 need(Object.keys(opts).length===7&&hex(opts.pin)&&hex(opts.content)&&id(opts.release),'Exact external approval, release ID and expected complete content SHA-256 are required');
 for(const k of ['storage','authority','first','second'])need(path.isAbsolute(opts[k]),'Supply absolute approved paths only');
 return {action,spec:{profile:'synthetic',storage:opts.storage,authority:opts.authority,pin:opts.pin,first:opts.first,second:opts.second},expected:{release:opts.release,content:opts.content}};
}
export function nativeController(argv){
 const {action,spec,expected}=parse(argv),plan=planB(spec),p=checkNativePlan(plan,expected);
 const base={action,releaseId:p.releaseId,contentDigest:p.contentDigest,desktopTopology:p.desktopTopology,profile:'synthetic',approvedNativeUiSha256:p.files[nativeUI].sha256,approvedHostSha256:p.files['Frost Courtyard.exe'].sha256,ordinaryWindowsTrustChecksPassed:true,productionTouched:false,privateDataTouched:false,oldProgramDeleted:false,programStarted:false,desktopAccepted:false};
 if(action==='inspect')return {...base,programWritten:false,programRoot:plan.ctx.root,programBytes:plan.bytes};
 const observation=prepareB(spec),got=verifyB(spec,p.releaseId);
 need(got.book.contentDigest===p.contentDigest&&got.book.files[nativeUI].sha256===p.files[nativeUI].sha256&&got.meta.desktopTopology==='native-no-st','QA stage identity differs from its unchanged external approval');
 return {...base,programWritten:true,activeUnchanged:observation.active,actualExe:got.exe,actualSlot:got.base,managedBrowserState:observation.managedState,normalShellLaunchRequired:true,noPromptDismissalAuthorized:true};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
 try{console.log(JSON.stringify(nativeController(process.argv.slice(2)),null,2));}
 catch(e){console.error('Native Programs B gate stopped: '+String(e.message).split('\n')[0]);process.exitCode=1;}
}
