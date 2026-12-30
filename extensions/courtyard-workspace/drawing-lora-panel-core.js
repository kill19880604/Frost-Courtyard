import { drawingDirectoryState } from './drawing-read-state.js';


const MAX_ACTIVE_LORAS = 3;
const SWAP_OR_R18_RE = /(?:换装|便服|私服|泳装|比基尼|内衣|睡衣|半脱|脱衣|全裸|半裸|裸体|裸露|露出|调酒师|R18|nsfw|explicit|nude|naked|topless|undress|bikini|lingerie)/i;
const FAMILY_LABEL = {
    moss: 'MossYume 5B',
    anima: 'Anima 3.8B / 2B',
    'anima-3.8b': 'Anima 3.8B',
    krea2: 'Krea 2 (Turbo / Raw)',
    unknown: '通用/未识别',
};
const KIND_LABEL = {
    character: '角色',
    style: '画风',
    concept: '概念',
};

function engineTargetFamily(engine) {
    if (String(engine || '').startsWith('krea2')) return 'krea2';
    return engine === 'mossyume' ? 'moss' : 'anima';
}

function isCompatible(itemFamily, engine) {
    const target = engineTargetFamily(engine);
    if (itemFamily === 'unknown') return true;
    return itemFamily === target;
}

export function setupDrawingLoraPanelCore({
    host, button, getEngine = () => 'mossyume', getBrief = () => '',
    getActiveChatCharacter = () => null, onChange = () => {}, bridgeApi, paintThumb, canSelect=null, canChatSelect=null, listenBridge=true, retainUnresolved=false, nativeMode=false, onError=()=>{},
}) {
    let catalog = { canImport:!nativeMode,loras: [], chatBindings: {}, folders: { moss: '', anima: '' } };
    let activeList = []; // [{ key, name, alias, family, kind, trigger, strength, hasThumb }]
    let importing = false;
    let phase = 'idle', lastSuccess = 0;
    const details = host.closest('details');
    const visible = () => host.isConnected && !host.closest('section[hidden], section[inert]'); const compatible=(item,engine)=>canSelect?canSelect(item,engine):isCompatible(item.family,engine); let disposed=false;

    host.innerHTML = `
        <div class="cw-lora-panel">
          <div class="cw-lora-head">
            <strong>多 LoRA 挂载与触发词（最多 3 枚）</strong>
            <div class="cw-lora-head-actions"></div>
          </div>
          <p class="cw-drawing-caption cw-lora-auto-note">正在读取本机目录…</p>
          <p class="cw-drawing-caption cw-lora-warn" role="status" hidden></p>
          <div class="cw-lora-active" aria-label="已挂载 LoRA 槽位"></div>
          <div class="cw-lora-shelf" aria-label="本机可用 LoRA 列表"></div>
          <div class="cw-lora-chat-bind" hidden></div>
          <details class="cw-lora-import">
            <summary>直连导入 LoRA</summary>
            <div class="cw-lora-import-body">
              <p class="cw-drawing-caption">仅接收 modelscope.cn 的 .safetensors 直链，或手动放入 <code>${nativeMode?'Models/LoRA/moss':'loras/moss'}</code>、<code>${nativeMode?'Models/LoRA/anima':'loras/anima'}</code> 与 <code>${nativeMode?'Models/LoRA/krea2':'loras/krea2'}</code> 后点刷新。</p>
              <label>魔搭 .safetensors 链接<input type="url" class="cw-lora-url" placeholder="https://modelscope.cn/models/.../resolve/master/xxx.safetensors"></label>
              <div class="cw-drawing-fields cw-lora-import-grid">
                <label>目标引擎<select class="cw-lora-import-family">
                  <option value="moss">MossYume 5B（${nativeMode?'Models/LoRA/moss':'loras/moss'}）</option>
                  <option value="anima">Anima 3.8B / 2B（${nativeMode?'Models/LoRA/anima':'loras/anima'}）</option>
                  <option value="krea2">Krea 2（${nativeMode?'Models/LoRA/krea2':'loras/krea2'}）</option>
                </select></label>
                <label>LoRA 类型<select class="cw-lora-import-kind">
                  <option value="character">角色 LoRA</option>
                  <option value="style">画风 LoRA</option>
                  <option value="concept">概念/姿势 LoRA</option>
                </select></label>
                <label>显示别名（可选）<input type="text" class="cw-lora-import-alias" maxlength="80" placeholder="例如：诀 · 角色锁脸"></label>
                <label>触发词（可选）<input type="text" class="cw-lora-import-trigger" maxlength="200" placeholder="例如：arcane_(arknights)"></label>
              </div>
              <div class="cw-drawing-discussion-actions cw-lora-import-actions"></div>
              <p class="cw-drawing-caption cw-lora-import-status" role="status"></p>
            </div>
          </details>
        </div>`;

    const q = sel => host.querySelector(sel);
    const headActions = q('.cw-lora-head-actions');
    let scanError = '', scanned = false;
    const warnEl = q('.cw-lora-warn');
    const activeEl = q('.cw-lora-active');
    const shelfEl = q('.cw-lora-shelf');
    const chatBindEl = q('.cw-lora-chat-bind');
    const urlInput = q('.cw-lora-url');
    const familySelect = q('.cw-lora-import-family');
    const kindSelect = q('.cw-lora-import-kind');
    const aliasInput = q('.cw-lora-import-alias');
    const triggerInput = q('.cw-lora-import-trigger');
    const importStatus = q('.cw-lora-import-status');

    const refreshBtn = button('刷新 LoRA', 'rotate', () => void load({ force: true }));
    headActions.append(refreshBtn);

    const importBtn = button('魔搭直连下载', '', async () => {
        if (importing || catalog.canImport===false) return;
        const url = urlInput.value.trim();
        if (!url) {
            importStatus.textContent = '请先粘贴魔搭 modelscope.cn 的 .safetensors 文件链接。';
            urlInput.focus();
            return;
        }
        importing = true;
        importBtn.disabled = true;
        importStatus.textContent = '正在从魔搭直连下载并校验 .safetensors 权重…';
        try {
            const imported = await bridgeApi('/api/drawing/loras/import', {
                url,
                family: familySelect.value,
                kind: kindSelect.value,
                alias: aliasInput.value.trim(),
                trigger: triggerInput.value.trim(),
            }, AbortSignal.timeout(600000));
            const added=imported.lora||imported;
            urlInput.value = '';
            aliasInput.value = '';
            triggerInput.value = '';
            importStatus.textContent = `已导入：${added.alias}（${FAMILY_LABEL[added.family] || added.family} · ${added.sizeMB} MB）`;
            await load();
            if (compatible(added, getEngine()) && activeList.length < MAX_ACTIVE_LORAS) {
                toggleActive(added);
            }
        } catch (error) {
            importStatus.textContent = error.message;
        } finally {
            importing = false;
            importBtn.disabled = catalog.canImport===false;
        }
    });
    q('.cw-lora-import-actions').append(importBtn);

    function findByName(name) {
        const norm = String(name || '').replaceAll('\\', '/');
        return catalog.loras.find(item => item.key === norm || item.name === name);
    }

    function toggleActive(item) {
        const idx = activeList.findIndex(entry => entry.key === item.key || entry.name === item.name);
        if (idx >= 0) {
            activeList.splice(idx, 1);
        } else {
            if (activeList.length >= MAX_ACTIVE_LORAS) return;
            activeList.push({
                key: item.key,
                name: item.name,
                alias: item.alias,
                family: item.family,
                kind: item.kind || 'character',
                trigger: item.trigger || '',
                strength: Number(item.defaultStrength ?? (item.kind === 'style' ? 0.55 : 0.85)),
                hasThumb: Boolean(item.hasThumb),compatibleEngines:item.compatibleEngines,
            });
        }
        render();
        onChange();
    }

    function renderWarnings() {
        const engine = getEngine();
        const brief = getBrief();
        const swapOrR18 = SWAP_OR_R18_RE.test(brief);
        const notes = scanError ? [scanError] : [];
        for (const item of activeList) {
            if (!compatible(item, engine)) {
                notes.push(`「${item.alias}」属于 ${FAMILY_LABEL[item.family] || item.family}，与当前引擎底模不兼容，请先移出或切换引擎。`);
            }
            if (item.kind === 'character' && swapOrR18 && Number(item.strength) > 0.85) {
                notes.push(`换装或 R18 场景建议将角色 LoRA「${item.alias}」强度略降至 0.70–0.80，避免原设衣物回流。`);
            }
        }
        warnEl.textContent = notes.join(' ');
        warnEl.hidden = !notes.length;
    }

    function renderActive() {
        if (!activeList.length) {
            activeEl.replaceChildren();
            const empty = document.createElement('p');
            empty.className = 'cw-drawing-caption cw-lora-empty';
            empty.textContent = !scanned || !catalog.loras.length ? '' :
                catalog.loras.some(item => compatible(item, getEngine())) ? '选择兼容的权重即可挂载，自动加入触发词。' :
                '当前模型暂无匹配权重。请切换到下方卡片标注的模型。';
            empty.hidden = !empty.textContent;
            activeEl.append(empty);
            return;
        }
        activeEl.replaceChildren(...activeList.map((entry, idx) => {
            const card = document.createElement('div');
            card.className = 'cw-lora-active-card';
            if (entry.hasThumb) {
                const img = document.createElement('img');
                img.crossOrigin = 'anonymous';
                paintThumb(img,entry);
                img.alt = entry.alias;
                img.decoding = 'async';
                card.append(img);
            }
            const body = document.createElement('div');
            body.className = 'cw-lora-active-body';
            const top = document.createElement('div');
            top.className = 'cw-lora-active-top';
            const title = document.createElement('strong');
            title.textContent = `${idx + 1}. ${entry.alias}`;
            const badge = document.createElement('span');
            badge.className = 'cw-lora-badge';
            badge.dataset.compat = String(compatible(entry, getEngine()));
            badge.textContent = FAMILY_LABEL[entry.family] || entry.family;
            const removeBtn = button('移出', 'x', () => {
                activeList.splice(idx, 1);
                render();
                onChange();
            });
            top.append(title, badge, removeBtn);

            const controls = document.createElement('div');
            controls.className = 'cw-lora-active-controls';

            const kindSel = document.createElement('select');
            kindSel.setAttribute('aria-label', 'LoRA 类型');
            for (const [val, label] of Object.entries(KIND_LABEL)) kindSel.add(new Option(label, val));
            kindSel.value = entry.kind || 'character';
            kindSel.addEventListener('change', () => {
                entry.kind = kindSel.value;
                renderWarnings();
                onChange();
            });

            const strWrap = document.createElement('label');
            strWrap.className = 'cw-lora-str';
            const strText = document.createElement('span');
            strText.textContent = '强度';
            const strInput = document.createElement('input');
            strInput.type = 'number';
            strInput.min = nativeMode?'0':'0.05';
            strInput.max = nativeMode?'2':'1.8';
            strInput.step = '0.05';
            strInput.value = String(entry.strength);
            strInput.addEventListener('change', () => {
                const value=Number(strInput.value);entry.strength=nativeMode?Math.max(0,Math.min(2,Number.isFinite(value)?value:0.85)):Math.max(0.05,Math.min(1.8,value||0.85));
                strInput.value = String(entry.strength);
                renderWarnings();
                onChange();
            });
            strWrap.append(strText, strInput);

            const trigInput = document.createElement('input');
            trigInput.type = 'text';
            trigInput.className = 'cw-lora-trigger';
            trigInput.maxLength = 200;
            trigInput.placeholder = '触发词（选填；留空表示无需触发词，选中即生效）';
            trigInput.value = entry.trigger || '';

            const autoState = document.createElement('p');
            autoState.className = 'cw-drawing-caption cw-lora-card-state';
            const syncAutoState = () => {
                const trig = (entry.trigger || '').trim();
                autoState.textContent = trig
                    ? `✓ 已默认启动 · 生图自动加载权重并自动补入触发词「${trig}」`
                    : '✓ 已默认启动 · 无需触发词，生图自动加载权重';
            };
            syncAutoState();
            trigInput.addEventListener('input', () => {
                entry.trigger = trigInput.value;
                syncAutoState();
                onChange();
            });

            const saveMetaBtn = button('记住配置', '', async () => {
                saveMetaBtn.disabled = true;
                try {
                    const savedMeta = await bridgeApi('/api/drawing/loras/meta', {
                        key: entry.key,
                        name: entry.name,
                        kind: entry.kind,
                        trigger: entry.trigger.trim(),
                        defaultStrength: entry.strength,
                    });
                    const updated=savedMeta.lora||savedMeta;
                    const found = findByName(entry.name);
                    if (found) Object.assign(found, updated);
                    saveMetaBtn.textContent = '已记住';
                    setTimeout(() => { saveMetaBtn.textContent = '记住配置'; }, 1200);
                } catch (err) {
                    saveMetaBtn.textContent = '保存失败';
                    onError('保存 LoRA 配置失败：' + (err?.message || err));
                    setTimeout(() => { saveMetaBtn.textContent = '记住配置'; }, 1600);
                }
                finally { saveMetaBtn.disabled = false; }
            });

            controls.append(kindSel, strWrap, trigInput, saveMetaBtn);
            body.append(top, controls, autoState);
            card.append(body);
            return card;
        }));
    }

    function renderShelf() {
        const engine = getEngine();
        const total = catalog.loras.length;
        const compatibleCount = catalog.loras.filter(item => compatible(item, engine)).length;
        const counts = Object.entries(FAMILY_LABEL).map(([key, label]) => {
            const count = catalog.loras.filter(item => item.family === key).length;
            return count ? label + ' × ' + count : '';
        }).filter(Boolean);
        host.dataset.loadState = phase;
        const when = lastSuccess ? '上次成功 ' + new Date(lastSuccess).toLocaleTimeString() : '';
        q('.cw-lora-auto-note').textContent = [scanned ? counts.join('　') : '', phase === 'loading' ? '正在读取本机目录…' : '', when].filter(Boolean).join('　');
        details?.querySelector('.cw-lora-total')?.replaceChildren(scanned
            ? '本机 ' + total + ' · 当前可用 ' + compatibleCount + ' · 已启用 ' + activeList.length + (phase === 'stale' ? '（上次目录）' : '')
            : phase === 'error' ? '目录读取失败' : phase === 'loading' ? '读取中' : '待扫描');
        if (!scanned) return;
        if (!total) {
            const family=engineTargetFamily(engine),folderHint = nativeMode?catalog.folders?.[family]||'Models/LoRA/'+family:'ComfyUI/models/loras/' + family;
            const emptyP = document.createElement('p');
            emptyP.className = 'cw-drawing-caption cw-lora-empty';
            const codeEl = document.createElement('code');
            codeEl.textContent = folderHint;
            emptyP.append('本机尚未放入 LoRA。可直接将 .safetensors 文件（可附同名 .png/.webp 预览图）放入 ', codeEl, ' 后点「刷新 LoRA」，或展开下方「魔搭直连导入」。');
            shelfEl.replaceChildren(emptyP);
            return;
        }
        const sorted = [...catalog.loras].sort((a, b) => {
            const ac = compatible(a, engine) ? 0 : 1;
            const bc = compatible(b, engine) ? 0 : 1;
            if (ac !== bc) return ac - bc;
            return a.alias.localeCompare(b.alias, 'zh-CN');
        });
        shelfEl.replaceChildren(...sorted.map(item => {
            const compat = compatible(item, engine);
            const active = activeList.some(entry => entry.key === item.key || entry.name === item.name);
            const card = document.createElement('button');
            card.type = 'button';
            card.className = 'cw-lora-item';
            card.dataset.compat = String(compat);
            card.setAttribute('aria-pressed', String(active));
            card.disabled = !active && (!compat || activeList.length >= MAX_ACTIVE_LORAS);
            card.title = [item.name, item.trigger ? `触发词：${item.trigger}` : '', `${item.sizeMB} MB`].filter(Boolean).join(' · ');
            if (item.hasThumb) {
                const img = document.createElement('img');
                img.crossOrigin = 'anonymous';
                paintThumb(img,item);
                img.alt = item.alias;
                img.loading = 'lazy';
                img.decoding = 'async';
                card.append(img);
            }
            const info = document.createElement('div');
            const title = document.createElement('strong');
            title.textContent = item.alias;
            const sub = document.createElement('small');
            const model = { moss: 'MossYume', anima: 'Anima', krea2: 'Krea 2' }[item.family] || '未识别';
            sub.textContent = [model, KIND_LABEL[item.kind] || '角色', item.sizeMB + ' MB'].join(' · ');
            info.append(title, sub);
            const state = document.createElement('span');
            state.className = 'cw-lora-pick-tag';
            state.textContent = active ? '已挂载' : compat ? '挂载' : '不兼容';
            card.append(info, state);
            card.addEventListener('click', () => toggleActive(item));
            return card;
        }));
    }

    function renderChatBinding() {
        const char = getActiveChatCharacter();
        const animaLoras = catalog.loras.filter(item => canChatSelect?canChatSelect(item):item.family === 'anima' || item.family === 'unknown');
        const current = char?.avatar?catalog.chatBindings?.[char.avatar]||null:null;
        if (!char?.avatar || (!animaLoras.length&&!(nativeMode&&current))) {
            chatBindEl.hidden = true;
            return;
        }
        chatBindEl.hidden = false;

        chatBindEl.replaceChildren();
        const label = document.createElement('span');
        label.className = 'cw-drawing-caption';
        label.textContent = `当前聊天角色「${char.name}」的 2B 聊天配图 LoRA 绑定：`;
        const row = document.createElement('div');
        row.className = 'cw-lora-chat-row';
        const sel = document.createElement('select');
        sel.add(new Option('不绑定 LoRA', ''));
        for (const item of animaLoras) sel.add(new Option(`${item.alias} (${item.sizeMB}MB)`, item.name));
        if(nativeMode&&current?.name&&!animaLoras.some(x=>x.name===current.name))sel.add(new Option('原绑定暂不可核对 · '+current.name,current.name));
        sel.value = current?.name || '';
        const str = document.createElement('input');
        str.type = 'number';
        str.min = '0.05';
        str.max = '1.5';
        str.step = '0.05';
        str.value = String(current?.strength ?? 0.85);
        const bindBtn = button('保存聊天绑定', '', async () => {
            bindBtn.disabled = true;
            try {
                const res = await bridgeApi('/api/drawing/loras/chat-binding', {
                    avatar: char.avatar,
                    name: sel.value,
                    strength: Number(str.value) || 0.85,
                });
                if (res.binding) catalog.chatBindings[char.avatar] = res.binding;
                else delete catalog.chatBindings[char.avatar];
                bindBtn.textContent = '已保存';
                setTimeout(() => { bindBtn.textContent = '保存聊天绑定'; }, 1200);
            } catch (err) {
                bindBtn.textContent = '保存失败';
                onError('保存聊天 LoRA 绑定失败：' + (err?.message || err));
                setTimeout(() => { bindBtn.textContent = '保存聊天绑定'; }, 1600);
            }
            finally { bindBtn.disabled = false; }
        });
        row.append(sel, str, bindBtn);
        chatBindEl.append(label, row);
    }

    function render() {
        if(disposed)return;importBtn.disabled=importing||catalog.canImport===false;if(catalog.canImport===false)importStatus.textContent=catalog.importReason||'本机下载器未批准。';
        familySelect.value = engineTargetFamily(getEngine());
        renderWarnings();
        renderActive();
        renderShelf();
        renderChatBinding();if(nativeMode)for(const field of host.querySelectorAll('input,select'))field.setAttribute('form','cw-native-lora-independent-controls');
    }

    const directory = drawingDirectoryState({read:()=>bridgeApi('/api/drawing/loras'),changed:state=>{
        ({phase,lastSuccess,scanned,scanError}=state);render();
    },accepted:data=>{
        catalog={...data,loras:data.loras,chatBindings:data.chatBindings && typeof data.chatBindings==='object'?data.chatBindings:{},folders:data.folders||{moss:'',anima:''}};
        activeList=activeList.map(entry=>{const fresh=findByName(entry.name);
            return fresh?{...entry,alias:fresh.alias,family:fresh.family,hasThumb:fresh.hasThumb,compatibleEngines:fresh.compatibleEngines}:entry;});
    }});
    function load(options){return directory.load(options);}
    function leave(){directory.leave();}
    const toggled=()=>{if(details?.open&&phase==='idle'&&visible())void load();};details?.addEventListener('toggle',toggled);
    const connected=()=>{if(scanError&&visible())void load();};if(listenBridge)document.addEventListener('cw:bridge-connected',connected);

    function setSelected(list = []) {
        const normalized = (Array.isArray(list) ? list : []).filter(item => item && item.name).slice(0, MAX_ACTIVE_LORAS);
        activeList = normalized.map(item => {
            const found = findByName(item.name);
            return {
                key: found?.key || String(item.name).replaceAll('\\', '/'),
                name: found?.name || item.name,
                alias: found?.alias || item.alias || String(item.name).split(/[\\/]/).at(-1).replace(/\.safetensors$/i, ''),
                family: found?.family || item.family || 'unknown',
                kind: item.kind || found?.kind || 'character',
                trigger: item.trigger ?? found?.trigger ?? '',
                strength: Number(item.strength ?? found?.defaultStrength ?? 0.85),
                hasThumb: Boolean(found?.hasThumb),compatibleEngines:found?.compatibleEngines,
            };
        });
        render();
    }

    function setEngine() {
        // Keep only compatible LoRAs selected automatically when switching engine families
        const engine = getEngine();
        const filtered = retainUnresolved?activeList:activeList.filter(item => compatible(item, engine));
        if (filtered.length !== activeList.length) activeList = filtered;
        render();
    }

    return {
        load,
        leave,dispose(){disposed=true;directory.leave();details?.removeEventListener('toggle',toggled);if(listenBridge)document.removeEventListener('cw:bridge-connected',connected);},
        render,
        setEngine,
        setSelected,
        selected: () => activeList.map(({ name, key, alias, family, kind, trigger, strength }) => ({
            name, key, alias, family, kind, trigger: String(trigger || '').trim(), strength: nativeMode&&Number.isFinite(Number(strength))?Number(strength):Number(strength)||0.85,
        })),
    };
}
