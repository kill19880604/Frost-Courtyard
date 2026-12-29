// Original, generated fixture for CI only. Do not bundle it or replace the user's K2 assets.
// This exercises the same parsers, indexes and catalogue sizes; it does not certify the private pack itself.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
export function makeTestMedia(base=root){
 if(fs.existsSync(path.resolve(base,'../App/frost-layout-v1'))||fs.existsSync(path.join(base,'frost-layout-v1')))throw Error('Only permitted in a fresh test checkout');
 const dir=path.join(base,'tavern-kit/data/k2-editorial');const parent=path.dirname(dir);
 fs.mkdirSync(parent,{recursive:true});if(fs.realpathSync.native(parent).toLowerCase()!==path.resolve(parent).toLowerCase())throw Error('Refuse mounted user data');
 fs.mkdirSync(dir);
 const put=(rel,bytes)=>{const p=path.join(dir,rel);fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,bytes,{flag:'wx'});};
 const json=(rel,doc)=>put(rel,JSON.stringify(doc));
 const motifs=[{id:'k2x_still_section',zh:'静谧切片',thumb:'still.webp',tags:['夜'],branch:'scene'},
 {id:'k2x_v6_afterschool',zh:'测试校园',branch:'scene'},
 {id:'k2p_arashi',zh:'测试板式',series:'poster',branch:'poster'},
 {id:'k2s_hy_069',zh:'测试色板',series:'hy',branch:'scene'}];
 while(motifs.length<560)motifs.push({id:'fixture_m'+motifs.length,zh:'样本母题 '+motifs.length});
 const para=(label,i)=>[0,1,2,3,4].map(j=>'The '+label+' sample '+i+' places a small ceramic bowl beside a folded sheet on a quiet table with a distinct edge at position '+j+'.').join(' ');
 const sections=Object.fromEntries(['s01_concept','s02_camera','s03_action','s04_motif','s05_material','s21_light','s22_layers','s23_medium','s24_constraint','s25_closing'].map((k,i)=>[k,para('studio',i)]));
 sections.s01_concept='2:3 vertical composition. '+sections.s01_concept;sections.s13_palette='Warm yellow and grey form two broad bands of color.';
 const raw='A closely cropped camera portrait with a low angle and a quiet background.\n\nA line of desks recedes toward the room at the far end of the long hall.\n\nUse a warm palette of restrained grey and brown with a soft highlight.\n\nDress Miku in a wool coat with bright cuffs.';
 json('presets/manifest.json',{motifs});json('presets/seeds_motifs.json',{seeds:[{id:motifs[0].id,sections},...motifs.slice(1,4).map(m=>({id:m.id,raw}))]});json('presets/seeds_extra.json',{seeds:[]});
 const chars=[{name:'ganyu',zh:'甘雨',tag:'ganyu_(genshin_impact)',work:'genshin impact',thumb:'ganyu',tags:['blue hair','goat horns']},{name:'ellen',zh:'艾莲',tag:'ellen_test',work:'zenless zone zero'},{name:'jane',zh:'简',tag:'jane_test',work:'zenless zone zero'}];
 while(chars.length<2432)chars.push({name:'sample person '+chars.length,zh:'测试角色编号'+chars.length,tag:'fixture_character_'+chars.length,work:'fixture'});
 json('presets/anima/anima_v4_characters.json',{works:[{id:'genshin impact',en:'genshin impact',zh:'原神'},{id:'zenless zone zero',en:'zenless zone zero',zh:'绝区零'}],characters:chars});
 json('presets/anima/character_outfits.json',{outfits:{'ganyu_(genshin_impact)':{enabled:'default',list:[{id:'default',tags:['qipao','pantyhose']}]}}});
 json('presets/anima/outfit_library.json',{outfits:Array.from({length:113},(_,i)=>({id:'outfit_'+i,zh:'样本服装 '+i,tags:['linen jacket']}))});
 const pixel=Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA','base64');
 for(const rel of ['thumbs/still.webp','thumbs/motifs/still.webp','thumbs/anima/ganyu.webp'])put(rel,pixel);
 put('FIXTURE_ONLY.txt','Generated synthetic test data; not the third-party product.\n');return dir;
}
if(import.meta.main)console.log(makeTestMedia());
