import {getContext} from '/scripts/extensions.js';
import {bridge} from './bridge-client.js';
import {setupSpaceCleanupPanel} from './space-cleanup-panel.js';
export function setupSpaceCleanup(options){return setupSpaceCleanupPanel({...options,bridge,confirm:(title,message)=>getContext().Popup.show.confirm(title,message,{okButton:'删除',cancelButton:'取消'})});}
