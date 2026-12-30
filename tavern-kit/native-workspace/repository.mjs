// Read-only native workspace over the exact managed profile's existing ST-compatible
// storage. No ST server, browser worker, model, account switch or duplicate database.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {importCard} from '../characters/card.mjs';
import {openHistoryWindow,readHistoryWindow} from '../core/history-window.mjs';
import {readPersonas,resolveScopedPersona,resolveExplicitGroupPersona} from '../core/persona-profile.mjs';
import {createWorldbookRepository} from '../core/worldbook-repository.mjs';
import {resolveS0RoleDataDirectories} from '../core/s0-role-data-roots.mjs';
import {fileURLToPath} from 'node:url';
import {readNativeSelection} from './native-settings.mjs';
import {createChatDrafts} from './chat-drafts.mjs';
import {createLibraryActions} from './library-actions.mjs';
import {createNativeSessionWrites} from './session-writes.mjs';
import {createNativeFirstRun,nativeLocalePreference} from './native-first-run.mjs';

const equal=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const fail=(status,code,message)=>{throw Object.assign(Error(message),{status,code});};
const account='default-user';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const plainDir=value=>fs.lstatSync(value,{throwIfNoEntry:false})?.isDirectory()&&equal(fs.realpathSync.native(value),path.resolve(value));
const checkedPart=value=>typeof value==='string'&&value.length>0&&value.length<=240&&!/[\\/:\x00-\x1f<>|"*?]/.test(value)&&!/[. ]$/.test(value)&&!['.','..'].includes(value);
function originalDirectory(paths,relative,contractTarget,{optional=false}={}){
    const lexical=path.join(paths.webDataDir,relative),target=path.join(paths.storageRoot,contractTarget);
    const observed=fs.lstatSync(lexical,{throwIfNoEntry:false});
    if(!observed){if(optional)return null;fail(404,'profile-directory-missing','已绑定资料目录不存在；没有读取其他位置的副本。');}
    const real=fs.realpathSync.native(lexical);
    if(!fs.statSync(real).isDirectory())fail(422,'profile-directory-invalid','已绑定资料不是目录。');
    if(equal(real,path.resolve(lexical))&&plainDir(lexical))return real;
    // S0 fixed contract permits only its exact Web target. No new arbitrary symlink/junction.
    if(equal(real,path.resolve(target))&&plainDir(target))return real;
    fail(403,'profile-directory-link','资料链接不是已核定的原位路径。');
}
function regular(root,id,extension,max=Infinity){
    if(!checkedPart(id)||path.extname(id).toLowerCase()!==extension)fail(400,'invalid-resource-id','资料标识无效。');
    const file=path.join(root,id),st=fs.lstatSync(file,{throwIfNoEntry:false});
    if(!st?.isFile())fail(404,'resource-missing','原文件不存在。');
    if(st.isSymbolicLink()||!equal(fs.realpathSync.native(file),path.resolve(file)))fail(403,'resource-link','不读取外部文件链接。');
    if(st.size>max)fail(413,'resource-large','文件超过当前只读预览上限；原版功能仍保留。');
    return {file,st};
}
function ordinaryFileList(root,ext){
    return fs.readdirSync(root,{withFileTypes:true}).filter(e=>e.isFile()&&checkedPart(e.name)&&path.extname(e.name).toLowerCase()===ext);
}
function boundedRows(rows,limit=4096){if(rows.length>limit)fail(413,'too-many-records','资料超过本次只读列表容量，请用原版管理。');return rows;}
function stableBytes(file,max){
    const fd=fs.openSync(file,'r');
    try{
        const before=fs.fstatSync(fd,{bigint:true});
        if(before.size>BigInt(max))fail(413,'resource-large','文件超过当前预览容量。');
        const bytes=fs.readFileSync(fd),after=fs.fstatSync(fd,{bigint:true}),observed=fs.statSync(file,{bigint:true});
        const key=s=>[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':');
        if(key(before)!==key(after)||key(after)!==key(observed)||!equal(fs.realpathSync.native(file),path.resolve(file)))fail(409,'resource-changed','原文件刚被更新，请重新读取。');
        return bytes;
    }finally{fs.closeSync(fd);}
}
const value=(data,key,max=100000)=>typeof data?.[key]==='string'?data[key].slice(0,max):'';
export function createNativeReadonlyRepository(paths,{writeEnabled=false,mediaLink=null,mediaTrashLink=null,maintenanceLink=null,voiceProfileLink=null,memoryDocsLink=null,presetLink=null,qqLink=null,providerAdminLink=null,drawingWriter=null,drawingReferenceLink=null}={}){
    if(paths?.managed!==true||!(paths.managedProfile==='synthetic'||paths.managedProfile==='production'&&paths.desktopTopology==='native-no-st')||!plainDir(paths.storageRoot)||
        !equal(path.resolve(paths.webDataDir),path.join(paths.storageRoot,'Data','Settings','Web',account))||!plainDir(paths.webDataDir))
        fail(403,'native-profile-unverified','本切片只允许经过既有安装合同校验的账号；不回退其他资料。');
    const logical={root:paths.webDataDir,characters:path.join(paths.webDataDir,'characters'),chats:path.join(paths.webDataDir,'chats'),worlds:path.join(paths.webDataDir,'worlds'),groups:path.join(paths.webDataDir,'groups'),groupChats:path.join(paths.webDataDir,'group chats')};
    const resolved=resolveS0RoleDataDirectories(logical,{storageRoot:paths.storageRoot,channel:'Web',kinds:['characters','chats']});
    const roles=resolved.characters,chats=resolved.chats;
    const worldsDirectory=()=>resolveS0RoleDataDirectories(logical,{storageRoot:paths.storageRoot,channel:'Web',kinds:['worlds']}).worlds;
    function settings({allowFirstRun=false}={}){
        const {file}=regular(paths.webDataDir,'settings.json','.json',16*1024*1024);
        let data;try{data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(stableBytes(file,16*1024*1024)));}catch(e){if(e.status)throw e;fail(422,'profile-settings-invalid','现有账号设置不能安全读取。');}
        if(!data||typeof data!=='object'||Array.isArray(data)||!(allowFirstRun&&data.firstRun===true)&&(data.firstRun===true||typeof data.username!=='string'||!data.username.trim()))
            fail(409,'profile-uninitialized','当前资料尚未完成原版首启；此只读模式不创建账户。');
        return {file,data};
    }
    function catalog(){
        return boundedRows(ordinaryFileList(roles,'.png')).map(e=>{let label=path.parse(e.name).name;
          if(/^role-(?:created|imported|restored)-[a-f0-9-]+\.png$/i.test(e.name))try{label=value(roleCard(e.name).data,'name',256)||label;}catch{/* A broken card remains discoverable by filename. */}
          return {id:e.name,label};}).sort((a,b)=>a.label.localeCompare(b.label,'zh-CN'));
    }
    function roleCard(roleId){
        const {file}=regular(roles,roleId,'.png',16*1024*1024),bytes=stableBytes(file,16*1024*1024);
        let card;try{card=importCard(bytes,{format:'png'});}catch{fail(422,'role-card-invalid','原角色卡无法安全预览，请保留原件并使用兼容管理。');}
        const data=card.card?.data&&typeof card.card.data==='object'&&!Array.isArray(card.card.data)?card.card.data:card.card;
        return {data,card,revision:hash(bytes)};
    }
    function role(roleId){
        const {data,card,revision}=roleCard(roleId);
        return {id:roleId,revision,name:value(data,'name',256)||path.parse(roleId).name,version:card.version,description:value(data,'description'),
            personality:value(data,'personality'),scenario:value(data,'scenario'),greeting:value(data,'first_mes'),worldbook:typeof data.extensions?.world==='string'?data.extensions.world:'',
            embeddedWorldCount:Array.isArray(data.character_book?.entries)?data.character_book.entries.length:null,alternateGreetings:Array.isArray(data.alternate_greetings)?data.alternate_greetings.length:null,
            readonly:true, warnings:card.warnings??[]};
    }
    function actorHistoryDirectory(roleId,{create=false}={}){
        regular(roles,roleId,'.png',16*1024*1024);const dir=path.join(chats,path.parse(roleId).name);
        const st=fs.lstatSync(dir,{throwIfNoEntry:false});
        if(!st){if(!create)return null;try{fs.mkdirSync(dir);}catch(error){if(error.code!=='EEXIST')throw error;}if(!plainDir(dir))fail(403,'history-directory-link','新会话目录不是原位路径。');return dir;}
        if(!st.isDirectory()||!plainDir(dir))fail(403,'history-directory-link','角色历史链接不是原位目录。');
        return dir;
    }
    function historyFile(roleId,historyId){
        const dir=actorHistoryDirectory(roleId);if(!dir)fail(404,'history-missing','该角色没有原历史目录。');
        return regular(dir,historyId,'.jsonl').file;
    }
    function historyList(roleId){
        const dir=actorHistoryDirectory(roleId);if(!dir)return [];
        return boundedRows(ordinaryFileList(dir,'.jsonl')).map(e=>{
            const {st}=regular(dir,e.name,'.jsonl');return {id:e.name,label:path.parse(e.name).name,bytes:st.size,modifiedMs:st.mtimeMs};
        }).sort((a,b)=>b.modifiedMs-a.modifiedMs||a.id.localeCompare(b.id));
    }
    async function historyWindow(roleId,historyId,{revision,end,limit=24,view='preview'}={}){
        const dir=actorHistoryDirectory(roleId);if(!dir)fail(404,'history-missing','该角色没有原历史目录。');
        const {file}=regular(dir,historyId,'.jsonl');
        if(end!==undefined&&!revision)fail(400,'history-revision-required','翻页必须使用原预览版本。');
        return {roleId,historyId,...await (revision===undefined?openHistoryWindow(file,{limit,view}):readHistoryWindow(file,{revision,end,limit,view}))};
    }
    function person(context=null){
        const {file,data}=settings();
        const avatars=originalDirectory(paths,'User Avatars','Data/Characters/Web/User Avatars',{optional:true});
        if(!avatars)fail(404,'persona-missing','原头像目录不存在。');
        if(context?.target?.type==='group')return resolveExplicitGroupPersona({file,avatarsDir:avatars,account,target:context.target,selection:context.selection});
        if(context)return resolveScopedPersona({file,avatarsDir:avatars,account,...context});
        const snapshot=readPersonas({file,avatarsDir:avatars,account,input:{version:1,account}});
        const selected=snapshot.items.find(e=>e.id===data.user_avatar);
        if(!selected)fail(404,'persona-missing','原活动人设不可读取。');
        return {id:selected.id,name:selected.name,values:selected.values,lorebook:selected.lorebook,readonly:true};
    }
    function worldbook(roleId){
        const book=role(roleId).worldbook;
        if(!book)fail(404,'world-unbound','该角色没有主世界书绑定。');
        const directory=worldsDirectory();
        // The request cannot provide an unrelated book name. Resolve it from this original role.
        const view=createWorldbookRepository({directory}).inspect(book);
        return {name:book,revision:view.revision,total:view.entries.length,entries:view.entries.slice(0,128),readonly:true};
    }
    const writes=writeEnabled?createNativeSessionWrites({profileRoot:paths.webDataDir,roleData:roleId=>roleCard(roleId).data,historyFile,actorDirectory:actorHistoryDirectory,username:()=>settings().data.username,
        assertPlainTransforms:roleId=>{
            const data=settings().data,role=roleCard(roleId).data;
            for(const rules of [data.extension_settings?.regex,role.extensions?.regex_scripts]){
                if(rules!==undefined&&rules!==null&&(!Array.isArray(rules)||rules.some(rule=>!rule?.disabled)))
                    fail(422,'native-regex-unsupported','当前角色或账号有未验证的正则编辑规则，继续使用旧版；未写入。');
            }
        }}):null;
    const draftStore=writeEnabled?createChatDrafts({profileRoot:paths.webDataDir,historyFile}):null;
    const onboarding=writeEnabled?createNativeFirstRun({account,settingsFile:()=>regular(paths.webDataDir,'settings.json','.json',16*1024*1024).file,
        avatarDir:()=>originalDirectory(paths,'User Avatars','Data/Characters/Web/User Avatars')}):null;
    const trusted=writeEnabled?{
        dataRoot:paths.webDataDir,storageRoot:paths.storageRoot,roleDir:roles,worldDir:worldsDirectory,
        roleData:roleId=>roleCard(roleId),settings:()=>settings().data,historyFile,
    }:null;
    const library=writeEnabled?createLibraryActions({paths,mediaLink,mediaTrashLink,maintenanceLink,voiceProfileLink,memoryDocsLink,presetLink,qqLink,providerAdminLink,drawingWriter,drawingReferenceLink,catalog,historyList,actorDirectory:actorHistoryDirectory,historyFile,
        username:()=>settings().data.username,
        roleName:roleId=>role(roleId).name,
        resolveDirs:(kinds)=>resolveS0RoleDataDirectories(logical,{storageRoot:paths.storageRoot,channel:'Web',...(kinds?{kinds}:{})}),
        settingsFile:()=>regular(paths.webDataDir,'settings.json','.json',16*1024*1024).file,
        avatarDir:()=>originalDirectory(paths,'User Avatars','Data/Characters/Web/User Avatars'),
        defaultAvatar:fileURLToPath(new URL('../../extensions/courtyard-workspace/neko-emblem.png',import.meta.url)),
    }):null;
    return {
        bootstrap(){const {data}=settings({allowFirstRun:!!onboarding});
            if(data.firstRun===true){const first=onboarding?.read();if(!first)fail(409,'profile-changed','首次设置资料发生变化，请重新读取。');return {account,synthetic:paths.managedProfile==='synthetic',readonly:false,roles:[],onboarding:first};}
            const selection=readNativeSelection(data);return {account,providerTheme:selection.theme,portraitMotion:selection.portraitMotion,appearance:selection.appearance,synthetic:paths.managedProfile==='synthetic',username:data.username.slice(0,256),roles:catalog(),readonly:!writeEnabled,groupWriteSupported:writeEnabled?'metadata-history':false,...(nativeLocalePreference(data)!==null?{language:nativeLocalePreference(data)}:{})};},
        role,historyList,historyWindow,person,worldbook,writes,trusted,library,draftStore,onboarding,production:paths.managedProfile==='production',
    };
}
