// Isolated original settings and benign name-only model fixtures for actual
// native Web drawing preferences. Never inspect installed user Models.
import fs from 'node:fs';import path from 'node:path';import readline from 'node:readline';import {createFixture,startFixture} from './native-workspace-fixture.mjs';
const f=createFixture({write:true}),file=path.join(f.web,'settings.json'),old=JSON.parse(fs.readFileSync(file));
old.extension_settings={courtyardDrawing:{pipelineRev:7,engine:'anima-turbo',width:'832',height:'1216',steps:'10',cfg:'1',sampler:'euler',scheduler:'simple',seed:'42',model:'anima-turbo-legacy.safetensors',anima2bDevice:'default',device:'cpu',negativePrompt:'原来快速负词',negativeByEngine:{'anima-aesthetic':'原精画负词','anima-turbo':'原来快速负词',mossyume:'原Moss负词'},unknown:'保留原设置'},other:{keep:true}};fs.writeFileSync(file,JSON.stringify(old));
for(const name of ['diffusion_models/anima-turbo-v1.1.safetensors','diffusion_models/anima-aesthetic-v1.1.safetensors','diffusion_models/krea2_turbo_int8_convrot.safetensors','diffusion_models/krea2_raw_int8_convrot.safetensors','diffusion_models/krea2_turbo_raw_ambiguous.safetensors','diffusion_models/krea2_custom.safetensors','text_encoders/qwen3vl_4b_fp8_scaled.safetensors','text_encoders/qwen_3_06b_base.safetensors','vae/qwen_image_vae.safetensors']){
 const p=path.join(f.storage,'Models','Image',name);fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,'SYNTHETIC FILENAME ONLY, NO MODEL');
}
let s=await startFixture(f);const info=()=>({origin:s.origin,ticket:s.ticket,synthetic:true,hashes:f.snapshot(),providerCalls:s.providerRequests.length});
console.log(JSON.stringify(info()));const lines=readline.createInterface({input:process.stdin,terminal:false});
try{for await(const c of lines){if(c==='restart'){await s.stop();s=await startFixture(f);console.log(JSON.stringify(info()));}else if(c==='snapshot')console.log(JSON.stringify({...info(),draft:(()=>{const n=path.join(f.web,'frost-tools-v1','draft-image.json');return fs.existsSync(n)?JSON.parse(fs.readFileSync(n)):null;})()}));else if(c==='stop')break;}}finally{lines.close();await s.stop();f.cleanup();}
