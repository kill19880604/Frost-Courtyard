// Exact legacy install-models.ps1 model slots and checksums. No URL/target is supplied by the client.
// The one legacy third-party HF mirror is replaced by its original official publisher repository.
const rows={
 mossVae:['modelscope','Comfy-Org/MOSS-Image','vae/flux2-vae.safetensors','vae/flux2-vae.safetensors',336211292,'868fe7b343cc8f3a19dbcfcafbc3d5f888802be3f89bd81b65b3621a066ce8f3'],
 anima38bEncoder:['modelscope','lylogummy/Anima-3.8B','text_encoders/qwen35_4b.safetensors','text_encoders/qwen35_4b.safetensors',4779016600,'ea289be7c916726d09953c7db9971c82b280e694b5d7c47f8ad9ffad6acb54ba'],
 anima38b:['modelscope','lylogummy/Anima-3.8B','difussion_models/Anima-3.8B-v1.1.safetensors','diffusion_models/Anima-3.8B-v1.1.safetensors',8809227318,'4a458d26b21efa350073422f756d521b4397d9ca5964da4dc6bd9ae258a29629'],
 mossEncoder:['modelscope','Comfy-Org/MOSS-Image','text_encoders/qwen3.5_9b_bf16.safetensors','text_encoders/qwen3.5_9b_bf16.safetensors',19306312328,'7e6e9f08d598f829cb940e60ac0c698e1f1c27a47daffd7e598cd78c78b4cc53'],
 mossInt8:['huggingface','SumomoLee/MossYume-int8','diffusion_models/MossYume_v01_int8_convrot.safetensors','diffusion_models/MossYume_v01_int8_convrot.safetensors',5413698934,'66e48d87ebea81aa7742b900c7e1f623ecd11b82345f6c91f50161c9faa4d159'],
 krea2Vae:['modelscope','Comfy-Org/Krea-2','vae/qwen_image_vae.safetensors','vae/qwen_image_vae.safetensors',253806246,'a70580f0213e67967ee9c95f05bb400e8fb08307e017a924bf3441223e023d1f'],
 krea2Encoder:['modelscope','Comfy-Org/Krea-2','text_encoders/qwen3vl_4b_fp8_scaled.safetensors','text_encoders/qwen3vl_4b_fp8_scaled.safetensors',5242467968,'54bd5144df0bbc25dd6ccadfcb826b521445a1b06ae5a42570bdd2974ca87094'],
 krea2TurboInt8:['modelscope','Comfy-Org/Krea-2','diffusion_models/krea2_turbo_int8_convrot.safetensors','diffusion_models/krea2_turbo_int8_convrot.safetensors',13492686496,'8e4eeda70dd5037ab1ba2bef6b417f9f901e26093117cf397f741fc1fdaaf3f1'],
 krea2TurboFp8:['modelscope','Comfy-Org/Krea-2','diffusion_models/krea2_turbo_fp8_scaled.safetensors','diffusion_models/krea2_turbo_fp8_scaled.safetensors',13141730784,'eb4dd8c612cfd10f64f25b057e6e6bbcb5737c94a7372177e456dbf7579502f1'],
 krea2RawInt8:['modelscope','Comfy-Org/Krea-2','diffusion_models/krea2_raw_int8_convrot.safetensors','diffusion_models/krea2_raw_int8_convrot.safetensors',13492686496,'5585a4a38c4bcfb6fde2d480a4aa6edf7f665721ebde56d30662c35a45f5fa5c'],
};
const groups={all:['mossVae','anima38bEncoder','anima38b','mossEncoder','mossInt8','krea2Vae','krea2Encoder','krea2TurboInt8'],modelscope:['mossVae','anima38bEncoder','anima38b','mossEncoder'],krea2:['krea2Vae','krea2Encoder','krea2TurboInt8'],krea2Fp8:['krea2Vae','krea2Encoder','krea2TurboFp8'],krea2Raw:['krea2Vae','krea2Encoder','krea2RawInt8'],krea2All:['krea2Vae','krea2Encoder','krea2TurboInt8','krea2RawInt8']};
export const FIXED_MODEL_CHUNK=64*1024**2;
export const FIXED_MODEL_ASSETS=Object.freeze(Object.fromEntries(Object.entries(rows).map(([id,[provider,repo,remote,relative,bytes,sha256]])=>{
 const file=remote.split('/').map(encodeURIComponent).join('/');
 const url=provider==='modelscope'?`https://modelscope.cn/models/${repo}/resolve/master/${file}`:`https://huggingface.co/${repo}/resolve/main/${file}`;
 return [id,Object.freeze({id,provider,repo,remote,relative,bytes,sha256,url})];
})));
export const FIXED_MODEL_SELECTORS=Object.freeze([...Object.keys(rows),...Object.keys(groups)]);
export function fixedModelSelection(id){if(Object.hasOwn(FIXED_MODEL_ASSETS,id))return [FIXED_MODEL_ASSETS[id]];if(Object.hasOwn(groups,id))return groups[id].map(k=>FIXED_MODEL_ASSETS[k]);throw Error('不支持的固定模型资产标识。');}
export function permittedFixedModelURL(id,value,{initial=false}={}){
 const a=Object.hasOwn(FIXED_MODEL_ASSETS,id)?FIXED_MODEL_ASSETS[id]:null;if(!a)throw Error('固定模型来源不存在。');const u=new URL(value);
 const host=a.provider==='modelscope'?/^(?:(?:www|cdn-lfs-cn-[0-9]+)\.)?modelscope\.cn$/i.test(u.hostname):/^(?:huggingface\.co|cdn-lfs(?:-us-[0-9]+|-eu-[0-9]+)?\.(?:huggingface\.co|hf\.co)|(?:cas-bridge|transfer)\.xethub\.hf\.co)$/i.test(u.hostname);
 if(!host||u.protocol!=='https:'||u.username||u.password||u.port||u.hash||initial&&u.href!==a.url)throw Error('固定原模型源跳转未获批准，保留原件。');return u;
}
