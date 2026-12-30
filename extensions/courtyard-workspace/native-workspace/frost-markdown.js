// Frozen original SillyTavern 1.19 Markdown grammar (public/script.js:525–541).
// Original underscore output extension is from public/scripts/showdown-underscore.js,
// AGPL-3.0; upstream package sources, exact lock and licenses are in vendor/NOTICE.md.
// The original converter is deliberately *not* permitted to fetch message media
// or execute card HTML in this independent, authenticated native UI.
import DOMPurify from './vendor/purify.es.mjs';

let converter;
const underscore=()=>[{
 type:'output',
 regex:new RegExp('(<code(?:\\s+[^>]*)?>[\\s\\S]*?<\\/code>|<style(?:\\s+[^>]*)?>[\\s\\S]*?<\\/style>)|\\b(?<!_)_(?!_)(.*?)(?<!_)_(?!_)\\b','gi'),
 replace:(match,tagContent,italicContent)=>tagContent?match:italicContent?'<em>'+italicContent+'</em>':match,
}];
function originalConverter(){
 if(!converter){
  const Showdown=globalThis.showdown;
  if(typeof Showdown?.Converter!=='function')throw new Error('原聊天 Markdown 库未载入');
  converter=new Showdown.Converter({emoji:true,literalMidWordUnderscores:true,parseImgDimensions:true,tables:true,underline:true,simpleLineBreaks:true,strikethrough:true,disableForced4SpacesIndentedSublists:true,extensions:[underscore()]});
 }
 return converter;
}
const permittedLink=value=>{
 if(typeof value!=='string'||value.length>2048)return null;
 try{const url=new URL(value);return ['https:','http:'].includes(url.protocol)&&!url.username&&!url.password?url.href:null;}catch{return null;}
};
const tags=['a','p','br','hr','em','strong','b','i','u','s','strike','del','ins','q','blockquote','code','pre','ul','ol','li','table','thead','tbody','tfoot','tr','th','td','h1','h2','h3','h4','h5','h6','span','div','sub','sup','kbd','samp','mark','details','summary'];
export function renderFrostMarkdown(value){
 const root=document.createElement('div');root.className='mes_text cw-frost-markdown';const raw=String(value??'');
 try{
  // Conversion itself is a string-only pure operation. Purify in a detached
  // document; allow no resource-fetching tag or attribute at all. Actual
  // image/audio attachments are rendered separately via the authenticated API.
  const html=originalConverter().makeHtml(raw);
  const clean=DOMPurify.sanitize(html,{RETURN_DOM_FRAGMENT:true,ALLOWED_TAGS:tags,ALLOWED_ATTR:['href','title','start','colspan','rowspan','open'],ALLOW_DATA_ATTR:false,ALLOW_ARIA_ATTR:false,KEEP_CONTENT:true});
  for(const a of clean.querySelectorAll('a')){
   const url=permittedLink(a.getAttribute('href'));if(!url){a.replaceWith(document.createTextNode(a.textContent||''));continue;}
   // Links require the user's own click; no target opener or referrer.
   a.href=url;a.target='_blank';a.rel='noopener noreferrer';a.referrerPolicy='no-referrer';
  }
  root.append(clean);
 }catch{const p=document.createElement('p');p.textContent=raw;root.append(p);}
 return root;
}
