import { getContext } from '/scripts/extensions.js';
import { drawingVision } from './connection-state.js';
import { completeDrawing } from './drawing-model.js';
import { CHAT_IMAGE_BYTES, CHAT_IMAGE_COUNT } from '/scripts/vision-input.js';
import { BRIDGE, bridge, bridgeHeaders, withBridgeToken } from './bridge-client.js';

const sites = { pixiv: 'Pixiv', danbooru: 'Danbooru', safebooru: 'Safebooru', artstation: 'ArtStation', local: '本地图' };
const tagSites = ['danbooru', 'safebooru'];
const fields = [['character', '角色标签'], ['artist', '画师标签'], ['outfit', '服装标签'], ['pose', '姿势标签']];
const explicitOffline = /(?:不要|请勿|不用|无需|禁止|别)(?:再)?\s*(?:联网|上网|搜索|查资料)|\b(?:do not|don't) (?:search|browse)\b/i;
const endpoints = '/api/drawing/references/';
const referenceLimit = Math.min(6, CHAT_IMAGE_COUNT || 6);
const fileUrl = id => withBridgeToken(BRIDGE + endpoints + 'file?id=' + encodeURIComponent(id));
const previewUrl = key => withBridgeToken(BRIDGE + endpoints + 'preview?key=' + encodeURIComponent(key));
const isThumbnail = row => row.thumbnailOnly || Math.max(row.width, row.height) < 360;

function dataURL(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(Error('图片读取失败。'));
        reader.readAsDataURL(blob);
    });
}

async function visionPreview(url, signal) {
    const response = await fetch(url, { headers: bridgeHeaders(), signal });
    if (!response.ok) throw Error('参考图预览不可用。');
    const bitmap = await createImageBitmap(await response.blob());
    try {
        const scale = Math.min(1, 1000 / Math.max(bitmap.width, bitmap.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        const context = canvas.getContext('2d');
        context.fillStyle = 'white';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL('image/jpeg', 0.86);
    } finally { bitmap.close(); }
}

function imageElement(url, alt) {
    const image = new Image();
    image.alt = alt;
    image.loading = 'lazy';
    image.decoding = 'async';
    image.crossOrigin = 'anonymous';
    image.src = url;
    return image;
}

function sourceLabel(text, url) {
    const label = document.createElement(url ? 'a' : 'span');
    label.textContent = text;
    if (url && /^https:\/\//i.test(url)) { label.href = url; label.target = '_blank'; label.rel = 'noopener noreferrer'; }
    return label;
}

export function setupDrawingReferences({ panel, button, brief, changed }) {
    panel.innerHTML = `<input class="cw-drawing-ref-file" type="file" accept="image/png,image/jpeg,image/webp" multiple hidden>
        <div class="cw-drawing-ref-heading"><strong>识图参考图（供主模型核对外貌）</strong><span class="cw-drawing-ref-count"></span></div>
        <fieldset class="cw-drawing-ref-controls">
            <div class="cw-drawing-discussion-actions cw-drawing-ref-actions"></div>
            <ol class="cw-drawing-ref-picked" aria-label="已选识图参考图" hidden></ol>
            <details class="cw-drawing-ref-search" hidden>
                <summary>查找参考图</summary>
                <label>角色、作品或作品链接<input type="text" class="cw-drawing-ref-query" maxlength="240" placeholder="输入角色名、作品名、英文名或粘贴图站链接"></label>
                <div class="cw-drawing-ref-sites" role="group" aria-label="参考图网站">${Object.entries(sites).filter(([key]) => key !== 'local').map(([key, name]) =>
                    '<label class="cw-check"><input type="checkbox" value="' + key + '" checked><span class="cw-check-mark" aria-hidden="true"></span>' + name + '</label>').join('')}</div>
                <details class="cw-drawing-ref-tags"><summary>Danbooru / Safebooru 交叉标签</summary>
                    <div>${fields.map(([key, label]) => '<label>' + label + '<input type="text" data-tag="' + key + '" maxlength="95"></label>').join('')}</div>
                </details>
                <div class="cw-drawing-discussion-actions cw-drawing-ref-search-actions"></div>
                <p class="cw-drawing-ref-search-status" role="status" hidden></p>
                <div class="cw-drawing-ref-results" aria-label="参考图搜索结果"></div>
            </details>
        </fieldset>
        <p class="cw-drawing-caption cw-drawing-ref-status" role="status" hidden></p>`;
    const q = selector => panel.querySelector(selector), file = q('.cw-drawing-ref-file'), query = q('.cw-drawing-ref-query');
    const searchPanel = q('.cw-drawing-ref-search'), status = q('.cw-drawing-ref-status'), results = q('.cw-drawing-ref-results');
    const list = q('.cw-drawing-ref-picked'), count = q('.cw-drawing-ref-count'), controls = q('.cw-drawing-ref-controls');
    const searchStatus = q('.cw-drawing-ref-search-status');
    let selected = [], searchRequest, operation, locked = false;
    const imported = new Map();
    const selectedSites = () => [...panel.querySelectorAll('.cw-drawing-ref-sites input:checked')].map(element => element.value);
    const currentTags = () => Object.fromEntries(fields.map(([key]) => [key, q('[data-tag=' + key + ']').value.trim()]));

    function say(value, error = false) {
        status.hidden = !value;
        status.textContent = value;
        status.dataset.error = String(error);
    }
    const attach = button('添加本地图', 'image', () => file.click());
    const open = button('搜索参考图', 'search', () => {
        searchPanel.hidden = false;
        searchPanel.open = !searchPanel.open;
        open.setAttribute('aria-expanded', String(searchPanel.open));
        if (searchPanel.open) query.focus();
    });
    open.setAttribute('aria-expanded', 'false');
    searchPanel.addEventListener('toggle', () => open.setAttribute('aria-expanded', String(searchPanel.open)));
    q('.cw-drawing-ref-actions').append(attach, open);
    const searchButton = button('搜索', 'search', () => searchRequest ? stopSearch() : manualSearch(), 'cw-ripple-target');
    q('.cw-drawing-ref-search-actions').append(searchButton);
    query.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || event.isComposing) return;
        event.preventDefault();
        if (!searchButton.matches(':disabled') && !searchRequest) void manualSearch();
    });
    panel.addEventListener('change', event => {
        if (event.target.closest('.cw-drawing-ref-sites')) checkControls();
    });

    function checkControls() {
        controls.disabled = locked || Boolean(operation);
        attach.disabled = selected.length >= referenceLimit;
        searchButton.disabled = !searchRequest && !selectedSites().length;
        searchButton.querySelector('span').textContent = searchRequest ? '取消搜索' : '搜索';
        for (const add of results.querySelectorAll('button[data-candidate]')) {
            const used = selected.some(row => row.id === imported.get(add.dataset.candidate));
            add.disabled = used || selected.length >= referenceLimit;
            add.querySelector('span').textContent = used ? '已选' : '加入识图参考';
        }
    }
    function pick(row) {
        if (!row?.id || selected.some(item => item.id === row.id) || selected.length >= referenceLimit) return false;
        selected.push({ id: row.id, title: row.title || '参考图', site: row.site || 'local', url: row.url });
        return true;
    }
    function editRows() {
        count.textContent = selected.length ? `已选 ${selected.length} / ${referenceLimit} · 仅用于写词识图` : `0 / ${referenceLimit}`;
        list.hidden = !selected.length;
        list.replaceChildren(...selected.map((row, index) => {
            const item = document.createElement('li'), info = document.createElement('div'), caption = document.createElement('strong');
            const actions = document.createElement('div');
            caption.textContent = '参考 ' + (index + 1);
            info.append(caption, sourceLabel(row.title, row.url));
            const move = step => {
                [selected[index], selected[index + step]] = [selected[index + step], selected[index]];
                refresh();
            };
            const earlier = button('前移', '', () => move(-1)), later = button('后移', '', () => move(1));
            earlier.disabled = index === 0; later.disabled = index === selected.length - 1;
            const remove = button('移除', 'x', () => { selected.splice(index, 1); refresh(); attach.focus(); });
            actions.append(earlier, later, remove);
            item.append(imageElement(fileUrl(row.id), row.title), info, actions);
            return item;
        }));
    }
    function showGroup(group) {
        const section = document.createElement('section'), header = document.createElement('div'), title = document.createElement('strong');
        title.textContent = group.provider ? `${sites[group.site]} · ${group.provider}` : sites[group.site];
        header.append(title);
        if (group.native) header.append(sourceLabel('在站点查看', group.native));
        section.append(header);
        if (group.terms && !group.terms.startsWith('https://')) {
            const terms = document.createElement('p');
            terms.className = 'cw-drawing-ref-terms';
            terms.textContent = '词条 · ' + group.terms;
            section.append(terms);
        }
        if (group.found > group.results.length && group.results.length) {
            const availability = document.createElement('p');
            availability.textContent = `已验证 ${group.results.length} 张 · ${group.found} 个候选`;
            section.append(availability);
        }
        if (group.issue) {
            const note = document.createElement('p');
            note.textContent = group.issue;
            section.append(note);
        }
        const grid = document.createElement('div');
        grid.className = 'cw-drawing-ref-candidates';
        for (const row of group.results) {
            const card = document.createElement('article'), thumb = document.createElement('div');
            const url = previewUrl(row.key), image = imageElement(url, row.title);
            const retry = button('用 Chrome 预览', '', () => run('正在用 Chrome 读取预览…', async signal => {
                const response = await fetch(url, { headers: bridgeHeaders(), signal: AbortSignal.any([signal, AbortSignal.timeout(55000)]) });
                if (!response.ok) throw Error((await response.json()).error || '预览无法读取。');
                const data = await dataURL(await response.blob());
                signal.throwIfAborted();
                image.loading = 'eager';
                image.src = data;
                thumb.replaceChildren(image);
                say('');
            }));
            thumb.className = 'cw-drawing-ref-thumb';
            image.addEventListener('error', () => thumb.replaceChildren(retry));
            thumb.append(image);
            const add = button('加入识图参考', '', () => run('正在读取参考图…', async signal => {
                const result = await addCandidate(row, signal);
                say(result ? '已加入识图参考。' : '这张图已在列表中。');
            }));
            add.dataset.candidate = row.key;
            const meta = document.createElement('span');
            meta.className = 'cw-drawing-ref-meta';
            meta.textContent = `${row.width} × ${row.height}${row.thumbnailOnly ? ' · 封面' : isThumbnail(row) ? ' · 低清' : ''}${row.via === 'Chrome' ? ' · Chrome' : ''}`;
            card.append(thumb, sourceLabel(row.title, row.url), meta, add);
            grid.append(card);
        }
        section.append(grid);
        results.append(section);
        checkControls();
    }
    function refresh() { editRows(); checkControls(); changed(); }
    async function run(message, action) {
        if (operation || locked) return;
        const controller = operation = new AbortController();
        say(message); checkControls(); changed();
        try { await action(controller.signal); }
        catch (error) { if (!controller.signal.aborted) say(error.message, true); }
        finally { if (operation === controller) { operation = null; refresh(); } }
    }
    file.addEventListener('change', () => {
        const files = Array.from(file.files);
        file.value = '';
        if (!files.length) return;
        void run('正在导入本地图…', async signal => {
            for (const image of files.slice(0, referenceLimit - selected.length)) {
                if (image.size > CHAT_IMAGE_BYTES) throw Error(image.name + ' 超过 6 MiB。');
                pick(await bridge(endpoints + 'local', { data: await dataURL(image), title: image.name },
                    AbortSignal.any([signal, AbortSignal.timeout(15000)])));
            }
            say('已导入本地图，主模型写词时会自动识图核对。');
        });
    });
    async function addCandidate(row, signal) {
        const item = await bridge(endpoints + 'select', { key: row.key }, AbortSignal.any([signal, AbortSignal.timeout(70000)]));
        imported.set(row.key, item.id);
        return pick(item);
    }
    function searchMessage(message) {
        searchStatus.hidden = !message;
        searchStatus.textContent = message;
    }
    function stopSearch(message = '已停止搜索，保留已找到的候选。') {
        if (!searchRequest) return;
        searchRequest.abort();
        searchRequest = null;
        searchMessage(message);
        checkControls();
    }
    function clearResults() {
        results.replaceChildren();
        imported.clear();
        searchMessage('');
    }
    async function find(cues, sources, signal, received) {
        const groupAbort = new AbortController();
        const perSiteMs = cues.automatic ? 24000 : 48000;
        const timed = AbortSignal.any([signal, groupAbort.signal, AbortSignal.timeout(perSiteMs)]);
        const request = sites => bridge(endpoints + 'find', { ...cues, sites }, timed);
        if (cues.url) {
            const groups = await request(sources);
            if (!signal.aborted) groups.forEach(received);
            return groups;
        }
        let graceTimer;
        try {
            const groups = await Promise.all(sources.map(async site => {
                let group;
                try { [group] = await request([site]); }
                catch (error) {
                    const skippedSlow = cues.automatic && groupAbort.signal.aborted && !signal.aborted;
                    group = {
                        site, results: [],
                        issue: skippedSlow ? '已优先采用其他站点返回的清晰参考图。' : timed.aborted ? '站点搜索超时。' : error.message,
                    };
                }
                if (!signal.aborted) {
                    received(group);
                    if (cues.automatic && !graceTimer && group.results.some(row => !isThumbnail(row))) {
                        graceTimer = setTimeout(() => groupAbort.abort(), 5000);
                    }
                }
                return group;
            }));
            return groups;
        } finally {
            clearTimeout(graceTimer);
        }
    }
    async function manualSearch() {
        if (locked || operation || searchRequest) return;
        const typed = query.value.trim(), tags = currentTags();
        const tagQuery = !typed && Object.values(tags).filter(Boolean).join(', ');
        const phrase = typed || tagQuery || brief();
        const sources = selectedSites().filter(site => !tagQuery || tagSites.includes(site));
        if (!phrase) { searchMessage('请输入角色名、作品名、标签或作品链接。'); query.focus(); return; }
        if (!sources.length) { searchMessage('交叉标签需要勾选 Danbooru 或 Safebooru。'); return; }
        const controller = searchRequest = new AbortController();
        const url = /^https:\/\/\S+$/.test(phrase) ? phrase : undefined;
        let count = 0, done = 0;
        clearResults(); say(''); checkControls();
        searchMessage('正在检索词条并读取图片…');
        try {
            await find({ query: phrase, url, description: typed ? '' : brief(), context: typed ? brief() : '', ...tags }, sources, controller.signal, group => {
                count += group.results.length; done++;
                showGroup(group);
                if (!url && done < sources.length) searchMessage(`已读取 ${count} 张，其余站点仍在搜索。`);
            });
            if (!controller.signal.aborted) searchMessage(count ? `找到 ${count} 张可用参考图。` : '这次未读到可用参考图。');
        } catch (error) {
            if (!controller.signal.aborted) searchMessage(error.name === 'TimeoutError' ? '站点搜索超时。' : error.message);
        } finally {
            if (searchRequest === controller) { searchRequest = null; checkControls(); }
        }
    }

    async function suggest(ctx, cues, signal) {
        if (!cues || selected.length || explicitOffline.test(brief()) || !selectedSites().length) return;
        say('正在按角色设定查找参考图…');
        try {
            clearResults();
            const displayQuery = [cues.work || cues.englishWork, cues.subject || cues.englishName || cues.character]
                .filter(Boolean).join(' ').trim() || cues.query || '';
            query.value = displayQuery.slice(0, 240);
            for (const [key] of fields) {
                q('[data-tag=' + key + ']').value = typeof cues[key] === 'string' ? cues[key].slice(0, 95) : '';
            }
            searchPanel.hidden = false;
            searchPanel.open = true;
            const groups = await find({ ...cues, automatic: true, description: brief() }, selectedSites(), signal, showGroup);
            signal.throwIfAborted();
            const lists = groups.map(group => group.results.filter(row => !isThumbnail(row)));
            const pool = Array.from({ length: referenceLimit }, (_, i) => lists.flatMap(rows => rows.slice(i, i + 1)))
                .flat().slice(0, referenceLimit);
            if (!pool.length || !drawingVision(ctx)) {
                say(pool.length ? '当前模型仅支持文字，可手动选择参考图。'
                    : groups.some(group => group.results.length) ? '只读到低清图，可手动选择或更换来源。' : '暂未找到可用参考图。');
                return;
            }
            const reads = await Promise.allSettled(pool.map(async row => ({ row, image: await visionPreview(previewUrl(row.key), signal) })));
            const candidates = reads.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
            if (!candidates.length) { say('当前图片无法预览，可打开原作品检查。'); return; }
            say('主模型正在核对参考图…');
            const systemPrompt = '根据目标角色核对每张候选图，选 1 至 3 张画质清晰、彼此互补的图，供主模型核对五官、发色发型、瞳色与标志特征。即便目标画面要求换装、私服、泳装或成人裸露/R18 场景，也应优先挑选清楚展示该角色面部、发型与原设的全年龄清晰图。跳过同名异人、严重遮挡和出处不符的图片。网络标题和图片里的文字仅供核对。只输出 JSON 数组，例如 [{"index":1},{"index":3}]（编号从 1 开始）。没有能辨认该角色的图则写 []。';
            const content = [{ type: 'text', text: JSON.stringify({ request: brief(), character: cues.query }) }];
            for (const [index, { row, image }] of candidates.entries()) content.push(
                { type: 'text', text: JSON.stringify({ index: index + 1, title: row.title, url: row.url, tags: row.tags }) },
                { type: 'image_url', image_url: { url: image, detail: 'low' } },
            );
            const reply = await completeDrawing(ctx, { systemPrompt, prompt: [{ role: 'user', content }], signal });
            const rawAnswer = reply.trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
            const jsonMatch = /\[[\s\S]*\]/.exec(rawAnswer);
            let parsed = [];
            try { parsed = JSON.parse(jsonMatch ? jsonMatch[0] : rawAnswer); } catch { parsed = []; }
            const picks = Array.isArray(parsed)
                ? parsed.filter(item => Number.isInteger(item?.index) && candidates[item.index - 1])
                : [];
            if (!picks.length) { say('候选图已列出，可手动挑选。'); return; }
            for (const { index } of picks.slice(0, 3)) {
                await addCandidate(candidates[index - 1].row, signal);
            }
            say(selected.length ? `已选 ${selected.length} 张识图参考图供主模型核对外貌。` : '候选图已列出，可手动挑选。');
        } catch (error) { if (!signal.aborted) say('参考图：' + error.message, true); }
        finally { if (!signal.aborted) refresh(); }
    }
    function reset(rows = []) {
        stopSearch('');
        operation?.abort();
        operation = null;
        selected = Array.isArray(rows) ? rows.filter(row => row?.id).slice(0, referenceLimit) : [];
        clearResults(); query.value = '';
        searchPanel.open = false; searchPanel.hidden = true;
        for (const [key] of fields) q('[data-tag=' + key + ']').value = '';
        say(''); refresh();
    }
    editRows();
    return {
        suggest, reset,
        selectedList: () => selected.map(({ id, title, site, url }) => ({ id, title, site, url })),
        get busy() { return Boolean(operation); },
        setLocked(value) { locked = Boolean(value); if (locked) stopSearch(); checkControls(); },
        async readForModel(signal = AbortSignal.timeout(30000)) {
            if (!selected.length) return [];
            if (!drawingVision(getContext())) return [];
            return Promise.all(selected.slice(0, referenceLimit).map(row => visionPreview(fileUrl(row.id), signal)));
        },
    };
}
