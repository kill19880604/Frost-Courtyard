// Existing Frost model-manager UI extracted intact. Legacy and native callers provide transport, navigation and owned audio.
import {cwConfirm} from './modal.js';
function formatGB(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  const gb = bytes / (1024 ** 3);
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  return `${Math.max(1, Math.round(bytes / (1024 ** 2)))} MB`;
}

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error || Error('读取音频文件失败'));
    reader.onload = () => {
      const result = String(reader.result || '');
      const idx = result.indexOf(',');
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.readAsDataURL(file);
  });
}

export function createModelManagerPanel({button,tell,bridge,subscribe,openExternalUrl,voiceAudioUrl,voiceAudioSource,goSettings,goQQ,navigateConnections}) {
  const voiceURLs=new Set();let disposed=false;
  const releaseAudio=()=>{for(const u of voiceURLs)URL.revokeObjectURL(u);voiceURLs.clear();};
  const root = document.createElement('div');
  root.className = 'cw-model-manager';
  root.innerHTML = `
    <section class="cw-mm-card cw-mm-hardware">
      <div class="cw-mm-head">
        <div>
          <h3>硬件与显存</h3>
          <p class="cw-mm-sub cw-mm-hw-rec">正在读取本机硬件状态…</p>
        </div>
        <div class="cw-mm-actions"></div>
      </div>
      <div class="cw-mm-metrics"></div>
    </section>

    <section class="cw-mm-card cw-mm-download-box" hidden>
      <div class="cw-mm-head">
        <div>
          <h3>模型下载（直连）</h3>
          <p class="cw-mm-sub cw-mm-dl-status"></p>
        </div>
        <div class="cw-mm-dl-actions"></div>
      </div>
      <pre class="cw-mm-dl-log"></pre>
    </section>

    <section class="cw-mm-card cw-mm-providers">
      <div class="cw-mm-head">
        <div>
          <h3>对话模型来源</h3>
          <p class="cw-mm-sub cw-mm-providers-summary">查看已配置对话模型与当前状态</p>
        </div>
        <div class="cw-mm-provider-actions"></div>
      </div>
      <div class="cw-mm-provider-grid"></div>
    </section>

    <section class="cw-mm-card cw-mm-drawing">
      <div class="cw-mm-head">
        <div>
          <h3>绘图模型</h3>
          <p class="cw-mm-sub cw-mm-drawing-summary">正在读取本地绘图模型…</p>
        </div>
        <div class="cw-mm-drawing-actions"></div>
      </div>
      <div class="cw-mm-engine-grid"></div>
    </section>

    <section class="cw-mm-card cw-mm-voice">
      <div class="cw-mm-head">
        <div>
          <h3>语音与音色</h3>
          <p class="cw-mm-sub cw-mm-voice-summary">正在读取语音与音色…</p>
        </div>
      </div>
      <div class="cw-mm-voice-list"></div>
      <details class="cw-mm-voice-add">
        <summary>+ 新增参考音色</summary>
        <form class="cw-mm-voice-form">
          <div class="cw-mm-voice-fields">
            <label>音色名称<input type="text" name="name" maxlength="60" placeholder="例如：银发姐姐 · 温柔版" required></label>
            <label>WAV 音频（3–10 秒）<input type="file" name="file" accept=".wav,audio/wav" required></label>
          </div>
          <label>音频原文<textarea name="text" rows="2" maxlength="400" placeholder="输入参考录音的完整文字…" required></textarea></label>
          <div class="cw-inline-actions">
            <button type="submit" class="cw-button cw-primary">保存并启用</button>
          </div>
        </form>
      </details>
    </section>

    <section class="cw-mm-card cw-mm-modules">
      <div class="cw-mm-head">
        <div>
          <h3>外接模块</h3>
          <p class="cw-mm-sub cw-mm-modules-summary">QQ 协议端与联网搜索</p>
        </div>
      </div>
      <div class="cw-mm-module-grid"></div>
    </section>
  `;

  const hwRec = root.querySelector('.cw-mm-hw-rec');
  const hwActions = root.querySelector('.cw-mm-actions');
  const metricsEl = root.querySelector('.cw-mm-metrics');
  const dlBox = root.querySelector('.cw-mm-download-box');
  const dlStatus = root.querySelector('.cw-mm-dl-status');
  const dlActions = root.querySelector('.cw-mm-dl-actions');
  const dlLog = root.querySelector('.cw-mm-dl-log');
  const drawingSummary = root.querySelector('.cw-mm-drawing-summary');
  const drawingActions = root.querySelector('.cw-mm-drawing-actions');
  const engineGrid = root.querySelector('.cw-mm-engine-grid');
  const providerSummary = root.querySelector('.cw-mm-providers-summary');
  const providerActions = root.querySelector('.cw-mm-provider-actions');
  const providerGrid = root.querySelector('.cw-mm-provider-grid');
  const voiceSummary = root.querySelector('.cw-mm-voice-summary');
  const voiceList = root.querySelector('.cw-mm-voice-list');
  const voiceForm = root.querySelector('.cw-mm-voice-form');
  const moduleGrid = root.querySelector('.cw-mm-module-grid');

  let overview = null;
  let loading = false;
  let reloadPending = false;
  let loadSeq = 0;
  let voiceMutating = false;
  let voiceMutationSeq = 0;

  const refreshBtn = button('刷新状态', 'rotate', () => void load());
  const unloadBtn = button('释放显存', 'trash', async () => {
    unloadBtn.disabled = true;
    try {
      const res = await bridge('/api/models/unload-vram', {});
      const failures=Object.entries(res.detail || {}).filter(([,d])=>d?.status==='failed').map(([id,d])=>id+'：'+(d.error || d.reason || '未确认'));
      if(failures.length)throw Error('未全部释放：'+failures.join('；'));
      const parts = [];
      if (res.comfy) parts.push('ComfyUI');
      if (res.voice) parts.push('GPT-SoVITS');
      const skipped = [];
      if (res.detail?.comfy?.status === 'skipped_external') skipped.push('ComfyUI(外部共享)');
      if (res.detail?.voice?.status === 'skipped_external') skipped.push('GPT-SoVITS(外部共享)');
      const msg = parts.length
        ? `已释放 ${parts.join(' + ')} 显存${skipped.length ? `；跳过 ${skipped.join('、')}` : ''}。`
        : skipped.length
          ? `已跳过外部共享服务（${skipped.join('、')}），未强制卸载。`
          : '当前无受管活跃显存占用。';
      tell(msg);
      window.toastr?.success(msg);
      await load();
    } catch (err) {
      tell(err.message, true);
      window.toastr?.error(err.message);
    } finally { unloadBtn.disabled = false; }
  });
  hwActions.append(refreshBtn, unloadBtn);

  const cancelDlBtn = button('取消下载', 'square', async () => {
    try {
      const st = await bridge('/api/models/download/cancel', {});
      renderDownload(st);
      tell('已请求停止模型下载。');
    } catch (err) { tell(err.message, true); }
  });
  dlActions.append(cancelDlBtn);

  let pendingReturnHandler = null;
  const openConnectionsFromModels = (focusReturnEl) => {
    // The retained legacy host keeps its panel mounted and emits cw:panel-open.
    // The native host disposes this DOM on navigation; pass only a stable
    // semantic target to its own lifecycle rather than retaining a dead node.
    if (typeof navigateConnections === 'function') {
      navigateConnections(focusReturnEl?.dataset?.cwModelReturn || 'connections');
      return;
    }
    const returnFocus = focusReturnEl || document.activeElement;
    if (pendingReturnHandler) {
      document.removeEventListener('cw:panel-open', pendingReturnHandler);
      pendingReturnHandler = null;
    }
    goSettings();
    const onBack = event => {
      if (event.detail === 'cw-tasks') {
        document.removeEventListener('cw:panel-open', onBack);
        if (pendingReturnHandler === onBack) pendingReturnHandler = null;
        requestAnimationFrame(() => {
          if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
        });
      } else if (event.detail && event.detail !== 'sys-settings-button') {
        document.removeEventListener('cw:panel-open', onBack);
        if (pendingReturnHandler === onBack) pendingReturnHandler = null;
      }
    };
    pendingReturnHandler = onBack;
    document.addEventListener('cw:panel-open', onBack);
  };
  const connectionButton = (label,key) => {
    const target = button(label, 'arrow-right', event => openConnectionsFromModels(event.currentTarget));
    target.dataset.cwModelReturn = key;
    return target;
  };
  providerActions.append(connectionButton('连接与额度','connections'));

  const CAP_LABELS = {
    text: '文字', vision: '识图', tools: '工具', thinking: '思考档', compact: '上下文压缩',
    quota_guard: '额度熔断', pay_per_use: '按量计费', negative_prompt: '负面词',
    lora: 'LoRA', seed: '固定种子', reference_search: '参考图检索', k2_longform: '白垩光长文',
    public_search: '公开搜索', chrome_fallback: 'Chrome 登录回退',
  };
  const PROVIDER_STATE_LABELS = {
    ready: '已取得状态', configured: '已配置', idle: '待检查', fused: '熔断中', offline: '离线', error: '检查异常', unconfigured: '未配置',
  };

  function renderChatProviders(providers) {
    if (!Array.isArray(providers)) return;
    const activeProv = providers.find(p => p.active);
    providerSummary.textContent = activeProv
      ? `当前主通道：${activeProv.name} · ${activeProv.activeModel || '默认模型'}`
      : '查看各对话供应商状态';
    providerGrid.replaceChildren();
    for (const p of providers) {
      const card = document.createElement('article');
      card.className = 'cw-mm-engine';
      card.dataset.ready = String(p.status === 'ready' || p.status === 'configured' || p.status === 'idle');
      const head = document.createElement('div');
      head.className = 'cw-mm-engine-head';
      head.innerHTML = `<strong></strong><span class="cw-mm-pill"></span>`;
      head.querySelector('strong').textContent = p.name;
      head.querySelector('.cw-mm-pill').textContent = (p.active ? '当前使用 · ' : '') + (PROVIDER_STATE_LABELS[p.status] || p.status);
      const note = document.createElement('p');
      note.className = 'cw-mm-engine-note';
      note.textContent = p.statusLabel || '';
      const detail = document.createElement('details');
      detail.className = 'cw-mm-detail';
      const sum = document.createElement('summary');
      sum.textContent = '详情与能力';
      const meta = document.createElement('p');
      meta.className = 'cw-mm-engine-note';
      const checkedStr = p.lastCheckedAt ? new Date(p.lastCheckedAt).toLocaleString('zh-CN') : '尚未主动检查';
      meta.textContent = [
        `模型：${p.activeModel || '未指定'}`,
        `最后检查：${checkedStr}`,
        p.lastError ? `失败原因：${p.lastError}` : '',
      ].filter(Boolean).join(' · ');
      const tags = document.createElement('div');
      tags.className = 'cw-mm-cap-tags';
      for (const cap of p.capabilities || []) {
        const chip = document.createElement('span');
        chip.className = 'cw-mm-cap-tag';
        chip.textContent = CAP_LABELS[cap] || cap;
        tags.append(chip);
      }
      const facts=document.createElement('dl');
      facts.className='cw-mm-provider-facts';
      const evidence=p.evidence || {};
      const stateNames={unprobed:'未实测',unverified:'未验证',observed:'已观测',unavailable:'上次检查失败',configured:'有配置，未验证',unconfigured:'未配置',verified:'已验证',remote:'由远端处理',fused:'已熔断',unsupported:'暂无兼容接口',unknown:'未知'};
      const quotaWindow=w=>{
        if(w?.value==null)return w?.freshness==='expired'?'已过期':w?.freshness==='stale'?'上次值已失效':'未知';
        return Math.round(w.value)+'%'+(w.freshness==='reference'?'（仅参考）':'');
      };
      for(const [key,label] of [['service','服务连通'],['auth','账号认证'],['model','模型目录'],['callability','实际调用'],['usage','使用额度'],['resource','本机资源']]){
        const fact=evidence[key] || {},dt=document.createElement('dt'),dd=document.createElement('dd');
        dt.textContent=label;
        dd.textContent=key==='usage' && fact.state!=='unsupported'
          ? (fact.state==='fused'?'已熔断 · ':'')+'5h '+quotaWindow(fact.fiveHour)+' / 周 '+quotaWindow(fact.weekly)
          : (stateNames[fact.state] || '未知')+(fact.observedAt?' · '+new Date(fact.observedAt).toLocaleString('zh-CN'):'');
        facts.append(dt,dd);
      }
      detail.append(sum, meta, facts, tags);
      const actions = document.createElement('div');
      actions.className = 'cw-inline-actions';
      actions.append(connectionButton('前往连接配置','provider:' + String(p.id ?? p.name ?? '')));
      card.append(head, note, detail, actions);
      providerGrid.append(card);
    }
  }

  const downloadAllBtn = button('补齐缺失模型', 'arrow-down', () => void triggerDownload('modelscope'));
  drawingActions.append(downloadAllBtn);

  async function triggerDownload(asset) {
    try {
      const st = await bridge('/api/models/download', { asset });
      renderDownload(st);
      tell(`已启动 ${asset} 大陆直连下载（已自动绕过本地代理）。`);
    } catch (err) {
      tell(err.message, true);
      window.toastr?.error(err.message);
    }
  }

  function renderDownload(st) {
    if (!st) return;
    const hasHistory = Boolean(st.running || st.asset || st.lines?.length);
    dlBox.hidden = !hasHistory;
    if (!hasHistory) return;
    const stateText = st.running
      ? `正在下载：${st.asset}（大陆直连 ModelScope）…`
      : st.error
        ? `下载未完成（${st.asset}）：${st.error}`
        : `最近下载已完成：${st.asset}`;
    dlStatus.textContent = stateText;
    cancelDlBtn.hidden = !st.running;
    dlLog.textContent = (st.lines || []).slice(-16).join('\n') || '等待下载脚本输出…';
    dlLog.scrollTop = dlLog.scrollHeight;
  }

  function renderHardware(hw) {
    if (!hw) return;
    hwRec.textContent = hw.recommendation || '';
    metricsEl.replaceChildren();
    const items = [
      hw.gpu
        ? { label: '显卡与显存', value: `${hw.gpu.name}`, sub: `已用 ${hw.gpu.vramUsedGB} / ${hw.gpu.vramTotalGB} GB`, pct: hw.gpu.vramTotalMB ? Math.round((hw.gpu.vramUsedMB / hw.gpu.vramTotalMB) * 100) : 0 }
        : { label: '显卡状态', value: '未检测到 NVIDIA GPU', sub: '纯聊天 / 云端模式可用', pct: null },
      { label: '系统内存', value: `剩余 ${hw.ramFreeGB} GB`, sub: `总计 ${hw.ramTotalGB} GB`, pct: hw.ramTotalGB ? Math.round(((hw.ramTotalGB - hw.ramFreeGB) / hw.ramTotalGB) * 100) : 0 },
      { label: '可用磁盘', value: hw.diskFreeGB != null ? `${hw.diskFreeGB} GB` : '未知', sub: '模型库所在分区', pct: null },
    ];
    for (const m of items) {
      const box = document.createElement('div');
      box.className = 'cw-mm-metric';
      box.innerHTML = `<span class="cw-mm-metric-label"></span><strong class="cw-mm-metric-val"></strong><small class="cw-mm-metric-sub"></small>`;
      box.querySelector('.cw-mm-metric-label').textContent = m.label;
      box.querySelector('.cw-mm-metric-val').textContent = m.value;
      box.querySelector('.cw-mm-metric-sub').textContent = m.sub;
      if (m.pct !== null) {
        const bar = document.createElement('progress');
        bar.max = 100;
        bar.value = Math.max(0, Math.min(100, m.pct));
        box.append(bar);
      }
      metricsEl.append(box);
    }
  }

  function renderDrawing(drawing) {
    if (!drawing) return;
    const groups = drawing.groups || [];
    const readyCount = groups.filter(e => e.ready).length;
    const totalCount = groups.length;
    const k2Text = drawing.k2 ? ` · K2 母题 ${drawing.k2.motifs} / 角色 ${drawing.k2.characters}` : '';
    drawingSummary.textContent = `服务：${drawing.online ? 'ComfyUI 在线' : '未启动（按需自启）'} · 已就绪档位 ${readyCount}/${totalCount} · LoRA ${drawing.loraCount ?? 0} 个${k2Text}`;
    engineGrid.replaceChildren();
    for (const eng of groups) {
      const card = document.createElement('article');
      card.className = 'cw-mm-engine';
      card.dataset.ready = String(Boolean(eng.ready));
      const head = document.createElement('div');
      head.className = 'cw-mm-engine-head';
      head.innerHTML = `<strong></strong><span class="cw-mm-pill"></span>`;
      head.querySelector('strong').textContent = eng.name;
      const totalBytes = (eng.files || []).reduce((sum, f) => sum + (f.bytes || 0), 0);
      const pill = head.querySelector('.cw-mm-pill');
      pill.textContent = eng.ready ? `已就绪 · ${formatGB(totalBytes)}` : `缺文件 · 需 ≥${eng.vramMinGB}GB 显存`;
      const note = document.createElement('p');
      note.className = 'cw-mm-engine-note';
      note.textContent = eng.note || '';
      const list = document.createElement('ul');
      list.className = 'cw-mm-file-list';
      for (const f of eng.files || []) {
        const ok = Boolean(f.installed && !f.sizeMismatch);
        const li = document.createElement('li');
        li.dataset.exists = String(ok);
        const info = document.createElement('span');
        info.textContent = `${ok ? '✓' : '○'} ${f.label} · ${ok ? formatGB(f.bytes) : f.sizeMismatch ? '文件大小不完整' : (f.expectedBytes ? `约 ${formatGB(f.expectedBytes)}` : '待补齐')}`;
        li.append(info);
        if (!ok && f.asset) {
          const dl = document.createElement('button');
          dl.type = 'button';
          dl.className = 'cw-button cw-mm-mini-dl';
          dl.textContent = '直连下载';
          dl.disabled = Boolean(overview?.download?.running);
          dl.addEventListener('click', () => void triggerDownload(f.asset));
          li.append(dl);
        }
        list.append(li);
      }
      card.append(head, note, list);
      const detail = document.createElement('details');
      detail.className = 'cw-mm-detail';
      const sum = document.createElement('summary');
      sum.textContent = '详情与依赖';
      const meta = document.createElement('p');
      meta.className = 'cw-mm-engine-note';
      const sharedInfo = (eng.files || [])
        .filter(f => Array.isArray(f.sharedBy) && f.sharedBy.length > 1)
        .map(f => `${f.label}（共用 ${f.sharedBy.length} 档）`);
      meta.textContent = [
        `档位 ID：${(eng.profileIds || [eng.id]).join(', ')}`,
        eng.channels?.length ? `渠道：${eng.channels.join(' / ')}` : '',
        sharedInfo.length ? `共享依赖：${sharedInfo.join('；')}` : '无跨档共享权重',
      ].filter(Boolean).join(' · ');
      const tags = document.createElement('div');
      tags.className = 'cw-mm-cap-tags';
      for (const cap of eng.capabilities || []) {
        const chip = document.createElement('span');
        chip.className = 'cw-mm-cap-tag';
        chip.textContent = CAP_LABELS[cap] || cap;
        tags.append(chip);
      }
      detail.append(sum, meta, tags);
      card.append(detail);
      if (!eng.ready && eng.bundleAsset) {
        const bundleBtn = document.createElement('button');
        bundleBtn.type = 'button';
        bundleBtn.className = 'cw-button cw-mm-bundle-dl';
        bundleBtn.textContent = `一键补齐 ${eng.name.split('·')[0].trim()}（大陆直连）`;
        bundleBtn.disabled = Boolean(overview?.download?.running);
        bundleBtn.addEventListener('click', () => void triggerDownload(eng.bundleAsset));
        card.append(bundleBtn);
      }
      engineGrid.append(card);
    }
  }

  function renderVoice(voice) {
    if (!voice) return;
    const wCount = (voice.weights || []).filter(w => w.installed).length;
    const wTotal = (voice.weights || []).length;
    const store = voice.profiles || { activeId: '', profiles: [] };
    if(voice.profileError||store.unavailable){releaseAudio();voiceList.replaceChildren();voiceSummary.textContent='音色库未获原位确认：'+String(voice.profileError||'无法核验当前音色。');voiceForm.querySelector('button[type="submit"]').disabled=true;return;}
    voiceForm.querySelector('button[type="submit"]').disabled=voiceMutating;
    const profiles = Array.isArray(store.profiles) ? store.profiles : [];
    const activeId = store.appliedId ?? store.activeId ?? '';
    voiceSummary.textContent = `${voice.online ? `${voice.engineLabel || 'GPT-SoVITS'} 在线` : '未启动（按需唤醒）'} · 权重 ${wCount}/${wTotal} · 音色 ${profiles.length} 个`;
    releaseAudio();voiceList.replaceChildren();
    if (!profiles.length) {
      const empty = document.createElement('p');
      empty.className = 'cw-mm-empty';
      empty.textContent = '暂无已保存的参考音色，点击下方「新增参考音色」上传一段 3–10 秒 WAV 即可启用。';
      voiceList.append(empty);
      return;
    }
    for (const p of profiles) {
      const active = p.id === activeId;
      const item = document.createElement('article');
      item.className = 'cw-mm-voice-item';
      item.dataset.active = String(active);
      const top = document.createElement('div');
      top.className = 'cw-mm-voice-top';
      top.innerHTML = `<strong></strong><span class="cw-mm-pill"></span>`;
      top.querySelector('strong').textContent = p.name;
      top.querySelector('.cw-mm-pill').textContent = active ? '上次已确认应用' : p.id === store.desiredId ? '待引擎确认' : '备用音色';
      const quote = document.createElement('p');
      quote.className = 'cw-mm-voice-quote';
      quote.textContent = p.text;
      const audio = document.createElement('audio');
      audio.controls = true;
      audio.preload = 'none';
      if(voiceAudioUrl)audio.src=voiceAudioUrl(p.id);else audio.hidden=true;
      const actions = document.createElement('div');
      actions.className = 'cw-inline-actions';
      if(voiceAudioSource){
        const listen=button('试听','speaker',async()=>{listen.disabled=true;try{if(!audio.src){const url=await voiceAudioSource(p.id);if(disposed||!item.isConnected){URL.revokeObjectURL(url);return;}voiceURLs.add(url);audio.src=url;}audio.hidden=false;await audio.play();}catch(err){tell(err.message,true);}finally{listen.disabled=false;}});
        actions.append(listen);
      }
      if (!active) {
        const actBtn = document.createElement('button');
        actBtn.type = 'button';
        actBtn.className = 'cw-button cw-primary';
        actBtn.textContent = '启用此音色';
        actBtn.disabled = voiceMutating;
        actBtn.addEventListener('click', async () => {
          if (voiceMutating) return;
          voiceMutating = true;
          const seq = ++voiceMutationSeq;
          renderVoice(overview?.voice);
          try {
            const updated = await bridge('/api/voice/profiles/activate', { id: p.id });
            if (seq === voiceMutationSeq && overview?.voice) {
              overview.voice.profiles = updated;
            }
            if(updated.pending||updated.activated===false){tell('音色已保存，待引擎确认。');window.toastr?.info('音色待引擎确认。');}else{tell('已切换语音音色：'+p.name);window.toastr?.success('已切换语音音色：'+p.name);}
          } catch (err) {
            tell(err.message, true);
            window.toastr?.error(err.message);
          } finally {
            voiceMutating = false;
            if (overview?.voice) renderVoice(overview.voice);
          }
        });
        actions.append(actBtn);
      }
      if (profiles.length > 1) {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'cw-button cw-media-delete';
        delBtn.textContent = '删除';
        delBtn.disabled = voiceMutating;
        delBtn.addEventListener('click', async () => {
          if (voiceMutating) return;
          const ok = await cwConfirm({
            title: '删除本地音色',
            message: `确认删除音色「${p.name}」吗？该音色参考音频将从本机移除。`,
            confirmText: '确认删除',
            danger: true,
          });
          if (!ok || voiceMutating) return;
          voiceMutating = true;
          const seq = ++voiceMutationSeq;
          renderVoice(overview?.voice);
          try {
            const updated = await bridge('/api/voice/profiles/delete', { id: p.id });
            if (seq === voiceMutationSeq && overview?.voice) {
              overview.voice.profiles = updated;
            }
            window.toastr?.info(updated.sampleRetained ? '音色已从列表移除，样本因占用仍保留。' : `已删除音色：${p.name}`);
          } catch (err) {
            tell(err.message, true);
            window.toastr?.error(err.message);
          } finally {
            voiceMutating = false;
            if (overview?.voice) renderVoice(overview.voice);
          }
        });
        actions.append(delBtn);
      }
      item.append(top, quote, audio, actions);
      voiceList.append(item);
    }
  }

  function renderModules(external) {
    if (!external) return;
    moduleGrid.replaceChildren();
    const qqCard = document.createElement('article');
    qqCard.className = 'cw-mm-engine';
    qqCard.dataset.ready = String(Boolean(external.qqMode));
    qqCard.innerHTML = `<div class="cw-mm-engine-head"><strong>QQ 外部协议端（OneBot 11）</strong><span class="cw-mm-pill"></span></div><p class="cw-mm-engine-note"></p>`;
    qqCard.querySelector('.cw-mm-pill').textContent = `${external.qqProvider || 'LuckyLillia'} · ${external.qqMode || 'external'}`;
    qqCard.querySelector('.cw-mm-engine-note').textContent = '支持系统托盘后台托管。';
    const qqActions = document.createElement('div');
    qqActions.className = 'cw-inline-actions';
    qqActions.append(button('打开 QQ 会话', 'arrow-right', () => goQQ()));
    if (typeof external.qqWebui === 'string' && /^https?:\/\//i.test(external.qqWebui.trim())) {
      const safeUrl = external.qqWebui.trim();
      const link = document.createElement('a');
      link.className = 'cw-button';
      link.href = safeUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = '协议端面板';
      link.addEventListener('click', ev => {
        ev.preventDefault();
        void openExternalUrl(safeUrl);
      });
      qqActions.append(link);
    }
    qqCard.append(qqActions);
    moduleGrid.append(qqCard);

    if (external.search) {
      const searchCard = document.createElement('article');
      searchCard.className = 'cw-mm-engine';
      searchCard.dataset.ready = String(Boolean(external.search.exaConfigured || external.search.chromeConnected));
      searchCard.innerHTML = `<div class="cw-mm-engine-head"><strong>联网搜索（Exa + Chrome）</strong><span class="cw-mm-pill"></span></div><p class="cw-mm-engine-note"></p>`;
      const pills = [
        external.search.exaConfigured ? 'Exa 已配置' : 'Exa 未配置',
        external.search.chromeConnected ? 'Chrome 在线' : 'Chrome 未连接',
      ];
      searchCard.querySelector('.cw-mm-pill').textContent = pills.join(' · ');
      searchCard.querySelector('.cw-mm-engine-note').textContent = '酒馆端支持 Exa 与 Chrome 回退；QQ 仅使用公开来源。';
      const searchActions = document.createElement('div');
      searchActions.className = 'cw-inline-actions';
      searchActions.append(connectionButton('前往连接配置','search'));
      searchCard.append(searchActions);
      moduleGrid.append(searchCard);
    }
  }

  voiceForm.addEventListener('submit', async event => {
    event.preventDefault();
    const fd = new FormData(voiceForm);
    const name = String(fd.get('name') || '').trim();
    const text = String(fd.get('text') || '').trim();
    const file = fd.get('file');
    if (!name || !text || !(file instanceof File) || !file.size) {
      window.toastr?.warning('请完整填写音色名称、原文并选择 WAV 文件');
      return;
    }
    if (voiceMutating) return;
    const submitBtn = voiceForm.querySelector('button[type="submit"]');
    voiceMutating = true;
    const seq = ++voiceMutationSeq;
    submitBtn.disabled = true;
    try {
      const audio = await readFileAsBase64(file);
      const updated = await bridge('/api/voice/profiles/add', { name, text, audio, activate: true }, AbortSignal.timeout(30000));
      if (seq === voiceMutationSeq && overview?.voice) {
        overview.voice.profiles = updated;
      }
      voiceForm.reset();
      root.querySelector('.cw-mm-voice-add').open = false;
      if (updated?.activated === false) {
        window.toastr?.info(`音色「${name}」已保存（本机语音服务未启动，启动后可点击启用）`);
      } else {
        window.toastr?.success(`音色「${name}」已保存并激活`);
      }
    } catch (err) {
      tell(err.message, true);
      window.toastr?.error(err.message);
    } finally {
      voiceMutating = false;
      submitBtn.disabled = false;
      if (overview?.voice) renderVoice(overview.voice);
    }
  });

  const unsubscribe=subscribe('model-download', st => {
    if (overview) overview.download = st;
    renderDownload(st);
    downloadAllBtn.disabled = Boolean(st?.running);
    if (st && !st.running && !st.error && overview) {
      void load();
    }
  });

  async function load() {
    if (loading) {
      reloadPending = true;
      return;
    }
    loading = true;
    reloadPending = false;
    refreshBtn.disabled = true;
    const seq = ++loadSeq;
    try {
      const data = await bridge('/api/models/overview', undefined, AbortSignal.timeout(20000));
      if (seq !== loadSeq) return;
      overview = data;
      renderHardware(overview.hardware);
      renderChatProviders(overview.chatProviders);
      renderDownload(overview.download);
      renderDrawing(overview.drawing);
      renderVoice(overview.voice);
      renderModules(overview.external);
      downloadAllBtn.disabled = Boolean(overview.download?.running);
    } catch (err) {
      if (seq === loadSeq) tell('读取模型与硬件信息失败：' + err.message, true);
    } finally {
      loading = false;
      refreshBtn.disabled = false;
      if (reloadPending) {
        reloadPending = false;
        void load();
      }
    }
  }

  return {root,load,dispose(){
    disposed=true;
    if (pendingReturnHandler) {
      document.removeEventListener('cw:panel-open', pendingReturnHandler);
      pendingReturnHandler=null;
    }
    releaseAudio();unsubscribe?.();
  }};
}
