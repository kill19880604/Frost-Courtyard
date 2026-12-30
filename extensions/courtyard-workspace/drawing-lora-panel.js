import {BRIDGE,bridge,withBridgeToken} from './bridge-client.js';
import {setupDrawingLoraPanelCore} from './drawing-lora-panel-core.js';
// The original ST entry keeps its Bridge and visual contract. Native uses the same controls with its own transport.
export function setupDrawingLoraPanel(options){return setupDrawingLoraPanelCore({...options,bridgeApi:bridge,paintThumb:(img,item)=>{img.src=withBridgeToken(BRIDGE+'/api/drawing/loras/thumb?name='+encodeURIComponent(item.name));},onError:message=>window.toastr?.error?.(message)});}