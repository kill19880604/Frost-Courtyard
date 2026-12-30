import {getRequestHeaders,chat_metadata,getCurrentChatId,eventSource,event_types} from '/script.js';
import {getContext} from '/scripts/extensions.js';
import {getCurrentUserHandle} from '/scripts/user.js';
import {getCharaFilename} from '/scripts/utils.js';
import {power_user} from '/scripts/power-user.js';
import {getRoleAuxBooks,selected_world_info,invalidateWorldbook,hasPendingWorldWrite,loadWorldInfo} from '/scripts/world-info.js';

export function getWorldbookScope(){
    const context=getContext(), character=context.characters?.[context.characterId];
    const bindings=new Map();
    const add=(name,kind)=>{if(typeof name==='string'&&name){if(!bindings.has(name))bindings.set(name,[]);if(!bindings.get(name).includes(kind))bindings.get(name).push(kind);}};
    if(character){
        add(character.data?.extensions?.world,'角色主世界书');
        const fileName=getCharaFilename(context.characterId);
        const extras=getRoleAuxBooks(character,fileName);
        if(Array.isArray(extras))for(const name of extras)add(name,'角色附加世界书');
    }
    add(chat_metadata?.world_info,'当前聊天');
    add(power_user.persona_description_lorebook,'我的设定');
    for(const name of selected_world_info??[])add(name,'全局');
    const account=getCurrentUserHandle();
    const actor=context.groupId!=null?['group',String(context.groupId),character?.avatar??null]:['character',character?.avatar??null];
    const chat=String(getCurrentChatId()??'');
    const books=[...bindings].map(([name,kinds])=>({name,kinds}));
    return {account,actor,chat,books,key:JSON.stringify([account,actor,chat,books])};
}
function assertScope(scope){if(scope.key!==getWorldbookScope().key)throw Error('当前角色、聊天或账号已切换。旧草稿不会写入新范围。');}
async function request(action,scope,body={}){
    assertScope(scope);
    let res,data;
    try{
        res=await fetch('/api/worldinfo/courtyard-world/'+action,{method:'POST',headers:getRequestHeaders(),cache:'no-store',signal:AbortSignal.timeout(15000),body:JSON.stringify({version:1,account:scope.account,...body})});
        data=await res.json();
    }catch{throw Error('未收到本机世界书操作确认。保留草稿，重新读取可核对。');}
    if(!res.ok)throw Error(data?.message??'世界书操作失败。');
    if(data?.version!==1||data.account!==scope.account)throw Error('账号回执不匹配，停止更新界面。');
    return data;
}
export function createWorldbookBridge(){
    return {
        scope:getWorldbookScope,
        async list(scope){
            const result=await request('list',scope);assertScope(scope);
            if(!Array.isArray(result.books))throw Error('世界书列表格式无效。');
            const known=new Set(result.books),bindings=scope.books.map(row=>({...row,available:known.has(row.name)}));
            return [...bindings,...result.books.filter(name=>!bindings.some(row=>row.name===name)).map(name=>({name,kinds:[],available:true}))];
        },
        async read(scope,name){
            const response=await request('read',scope,{name});assertScope(scope);
            if(response.name!==name||!Array.isArray(response.entries)||typeof response.revision!=='string')throw Error('世界书回执不匹配。');return response;
        },
        async save(scope,name,input){
            assertScope(scope);
            if(hasPendingWorldWrite(name))throw Error('兼容管理仍有未确认的旧编辑，请等其保存完毕后重新读取。');
            const response=await request('write',scope,{name,...input});
            if(response.name!==name||response.savedId!==String(input.id)||response.state!=='saved'||!Array.isArray(response.entries)||typeof response.revision!=='string')throw Error('未收到可靠世界书保存确认。');
            // Scope may have changed after the authorized request started. Invalidate
            // only the actual old book in the same account, never switch the UI.
            if(getCurrentUserHandle()===scope.account){
                invalidateWorldbook(name);
                Promise.resolve(loadWorldInfo(name)).then(data=>{if(getCurrentUserHandle()===scope.account&&data) return eventSource.emit(event_types.WORLDINFO_UPDATED,name,data);}).catch(console.warn);
            }
            assertScope(scope);return response;
        },
        subscribe(callback){
            for(const key of ['CHAT_CHANGED','SETTINGS_UPDATED','PERSONA_CHANGED','WORLDINFO_UPDATED','CHARACTER_EDITED']){
                if(event_types[key])eventSource.on(event_types[key],callback);
            }
        },
    };
}
