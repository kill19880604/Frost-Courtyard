// Maintainer-only reproducibility tool. No network or installs, no runtime dependency on ST.
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const source=fs.readFileSync(path.join(root,'SillyTavern/public/scripts/world-info.js'),'utf8').replace(/\r\n/g,'\n');
const sha=crypto.createHash('sha256').update(source).digest('hex');
if(sha!=='111c7f47945839e75b021e09bdbb112a54f0a9b7857d2b95435f573efc7cd9a5')throw Error('冻结算法来源有变化，请先审查兼容性。');
const require=createRequire(import.meta.url),acorn=require(require.resolve('acorn',{paths:[path.join(root,'SillyTavern')]}));
const ast=acorn.parse(source,{ecmaVersion:'latest',sourceType:'module'});
const names=['WorldInfoBuffer','WorldInfoTimedEffects','checkWorldInfo','filterGroupsByScoring','filterGroupsByTimedEffects','filterByInclusionGroups'];
const declarations=ast.body.map(x=>x.declaration || x).filter(x=>names.includes(x.id?.name));
if(declarations.length!==names.length)throw Error('固定接口不完整。');
const dependencyList='DEFAULT_DEPTH DEFAULT_WEIGHT MAX_SCAN_DEPTH Math NOTE_MODULE_NAME chat_metadata console defaultGlobalScanData escapeRegex eventSource event_types extension_prompt_roles extension_settings getCharaFilename getContext getExtensionPromptByName getRegexedString getSortedEntries getTagKeyForEntity getTokenCountAsync metadata_keys parseRegexFromString regex_placement scan_state shouldWIAddPrompt sortFn substituteParams this_chid toastr wi_anchor_position world_info_budget world_info_budget_cap world_info_case_sensitive world_info_depth world_info_logic world_info_match_whole_words world_info_max_recursion_steps world_info_min_activations world_info_min_activations_depth_max world_info_overflow_alert world_info_position world_info_recursive world_info_use_group_scoring';
const out=['// Frozen source excerpt from SillyTavern/public/scripts/world-info.js (AGPL-3.0).',
  '// Source SHA-256 (LF): '+sha+'; see LICENSE and NOTICE.md.',
  '// Generated via tools/sync-frozen-lore.mjs. Only the host closures were extracted; no DOM, imports, evaluation or I/O.',
  'export function makeFrozenScan(deps){','const {'+dependencyList.split(' ').join(',')+'}=deps;',
  ...declarations.map(x=>source.slice(x.start,x.end)),'return checkWorldInfo;','}','',''].join('\n');
const dir=path.join(root,'tavern-kit/adapters/frozen-lore-1_19');
const files=new Map([[path.join(dir,'scan.mjs'),out],[path.join(dir,'LICENSE'),fs.readFileSync(path.join(root,'SillyTavern/LICENSE'),'utf8').replace(/\r\n/g,'\n')]]);
for(const [p,content] of files){
  if(process.argv.includes('--check')){if(fs.readFileSync(p,'utf8').replace(/\r\n/g,'\n')!==content)throw Error('冻结文件差异：'+path.basename(p));}
  else fs.writeFileSync(p,content,{flag:'wx'});
}
console.log('Frozen scan and license match the reviewed source; no upstream request.');
