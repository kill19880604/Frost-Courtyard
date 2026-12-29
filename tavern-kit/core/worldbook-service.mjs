import {createWorldbookRepository,WorldbookError} from './worldbook-repository.mjs';
// An HTTP host must inject an independently authenticated, current account's world directory.
// Request body account is only a compare guard, never a way to pick a different directory.
export function createWorldbookService({authenticatedProfile,write}){
    if(!authenticatedProfile?.account||!authenticatedProfile?.worldsDirectory)throw new WorldbookError(401,'profile-unavailable','当前账号资料不可用。');
    const account=authenticatedProfile.account;
    const repo=createWorldbookRepository({directory:authenticatedProfile.worldsDirectory,write});
    return function dispatch(action,input){
        if(input?.version!==1||input?.account!==account)throw new WorldbookError(403,'profile-scope','当前登录账号已改变，不会向另一个账号写入。');
        if(action==='list')return {version:1,account,books:repo.list()};
        if(action==='read')return {version:1,account,name:input.name,...repo.inspect(input.name)};
        if(action==='write'){
            const saved=repo.patch(input.name,input.revision,{action:input.action,id:input.id,patch:input.patch});
            return {version:1,account,name:input.name,...saved.view,savedId:String(input.id),state:'saved'};
        }
        throw new WorldbookError(404,'world-action','世界书操作不存在。');
    };
}
