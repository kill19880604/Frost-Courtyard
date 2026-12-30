import {bridge,subscribe,withBridgeToken} from './bridge-client.js';
import {BRIDGE_URL} from './endpoints.js';
import {openExternalUrl} from './desktop-shell.js';
import {createModelManagerPanel} from './model-manager-panel.js';
export function createModelManager(options){return createModelManagerPanel({...options,bridge,subscribe,openExternalUrl,voiceAudioUrl:id=>withBridgeToken(BRIDGE_URL+'/api/voice/profiles/audio?id='+encodeURIComponent(id)),goSettings:()=>document.querySelector('#sys-settings-button')?.click(),goQQ:()=>document.querySelector('#cw-qq-nav')?.click()});}
