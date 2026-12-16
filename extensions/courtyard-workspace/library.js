import { recipeEngineName } from './media-profiles.js';
import { bridge, BRIDGE } from './bridge-client.js';
import { openConversation } from './conversation-navigation.js';
import { isMediaRemoved, mediaDeleteButton, mediaKey } from './media-management.js';

export function setupLibrary({ page, button, generate, openDrawing }) {
    page.body.innerHTML = '<form class="cw-library-filters"><input name="q" type="search" placeholder="搜索角色、会话或生成内容" aria-label="搜索素材"><select name="type" aria-label="素材类型"><option value="">所有素材</option><option value="image">图片</option><option value="audio">语音</option></select><select name="channel" aria-label="素材来源"><option value="">网页与 QQ</option><option value="web">网页聊天</option><option value="qq">QQ 会话</option></select><label>开始日期<input name="from" type="date"></label><label>结束日期<input name="to" type="date"></label></form><div class="cw-library-grid"></div><div class="cw-library-more"></div>';
    const form = page.body.querySelector('form'), grid = page.body.querySelector('.cw-library-grid');
    let next = null, total = 0, request = 0;
    const empty = '还没有符合条件的素材。生成图片或语音后会自动归档，也可同步原有聊天记录。';
    const safe = fn => async () => { try { await fn(); } catch (error) { page.tell(error.message, true); } };
    form.append(button('查找', 'images', () => form.requestSubmit()), button('同步历史素材', 'rotate', safe(() => load(true))));
    const more = button('加载更多', 'arrow-down', safe(() => load(false, true))); page.body.querySelector('.cw-library-more').append(more);
    async function openOrigin(item) {
        await openConversation(item);
    }
    function renderItem(item) {
        if (isMediaRemoved(item.channel, item.url)) return;
        const row = document.createElement('article'); row.className = 'cw-library-item'; row.dataset.mediaKey = mediaKey(item.channel, item.url);
        const url = BRIDGE + '/api/library/file?id=' + encodeURIComponent(item.id);
        let mediaWrap;
        if (item.type === 'image') {
            const img = document.createElement('img');
            img.crossOrigin = 'anonymous';
            img.src = url;
            img.loading = 'lazy';
            img.alt = '生成图片';
            img.addEventListener('error', () => { img.alt = '素材文件暂不可用，请同步历史后重试'; });
            mediaWrap = img;
        } else {
            const stage = document.createElement('div');
            stage.className = 'cw-library-audio-stage';
            const badge = document.createElement('span');
            badge.className = 'cw-library-audio-badge';
            badge.textContent = (item.recipe?.voice || '本机音色') + ' · ' + (item.recipe?.mode === 'quality' ? '高质量' : '快速');
            const wave = document.createElement('div');
            wave.className = 'cw-library-waveform';
            wave.setAttribute('aria-hidden', 'true');
            wave.innerHTML = '<span></span><span></span><span></span><span></span><span></span><span></span><span></span><span></span><span></span><span></span><span></span><span></span>';
            const audio = document.createElement('audio');
            audio.crossOrigin = 'anonymous';
            audio.src = url;
            audio.controls = true;
            audio.preload = 'none';
            stage.append(badge, wave, audio);
            mediaWrap = stage;
        }
        const title = document.createElement('h3'); title.textContent = item.origin?.name || '生成素材';
        const date = document.createElement('p'); date.className = 'cw-library-meta'; date.textContent = (item.channel === 'qq' ? 'QQ' : '网页') + ' · ' + new Date(item.created).toLocaleString('zh-CN');
        const details = document.createElement('details'), summary = document.createElement('summary'); summary.textContent = '文字来源与参数';
        const resolvedEngine = item.recipe ? recipeEngineName(item.recipe) : '';
        const sourceText = item.type === 'image' && item.title === 'Anima 配图' && item.recipe?.engine && !String(item.recipe.engine).startsWith('anima')
            ? `${resolvedEngine} 配图`
            : (item.title || '原记录未保存提示词。');
        const source = document.createElement('p'); source.textContent = sourceText;
        details.append(summary, source);
        if (item.recipe) {
            const parameters = document.createElement('dl'); parameters.className = 'cw-media-parameters'; const r = item.recipe;
            const engineName = resolvedEngine;
            const values = item.type === 'image' ? [['档位', engineName], ['尺寸', r.width && r.height ? r.width + ' × ' + r.height : '未记录'], ['步数', r.steps], ['CFG', r.cfg], ['随机种子', r.seed]] : [['音色', r.voice || '未记录'], ['档位', r.mode === 'quality' ? '高质量' : '快速'], ['语速', (r.speed || 1) + ' 倍']];
            for (const [label, value] of values) if (value !== undefined) { const term = document.createElement('dt'), description = document.createElement('dd'); term.textContent = label; description.textContent = value; parameters.append(term, description); }
            const raw = document.createElement('details'), rawSummary = document.createElement('summary'), json = document.createElement('pre'); rawSummary.textContent = '完整参数'; json.textContent = JSON.stringify(r, null, 2); raw.append(rawSummary, json); details.append(parameters, raw);
        } else { const missing = document.createElement('p'); missing.textContent = '历史素材未记录完整生成参数。'; details.append(missing); }
        const actions = document.createElement('div'); actions.className = 'cw-inline-actions';
        const download = document.createElement('a'); download.href = url; download.download = item.url.split('/').at(-1); download.target = '_blank'; download.rel = 'noopener'; download.referrerPolicy = 'origin'; download.className = 'cw-button cw-secondary'; download.textContent = '打开原文件';
        actions.append(button('定位原会话', 'arrow-right', safe(() => openOrigin(item))), download);
        if (item.channel === 'web' && item.recipe) actions.append(button('再次生成', item.type === 'image' ? 'image' : 'volume-2', safe(async () => {
            await openOrigin(item);
            if (item.recipe.engine || ['mossyume', 'anima-3.8b', 'anima-aesthetic', 'anima-turbo', 'krea2-turbo', 'krea2-raw'].includes(item.recipe.workflow)) openDrawing(item.recipe);
            else if (item.type === 'image') await generate({ request: { mode: item.recipe.mode, recipe: item.recipe } });
            else document.dispatchEvent(new CustomEvent('cw:repeat-voice', { detail: item.recipe }));
        })));
        if (item.channel === 'qq' && item.recipe) actions.append(button('本机重新生成', item.type === 'image' ? 'image' : 'volume-2', safe(async () => {
            await bridge('/api/regenerate', { id: item.id }); page.tell('已加入生成队列。');
        })));
        if (!item.source || item.source === 'generated') actions.append(mediaDeleteButton(button, item, {
            onDeleted: () => (grid.querySelector('.cw-media-delete') || form.elements.q).focus({ preventScroll: true }),
            onError: error => page.tell(error, true),
        }));
        row.append(mediaWrap, title, date, actions, details); grid.append(row);
    }
    async function load(refresh = false, append = false) {
        const current = ++request, params = new URLSearchParams(new FormData(form));
        if (refresh) params.set('refresh', '1'); if (append && next !== null) params.set('offset', next);
        more.disabled = true; page.tell('正在读取本机素材…');
        try {
            const result = await bridge('/api/library?' + params, undefined, AbortSignal.timeout(60000)); if (request !== current) return;
            if (!append) grid.replaceChildren(); next = result.next; total = result.total;
            for (const item of result.items) renderItem(item);
            if (!total) grid.textContent = empty;
            more.hidden = next === null; page.tell('共 ' + total + ' 份素材。');
        } finally { if (current === request) more.disabled = false; }
    }
    form.addEventListener('submit', event => { event.preventDefault(); void safe(() => load())(); });
    form.addEventListener('change', event => {
        if (event.target.matches('select, input[type="date"]')) void safe(() => load())();
    });
    document.addEventListener('cw:media-removed', ({ detail }) => {
        const rows = [...grid.children].filter(row => detail.includes(row.dataset.mediaKey));
        for (const row of rows) row.remove();
        if (page.root.hidden || !rows.length) return;
        if (more.disabled) return void safe(async () => {
            await load();
            page.tell('已删除本机素材。');
        })();
        total -= rows.length;
        if (next !== null) next -= rows.length;
        if (!total) grid.textContent = empty;
        page.tell('已删除本机素材，当前共 ' + total + ' 份。');
    });
    return () => load();
}
