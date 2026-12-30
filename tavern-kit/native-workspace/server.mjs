import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomBytes,timingSafeEqual} from 'node:crypto';
import {takeNativeBackendGrant,createNativeAcpLink} from '../adapters/native-acp-link.mjs';
import {resolveTavernPaths} from '../config/paths.mjs';
import {libraryRoutes,nativeCap} from './library-actions.mjs';
import {createNativeReadonlyRepository} from './repository.mjs';
import {createNativeStt} from './native-stt.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const assetsRoot=path.join(root,'extensions','courtyard-workspace');
const assets=new Map([
    ['/native/', ['native-workspace/index.html','text/html; charset=utf-8']],
    ['/native/main.js',['native-workspace/main.js','text/javascript; charset=utf-8']],
 ['/native/conversation-window.js',['native-workspace/conversation-window.js','text/javascript; charset=utf-8']],
    // The native data/service owner presents the original Frost desktop layout.
    // Serve the existing, locally bundled legacy presentation assets, not a second ST server.
    ['/native/frost-legacy-bundle.css',['bundle.css','text/css; charset=utf-8']],
    ['/native/glass-backdrop.svg',['glass-backdrop.svg','image/svg+xml']],
    ['/native/frost-shell.js',['native-workspace/frost-shell.js','text/javascript; charset=utf-8']],
    ['/native/frost-shell.css',['native-workspace/frost-shell.css','text/css; charset=utf-8']],
    ['/native/frost-chat-presentation.js',['native-workspace/frost-chat-presentation.js','text/javascript; charset=utf-8']],
    ['/native/frost-chat.css',['native-workspace/frost-chat.css','text/css; charset=utf-8']],
    ['/native/frost-history-manager.js',['native-workspace/frost-history-manager.js','text/javascript; charset=utf-8']],
    ['/native/notification-message.mp3',['native-workspace/notification-message.mp3','audio/mpeg']],
    ['/native/frost-markdown.js',['native-workspace/frost-markdown.js','text/javascript; charset=utf-8']],
    ['/native/vendor/showdown.min.js',['native-workspace/vendor/showdown.min.js','text/javascript; charset=utf-8']],
    ['/native/vendor/purify.es.mjs',['native-workspace/vendor/purify.es.mjs','text/javascript; charset=utf-8']],
    ['/native/frost-management-presentation.js',['native-workspace/frost-management-presentation.js','text/javascript; charset=utf-8']],
    ['/native/frost-management-presentation.css',['native-workspace/frost-management-presentation.css','text/css; charset=utf-8']],
    ['/native/role-vault.css',['role-vault.css','text/css; charset=utf-8']],
    ['/native/chat-image-panel.js',['native-workspace/chat-image-panel.js','text/javascript; charset=utf-8']],
    ['/native/qq-panel.js',['native-workspace/qq-panel.js','text/javascript; charset=utf-8']],
    ['/native/media-panel.js',['native-workspace/media-panel.js','text/javascript; charset=utf-8']],
    ['/native/tools.css',['native-workspace/tools.css','text/css; charset=utf-8']],
    ['/native/k2-panel.js',['native-workspace/k2-panel.js','text/javascript; charset=utf-8']],
    ['/native/k2-panel.css',['native-workspace/k2-panel.css','text/css; charset=utf-8']],
    ['/native/drawing-k2-view.js',['drawing-k2-view.js','text/javascript; charset=utf-8']],
    ['/native/lora-management-panel.js',['native-workspace/lora-management-panel.js','text/javascript; charset=utf-8']],
    ['/native/lora-management.css',['native-workspace/lora-management.css','text/css; charset=utf-8']],
    ['/native/drawing-lora-panel-core.js',['drawing-lora-panel-core.js','text/javascript; charset=utf-8']],
    ['/native/drawing-read-state.js',['drawing-read-state.js','text/javascript; charset=utf-8']],
    ['/native/drawing-catalog.js',['drawing-catalog.js','text/javascript; charset=utf-8']],
    ['/native/drawing-motifs.js',['drawing-motifs.js','text/javascript; charset=utf-8']],
    ['/native/drawing-conflicts.js',['drawing-conflicts.js','text/javascript; charset=utf-8']],
    ['/native/drawing-migration.js',['drawing-migration.js','text/javascript; charset=utf-8']],
    ['/native/drawing-preferences.js',['drawing-preferences.js','text/javascript; charset=utf-8']],
    ['/native/drawing-review-panel.js',['native-workspace/drawing-review-panel.js','text/javascript; charset=utf-8']],
    ['/native/drawing-discussion-panel.js',['native-workspace/drawing-discussion-panel.js','text/javascript; charset=utf-8']],
    ['/native/drawing-reference-manual.js',['drawing-reference-manual.js','text/javascript; charset=utf-8']],
    ['/native/drawing-reference.css',['native-workspace/drawing-reference.css','text/css; charset=utf-8']],
    ['/native/drawing-archive-panel.js',['native-workspace/drawing-archive-panel.js','text/javascript; charset=utf-8']],
    ['/native/tools-panel.js',['native-workspace/tools-panel.js','text/javascript; charset=utf-8']],
    ['/native/settings.css',['native-workspace/settings.css','text/css; charset=utf-8']],
    ['/native/history-panel.js',['native-workspace/history-panel.js','text/javascript; charset=utf-8']],
    ['/native/connection-admin-panel.js',['native-workspace/connection-admin-panel.js','text/javascript; charset=utf-8']],
    ['/native/settings-panel.js',['native-workspace/settings-panel.js','text/javascript; charset=utf-8']],
    ['/native/settings-tab-drag.js',['native-workspace/settings-tab-drag.js','text/javascript; charset=utf-8']],
    ['/native/library-panel.js',['native-workspace/library-panel.js','text/javascript; charset=utf-8']],
    ['/native/style.css',['native-workspace/style.css','text/css; charset=utf-8']],
    ['/native/native-material.js',['native-workspace/native-material.js','text/javascript; charset=utf-8']],
    ['/native/native-material.css',['native-workspace/native-material.css','text/css; charset=utf-8']],
    ['/native/native-appearance.js',['native-workspace/native-appearance.js','text/javascript; charset=utf-8']],
    ['/native/native-appearance.css',['native-workspace/native-appearance.css','text/css; charset=utf-8']],
    ['/native/native-commands.js',['native-workspace/native-commands.js','text/javascript; charset=utf-8']],
    ['/native/command-palette.js',['command-palette.js','text/javascript; charset=utf-8']],
    ['/native/conversation-commands.js',['conversation-commands.js','text/javascript; charset=utf-8']],
    ['/native/native-conversation-command.js',['native-conversation-command.js','text/javascript; charset=utf-8']],
    ['/native/chat-header-panel.js',['native-workspace/chat-header-panel.js','text/javascript; charset=utf-8']],
    ['/native/model-catalog.js',['model-catalog.js','text/javascript; charset=utf-8']],
    ['/native/command-filter.js',['command-filter.js','text/javascript; charset=utf-8']],
    ['/native/layers.js',['layers.js','text/javascript; charset=utf-8']],
    ['/native/motion.js',['motion.js','text/javascript; charset=utf-8']],
    ['/native/native-surface-motion.js',['native-workspace/native-surface-motion.js','text/javascript; charset=utf-8']],
    ['/native/native-surface-motion.css',['native-workspace/native-surface-motion.css','text/css; charset=utf-8']],
    ['/native/glass-optics.js',['glass-optics.js','text/javascript; charset=utf-8']],
    ['/native/glass-optics-worker.js',['glass-optics-worker.js','text/javascript; charset=utf-8']],
    ['/native/liquid-controls.js',['liquid-controls.js','text/javascript; charset=utf-8']],
    ['/native/vendor/liquid-glass.js',['vendor/liquid-glass.js','text/javascript; charset=utf-8']],
    ['/native/provider-emblem.js',['provider-emblem.js','text/javascript; charset=utf-8']],
    ['/native/emblem-motion.js',['emblem-motion.js','text/javascript; charset=utf-8']],
    ['/native/emblem-optics.webp',['emblem-optics.webp','image/webp']],
    ['/native/worldbook-keywords.js',['worldbook-keywords.js','text/javascript; charset=utf-8']],
    ['/native/world-binding-panel.js',['native-workspace/world-binding-panel.js','text/javascript; charset=utf-8']],
    ['/native/world-management-panel.js',['native-workspace/world-management-panel.js','text/javascript; charset=utf-8']],
    ['/native/first-run.js',['first-run.js','text/javascript; charset=utf-8']],
    ['/native/first-run.css',['native-workspace/first-run.css','text/css; charset=utf-8']],
    ['/native/voice-panel.js',['native-workspace/voice-panel.js','text/javascript; charset=utf-8']],
    ['/native/native-speech-input.js',['native-workspace/native-speech-input.js','text/javascript; charset=utf-8']],
    ['/native/native-speech-capture-worklet.js',['native-workspace/native-speech-capture-worklet.js','text/javascript; charset=utf-8']],
    ['/native/voice-panel.css',['native-workspace/voice-panel.css','text/css; charset=utf-8']],
    ['/native/speech-input.js',['speech-input.js','text/javascript; charset=utf-8']],
    ['/native/voice-requests.js',['voice-requests.js','text/javascript; charset=utf-8']],
    ['/native/request-intent.js',['request-intent.js','text/javascript; charset=utf-8']],
    ['/native/comparison-panel.js',['native-workspace/comparison-panel.js','text/javascript; charset=utf-8']],
    ['/native/memory-docs-panel.js',['native-workspace/memory-docs-panel.js','text/javascript; charset=utf-8']],
    ['/native/maintenance-panel.js',['native-workspace/maintenance-panel.js','text/javascript; charset=utf-8']],
    ['/native/maintenance-panel.css',['native-workspace/maintenance-panel.css','text/css; charset=utf-8']],
    ['/native/task-runtime-panel.js',['task-runtime-panel.js','text/javascript; charset=utf-8']],
    ['/native/model-manager-panel.js',['model-manager-panel.js','text/javascript; charset=utf-8']],
    ['/native/space-cleanup-panel.js',['space-cleanup-panel.js','text/javascript; charset=utf-8']],
    ['/native/diagnostics-render.js',['diagnostics-render.js','text/javascript; charset=utf-8']],
    ['/native/list-rows.js',['list-rows.js','text/javascript; charset=utf-8']],
    ['/native/presets-panel.js',['native-workspace/presets-panel.js','text/javascript; charset=utf-8']],
    ['/native/icons.js',['icons.js','text/javascript; charset=utf-8']],
    ['/native/modal.js',['modal.js','text/javascript; charset=utf-8']],
    ['/native/desktop-shell.js',['desktop-shell.js','text/javascript; charset=utf-8']],
    ['/native/portraits/openai.webp',['portraits/openai.webp','image/webp']],
    ['/native/portraits/gemini.webp',['portraits/gemini.webp','image/webp']],
    ['/native/portraits/deepseek.webp',['portraits/deepseek.webp','image/webp']],
    ['/native/portraits/claude.webp',['portraits/claude.webp','image/webp']],
    ['/native/provider-theme.css',['provider-theme.css','text/css; charset=utf-8']],
]);
const secretFormat=/^[0-9a-f]{64}$/;
const equal=(a,b)=>{if(typeof a!=='string'||typeof b!=='string')return false;const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y);};
const token=()=>randomBytes(32).toString('hex');
const requireText=(value,key)=>{if(typeof value!=='string'||!value)throw Object.assign(Error(key+' 无效。'),{status:400,code:'invalid-request'});return value;};
function error(status,code,message){throw Object.assign(Error(message),{status,code});}
function jsonHeaders(res){res.setHeader('Content-Type','application/json; charset=utf-8');res.setHeader('Cache-Control','no-store');}
function reply(res,status,body){if(res.destroyed)return;res.statusCode=status;jsonHeaders(res);res.end(JSON.stringify(body));}
function protectedHeaders(res){
    res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Frame-Options','DENY');res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'");
}
async function bodyOf(req,max=16384){
    if(!String(req.headers['content-type']||'').toLowerCase().startsWith('application/json'))error(415,'json-required','仅接受 JSON 请求。');
    let total=0;const parts=[];for await(const chunk of req){total+=chunk.length;if(total>max)error(413,'request-too-large','请求超限。');parts.push(chunk);}
    try{const v=JSON.parse(Buffer.concat(parts));if(!v||typeof v!=='object'||Array.isArray(v))throw Error();return v;}
    catch{error(400,'invalid-json','请求格式无效。');}
}
function cookie(req,name){return String(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(name+'='))?.slice(name.length+1)??'';}
export function createNativeWorkspaceServer({repository,bootToken,probeToken,shutdownToken,runId,assetDirectory=assetsRoot,onShutdown=()=>{},fixtureTurns=null,ownedTurns=null,speechInput=createNativeStt()}){
    if(!repository||!secretFormat.test(bootToken)||!secretFormat.test(probeToken)||!secretFormat.test(shutdownToken)||new Set([bootToken,probeToken,shutdownToken]).size!==3)
        throw Error('Native workspace launch credentials invalid.');
    const turnDriver=ownedTurns??fixtureTurns,temporaryTurns=ownedTurns?.temporaryTurns;
    let redeemed=false,session=null;
    const server=http.createServer(async(req,res)=>{
        protectedHeaders(res);
        try{
            const address=server.address(),origin='http://127.0.0.1:'+address.port;
            if(req.socket.remoteAddress!=='127.0.0.1'||req.headers.host!=='127.0.0.1:'+address.port)error(403,'loopback-host','仅允许本机固定来源。');
            const url=new URL(req.url,origin);
            if(url.origin!==origin||url.search)error(400,'invalid-url','此入口不接受查询参数或其他来源。');
            const name=url.pathname;
            if(name==='/health'&&(req.method==='GET'||req.method==='HEAD')){
                // Separate public-ready proof, never transmit the actual one-time auth ticket to an unknown port.
                const health={status:'ok',mode:repository.production?'native-workspace':repository.writes?'native-write-fixture':'native-readonly',runId,proof:probeToken};
                if(req.method==='HEAD'){res.statusCode=200;res.end();return;}
                return reply(res,200,health);
            }
            if(name==='/api/courtyard/shutdown'&&req.method==='POST'){
                if(!equal(req.headers['x-tavern-shutdown-token'],shutdownToken))error(403,'shutdown-denied','宿主授权无效。');
                reply(res,200,{ok:true});setImmediate(()=>{server.close();server.closeAllConnections();onShutdown();});return;
            }
            if(req.method==='GET'&&assets.has(name)){
                const [relative,type]=assets.get(name);res.setHeader('Content-Type',type);
                return res.end(fs.readFileSync(path.join(assetDirectory,relative)));
            }
            if(name==='/'&&req.method==='GET'){res.statusCode=302;res.setHeader('Location','/native/');return res.end();}
            if(!name.startsWith('/native-api/')||req.method!=='POST')error(404,'route-unavailable','此只读模式不提供该入口或写操作。');
            if(req.headers.origin!==origin||req.headers['sec-fetch-site']&&req.headers['sec-fetch-site']!=='same-origin')
                error(403,'origin-denied','拒绝其他来源。');
            const short=name.slice('/native-api/'.length),libraryAction=Object.hasOwn(libraryRoutes,short),speechAction=['voice-input-status','voice-input-transcribe'].includes(short);
            if(speechAction&&(!repository.writes||!session?.bootstrapped||!equal(cookie(req,'frost_native'),session.cookie)||!equal(req.headers['x-frost-native-session'],session.proof)))error(401,'session-denied','需要本次已初始化的窗口授权。');
            if(libraryAction){
                if(!repository.library)error(404,'route-unavailable','只读模式不提供资料管理入口。');
                if(!session?.bootstrapped||!equal(cookie(req,'frost_native'),session.cookie)||!equal(req.headers['x-frost-native-session'],session.proof))error(401,'session-denied','需要本次已初始化的窗口授权。');
            }
            if((short==='turn-start'||short.startsWith('temporary-'))&&(!repository.writes||!session?.bootstrapped||!equal(cookie(req,'frost_native'),session.cookie)||!equal(req.headers['x-frost-native-session'],session.proof)))error(401,'session-denied','需要本次已初始化的窗口授权。');
            const body=await bodyOf(req,short==='voice-input-transcribe'?1400000:short==='turn-start'?18*1024*1024:libraryAction?nativeCap(short):repository.writes?1024*1024:16384);
            // Body account is a compare guard. Repository was fixed before HTTP startup.
            if(body.version!==1||body.account!=='default-user')error(403,'account-denied','此窗口只允许固定的合成账号。');
            if(speechAction){
                const fields=short==='voice-input-status'?[]:['audio'];if(Object.keys(body).some(k=>!['version','account',...fields].includes(k)))error(400,'unexpected-request-field','语音识别包含未知参数。');
                const ctl=new AbortController();res.once('close',()=>{if(!res.writableEnded)ctl.abort();});
                const data=short==='voice-input-status'?await speechInput.status():await speechInput.recognize(body.audio,ctl.signal);
                return reply(res,200,{version:1,account:'default-user',data});
            }
            const schema={
                '/native-api/session':['ticket'],'/native-api/bootstrap':[],'/native-api/first-run-save':['avatarId','revision','name','language'],'/native-api/role':['roleId'],
                '/native-api/history-list':['roleId'],'/native-api/history-window':['roleId','historyId','revision','end','limit','view'],
                '/native-api/persona':[],'/native-api/worldbook':['roleId'],
                '/native-api/chat-create':['roleId','operationId','createdAt'],
                '/native-api/message-edit':['roleId','historyId','revision','line'],
                '/native-api/message-save':['roleId','historyId','editToken','text','saveAs','operationId'],
                '/native-api/message-cancel':['roleId','historyId','editToken'],
                '/native-api/draft-get':['roleId','historyId'],'/native-api/draft-put':['roleId','historyId','text','operationId','revision'],
                '/native-api/connection-check':['settingsRevision','confirmed'],
                '/native-api/temporary-open':[],'/native-api/temporary-read':['sessionId'],'/native-api/temporary-close':['sessionId'],'/native-api/temporary-cancel':['sessionId','requestId'],'/native-api/temporary-turn-start':['sessionId','revision','requestId','userText'],
                '/native-api/turn-start':['groupId','groupRevision','roleId','historyId','revision','requestId','userText','createdAt','images','regenerateLine','continueLine','citationToken','turnPresetId','turnPresetRevision','personaSelection'],'/native-api/turn-cancel':['groupId','roleId','historyId','requestId'],
            };
            if(libraryAction){
                if(Object.keys(body).some(k=>!['version','account',...libraryRoutes[short]].includes(k)))error(400,'unexpected-request-field','操作包含未知参数。');
                const ctl=short.startsWith('tools-reference-')?new AbortController():null;if(ctl)res.once('close',()=>{if(!res.writableEnded)ctl.abort();});
                const data=await repository.library(short,body,ctl?.signal);
                if(short==='media-bytes'||short==='history-media-bytes'){
                    res.setHeader('Content-Type',data.mime);res.setHeader('Content-Length',data.bytes.length);return res.end(data.bytes);
                }
                return reply(res,200,{version:1,account:'default-user',data});
            }
            if(!Object.hasOwn(schema,name))error(404,'route-unavailable','此只读模式不提供该操作。');
            if(Object.keys(body).some(k=>!['version','account',...schema[name]].includes(k)))error(400,'unexpected-request-field','不接受外部目录或未知参数。');
            if(name==='/native-api/session'){
                if(redeemed||!equal(body.ticket,bootToken))error(403,'launch-denied','启动授权无效或已使用，请重新启动合成候选。');
                redeemed=true;session={cookie:token(),proof:token(),bootstrapped:false};
                // Cookie alone cannot authorize any read; the per-tab proof is stored
                // only in origin-scoped sessionStorage and expires with this process.
                res.setHeader('Set-Cookie','frost_native='+session.cookie+'; HttpOnly; SameSite=Strict; Path=/native-api');
                return reply(res,200,{version:1,account:'default-user',proof:session.proof});
            }
            if(!session||!equal(cookie(req,'frost_native'),session.cookie)||!equal(req.headers['x-frost-native-session'],session.proof))
                error(401,'session-denied','启动会话已失效，请重新启动合成候选。');
            if(Object.hasOwn(schema,name)&&['/native-api/chat-create','/native-api/message-edit','/native-api/message-save','/native-api/message-cancel','/native-api/draft-get','/native-api/draft-put'].includes(name)&&!repository.writes)error(404,'route-unavailable','只读候选不会写入原位资料。');
            if(name==='/native-api/first-run-save'){
                if(!repository.onboarding||!session.onboarding)error(409,'profile-not-ready','当前窗口没有待首次设置的原位身份。');
                if(body.avatarId!==session.onboarding.avatarId||body.revision!==session.onboarding.revision)error(409,'profile-changed','首次设置资料发生变化，请重新读取。');
            }else if(name!=='/native-api/bootstrap'&&!session.bootstrapped)error(409,'profile-not-ready','当前原位账号尚未通过启动资料校验。');
            const roleId=()=>requireText(body.roleId,'角色');
            const historyId=()=>requireText(body.historyId,'历史');
            let data;
            if(short.startsWith('temporary-')){
                if(!temporaryTurns||!repository.writes)error(404,'temporary-disabled','本机没有当前临时聊天通道。');
                const {version,account,...input}=body;
                if(short==='temporary-turn-start'){
                    res.statusCode=200;res.setHeader('Content-Type','application/x-ndjson; charset=utf-8');res.flushHeaders();
                    const emit=event=>{if(!res.destroyed)res.write(JSON.stringify(event)+'\n');};
                    res.once('close',()=>{if(!res.writableEnded){try{temporaryTurns.cancel({sessionId:input.sessionId,requestId:input.requestId});}catch{}}});
                    try{const result=await temporaryTurns.execute(input,emit);emit({type:'done',result});}
                    catch(e){emit({type:'error',code:e.code??'native-temporary-turn',message:e.message||'临时生成未完成。'});}
                    finally{if(!res.destroyed)res.end();}
                    return;
                }
                const methods={'temporary-open':'open','temporary-read':'read','temporary-close':'close','temporary-cancel':'cancel'};
                if(!Object.hasOwn(methods,short))error(404,'temporary-disabled','未知临时聊天操作。');
                return reply(res,200,{version:1,account:'default-user',data:await temporaryTurns[methods[short]](input)});
            }
            if(name==='/native-api/turn-start'){
                if(!turnDriver)error(404,'generation-disabled','本机没有配置可用的模型服务。');
                if(body.images!==undefined&&!ownedTurns)error(422,'native-images-disabled','仅自有已验证模型通道支持当前图片输入。');
                if(body.groupId!==undefined&&!ownedTurns)error(404,'native-group-disabled','仅自有运行通道支持群角色生成。');
                if((body.regenerateLine!==undefined||body.continueLine!==undefined)&&!ownedTurns)error(422,'native-regenerate-disabled','仅自有实际模型通道支持重生成或续写。');
                if(!ownedTurns&&(body.citationToken!==undefined||body.turnPresetId!==undefined||body.turnPresetRevision!==undefined||body.personaSelection!==undefined))error(422,'native-scope-disabled','当前通道不能应用核验的资料或预设。');
                const input={...(body.groupId!==undefined?{groupId:body.groupId,groupRevision:body.groupRevision}:{}),roleId:roleId(),historyId:historyId(),revision:body.revision,requestId:requireText(body.requestId,'请求'),userText:body.userText,createdAt:body.createdAt,...(body.images!==undefined?{images:body.images}:{}),...(body.regenerateLine!==undefined?{regenerateLine:body.regenerateLine}:{}),...(body.continueLine!==undefined?{continueLine:body.continueLine}:{}),...(body.citationToken!==undefined?{citationToken:body.citationToken}:{}),...(body.turnPresetId!==undefined?{turnPresetId:body.turnPresetId}:{}),...(body.turnPresetRevision!==undefined?{turnPresetRevision:body.turnPresetRevision}:{}),...(body.personaSelection!==undefined?{personaSelection:body.personaSelection}:{})};
                res.statusCode=200;res.setHeader('Content-Type','application/x-ndjson; charset=utf-8');res.flushHeaders();
                const emit=event=>{if(!res.destroyed)res.write(JSON.stringify(event)+'\n');};
                res.once('close',()=>{if(!res.writableEnded)turnDriver.cancel(input);});
                try{const result=await turnDriver.execute(input,emit);emit({type:'done',result});}
                catch(e){emit({type:'error',code:e.code??'fixture-turn-failed',message:e.status===409||e.statusCode===409?e.message:e.code==='cancelled'||e.name==='AbortError'?'已停止，未保存未完成的生成。':e.message||'合成生成未完成。'});}
                finally{if(!res.destroyed)res.end();}
                return;
            }
            switch(name){
                case '/native-api/connection-check':if(!ownedTurns?.checkConnection||!repository.writes)error(404,'connection-disabled','当前宿主未提供已批准的连接检查。');data=await ownedTurns.checkConnection(body);break;
                case '/native-api/draft-get':data=repository.draftStore.get(body);break;
                case '/native-api/draft-put':data=repository.draftStore.save(body);break;
                case '/native-api/bootstrap':data={...repository.bootstrap(),fixtureGenerationEnabled:!!fixtureTurns,ownedGenerationEnabled:!!ownedTurns?.available,temporaryGenerationEnabled:!!temporaryTurns?.available};session.onboarding=data.onboarding?{avatarId:data.onboarding.avatarId,revision:data.onboarding.revision}:null;session.bootstrapped=!data.onboarding;break;
                case '/native-api/first-run-save':data=repository.onboarding.save(body);break;
                case '/native-api/role':data=repository.role(roleId());break;
                case '/native-api/history-list':data=repository.historyList(roleId());break;
                case '/native-api/history-window':data=await repository.historyWindow(roleId(),historyId(),{revision:body.revision,end:body.end,limit:body.limit,view:body.view});break;
                case '/native-api/persona':data=repository.person();break;
                case '/native-api/worldbook':data=repository.worldbook(roleId());break;
                case '/native-api/chat-create':data=repository.writes.createChat({roleId:roleId(),operationId:body.operationId,createdAt:body.createdAt});break;
                case '/native-api/message-edit':data=repository.writes.openEdit({roleId:roleId(),historyId:historyId(),revision:body.revision,line:body.line});break;
                case '/native-api/message-save':
                    if(typeof body.saveAs!=='boolean')error(400,'chat-mode','必须明确选择保存还是另存。');
                    data=repository.writes.saveEdit({roleId:roleId(),historyId:historyId(),editToken:requireText(body.editToken,'草稿'),text:body.text,saveAs:body.saveAs,operationId:body.operationId});break;
                case '/native-api/turn-cancel':if(!turnDriver)error(404,'generation-disabled','本机没有配置可用的模型服务。');data=turnDriver.cancel({...(body.groupId!==undefined?{groupId:body.groupId}:{}),roleId:roleId(),historyId:historyId(),requestId:requireText(body.requestId,'请求')});break;
                case '/native-api/message-cancel':data=repository.writes.cancelEdit({roleId:roleId(),historyId:historyId(),editToken:requireText(body.editToken,'草稿')});break;
                default:error(404,'route-unavailable','此只读模式不提供该操作。');
            }
            return reply(res,200,{version:1,account:'default-user',data});
        }catch(e){
            const status=Number.isInteger(e.status)?e.status:Number.isInteger(e.statusCode)?e.statusCode:500;
            return reply(res,status,{error:e.code??'native-read-failed',message:status===500?'原资料读取失败，未写入任何资料。':e.message});
        }
    });
    server.requestTimeout=30000;server.headersTimeout=10000;server.once('close',()=>{speechInput.close();temporaryTurns?.dispose();});return server;
}
export async function startManagedNativeWorkspace(env=process.env){
    const grant=takeNativeBackendGrant(env);
    if(env.FROST_NATIVE_WORKSPACE!=='1')throw Error('Native workspace is not enabled.');
    const paths=resolveTavernPaths({root,env});
    // Actual program startup never accepts a profile path from argv, HTTP, or loose env override.
    const synthetic=paths.managedProfile==='synthetic',normal=paths.desktopTopology==='native-no-st';
    if(paths.managed!==true||!(synthetic||normal&&paths.managedProfile==='production'))throw Error('Native workspace requires a verified program topology and username.');
    if(!synthetic&&[env.FROST_NATIVE_FIXTURE_PROVIDER_PORT,env.FROST_NATIVE_OWNED_TEST_PROVIDER_PORT].some(v=>v!==undefined))throw Error('Synthetic transport cannot run with a production profile.');
    if(grant&&!normal)throw Error('The native backend grant cannot be used for an older slot.');
    const mediaLink=grant?(await import('../adapters/native-media-link.mjs')).createNativeMediaLink({grant,port:Number(env.TAVERN_BRIDGE_PORT),synthetic}):null;
    const mediaTrashLink=grant?(await import('../adapters/native-media-trash-link.mjs')).createNativeMediaTrashLink({grant,port:Number(env.TAVERN_BRIDGE_PORT),synthetic}):null;
    const maintenanceLink=grant?(await import('../adapters/native-maintenance-link.mjs')).createNativeMaintenanceLink({grant,port:Number(env.TAVERN_BRIDGE_PORT),synthetic}):null;
    const voiceProfileLink=grant?(await import('../adapters/native-voice-profile-link.mjs')).createNativeVoiceProfileLink({grant,port:Number(env.TAVERN_BRIDGE_PORT),synthetic}):null;
    const memoryDocsLink=grant?(await import('../adapters/native-memory-docs-link.mjs')).createNativeMemoryDocsLink({grant,port:Number(env.TAVERN_BRIDGE_PORT),synthetic}):null;
    const presetLink=grant?(await import('../adapters/native-preset-link.mjs')).createNativePresetLink({grant,port:Number(env.TAVERN_BRIDGE_PORT),synthetic}):null;
    const qqLink=grant?(await import('../adapters/native-qq-link.mjs')).createNativeQQLink({grant,port:Number(env.TAVERN_BRIDGE_PORT),synthetic}):null;
    const providerAdminLink=grant?(await import('../adapters/native-provider-admin-link.mjs')).createNativeProviderAdminLink({grant,port:Number(env.TAVERN_BRIDGE_PORT),synthetic}):null;
    const drawingReferenceLink=grant?(await import('../adapters/native-drawing-reference-link.mjs')).createNativeDrawingReferenceLink({grant,port:Number(env.TAVERN_BRIDGE_PORT),synthetic}):null;
    let fixtureTurns=null,ownedTurns=null;
    const repository=createNativeReadonlyRepository(paths,{mediaLink,mediaTrashLink,maintenanceLink,voiceProfileLink,memoryDocsLink,presetLink,qqLink,providerAdminLink,drawingReferenceLink,drawingWriter:()=>ownedTurns?.available?ownedTurns.drawingWriter:null,writeEnabled:normal||synthetic&&env.FROST_NATIVE_WRITE==='1'});
    const acp=grant?createNativeAcpLink({grant,port:Number(env.TAVERN_BRIDGE_PORT),synthetic}):null;
    const toolsLink=grant?(await import('../adapters/native-web-tool-link.mjs')).createNativeWebToolLink({grant,port:Number(env.TAVERN_BRIDGE_PORT),synthetic}):null;
    const work=grant?createNativeAcpLink({grant,port:Number(env.TAVERN_BRIDGE_PORT),synthetic,source:'work'}):null;
    if(env.FROST_NATIVE_OWNED_TEST_PROVIDER_PORT!==undefined||normal&&env.FROST_NATIVE_FIXTURE_PROVIDER_PORT===undefined){
        if(!repository.writes||env.FROST_NATIVE_FIXTURE_PROVIDER_PORT!==undefined)throw Error('Select only one explicitly scoped chat provider.');
        const {createOwnedNativeTurns}=await import('./owned-turns.mjs');
        ownedTurns=createOwnedNativeTurns(repository,{synthetic,acp,work,toolsLink,memoryDocsLink,presetLink,loopbackPort:env.FROST_NATIVE_OWNED_TEST_PROVIDER_PORT!==undefined?Number(env.FROST_NATIVE_OWNED_TEST_PROVIDER_PORT):null});
    }else if(env.FROST_NATIVE_FIXTURE_PROVIDER_PORT!==undefined){
        if(!repository.writes)throw Error('Fixture generation requires the explicit synthetic write mode.');
        const {createNativeFixtureTurns}=await import('./fixture-turns.mjs');
        fixtureTurns=createNativeFixtureTurns(repository,{port:Number(env.FROST_NATIVE_FIXTURE_PROVIDER_PORT)});
    }
    const port=Number(env.TAVERN_WEB_PORT);
    if(!Number.isInteger(port)||port<1024||port>65535)throw Error('Native workspace port invalid.');
    const speechInput=createNativeStt({enabled:normal&&!synthetic||synthetic&&env.FROST_NATIVE_STT_FIXTURE==='windows-system-synthetic'});
    const server=createNativeWorkspaceServer({repository,bootToken:env.FROST_NATIVE_BOOT_TOKEN,probeToken:env.FROST_NATIVE_PROBE_TOKEN,shutdownToken:env.TAVERN_SHUTDOWN_TOKEN,runId:env.TAVERN_RUN_ID,onShutdown:()=>process.exit(0),fixtureTurns,ownedTurns,speechInput});
    server.listen(port,'127.0.0.1',()=>console.log('Frost native readonly workspace ready.'));
    return server;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
    try{await startManagedNativeWorkspace();}catch(error){console.error('Frost native workspace startup rejected:',error.code??error.message);process.exitCode=1;}
}
