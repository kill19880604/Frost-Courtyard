import { bridge } from './bridge-client.js';

const MAX_BYTES=12*1024*1024;
const FIELD_LABELS={name:'角色名称',description:'角色设定',first_mes:'首条开场白',personality:'性格',scenario:'场景',mes_example:'对话示例',system_prompt:'角色系统指令',post_history_instructions:'历史后置指令',creator_notes:'创作者备注'};
const versionLabels={v2:'角色卡 V2',v3:'角色卡 V3',legacy:'旧版角色卡',unknown:'未支持的角色卡版本'};
const el=(name,clazz,text='')=>Object.assign(document.createElement(name),{className:clazz,textContent:text});
const readData=file=>new Promise((ok,fail)=>{const r=new FileReader();r.onload=()=>ok(String(r.result).slice(String(r.result).indexOf(',')+1));r.onerror=()=>fail(Error('读取文件失败，请重新选择。'));r.readAsDataURL(file);});
const bytesOf=b64=>{const raw=atob(b64),output=new Uint8Array(raw.length);for(let i=0;i<raw.length;i++)output[i]=raw.charCodeAt(i);return output;};
function styles(){
  if(document.querySelector('#cw-card-transfer-styles'))return;
  const link=el('link','');link.id='cw-card-transfer-styles';link.rel='stylesheet';link.href=new URL('./character-card-transfer.css',import.meta.url);document.head.append(link);
}
function button(label,clazz='cw-button'){const b=el('button',clazz,label);b.type='button';return b;}
function downloadName(fileName,format){
  const stem=String(fileName||'角色卡').replace(/\.(png|json)$/i,'').replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').replace(/[. ]+$/,'').slice(0,90)||'角色卡';
  return stem+'-副本.'+format;
}
function openTransfer({request=bridge}={}) {
  if(document.getElementById('cw-card-transfer'))return;
  styles();const previous=document.activeElement,dialog=el('dialog','cw-card-transfer');dialog.id='cw-card-transfer';dialog.setAttribute('aria-labelledby','cw-card-transfer-title');
  const head=el('header','cw-card-transfer-head'),title=el('h2','','角色卡预览与无损副本');title.id='cw-card-transfer-title';
  const close=button('关闭','cw-button cw-card-transfer-close');head.append(title,close);
  const intro=el('p','cw-card-transfer-intro','从本机选择自己已有的 PNG / JSON 角色卡，先预览，再决定是否编辑副本。不修改原文件，也不自动加入角色库。');
  const content=el('div','cw-card-transfer-content'), left=el('aside','cw-card-transfer-aside'), right=el('div','cw-card-transfer-fields');
  const choose=button('打开 PNG / JSON 文件','cw-button cw-primary'), input=el('input','');input.type='file';input.accept='.png,.json,image/png,application/json';input.id='cw-card-transfer-file';input.hidden=true;input.setAttribute('aria-label','选择本机角色卡');
  const img=el('img','cw-card-transfer-img');img.hidden=true;img.alt='原始 PNG 角色头像';
  const noPic=el('div','cw-card-transfer-placeholder','等待选择角色卡');noPic.setAttribute('aria-hidden','true');
  const fileInfo=el('p','cw-card-transfer-filename','尚未选择文件。'),version=el('p','cw-card-transfer-version','PNG · JSON');
  const details=el('p','cw-card-transfer-meta','世界书、扩展、备选开场等内容将原样保留。');
  const mode=el('p','cw-card-transfer-mode','预览模式 · 不会改写原件');mode.id='cw-card-transfer-mode';
  const status=el('p','cw-card-transfer-status','');status.setAttribute('role','status');status.setAttribute('aria-live','polite');
  const edit=button('编辑副本'), save=button('导出副本','cw-button cw-primary');edit.disabled=true;save.disabled=true;
  const labels=new Map();
  for(const [key,label] of Object.entries(FIELD_LABELS)){
    const wrapper=el('label','cw-card-transfer-field'),name=el('span','',label);
    const value=el(key==='name'?'input':'textarea','cw-card-transfer-value');value.id='cw-card-'+key;
    if(key==='name'){value.type='text';value.maxLength=200;}else{value.rows=key==='description'||key==='first_mes'?3:2;value.maxLength=100000;}
    value.readOnly=true;value.disabled=true;value.autocomplete='off';wrapper.append(name,value);labels.set(key,value);
    if(['name','description','first_mes'].includes(key))right.append(wrapper);
    else{let extra=right.querySelector('details');if(!extra){extra=el('details','cw-card-transfer-more');extra.append(el('summary','','更多可编辑的角色字段'));right.append(extra);}extra.append(wrapper);}
  }
  left.append(choose,input,img,noPic,fileInfo,version,details,mode);content.append(left,right);
  const footer=el('footer','cw-card-transfer-footer');footer.append(status,edit,save);dialog.append(head,intro,content,footer);document.body.append(dialog);
  let generation=0,controller,selected=null,editing=false,imgUrl='',disposed=false;
  function feedback(text,error=false){status.textContent=text;status.classList.toggle('error',error);}
  function picture(file){
    if(imgUrl){URL.revokeObjectURL(imgUrl);imgUrl='';}img.removeAttribute('src');img.hidden=true;noPic.hidden=false;
    noPic.textContent=file?.format==='json'?'JSON 角色卡 · 无头像':'等待选择角色卡';
    if(file?.format==='png'){imgUrl=URL.createObjectURL(file.file);img.src=imgUrl;img.hidden=false;noPic.hidden=true;}
  }
  function fields(preview){
    for(const [key,value] of labels){value.value=preview?.fields?.[key]||'';value.disabled=!preview;value.readOnly=true;}
  }
  function updateControls(busy=false){
    for(const value of labels.values()){value.disabled=!selected;value.readOnly=busy||!editing;}
    edit.disabled=busy||!selected?.preview.editable||editing;
    save.disabled=busy||!selected;
    save.textContent=selected?`导出 ${selected.format.toUpperCase()} 副本`:'导出副本';
    if(!busy && selected){mode.textContent=editing?'编辑副本 · 原文件不变':selected.preview.editable?'只读预览 · 导出前可编辑副本':'只读兼容模式 · 原样导出';}
  }
  async function previewFile(file){
    const token=++generation;controller?.abort();controller=new AbortController();selected=null;editing=false;
    fields(null);picture(null);updateControls(true);fileInfo.textContent=file?.name||'尚未选择文件。';version.textContent='PNG · JSON';mode.removeAttribute('title');
    details.textContent='世界书、扩展、备选开场等内容将原样保留。';mode.textContent='正在读取本地文件…';
    try{
      if(!file)throw Error('未选择文件。');
      const format=/\.png$/i.test(file.name)?'png':/\.json$/i.test(file.name)?'json':'';
      if(!format)throw Error('请选择 PNG 或 JSON 文件。其他格式仍可使用原有高级导入。');
      if(!file.size||file.size>MAX_BYTES)throw Error('文件为空或超过 12 MB。较大的角色卡请使用高级导入。');
      const data=await readData(file);if(token!==generation||disposed)return;
      const result=await request('/api/character-card/preview',{format,data},controller.signal);
      if(token!==generation||disposed)return;
      selected={file,format,data,preview:result};
      fields(result);picture(selected);version.textContent=versionLabels[result.version]||result.version;
      const c=result.counts||{};
      details.textContent=`原卡包含 ${c.alternateGreetings||0} 条备选开场、${c.loreEntries||0} 条世界书、${c.extensions||0} 项扩展、${c.assets||0} 项资产；不在此处重写。`;
      feedback(result.editable?'已读取。可原样导出，或明确选择“编辑副本”。':'此格式或元数据无法可靠编辑，只允许原样导出。');
      if(!result.editable&&result.warnings?.length)mode.title=result.warnings.join('\n');
      updateControls();
    } catch(error){if(disposed||token!==generation)return;selected=null;fields(null);picture(null);mode.textContent='未打开任何角色卡';feedback(error.message,true);updateControls();}
  }
  choose.onclick=()=>input.click();input.onchange=()=>{const file=input.files?.[0];if(file)void previewFile(file);input.value='';};
  edit.onclick=()=>{if(!selected?.preview.editable)return;editing=true;for(const value of labels.values())value.readOnly=false;updateControls();feedback('更改仅作用于导出副本。原卡文件、角色库、聊天记录不变。');labels.get('name').focus();};
  save.onclick=async()=>{
    if(!selected||save.disabled)return;
    const current=selected,token=++generation;controller?.abort();controller=new AbortController();
    const changes={};if(editing)for(const [key,value] of labels)if(value.value!==current.preview.fields[key])changes[key]=value.value;
    updateControls(true);feedback('正在校验并生成独立副本…');
    try{
      const result=await request('/api/character-card/export',{format:current.format,data:current.data,originalSha256:current.preview.sha256,changes},controller.signal);
      if(disposed||token!==generation)return;
      const url=URL.createObjectURL(new Blob([bytesOf(result.data)],{type:current.format==='png'?'image/png':'application/json'}));
      const link=el('a','');link.href=url;link.download=downloadName(current.file.name,current.format);document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);
      feedback(result.changed?'已交给下载管理器保存编辑后的副本。原件未改。':'已交给下载管理器保存原样副本。原件未改。');
    }catch(error){if(!disposed&&token===generation)feedback(error.message,true);}
    finally{if(!disposed&&token===generation)updateControls();}
  };
  function finish(){
    disposed=true;++generation;controller?.abort();selected=null;picture(null);dialog.close();dialog.remove();previous?.focus?.({preventScroll:true});
  }
  close.onclick=finish;dialog.oncancel=e=>{e.preventDefault();finish();};
  dialog.onkeydown=e=>{e.stopPropagation();};
  dialog.showModal();choose.focus();
}

// This is an actual character-list workbench entrance beside the existing
// character creation and advanced native import; neither is intercepted.
export function setupCharacterCardTransfer(options={}) {
  const anchor=document.getElementById('rm_button_bar');
  if(!anchor||document.getElementById('cw-card-transfer-entry'))return false;
  styles();const entry=button('角色卡 · 预览与无损导出','cw-button cw-card-transfer-entry');entry.id='cw-card-transfer-entry';
  entry.title='打开自己已有的角色卡，编辑独立副本，不覆盖原件。';
  anchor.insertAdjacentElement('afterend',entry);entry.onclick=()=>openTransfer(options);return true;
}
