// Shared Web+Bridge authoritative read of one physical group/chat/member, never a browser path.
import fs from 'node:fs';import path from 'node:path';import {readGroupSnapshot} from '../core/group-sessions.mjs';import {resolveS0RoleDataDirectories} from '../core/s0-role-data-roots.mjs';
const fail=(status,message)=>{throw Object.assign(Error(message),{status,statusCode:status,code:'native-web-group'});};
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const leaf=s=>typeof s==='string'&&s.length>0&&s.length<=225&&!/[\\/:*?"<>|\x00-\x1f]/.test(s)&&!s.startsWith('.')&&!/[. ]$/.test(s)&&!/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(s);
const groupIdSafe=s=>typeof s==='string'&&/^[a-zA-Z0-9_-]{1,118}$/.test(s);
function ordinary(file,max){const m=fs.lstatSync(file,{throwIfNoEntry:false});
 if(!m?.isFile()||m.nlink!==1||m.isSymbolicLink()||!same(fs.realpathSync.native(file),path.resolve(file))||m.size>max)fail(409,'群或成员资料不在当前授权的普通原位文件中。');return m;
}
const tag=s=>[s.dev,s.ino,s.size,s.ctimeMs,s.mtimeMs].join(':');
export function assertNativeWebGroup(dataRoot,{groupId,conversationId,roleId,groupRevision}={}){
 if(!groupIdSafe(groupId)||!leaf(conversationId)||!leaf(conversationId+'.jsonl')||!leaf(roleId)||!roleId.toLowerCase().endsWith('.png')||roleId.length>128)fail(400,'群聊、会话或成员标识不完整。');
 const storageRoot=path.resolve(dataRoot,'../../../..'),logical={root:dataRoot,groups:path.join(dataRoot,'groups'),groupChats:path.join(dataRoot,'group chats'),characters:path.join(dataRoot,'characters')};
 const d=resolveS0RoleDataDirectories(logical,{storageRoot,channel:'Web',kinds:['groups','groupChats','characters']});
 if(fs.existsSync(path.join(d.groups,'.frost-group-operation')))fail(409,'会话正在事务中；稍后读取，未使用旧群成员。');
 const idx=path.join(d.groups,groupId+'.json'),file=path.join(d.groupChats,conversationId+'.jsonl'),before=ordinary(idx,2*1024*1024);
 const current=readGroupSnapshot(d,groupId),g=current.group;
 if(groupRevision!==undefined&&current.revision!==groupRevision)fail(409,'群组已更新，请重新选择成员。');
 if(!Array.isArray(g.members)||g.members.length<1||g.members.length>128||new Set(g.members).size!==g.members.length||g.members.some(id=>!leaf(id)||!id.toLowerCase().endsWith('.png')||id.length>128)||
    !g.members.includes(roleId)||g.disabled_members?.includes(roleId)||!g.chats.includes(conversationId))fail(403,'所选成员不属于这个群、被禁用或会话已切换。');
 const catalog=fs.readdirSync(d.groups,{withFileTypes:true}).filter(e=>e.isFile()&&/\.json$/i.test(e.name));if(catalog.length>4096)fail(413,'群资料目录超过已核验范围。');
 for(const e of catalog){const other=e.name.slice(0,-5);if(other===groupId)continue;if(!groupIdSafe(other))fail(409,'其他群索引无法确认，未猜测会话归属。');ordinary(path.join(d.groups,e.name),2*1024*1024);if(readGroupSnapshot(d,other).group.chats.some(id=>same(id,conversationId)))fail(409,'这个文件被多个群索引引用，未猜测归属。');}
 for(const id of g.members)ordinary(path.join(d.characters,id),16*1024*1024);
 ordinary(file,16*1024*1024);if(tag(ordinary(idx,2*1024*1024))!==tag(before))fail(409,'群资料读取时变化。');
 return {groupId,conversationId,roleId,revision:current.revision,group:g,file,index:idx,dirs:d,
   assertCurrent(){const n=assertNativeWebGroup(dataRoot,{groupId,conversationId,roleId,groupRevision:current.revision});if(n.file!==file)fail(409,'会话根已变化。');return n;}
 };
}

