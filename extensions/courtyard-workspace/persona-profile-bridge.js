import { getRequestHeaders, queuePersonaSettingsWrite, acknowledgePersonaEpoch, getPersonaSettingsEpoch, eventSource, event_types } from '/script.js';
import { getCurrentUserHandle } from '/scripts/user.js';
import { power_user } from '/scripts/power-user.js';
import { user_avatar, getUserAvatars, setPersonaDescription } from '/scripts/personas.js';

const defaults={description:'',title:'',position:0,depth:2,role:0};
const currentKeys={description:'persona_description',position:'persona_description_position',depth:'persona_description_depth',role:'persona_description_role'};
const messages={
    'profile-changed':'这个账号的人设已在其他位置更新。请先复制当前草稿，再取消并重新读取；本次未覆盖旧版本。',
    'profile-scope':'当前登录账号已改变。不会向其他账号写入。',
    'avatar-unavailable':'找不到原头像，先使用兼容管理检查；没有修改任何文件。',
    'persona-unavailable':'原人设不存在或旧数据格式暂不支持。',
    'invalid-persona-field':'输入超出支持范围或含有无效字符。',
    'invalid-persona-settings':'旧人设格式无法安全读取，保留原件，请使用兼容管理检查。',
    'unreadable-settings':'无法读取已保存的资料，请检查本机存储。',
    'unsupported-settings-number':'旧资料含无法无损处理的数值，没有覆盖原件。',
};
function error(code) { return new Error(messages[code]??'未收到可靠保存确认，草稿保留，可重试。'); }
async function request(action, body) {
    const account=getCurrentUserHandle();
    if (body.account!==account) throw error('profile-scope');
    let reply, data;
    try {
        reply=await fetch('/api/settings/courtyard-persona/'+action,{method:'POST',headers:getRequestHeaders(),cache:'no-store',signal:AbortSignal.timeout(12000),body:JSON.stringify({version:1,...body})});
        data=await reply.json();
    } catch { throw error('unconfirmed'); }
    if (!reply.ok) throw error(data?.error);
    if (data?.version!==1 || data.account!==account || getCurrentUserHandle()!==account ||
        !Array.isArray(data.items) || typeof data.revision!=='string' || typeof data.epoch!=='string') throw error('profile-scope');
    return data;
}
const hex = bytes => Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
function fingerprint(id) {
    const value=JSON.stringify([power_user.personas[id],power_user.persona_descriptions[id]??null]);
    return crypto.subtle.digest('SHA-256',new TextEncoder().encode(value)).then(hex);
}
const stale=()=>new Error('本页中的旧人设资料与已保存的版本不一致。为防止覆盖，请保留草稿并重新载入酒馆。');
const savedButStale=()=>({reloadRequired:true,warning:'文件已确认保存，但本页同时发生了人设或身份变更。请重新载入酒馆再继续编辑，旧页面不能覆盖已保存文件。'});
export function createPersonaProfileBridge() {
    return {
        account:getCurrentUserHandle,
        canEdit: snapshot=>snapshot.epoch===getPersonaSettingsEpoch(),
        read(account) { return request('read',{account}); },
        save(input, snapshot) {
            return queuePersonaSettingsWrite(async()=>{
                const account=getCurrentUserHandle(), id=input.action==='create' ? 'cw-persona-'+input.requestId+'.png' : input.avatarId;
                if (input.account!==account || snapshot.account!==account) throw error('profile-scope');
                if (snapshot.epoch!==getPersonaSettingsEpoch()) throw stale();
                // Do not allow pending legacy edits (including unknown fields) to be silently replaced.
                const item=snapshot.items.find(row=>row.id===id);
                const localBefore=await fingerprint(id), activeBefore=user_avatar;
                if (input.action==='edit' && (!item || localBefore!==item.sourceFingerprint)) throw stale();
                if (input.action==='create' && (Object.hasOwn(power_user.personas,id)||Object.hasOwn(power_user.persona_descriptions,id))) throw stale();
                if (user_avatar!==snapshot.activeId) throw stale();
                const response=await request('write',input);
                if (!['saved','already-saved'].includes(response.state) || response.savedId!==id ||
                    !response.items.some(row=>row.id===id)) throw error('unconfirmed');
                if (account!==getCurrentUserHandle()) throw error('profile-scope');
                if (localBefore!==await fingerprint(id) || activeBefore!==user_avatar || response.activeId!==user_avatar) {
                    // Never advance epoch until memory mirrors the patch. The server rejects later stale full saves.
                    return {...response,...savedButStale()};
                }
                const row=response.items.find(value=>value.id===id);
                if (input.action==='create') {
                    power_user.personas[id]=row.name;
                    power_user.persona_descriptions[id]={...defaults,lorebook:'',connections:[],...input.patch};
                } else {
                    power_user.persona_descriptions[id]={...(power_user.persona_descriptions[id]??defaults),...input.patch};
                    if (id===user_avatar) for (const [k,v] of Object.entries(input.patch)) if (currentKeys[k]) power_user[currentKeys[k]]=v;
                }
                acknowledgePersonaEpoch(response.epoch);
                try {
                    if (id===user_avatar && Object.keys(input.patch).some(k=>currentKeys[k])) setPersonaDescription();
                    if (input.action==='create') Promise.resolve(eventSource.emit(event_types.PERSONA_CREATED,{avatarId:id,name:row.name,description:row.values.description,title:row.values.title})).catch(console.warn);
                    else Promise.resolve(eventSource.emit(event_types.PERSONA_UPDATED,id)).catch(console.warn);
                } catch { return {...response,reloadRequired:true,warning:'文件已确认保存；当前界面未能刷新，请重新载入酒馆。'}; }
                return response;
            });
        },
        refreshCompatibility() { return getUserAvatars(true); },
    };
}
