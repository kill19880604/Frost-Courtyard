// Shared original K2 browser controller; transport and thumbnails are injected.

const PAGE_SIZE = 12;

const HEAVY_SERIES_BADGE = {
    origin: '强装置',
    indus: '强工业',
    poster: '强海报',
    cx: '强海报',
    circle: '几何框',
};

export function setupK2Panels({ motifHost, charHost, button, getEngine = () => 'mossyume', onChange = () => {}, onRecommendAspect = () => {}, onAssemble = null, request, setThumbnail, allowExternalSearch=true }) {
    let meta = null;
    let selectedMotif = null;
    let selectedOutfit = null;
    let currentEngine = getEngine();
    let assembleDensity = 'full';
    const pinnedCharacters = new Map();
    let motifOffset = 0;
    let motifTotal = 0;
    let motifLoaded = false;
    let outfitLoaded = false;
    let motifTimer, charTimer, outfitTimer;
    let motifLoadSeq = 0, motifPickSeq = 0, outfitLoadSeq = 0, charLoadSeq = 0;

    motifHost.innerHTML = `
        <div class="cw-k2-selected-bar" hidden></div>
        <details class="cw-k2-browser cw-k2-motif-browser">
          <summary>白垩光母题图鉴<span class="cw-k2-meta-badge"></span></summary>
          <div class="cw-k2-browser-body">
            <div class="cw-k2-filters">
              <input type="search" class="cw-k2-motif-q" maxlength="100" placeholder="搜索母题中文名、场景、光影或标签…">
              <select class="cw-k2-motif-genre" aria-label="母题题材"><option value="">全部题材</option></select>
              <select class="cw-k2-motif-series" aria-label="母题系列"><option value="">全部系列</option></select>
              <select class="cw-k2-motif-aspect" aria-label="母题画幅">
                <option value="">全部画幅</option>
                <option value="portrait">竖屏</option>
                <option value="square">方图</option>
                <option value="landscape">横屏</option>
              </select>
            </div>
            <p class="cw-drawing-caption cw-k2-motif-status" role="status"></p>
            <div class="cw-k2-motif-grid" aria-label="本地母题缩略图列表"></div>
            <div class="cw-k2-pager"></div>
            <p class="cw-drawing-caption cw-k2-attribution"></p>
          </div>
        </details>
        <details class="cw-k2-browser cw-k2-outfit-browser">
          <summary>换装库<span class="cw-k2-outfit-badge"></span></summary>
          <div class="cw-k2-browser-body">
            <input type="search" class="cw-k2-outfit-q" maxlength="80" placeholder="搜索换装风格，如：针织、卫衣、泳装、制服…">
            <div class="cw-k2-outfit-list"></div>
          </div>
        </details>`;

    charHost.innerHTML = `
        <div class="cw-k2-char-block">
          <div class="cw-k2-char-header">
            <strong>本地 2,432 角色速搜</strong>
            <span class="cw-drawing-caption cw-k2-char-hint">输入角色名或作品名，查找本机收录的外观设定</span>
          </div>
          <div class="cw-k2-pinned-chips" hidden></div>
          <input type="search" class="cw-k2-char-q" maxlength="100" placeholder="如：甘雨、绝区零、芙莉莲、初音、雷电将军…">
          <p class="cw-drawing-caption cw-k2-char-status" role="status"></p>
          <div class="cw-k2-char-grid" aria-label="本地角色库搜索结果"></div>
        </div>`;

    const mq = sel => motifHost.querySelector(sel);
    const cq = sel => charHost.querySelector(sel);

    const motifDetails = mq('.cw-k2-motif-browser');
    const motifBadge = mq('.cw-k2-meta-badge');
    const selectedBar = mq('.cw-k2-selected-bar');
    const motifSearch = mq('.cw-k2-motif-q');
    const motifGenre = mq('.cw-k2-motif-genre');
    const motifSeries = mq('.cw-k2-motif-series');
    const motifAspect = mq('.cw-k2-motif-aspect');
    const motifStatus = mq('.cw-k2-motif-status');
    const motifGrid = mq('.cw-k2-motif-grid');
    const motifPager = mq('.cw-k2-pager');
    const attribution = mq('.cw-k2-attribution');

    const outfitDetails = mq('.cw-k2-outfit-browser');
    const outfitBadge = mq('.cw-k2-outfit-badge');
    const outfitSearch = mq('.cw-k2-outfit-q');
    const outfitList = mq('.cw-k2-outfit-list');

    const charSearch = cq('.cw-k2-char-q');
    const charStatus = cq('.cw-k2-char-status');
    const charGrid = cq('.cw-k2-char-grid');
    const pinnedChips = cq('.cw-k2-pinned-chips');

    const prevBtn = button('上一页', '', () => { motifOffset = Math.max(0, motifOffset - PAGE_SIZE); void loadMotifs(); });
    const pageInfo = document.createElement('span');
    pageInfo.className = 'cw-drawing-caption';
    const nextBtn = button('下一页', '', () => { motifOffset += PAGE_SIZE; void loadMotifs(); });
    motifPager.append(prevBtn, pageInfo, nextBtn);

    function renderSelectedBar() {
        selectedBar.replaceChildren();
        const hasAny = Boolean(selectedMotif || selectedOutfit);
        selectedBar.hidden = !hasAny;
        if (!hasAny) return;
        if (selectedMotif) {
            const card = document.createElement('div');
            card.className = 'cw-k2-active-pill';
            if (selectedMotif.hasThumb) {
                const img = document.createElement('img');
                img.crossOrigin = 'anonymous';
                setThumbnail(img,'motif',selectedMotif.id);
                img.alt = selectedMotif.zh;
                img.decoding = 'async';
                card.append(img);
            }
            const info = document.createElement('div');
            const title = document.createElement('strong');
            title.textContent = `已选母题：${selectedMotif.zh}`;
            const sub = document.createElement('small');
            sub.textContent = [selectedMotif.branchZh, selectedMotif.shot, selectedMotif.aspectZh, selectedMotif.styleModeZh].filter(Boolean).join(' · ');
            info.append(title, sub);
            const actions = document.createElement('div');
            actions.className = 'cw-k2-pill-actions';
            if (String(currentEngine || '').startsWith('krea2') && typeof onAssemble === 'function') {
                const densitySelect = document.createElement('select');
                densitySelect.className = 'cw-k2-density-select';
                densitySelect.setAttribute('aria-label', '白垩光装配篇幅');
                densitySelect.append(
                    new Option('完整长文', 'full'),
                    new Option('精编中长文', 'editorial'),
                    new Option('精简聚焦', 'compact'),
                );
                densitySelect.value = assembleDensity;
                densitySelect.addEventListener('change', () => { assembleDensity = densitySelect.value; });
                actions.append(densitySelect);
                actions.append(button('本地生成长文', 'wand-sparkles', () => onAssemble(assembleDensity)));
            }
            if (selectedMotif.aspect === 'landscape' || selectedMotif.aspect === 'portrait' || selectedMotif.aspect === 'square') {
                const label = selectedMotif.aspect === 'landscape' ? '套用横图' : selectedMotif.aspect === 'square' ? '套用方图' : '套用竖图';
                actions.append(button(label, '', () => onRecommendAspect(selectedMotif.aspect)));
            }
            actions.append(button('清除', 'x', () => {
                motifPickSeq += 1;
                selectedMotif = null;
                renderSelectedBar();
                syncMotifSelection();
                onChange();
            }));
            card.append(info, actions);
            selectedBar.append(card);
        }
        if (selectedOutfit) {
            const pill = document.createElement('div');
            pill.className = 'cw-k2-active-pill cw-k2-active-outfit';
            const info = document.createElement('div');
            const title = document.createElement('strong');
            title.textContent = `已选换装：${selectedOutfit.zh}`;
            const sub = document.createElement('small');
            sub.textContent = selectedOutfit.tags.slice(0, 4).join(', ');
            info.append(title, sub);
            pill.append(info, button('清除', 'x', () => {
                selectedOutfit = null;
                renderSelectedBar();
                syncOutfitSelection();
                onChange();
            }));
            selectedBar.append(pill);
        }
    }

    function syncMotifSelection() {
        for (const card of motifGrid.querySelectorAll('.cw-k2-motif-card')) {
            card.setAttribute('aria-pressed', String(card.dataset.id === selectedMotif?.id));
        }
    }

    function syncOutfitSelection() {
        for (const btn of outfitList.querySelectorAll('button[data-outfit]')) {
            btn.setAttribute('aria-pressed', String(btn.dataset.outfit === selectedOutfit?.id));
        }
    }

    let metaGeneration = 0;
    async function loadMeta() {
        if (meta) return meta;
        const gen = ++metaGeneration;
        try {
            const result = await request('/api/drawing/k2/meta');
            if (gen !== metaGeneration) return meta;
            meta = result;
            if (!meta?.available) {
                motifBadge.textContent = ' · 未安装';
                return meta;
            }
            motifBadge.textContent = ` · ${meta.motifs}`;
            outfitBadge.textContent = ` · ${meta.outfits}`;
            attribution.textContent = meta.attribution || '';
            motifGenre.replaceChildren(
                new Option('全部题材', ''),
                ...(meta.genres || []).map(g => new Option(`${g.zh} (${g.count})`, g.key)),
            );
            motifSeries.replaceChildren(
                new Option('全部系列', ''),
                ...(meta.series || []).map(s => new Option(`${s.zh} (${s.count})`, s.key)),
            );
        } catch {
            if (gen === metaGeneration) motifBadge.textContent = ' · 待连接本机服务';
        }
        return meta;
    }

    async function loadMotifs() {
        const seq = ++motifLoadSeq;
        await loadMeta();
        if (seq !== motifLoadSeq) return;
        if (!meta?.available) {
            motifStatus.textContent = '本地尚未发现 K2-Editorial 素材目录。';
            return;
        }
        motifStatus.textContent = '正在加载本地母题…';
        try {
            const params = new URLSearchParams({
                q: motifSearch.value.trim(),
                genre: motifGenre.value,
                series: motifSeries.value,
                aspect: motifAspect.value,
                limit: String(PAGE_SIZE),
                offset: String(motifOffset),
            });
            const data = await request('/api/drawing/k2/motifs?' + params);
            if (seq !== motifLoadSeq) return;
            motifTotal = data.total || 0;
            motifLoaded = true;
            motifStatus.textContent = motifTotal
                ? `共 ${motifTotal} 个母题；若画面需求已写明具体地点（如酒吧、卧室），母题仅取光色构图，不会塞入无关装置背景`
                : '没有匹配的母题，换个关键词试试。';
            motifGrid.replaceChildren(...(data.items || []).map(item => {
                const card = document.createElement('button');
                card.type = 'button';
                card.className = 'cw-k2-motif-card';
                card.dataset.id = item.id;
                card.setAttribute('aria-pressed', String(item.id === selectedMotif?.id));
                const thumb = document.createElement('div');
                thumb.className = 'cw-k2-thumb';
                if (item.hasThumb) {
                    const img = document.createElement('img');
                    img.crossOrigin = 'anonymous';
                    setThumbnail(img,'motif',item.id);
                    img.alt = item.zh;
                    img.loading = 'lazy';
                    img.decoding = 'async';
                    thumb.append(img);
                }
                const seriesTag = HEAVY_SERIES_BADGE[item.series];
                if (seriesTag) {
                    const badge = document.createElement('em');
                    badge.className = 'cw-k2-series-badge';
                    badge.textContent = seriesTag;
                    thumb.append(badge);
                }
                const title = document.createElement('strong');
                title.textContent = item.zh || item.title;
                const metaLine = document.createElement('span');
                metaLine.textContent = [item.aspectZh, item.shot || item.branchZh].filter(Boolean).join(' · ');
                card.append(thumb, title, metaLine);
                card.addEventListener('click', async () => {
                    const pickSeq = ++motifPickSeq;
                    if (selectedMotif?.id === item.id) {
                        selectedMotif = null;
                        renderSelectedBar();
                        syncMotifSelection();
                        onChange();
                        return;
                    }
                    try {
                        const fetched = await request('/api/drawing/k2/motif?id=' + encodeURIComponent(item.id));
                        if (pickSeq !== motifPickSeq) return;
                        selectedMotif = fetched;
                        renderSelectedBar();
                        syncMotifSelection();
                        onChange();
                    } catch (error) {
                        if (pickSeq === motifPickSeq) motifStatus.textContent = error.message;
                    }
                });
                return card;
            }));
            const currentPage = Math.floor(motifOffset / PAGE_SIZE) + 1;
            const totalPages = Math.max(1, Math.ceil(motifTotal / PAGE_SIZE));
            pageInfo.textContent = `第 ${currentPage} / ${totalPages} 页`;
            prevBtn.disabled = motifOffset <= 0;
            nextBtn.disabled = motifOffset + PAGE_SIZE >= motifTotal;
        } catch (error) {
            motifStatus.textContent = error.message;
        }
    }

    async function loadOutfits() {
        const seq = ++outfitLoadSeq;
        await loadMeta();
        if (seq !== outfitLoadSeq || !meta?.available) return;
        try {
            const params = new URLSearchParams({ q: outfitSearch.value.trim(), limit: '40' });
            const data = await request('/api/drawing/k2/outfits?' + params);
            if (seq !== outfitLoadSeq) return;
            outfitLoaded = true;
            outfitList.replaceChildren(...(data.items || []).map(item => {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'cw-button cw-k2-outfit-chip';
                btn.dataset.outfit = item.id;
                btn.setAttribute('aria-pressed', String(item.id === selectedOutfit?.id));
                btn.title = [item.note, item.tags.join(', ')].filter(Boolean).join(' · ');
                btn.textContent = item.zh;
                btn.addEventListener('click', () => {
                    selectedOutfit = selectedOutfit?.id === item.id ? null : item;
                    renderSelectedBar();
                    syncOutfitSelection();
                    onChange();
                });
                return btn;
            }));
        } catch {}
    }

    function renderPinnedChips() {
        const list = [...pinnedCharacters.values()];
        pinnedChips.hidden = !list.length;
        pinnedChips.replaceChildren(...list.map(row => {
            const chip = document.createElement('span');
            chip.className = 'cw-k2-char-chip';
            const label = document.createElement('span');
            label.textContent = `${row.name}${row.work ? ' · ' + row.work : ''}`;
            const remove = button('移除', 'x', () => {
                pinnedCharacters.delete(row.id);
                renderPinnedChips();
                syncCharButtons();
                onChange();
            });
            chip.append(label, remove);
            return chip;
        }));
    }

    function syncCharButtons() {
        for (const btn of charGrid.querySelectorAll('button[data-char-id]')) {
            const active = pinnedCharacters.has(btn.dataset.charId);
            btn.setAttribute('aria-pressed', String(active));
            btn.textContent = active ? '已带入' : '带入写词';
        }
    }

    async function loadCharacters() {
        const seq = ++charLoadSeq;
        const q = charSearch.value.trim();
        if (!q) {
            charStatus.textContent = '输入角色名或作品名即可搜索本地 2,432 角色库；留空时写词也会按画面需求自动匹配。';
            charGrid.replaceChildren();
            return;
        }
        charStatus.textContent = '正在检索本地角色库…';
        try {
            const data = await request('/api/drawing/k2/characters?' + new URLSearchParams({ q, limit: '12' }));
            if (seq !== charLoadSeq) return;
            charStatus.textContent = data.total ? `命中 ${data.total} 位角色（展示前 ${data.items.length} 位）` : (allowExternalSearch?'本地库未命中该词，写词时仍可自动联网检索。':'本地库未命中该词；可以明确填写角色描述，不会自动联网。');
            charGrid.replaceChildren(...(data.items || []).map(row => {
                const card = document.createElement('article');
                card.className = 'cw-k2-char-card';
                const thumb = document.createElement('div');
                thumb.className = 'cw-k2-char-thumb';
                if (row.thumb) {
                    const img = document.createElement('img');
                    img.crossOrigin = 'anonymous';
                    setThumbnail(img,'char',row.id);
                    img.alt = row.name;
                    img.loading = 'lazy';
                    img.decoding = 'async';
                    thumb.append(img);
                }
                const body = document.createElement('div');
                body.className = 'cw-k2-char-info';
                const name = document.createElement('strong');
                name.textContent = row.name;
                const work = document.createElement('small');
                work.textContent = row.work || row.englishWork || row.booruTag;
                body.append(name, work);
                const pick = document.createElement('button');
                pick.type = 'button';
                pick.className = 'cw-button';
                pick.dataset.charId = row.id;
                const isPinned = pinnedCharacters.has(row.id);
                pick.setAttribute('aria-pressed', String(isPinned));
                pick.textContent = isPinned ? '已带入' : '带入写词';
                pick.addEventListener('click', () => {
                    if (pinnedCharacters.has(row.id)) pinnedCharacters.delete(row.id);
                    else {
                        if (pinnedCharacters.size >= 4) pinnedCharacters.delete(pinnedCharacters.keys().next().value);
                        pinnedCharacters.set(row.id, row);
                    }
                    renderPinnedChips();
                    syncCharButtons();
                    onChange();
                });
                card.append(thumb, body, pick);
                return card;
            }));
        } catch (error) {
            charStatus.textContent = error.message;
        }
    }

    motifDetails.addEventListener('toggle', () => {
        if (motifDetails.open && !motifLoaded) void loadMotifs();
    });
    outfitDetails.addEventListener('toggle', () => {
        if (outfitDetails.open && !outfitLoaded) void loadOutfits();
    });
    motifSearch.addEventListener('input', () => {
        clearTimeout(motifTimer);
        motifTimer = setTimeout(() => { motifOffset = 0; void loadMotifs(); }, 180);
    });
    for (const select of [motifGenre, motifSeries, motifAspect]) {
        select.addEventListener('change', () => { motifOffset = 0; void loadMotifs(); });
    }
    outfitSearch.addEventListener('input', () => {
        clearTimeout(outfitTimer);
        outfitTimer = setTimeout(() => void loadOutfits(), 180);
    });
    charSearch.addEventListener('input', () => {
        clearTimeout(charTimer);
        charTimer = setTimeout(() => void loadCharacters(), 180);
    });

    charStatus.textContent = '输入角色名或作品名即可搜索本地 2,432 角色库；留空时写词也会按画面需求自动匹配。';

    return {
        loadMeta,
        dispose() {clearTimeout(motifTimer);clearTimeout(charTimer);clearTimeout(outfitTimer);++metaGeneration;++motifLoadSeq;++motifPickSeq;++outfitLoadSeq;++charLoadSeq;},
        leaveMeta() { ++metaGeneration; },
        setEngine(engine) {
            currentEngine = engine;
            renderSelectedBar();
        },
        getAssembleDensity: () => assembleDensity,
        getSelectedMotif: () => selectedMotif,
        getSelectedOutfit: () => selectedOutfit,
        getPinnedCharacters: () => [...pinnedCharacters.values()],
        clearMotif() {
            motifPickSeq += 1;
            selectedMotif = null;
            renderSelectedBar();
            syncMotifSelection();
        },
        reset() {
            motifPickSeq += 1;
            selectedMotif = null;
            selectedOutfit = null;
            pinnedCharacters.clear();
            renderSelectedBar();
            renderPinnedChips();
            syncMotifSelection();
            syncOutfitSelection();
            syncCharButtons();
        },
    };
}
