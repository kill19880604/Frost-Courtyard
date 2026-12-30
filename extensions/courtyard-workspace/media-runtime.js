// Host-neutral presentation contract. The caller owns persistence, scoped delivery and visibility.
export function createMediaMessagePort({id, image, audio}) {
    if (!id || typeof image!=='function' || typeof audio!=='function') throw Error('媒体消息适配器不完整。');
    return Object.freeze({id, contractMajor:1,
        image(result, origin) {
            if (!Array.isArray(result) || !origin?.name) throw Error('配图回执缺少消息或来源。');
            return image({prompt:result[0],url:result[1],generationType:result[2],negative:result[3],initiator:result[4],
                resolved:result[5],format:result[6],recipe:result[7],name:origin.name});
        },
        audio({url,text,origin,recipe}) {
            if (!url || !origin?.name) throw Error('语音回执缺少素材或来源。');
            return audio({url,text,name:origin.name,recipe});
        },
    });
}

// For the Frost shell: plain serialisable media. Templates and visibility are the host's decision.
export function createFrostMediaMessages({now=()=>new Date().toISOString(), renderImageText=d=>d.prompt, imageVisible=()=>false,
    isMovie=format=>/^(video\/|mp4$|webm$|mov$)/i.test(format || '')}={}) {
    return createMediaMessagePort({id:'frost-media-messages',
        image:d=>({name:d.name,is_user:false,is_system:!imageVisible(d),send_date:now(),mes:renderImageText(d),
            extra:{...(d.recipe?{cw_recipe:{...d.recipe,resolvedPrompt:d.recipe.prompt,prompt:d.prompt}}:{}),
                media:[{url:d.url,type:isMovie(d.format)?'video':'image',title:d.prompt,generation_type:d.generationType,negative:d.negative,source:'generated'}],
                media_display:'gallery',media_index:0,inline_image:false}}),
        audio:d=>({name:d.name,is_user:false,is_system:true,send_date:now(),mes:'已生成本机语音。',extra:{
            cw_recipe:{...d.recipe},media:[{url:d.url,type:'audio',source:'generated',title:d.text}],media_display:'gallery',media_index:0}}),
    });
}

