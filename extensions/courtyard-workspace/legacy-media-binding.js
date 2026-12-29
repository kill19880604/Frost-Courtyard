// This is the only place the Frost media-message contract relies on ST's diffusion message builder.
// Preserve the actual installed host's template, macros and visibility policy; never infer them.
import { createImageMessage } from '/scripts/extensions/stable-diffusion/index.js';
import { createFrostMediaMessages, createMediaMessagePort } from './media-runtime.js';
const frost=createFrostMediaMessages();
export const legacyMediaMessages=createMediaMessagePort({id:'st-media-messages',
    image:d=>createImageMessage(d.prompt,d.url,d.generationType,d.negative,d.initiator,d.resolved,d.format,d.name,d.recipe),
    audio:d=>frost.audio({url:d.url,text:d.text,origin:{name:d.name},recipe:d.recipe}),
});

