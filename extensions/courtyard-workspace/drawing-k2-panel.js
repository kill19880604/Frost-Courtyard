import {BRIDGE,bridge,withBridgeToken} from './bridge-client.js';
import {setupK2Panels as sharedPanels} from './drawing-k2-view.js';
function thumbUrl(kind,id){return withBridgeToken(`${BRIDGE}/api/drawing/k2/thumb?kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(id)}`);}
export function setupK2Panels(options){
 return sharedPanels({request:bridge,setThumbnail:(img,kind,id)=>{img.src=thumbUrl(kind,id);},...options});
}