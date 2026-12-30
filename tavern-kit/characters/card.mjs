import { crc32 } from 'node:zlib';
import { TextDecoder } from 'node:util';

const SIGNATURE=Buffer.from([137,80,78,71,13,10,26,10]);
const utf8=new TextDecoder('utf-8',{fatal:true});
const ERR=(message,code='INVALID_CHARACTER_CARD')=>Object.assign(Error(message),{code});
const ensure=(value,message,code)=>{if(!value)throw ERR(message,code);};
const isRecord=o=>Boolean(o && typeof o==='object' && !Array.isArray(o));
const bytes=value=>{ensure(value instanceof Uint8Array,'Expected a PNG or UTF-8 binary input.');return Buffer.from(value);};

// Read PNG structure without decoding or resampling the image. All non-card
// chunks stay byte-for-byte identical, including ancillary/private chunks.
function chunksOf(image) {
  const b=bytes(image), out=[];
  ensure(b.length>=20 && b.subarray(0,8).equals(SIGNATURE),'Invalid PNG signature.');
  let p=8, header=false, data=false, end=false;
  while(p<b.length){
    ensure(p+12<=b.length,'Incomplete PNG chunk header.');
    const n=b.readUInt32BE(p), next=p+12+n;
    ensure(n<=0x7fffffff && next<=b.length,'Incomplete PNG chunk body.');
    const type=b.toString('latin1',p+4,p+8), payload=b.subarray(p+8,p+8+n);
    ensure(/^[a-zA-Z]{4}$/.test(type) && /^[A-Z]$/.test(type[2]),'Invalid PNG chunk type.');
    ensure(b.readUInt32BE(next-4)===crc32(b.subarray(p+4,next-4)),'PNG CRC mismatch in '+type+'.');
    if(!header){ensure(type==='IHDR' && n===13 && payload.readUInt32BE(0)>0 && payload.readUInt32BE(4)>0,'Missing/invalid PNG IHDR.');header=true;}
    else ensure(type!=='IHDR','Duplicate PNG IHDR.');
    if(type==='IDAT')data=true;
    if(type==='IEND'){ensure(n===0 && data && next===b.length,'Missing image data or invalid PNG end.');end=true;}
    out.push({type,payload,raw:b.subarray(p,next)}); p=next;
    if(end)break;
  }
  ensure(end,'PNG is missing IEND.');
  return out;
}
// Generic validated tEXt payload used by legacy Novel worldbook PNG import as well as cards.
export function readPngTextMetadata(input,keyword){ensure(typeof keyword==='string'&&/^[A-Za-z0-9_-]{1,79}$/.test(keyword),'Invalid metadata key.');const list=chunksOf(input).filter(c=>c.type==='tEXt'&&c.payload.indexOf(0)>0&&c.payload.subarray(0,c.payload.indexOf(0)).toString('latin1')===keyword);ensure(list.length===1,'Missing or ambiguous PNG text metadata.');return Buffer.from(list[0].payload.subarray(keyword.length+1));}
function makeChunk(type,payload){
  const out=Buffer.alloc(12+payload.length);out.writeUInt32BE(payload.length);
  out.write(type,4,4,'ascii');payload.copy(out,8);
  out.writeUInt32BE(crc32(out.subarray(4,out.length-4)),out.length-4);return out;
}
function metadata(chunks){
  const result=[];
  for(let index=0;index<chunks.length;index++){
    const chunk=chunks[index];
    if(!['tEXt','zTXt','iTXt'].includes(chunk.type))continue;
    const zero=chunk.payload.indexOf(0);
    if(zero<1)continue;
    const keyword=chunk.payload.subarray(0,zero).toString('latin1'), key=keyword.toLowerCase();
    if(key!=='ccv3' && key!=='chara')continue;
    result.push({index,key,keyword,kind:chunk.type,
      ...(chunk.type==='tEXt'&&{encoded:chunk.payload.subarray(zero+1).toString('latin1')})});
  }
  return result;
}
function decodeCardText(entry){
  ensure(entry.kind==='tEXt','Non-tEXt character data is not supported for editing.','UNSUPPORTED_CARD_VERSION');
  const b64=entry.encoded.replace(/[\t\r\n ]/g,'');
  ensure(/^[A-Za-z0-9+/]+={0,2}$/.test(b64),'Invalid character metadata encoding.');
  const bin=Buffer.from(b64,'base64');
  ensure(bin.toString('base64').replace(/=+$/,'')===b64.replace(/=+$/,''),'Invalid character metadata encoding.');
  try{utf8.decode(bin);}catch{throw ERR('Character metadata is not UTF-8.');}
  return bin.toString('utf8');
}
function selected(entries){
  // Match the historical ST parser for valid tEXt records: first ccv3, then
  // first chara, regardless of their physical order or keyword case.
  const supported=entries.filter(r=>r.kind==='tEXt');
  const entry=supported.find(r=>r.key==='ccv3') || supported.find(r=>r.key==='chara');
  ensure(entry,'No PNG character metadata.');return entry;
}
function parseRecord(raw){
  let value;
  try{value=JSON.parse(raw.replace(/^\uFEFF/,''));}catch{throw ERR('Invalid character JSON.');}
  ensure(isRecord(value),'Character JSON root must be an object.');
  const spec=value.spec, version=value.spec_version;
  // The frozen writer also produced flat legacy data with a v3 envelope label.
  // Keep that known historic shape readable/editable; do not coerce it silently.
  const cardShape=isRecord(value.data)||typeof value.name==='string';
  const kind= spec==='chara_card_v2' && version==='2.0' && cardShape?'v2':
    spec==='chara_card_v3' && version==='3.0' && cardShape?'v3':
    spec===undefined && version===undefined && (typeof value.name==='string' || isRecord(value.data))?'legacy':'unknown';
  return {value,kind};
}
function cardChunk(keyword,raw){
  const payload=Buffer.concat([Buffer.from(keyword+'\0','latin1'),Buffer.from(Buffer.from(raw,'utf8').toString('base64'),'ascii')]);
  return makeChunk('tEXt',payload);
}
const store=new WeakMap();
function makeDocument(state){
  const selectedRecord=state.candidates[state.selected], warnings=[];
  for(const r of state.candidates)if(r.error || r.kind==='unknown')warnings.push(r.error || 'Unsupported character version.');
  if(state.format==='png'){
    const keys=state.candidates.map(r=>r.entry.key);
    if(new Set(keys).size!==keys.length)warnings.push('Duplicate character metadata keyword; explicit resolution required.');
  }
  const document=Object.freeze({format:state.format,version:selectedRecord.kind,editable:warnings.length===0,
    card:structuredClone(selectedRecord.value),warnings:Object.freeze(warnings)});
  store.set(document,state);return document;
}
function internal(doc){const s=store.get(doc);ensure(s,'Expected a document from importCard.');return s;}
// Read-only view of all PNG metadata records, selected V3/legacy first.
// This lets a role vault retain every binding without rewriting either card.
export function listCardRecords(doc){
  const state=internal(doc), order=[state.candidates[state.selected],...state.candidates.filter((_,i)=>i!==state.selected)];
  return order.map(r=>({version:r.kind||'unknown',card:r.value?structuredClone(r.value):null}));
}

export function importCard(input,{format}={}){
  const b=typeof input==='string'?Buffer.from(input,'utf8'):bytes(input);
  const actual=format || (b.subarray(0,8).equals(SIGNATURE)?'png':'json');
  ensure(['png','json'].includes(actual),'Unsupported character file format.','UNSUPPORTED_CARD_VERSION');
  if(actual==='json'){
    utf8.decode(b);const raw=b.toString('utf8'),r=parseRecord(raw);
    return makeDocument({format:actual,source:b,candidates:[{...r,raw,binary:b}],selected:0});
  }
  const chunks=chunksOf(b), entries=metadata(chunks), choice=selected(entries);
  const candidates=entries.map(entry=>{
    try{const raw=decodeCardText(entry);return {entry,raw,...parseRecord(raw)};}
    catch(e){return {entry,error:e.message};}
  });
  const selection=entries.indexOf(choice);
  ensure(candidates[selection].value,candidates[selection].error || 'Invalid selected character record.');
  return makeDocument({format:actual,source:b,chunks,candidates,selected:selection});
}
// Frozen document edits preserve all unsupported metadata outside character
// chunks, and every unmodified JSON field in both supported card records.
const fieldRules={
  name:v=>typeof v==='string' && v.trim().length>0,
  description:v=>typeof v==='string',
  personality:v=>typeof v==='string',
  scenario:v=>typeof v==='string',
  first_mes:v=>typeof v==='string',
  mes_example:v=>typeof v==='string',
  system_prompt:v=>typeof v==='string',
  post_history_instructions:v=>typeof v==='string',
  creator_notes:v=>typeof v==='string',
  alternate_greetings:v=>Array.isArray(v)&&v.every(x=>typeof x==='string')
};
// A targeted textual edit avoids reserializing unknown fields at all; JSON.parse
// would otherwise round unknown 64-bit identifiers and collapse duplicate keys.
function ws(raw,i){while(i<raw.length&&/[\u0020\u0009\u000a\u000d]/.test(raw[i]))i++;return i;}
function stringEnd(raw,i){
  for(let j=i+1;j<raw.length;j++){
    if(raw[j]==='\\'){j++;continue;}
    if(raw[j]==='"')return j+1;
  }
  throw ERR('Incomplete JSON string.');
}
function valueEnd(raw,i){
  if(raw[i]==='"')return stringEnd(raw,i);
  if(raw[i]==='{'||raw[i]==='['){
    let depth=0;
    for(let j=i;j<raw.length;j++){
      if(raw[j]==='"'){j=stringEnd(raw,j)-1;continue;}
      if(raw[j]==='{'||raw[j]==='[')depth++;
      else if(raw[j]==='}'||raw[j]===']'){if(--depth===0)return j+1;}
    }
  }else{while(i<raw.length&&!/[\s,}\]]/.test(raw[i]))i++;return i;}
  throw ERR('Incomplete JSON value.');
}
function objectRanges(raw,offset){
  let i=ws(raw,offset);ensure(raw[i]==='{','Expected an editable JSON object.');i=ws(raw,i+1);
  const members=[];
  while(raw[i]!=='}'){
    ensure(raw[i]==='"','Expected JSON property.');
    const end=stringEnd(raw,i),key=JSON.parse(raw.slice(i,end));i=ws(raw,end);
    ensure(raw[i]===':','Expected JSON property value.');const start=ws(raw,i+1),finish=valueEnd(raw,start);
    members.push({key,start,finish});
    i=ws(raw,finish);if(raw[i]===',')i=ws(raw,i+1);else ensure(raw[i]==='}','Expected JSON object ending.');
  }
  return {members,close:i};
}
function uniqueMember(object,key){
  const hits=object.members.filter(m=>m.key===key);
  ensure(hits.length<=1,'Duplicate editable property: '+key+'.','UNSUPPORTED_CARD_VERSION');
  return hits[0];
}
function patchValue(raw,record,field,value) {
  const root=objectRanges(raw,raw.charCodeAt(0)===0xfeff?1:0), replacement=JSON.stringify(value), patches=[];
  const rootField=uniqueMember(root,field), envelope=uniqueMember(root,'data');
  function update(object,member){
    if(member)patches.push([member.start,member.finish,replacement]);
    else patches.push([object.close,object.close,(object.members.length?',':'')+JSON.stringify(field)+':'+replacement]);
  }
  if(isRecord(record.data)){
    const data=objectRanges(raw,envelope.start);update(data,uniqueMember(data,field));
    // Historically stored mirrors must not keep a stale value in V1 consumers.
    if(rootField)update(root,rootField);
  }else update(root,rootField);
  for(const [from,to,text] of patches.sort((a,b)=>b[0]-a[0]))raw=raw.slice(0,from)+text+raw.slice(to);
  return raw;
}
export function editCardField(doc,field,value){
  const state=internal(doc);
  ensure(doc.editable,'Character record is not editable: '+doc.warnings.join('; '),'UNSUPPORTED_CARD_VERSION');
  ensure(Object.hasOwn(fieldRules,field) && fieldRules[field](value),'Unsupported character field or value.');
  if(state.format==='json'){
    const r=state.candidates[0];return importCard(patchValue(r.raw,r.value,field,value),{format:'json'});
  }
  const changed=new Map(state.candidates.map(r=>[r.entry.index,cardChunk(r.entry.keyword,patchValue(r.raw,r.value,field,value))]));
  return importCard(Buffer.concat([SIGNATURE,...state.chunks.map((c,i)=>changed.get(i) || c.raw)]),{format:'png'});
}
// A primary world binding edits only extensions.world. Sibling vendor fields
// remain byte-identical. Do not stringify the enclosing extensions object.
function patchPrimary(raw,record,name){
 const first=objectRanges(raw,raw.charCodeAt(0)===0xfeff?1:0),dataField=uniqueMember(first,'data'),patches=[],replacement=JSON.stringify(name);
 function edit(obj){
   const ext=uniqueMember(obj,'extensions');
   if(!ext){patches.push([obj.close,obj.close,(obj.members.length?',':'')+'"extensions":{"world":'+replacement+'}']);return;}
   const e=objectRanges(raw,ext.start),member=uniqueMember(e,'world');
   if(member){const old=JSON.parse(raw.slice(member.start,member.finish));ensure(typeof old==='string'||old===null,'Unsupported primary world binding field.');patches.push([member.start,member.finish,replacement]);}
   else patches.push([e.close,e.close,(e.members.length?',':'')+'"world":'+replacement]);
 }
 if(isRecord(record.data)){edit(objectRanges(raw,dataField.start));if(uniqueMember(first,'extensions'))edit(first);}
 else edit(first);
 for(const [from,to,text]of patches.sort((a,b)=>b[0]-a[0]))raw=raw.slice(0,from)+text+raw.slice(to);
 return raw;
}
export function primaryWorldBindings(doc){
 const s=internal(doc),known=[];
 function take(ext){if(ext===undefined)return;ensure(isRecord(ext),'Unsupported extensions type.');if(Object.hasOwn(ext,'world')){ensure(typeof ext.world==='string'||ext.world===null,'Unsupported primary world binding field.');known.push(ext.world??'');}}
 for(const r of s.candidates){ensure(r.value&&r.kind!=='unknown','Unsupported primary world document.');const v=r.value;if(isRecord(v.data))take(v.data.extensions);take(v.extensions);}
 const distinct=[...new Set(known)];return {primary:distinct[0]??'',conflicted:distinct.length>1,values:distinct};
}
export function editCardPrimaryWorld(doc,name){
 const state=internal(doc);ensure(doc.editable,'Character record is not editable.','UNSUPPORTED_CARD_VERSION');
 ensure(typeof name==='string'&&name.length<=220&&!/[\\/:*?"<>|\x00-\x1f]/.test(name),'Invalid worldbook name.');
 ensure(!primaryWorldBindings(doc).conflicted,'Conflicting card worldbook mirrors need explicit recovery, not an implicit overwrite.','UNSUPPORTED_CARD_VERSION');
 if(state.format==='json'){const r=state.candidates[0];return importCard(patchPrimary(r.raw,r.value,name),{format:'json'});}
 const changed=new Map(state.candidates.map(r=>[r.entry.index,cardChunk(r.entry.keyword,patchPrimary(r.raw,r.value,name))]));
 return importCard(Buffer.concat([SIGNATURE,...state.chunks.map((c,i)=>changed.get(i)||c.raw)]),{format:'png'});
}
// Original ST favorites have an old top-level fav mirror and, for
// V2/V3, data.extensions.fav. Alter only those raw JSON spans (every
// card record), never reserialize the card or its image/unknown metadata.
function oldFavorite(v){return v===true||v==='true'?true:v===false||v==='false'?false:null;}
function favoritesForRecord(value){
 const own=(o,k)=>o&&Object.hasOwn(o,k),root=own(value,'fav')?oldFavorite(value.fav):undefined;
 const ext=isRecord(value.data)?value.data.extensions:value.extensions;
 const nested=own(ext,'fav')?oldFavorite(ext.fav):undefined;
 const malformed=(ext!==undefined&&!isRecord(ext))||root===null||nested===null;
 return {root,nested,malformed};
}
export function cardFavoriteState(doc){
 const state=internal(doc),rows=state.candidates.map(r=>r.value?favoritesForRecord(r.value):{malformed:true}),selected=rows[state.selected]||{};
 const known=rows.flatMap(r=>[r.root,r.nested]).filter(v=>typeof v==='boolean');
 return {favorite:selected.nested??selected.root??false,conflicted:new Set(known).size>1,editable:doc.editable&&rows.every(r=>!r.malformed)};
}
function patchFavorite(raw,record,favorite){
 const root=objectRanges(raw,raw.charCodeAt(0)===0xfeff?1:0),data=uniqueMember(root,'data'),patches=[],replacement=JSON.stringify(favorite);
 const value=(obj,key,text)=>{const m=uniqueMember(obj,key);if(m)patches.push([m.start,m.finish,text]);else patches.push([obj.close,obj.close,(obj.members.length?',':'')+JSON.stringify(key)+':'+text]);};
 value(root,'fav',replacement);
 const target=isRecord(record.data)?objectRanges(raw,data.start):root,ext=uniqueMember(target,'extensions');
 if(ext)value(objectRanges(raw,ext.start),'fav',replacement);
 else if(isRecord(record.data))value(target,'extensions','{"fav":'+replacement+'}');
 for(const [from,to,text]of patches.sort((a,b)=>b[0]-a[0]))raw=raw.slice(0,from)+text+raw.slice(to);
 return raw;
}
export function editCardFavorite(doc,favorite){
 const state=internal(doc);ensure(typeof favorite==='boolean'&&cardFavoriteState(doc).editable,'Original favorite field cannot safely be edited.','UNSUPPORTED_CARD_VERSION');
 if(state.format==='json'){const r=state.candidates[0];return importCard(patchFavorite(r.raw,r.value,favorite),{format:'json'});}
 const changed=new Map(state.candidates.map(r=>[r.entry.index,cardChunk(r.entry.keyword,patchFavorite(r.raw,r.value,favorite))]));
 return importCard(Buffer.concat([SIGNATURE,...state.chunks.map((c,i)=>changed.get(i)||c.raw)]),{format:'png'});
}
export function exportCard(doc,{format=doc.format,image}={}){
  const state=internal(doc), active=state.candidates[state.selected];
  if(format===state.format)return Buffer.from(state.source);
  if(format==='json' && state.format==='png')return Buffer.from(active.raw,'utf8');
  if(format==='png' && state.format==='json'){
    ensure(doc.editable,'Unknown card cannot be transformed.','UNSUPPORTED_CARD_VERSION');
    const parts=chunksOf(image);
    ensure(!metadata(parts).length,'The provided PNG already has card metadata; original is not replaced.');
    return Buffer.concat([SIGNATURE,...parts.slice(0,-1).map(c=>c.raw),cardChunk(active.kind==='v3'?'ccv3':'chara',active.raw),parts.at(-1).raw]);
  }
  throw ERR('Unsupported character export format.','UNSUPPORTED_CARD_VERSION');
}

// Explicit avatar replacement is independent of character-data edits. Keep the
// original recognized card chunks raw, not a JSON round-trip (including every
// byte of unmodified fields and both V2/V3 records). The image must be a plain
// bounded PNG, never a second card silently replacing the existing identity.
function avatarParts(image){
  const parts=chunksOf(image),header=parts[0].payload;
  ensure(header.readUInt32BE(0)<=2048&&header.readUInt32BE(4)<=2048,'Avatar must be at most 2048 pixels per side.');
  ensure(!metadata(parts).length,'Choose a plain avatar image, not a second character card.');
  return parts;
}
export function plainAvatarImageInfo(image){const parts=avatarParts(image),h=parts[0].payload;return {width:h.readUInt32BE(0),height:h.readUInt32BE(4),bitDepth:h[8],colorType:h[9],compression:h[10],filter:h[11],interlace:h[12],idat:Buffer.concat(parts.filter(c=>c.type==='IDAT').map(c=>c.payload))};}
export function replaceCardImage(doc,image){
  const state=internal(doc);ensure(state.format==='png'&&doc.editable,'Only a verified editable PNG character can replace its avatar.','UNSUPPORTED_CARD_VERSION');
  const parts=avatarParts(image),cardIndices=new Set(state.candidates.map(r=>r.entry.index));
  const cardChunks=state.chunks.filter((_c,i)=>cardIndices.has(i)).map(c=>c.raw);
  return importCard(Buffer.concat([SIGNATURE,...parts.slice(0,-1).map(c=>c.raw),...cardChunks,parts.at(-1).raw]),{format:'png'});
}
export function createCardWithImage(fields,image){
  ensure(isRecord(fields)&&fieldRules.name(fields.name),'A new character requires a nonempty name.');
  ensure(Object.keys(fields).every(k=>Object.hasOwn(fieldRules,k)&&fieldRules[k](fields[k])),'Invalid character fields.');
  const baseline={name:fields.name,description:'',personality:'',scenario:'',first_mes:'',mes_example:'',system_prompt:'',post_history_instructions:'',creator_notes:'',alternate_greetings:[],tags:[],creator:'',character_version:'',extensions:{},...fields};
  const card={spec:'chara_card_v2',spec_version:'2.0',data:baseline};
  avatarParts(image);
  return importCard(write(image,JSON.stringify(card)),{format:'png'});
}

// Compatibility entry points for existing readCard/writeCard host call sites.
// read() returns the selected metadata string; write() explicitly replaces the
// entire supported character card with the supplied legacy JSON and generates
// the historical chara + ccv3 pair. Use import/edit/export for field updates
// that must preserve conflicting v2/v3 records independently.
export function read(image) {
  return decodeCardText(selected(metadata(chunksOf(image))));
}
export function write(image,legacyJSON) {
  ensure(typeof legacyJSON==='string','Expected a character JSON string.');
  const parts=chunksOf(image), old=metadata(parts), given=parseRecord(legacyJSON);
  ensure(given.kind!=='unknown','Unknown input character version.','UNSUPPORTED_CARD_VERSION');
  if(old.length){
    const existing=importCard(image,{format:'png'});
    ensure(existing.editable,'Refusing to replace unsupported character records: '+existing.warnings.join('; '),'UNSUPPORTED_CARD_VERSION');
  }
  const v3={...given.value,spec:'chara_card_v3',spec_version:'3.0'};
  const replaced=new Set(old.map(r=>r.index));
  return Buffer.concat([SIGNATURE,...parts.slice(0,-1).filter((_r,i)=>!replaced.has(i)).map(r=>r.raw),
    cardChunk('chara',legacyJSON),cardChunk('ccv3',JSON.stringify(v3)),parts.at(-1).raw]);
}
