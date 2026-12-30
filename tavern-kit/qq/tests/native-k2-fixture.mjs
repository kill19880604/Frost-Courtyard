import fs from 'node:fs';import path from 'node:path';
import {fileURLToPath} from 'node:url';
// Entirely invented tiny dataset. No real K2 archive material is read/copied.
export function seedNativeK2(storage){
 const root=path.join(storage,'Data','Settings','Bridge','k2-editorial'),paths=[];
 const write=(leaf,value)=>{const f=path.join(root,leaf);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,JSON.stringify(value));paths.push(f);};
 const motifs=[{id:'fixture-lamp',zh:'测试铜灯',title:'Synthetic lantern',branch:'fixture',branch_zh:'测试系列',genre:'room',series:'indus',aspect:'landscape',aspect_zh:'横屏',ratio:'16:9',shot:'wide',tags:['copper','glass'],thumb:'lamp.webp'},{id:'fixture-window',zh:'测试方窗',title:'Synthetic window',genre:'room',series:'indus',aspect:'square',aspect_zh:'方图',tags:['wood']}];
 const genres=[{key:'room',zh:'空间',count:2}],series=[{key:'indus',zh:'测试系列',count:2}];
 write('presets/manifest.json',{motifs,genres,series});
 write('presets/seeds_motifs.json',{seeds:[{id:'fixture-lamp',sections:{s01_concept:'A TEST-LANTERN scene with a bronze glass lantern in a vertical 2:3 composition. Soft light across the table.',s04_motif:'Distinct copper arcs and transparent glass layers frame the lantern.',s05_material:'A delicate brushed copper texture catches ambient blue reflections.',s21_light:'Fixture light arrives diagonally from a large window.',s25_closing:'Maintain the calm everyday atmosphere, with the simple wooden table.'}}]});
 write('presets/seeds_extra.json',{seeds:[{id:'fixture-window',raw:'A synthetic square window centered in a wooden wall.'}]});
 write('presets/anima/anima_v4_characters.json',{works:[{id:'fixture saga',en:'fixture saga',zh:'测试传说'}],characters:[{tag:'fixture_copper',name:'copper guide',zh:'铜灯向导',work:'fixture saga',thumb:'copper',hair:'silver',eyes:'green',tags:['1girl','silver hair','green eyes','wool sweater'],pop:123}]});
 write('presets/anima/character_outfits.json',{outfits:{fixture_copper:{enabled:'canon',list:[{id:'canon',zh:'测试原装',tags:['wool sweater','brown skirt']}]}}});
 write('presets/anima/outfit_library.json',{outfits:[{id:'fixture-jacket',zh:'测试蓝外套',cat:'daily',tags:['blue jacket','long sleeves'],fields:{top:'blue jacket'}}]});
 const image=fileURLToPath(new URL('./fixtures/tokenizer-1.19/neutral-640x480.webp',import.meta.url));for(const leaf of ['thumbs/motifs/lamp.webp','thumbs/anima/copper.webp']){const f=path.join(root,leaf);fs.mkdirSync(path.dirname(f),{recursive:true});fs.copyFileSync(image,f);paths.push(f);}
 return {root,paths};
}
