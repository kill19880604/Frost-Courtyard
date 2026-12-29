// Passive workbench read model: every source starts even when a peer fails or never settles.
export const loadDrawingSurface = ({directory,latest,drafts,health,archive,k2}) =>
    Promise.allSettled([directory,latest,drafts,()=>health({wake:false}),archive,k2].map(read=>Promise.resolve().then(read)));

export function drawingDirectoryState({read, accepted, changed, now=Date.now}) {
    const state={phase:'idle',scanned:false,lastSuccess:0,scanError:''};
    let request=0, pending=null;
    function load({force=false}={}) {
        if (pending && !force) return pending;
        const id=++request;
        state.phase='loading'; changed(state);
        pending=Promise.resolve().then(read).then(data=>{
            if (id!==request) return;
            if (!Array.isArray(data?.loras)) throw Error('目录响应缺少列表。');
            accepted(data);
            Object.assign(state,{scanned:true,lastSuccess:now(),scanError:'',phase:data.loras.length?'ready':'empty'});
        }).catch(error=>{
            if (id!==request) return;
            state.phase=state.scanned?'stale':'error';
            state.scanError='目录读取失败，'+(state.scanned?'保留上次列表。':'')+(error?.message||error);
        }).finally(()=>{if(id===request){pending=null;changed(state)}});
        return pending;
    }
    function leave(){ ++request;pending=null;if(state.phase==='loading'){state.phase=state.scanned?'stale':'idle';changed(state);} }
    return {state,load,leave};
}

