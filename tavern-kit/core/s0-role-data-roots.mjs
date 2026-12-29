// Exact published S0 storage links for role/conversation/worldbook repositories.
// Not a generic realpath helper: accepted roots derive from the authenticated
// account directory and optional host-approved storage, never client input.
import fs from 'node:fs';
import path from 'node:path';

export const S0_ROLE_DIRECTORY_KINDS=Object.freeze({
    characters:{leaf:'characters',category:'Characters'},
    chats:{leaf:'chats',category:'Conversations'},
    groups:{leaf:'groups',category:'Conversations'},
    groupChats:{leaf:'group chats',category:'Conversations'},
    worlds:{leaf:'worlds',category:'Memories'},
});
const profiles=[
    {channel:'Web',suffix:['Data','Settings','Web','default-user']},
    {channel:'QQ',suffix:['Data','QQ','Runtime','default-user']},
];
const fold=p=>process.platform==='win32'?p.toLowerCase():p;
const same=(a,b)=>fold(path.resolve(a))===fold(path.resolve(b));
const deny=()=>Object.assign(Error('角色、会话或世界书资料根不符合已确认存储合同。未读取或写入该目标。'),{status:403,statusCode:403,code:'S0_ROLE_ROOT_UNAPPROVED'});
function absolute(p){if(typeof p!=='string'||!path.isAbsolute(p))throw deny();return path.resolve(p);}
function inside(root,child){const r=path.relative(fold(root),fold(child));return r!==''&&r!=='..'&&!r.startsWith('..'+path.sep)&&!path.isAbsolute(r);}
function ordinaryDir(p){
    try{const st=fs.lstatSync(p);if(!st.isDirectory()||st.isSymbolicLink()||!same(fs.realpathSync.native(p),p))throw deny();return p;}
    catch{throw deny();}
}
function matchProfile(accountRoot){
    for(const item of profiles){
        let parent=accountRoot,matched=true;
        for(const part of [...item.suffix].reverse()){
            if(fold(path.basename(parent))!==fold(part)){matched=false;break;}
            parent=path.dirname(parent);
        }
        if(matched&&same(path.join(parent,...item.suffix),accountRoot))return {...item,storage:ordinaryDir(parent)};
    }
    return null;
}
function approvedLink(lexical,target,storage){
    try{
        if(!inside(storage,lexical)||!inside(storage,target))throw deny();
        const st=fs.lstatSync(lexical);if(!st.isSymbolicLink()||!fs.statSync(lexical).isDirectory())throw deny();
        if(!same(fs.realpathSync.native(lexical),target))throw deny();
        ordinaryDir(target); // rejects a second redirect at target or its parents
        return target;
    }catch{throw deny();}
}
/** Resolve one known directory after the host/route has authenticated the account.
 * Ordinary legacy account subdirectories are accepted as-is.
 * S0 junctions must exactly match the published source AND target mapping.
 * A caller already carrying a physical S0 root must also prove its account's
 * matching logical junction; an unrelated physical path cannot stand in for it.
 */
export function resolveS0RoleDataDirectory({accountRoot,directory,kind,storageRoot,channel}){
    const spec=S0_ROLE_DIRECTORY_KINDS[kind];if(!spec||!Object.hasOwn(S0_ROLE_DIRECTORY_KINDS,kind))throw deny();
    const root=ordinaryDir(absolute(accountRoot)),requested=absolute(directory);
    const hostStorage=storageRoot===undefined?null:ordinaryDir(absolute(storageRoot));
    if(hostStorage&&!inside(hostStorage,root))throw deny();
    if(channel!==undefined&&!['Web','QQ'].includes(channel))throw deny();
    const profile=matchProfile(root);
    if(profile&&(channel!==undefined&&channel!==profile.channel||hostStorage&&!same(hostStorage,profile.storage)))throw deny();
    const logical=path.join(root,spec.leaf);
    if(same(requested,logical)){
        try{const st=fs.lstatSync(logical);if(!st.isSymbolicLink()){
            // A managed S0 account must never silently split writes into a new
            // ordinary directory after its published data junction disappeared.
            if(profile&&hostStorage)throw deny();
            return ordinaryDir(logical);
        }}
        catch{throw deny();}
    }
    if(!profile)throw deny();
    const target=path.join(profile.storage,'Data',spec.category,profile.channel,spec.leaf);
    if(!same(requested,logical)&&!same(requested,target))throw deny();
    return approvedLink(logical,target,profile.storage);
}
/** Keep non-role properties (notably settings root) unchanged; only map the
 * explicit requested subset. Never silently accept an unrecognized kind. */
export function resolveS0RoleDataDirectories(directories,{storageRoot,channel,kinds=Object.keys(S0_ROLE_DIRECTORY_KINDS)}={}){
    if(!directories||!Array.isArray(kinds)||!kinds.length||new Set(kinds).size!==kinds.length)throw deny();
    const result={...directories};
    for(const kind of kinds)result[kind]=resolveS0RoleDataDirectory({accountRoot:directories.root,directory:directories[kind],kind,storageRoot,channel});
    return result;
}
