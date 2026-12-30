// Synthetic-only integration of the already verified native prompt/provider/ConversationService.
// A deliberately narrow named fixture; never guesses real account credentials or activates production models.
import {createConversationService} from '../core/conversation.mjs';
import {createBoundNativePromptAssembler} from '../adapters/native-prompt-boundary.mjs';
import {createChatCompletionsProvider} from '../adapters/openai-compatible-provider.mjs';
import {createWorldbookRepository} from '../core/worldbook-repository.mjs';
import {expectSnapshot} from '../core/session-repository.mjs';
import {isDeepStrictEqual} from 'node:util';

export const NATIVE_FIXTURE_ROLE='native-fixture.png';
const providerId='fixture-native-provider',modelId='fixture-native-text',accountRef='fixture-web-account',effort='high';
const fail=(status,code,message)=>{throw Object.assign(Error(message),{status,statusCode:status,code});};
const fixed=isDeepStrictEqual;
function expected(a){
    // Independent, fixed authored fixture plan, not the candidate compiler itself.
    return {version:1,scope:a.scope,providerId:a.providerId,modelId:a.modelId,effort:a.effort,
        messages:[{role:'system',content:'冰原世界'},{role:'system',content:'【角色名】\n雪\n\n【角色设定】\n冰原角色'},
            {role:'system',content:'示例开始'},{role:'system',name:'example_user',content:'你好'},{role:'system',name:'example_assistant',content:'你好'},
            ...a.history,{role:'user',content:a.userText}],
        activeLoreIds:['Lore:1'],skippedLoreIds:[],tokens:42,tokenBudget:100,loreBudget:null,loreState:{scope:a.scope,timedWorldInfo:{sticky:{},cooldown:{}}},
        toolPermissions:{webSearch:false,allowOwnerMemory:false}};
}
export function createNativeFixtureTurns(repository,{port}){
    if(!repository.writes||!repository.trusted||!Number.isInteger(port)||port<1024||port>65535)throw Error('仅允许合成写候选的明确环回测试端点。');
    const trusted=repository.trusted,active=new Map();
    const key=b=>JSON.stringify([b.roleId,b.historyId,b.requestId]);
    const cancel=b=>{const found=active.get(key(b));if(found){found.abort();return {cancelled:true};}return {cancelled:false};};
    async function execute(body,emit){
        if(body.roleId!==NATIVE_FIXTURE_ROLE)fail(422,'fixture-role-unsupported','独立生成只验证过指定合成角色；普通角色仍留原路线。');
        const k=key(body);
        if(active.has(k))fail(409,'turn-inflight','该次请求仍在运行，不重复发起。');
        const prepared=repository.writes.prepareTurn(body);
        if(prepared.replay)return {roleId:body.roleId,historyId:body.historyId,...prepared.replay};
        const role=trusted.roleData(body.roleId),settings=trusted.settings(),worldDir=trusted.worldDir(),worldRepo=createWorldbookRepository({directory:worldDir});
        const lore=worldRepo.read('Lore');
        const d=role.data;
        if(settings.username!=='合成主人'||d.name!=='雪'||d.description!=='冰原角色'||d.mes_example!=='<START>\n合成主人: 你好\n雪: 你好'||
            d.extensions?.world!=='Lore'||!fixed(lore.data.entries,{1:{uid:1,constant:true,order:100,position:0,content:'冰原世界',key:[],keysecondary:[]}}))
            fail(422,'fixture-parity-unapproved','角色/世界书不等于已核准的独立合成参考，未发起生成。');
        const scope={channel:'web',accountId:'default-user',conversationId:body.historyId,roleId:body.roleId,actorId:body.roleId};
        const controller=new AbortController();active.set(k,controller);
        const assertCurrent=()=>{
            controller.signal.throwIfAborted();expectSnapshot(prepared.file,body.revision);
            if(trusted.roleData(body.roleId).revision!==role.revision||worldRepo.read('Lore').revision!==lore.revision||
                trusted.settings().username!==settings.username)fail(409,'fixture-scope-changed','原角色、世界书或账号在生成期间变化。');
        };
        try{
            const assemble=createBoundNativePromptAssembler({
                resolveProfile:()=>({scope,providerId,modelId,effort,dataRoot:trusted.dataRoot,storageRoot:trusted.storageRoot,roleDir:trusted.roleDir,roleFile:body.roleId,worldDir,
                    format:'st-1.19-openai',independentlyVerified:true,userName:'合成主人',countTokens:()=>1,countMessageTokens:()=>42,countExampleTokens:()=>1,
                    tokenBudget:100,loreOptions:{budgetPercent:100},availableExampleTokens:10,dialogueMarkerEnabled:true,newChatSeparator:'示例开始',assertCurrent}),
                referencePlan:expected,
            });
            const provider=createChatCompletionsProvider({id:providerId,capabilities:['text'],reasoningField:'reasoning_effort',expectedTerminal:'finish-and-marker',
                resolveBinding(ref){if(ref!==accountRef)fail(403,'fixture-account','测试连接未授权。');
                    return {baseUrl:'http://127.0.0.1:'+port+'/v1',accountId:accountRef,credentialRevision:'fixture-1',generation:1,allowedModels:[modelId],assertCurrent};}});
            let saved;
            const service=createConversationService({tavernAdapter:{assemblePrompt:assemble},chatProviders:{get:id=>id===providerId?provider:null},
                persistTurn:async record=>{
                    assertCurrent();
                    if(!fixed(record.scope,scope)||record.requestId!==body.requestId||record.modelId!==modelId||record.output.some(x=>x.type!=='text'))
                        fail(409,'fixture-receipt-scope','生成回执范围或类型不匹配，未保存。');
                    saved=repository.writes.appendTurn({...body,assistantText:record.text,modelId});
                },deliverTurn:async()=>{}});
            const result=await service.executeTurn({requestId:body.requestId,scope,providerId,accountRef,modelId,effort,history:prepared.history,userText:body.userText,
                images:[],webSearch:false,allowOwnerMemory:false,signal:controller.signal,onChunk:(delta,text)=>emit({type:'delta',delta,text})});
            if(!saved)fail(500,'fixture-no-persist','未得到会话写入确认。');
            return {...saved,text:result.text,fixture:true};
        }finally{active.delete(k);}
    }
    return {execute,cancel};
}
