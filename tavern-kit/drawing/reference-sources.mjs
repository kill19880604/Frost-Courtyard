import { createRequire } from 'node:module';
import { matchesArtworkTitle, planReferenceQuery, rankReferenceTags, toTag } from './reference-query.mjs';

const require = createRequire(new URL('../../SillyTavern/package.json', import.meta.url));
export const referenceSites = {
  pixiv: { label: 'Pixiv', domain: 'pixiv.net', host: 'www.pixiv.net', focus: 'character illustration, official design, model sheet' },
  danbooru: { label: 'Danbooru', domain: 'danbooru.donmai.us', host: 'danbooru.donmai.us', focus: 'tagged character design or full-body reference' },
  safebooru: { label: 'Safebooru', domain: 'safebooru.org', host: 'safebooru.org', focus: 'general-audience character design or full-body reference' },
  artstation: { label: 'ArtStation', domain: 'artstation.com', host: 'www.artstation.com', focus: 'character turnaround, costume and weapon design, model sheet, process work' },
};

const booru = site => site === 'danbooru' || site === 'safebooru';
const unique = values => [...new Set(values.filter(Boolean))];

function secureUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port) return url;
  } catch {}
}

export function artwork(site, value) {
  const url = secureUrl(value);
  if (!url) return;
  const host = url.hostname, route = url.pathname;
  let id, publicHost = referenceSites[site]?.host;
  if (site === 'pixiv' && /^(?:www\.)?pixiv\.net$/.test(host)) id = /\/artworks\/(\d+)\/?$/.exec(route)?.[1];
  if (site === 'danbooru' && host === publicHost) id = /^\/posts\/(\d+)\/?$/.exec(route)?.[1];
  if (site === 'safebooru' && host === publicHost && url.searchParams.get('page') === 'post' && url.searchParams.get('s') === 'view') {
    id = /^\d+$/.test(url.searchParams.get('id') || '') ? url.searchParams.get('id') : undefined;
  }
  if (site === 'artstation' && /^(?:[a-z0-9-]+\.)?artstation\.com$/.test(host)) id = /^\/(?:artwork|projects)\/([a-z0-9_-]+)\/?$/i.exec(route)?.[1];
  if (!id) return;
  const canonical = site === 'safebooru' ? 'index.php?page=post&s=view&id=' + id
    : (site === 'danbooru' ? 'posts/' : site === 'pixiv' ? 'artworks/' : 'artwork/') + id;
  return { id, url: 'https://' + publicHost + '/' + canonical };
}

export function referenceAsset(site, value) {
  const url = secureUrl(value);
  if (!url) return;
  const allow = {
    pixiv: /^(?:i|i-f)\.pximg\.net$/,
    danbooru: /^(?:cdn|danbooru)\.donmai\.us$/,
    safebooru: /^(?:img\.)?safebooru\.org$/,
    artstation: /^(?:cdn[a-z0-9]*|media-assets)\.artstation\.com$/,
  };
  if (allow[site]?.test(url.hostname) && /\.(?:png|jpe?g|webp)$/i.test(url.pathname)) return url.href;
}

export function nativeReferenceSearch(site, query, tags = []) {
  const value = encodeURIComponent(query);
  if (site === 'pixiv') return 'https://www.pixiv.net/tags/' + value + '/artworks';
  if (site === 'artstation') return 'https://www.artstation.com/search?sort_by=relevance&query=' + value;
  const filters = tags.length ? tags.join(' ') : toTag(query);
  if (site === 'danbooru') return 'https://danbooru.donmai.us/posts?tags=' + encodeURIComponent(filters + ' rating:g');
  return 'https://safebooru.org/index.php?page=post&s=list&tags=' + encodeURIComponent(filters);
}

function booruInfo(site, row) {
  const id = String(row.id || '');
  if (!/^\d+$/.test(id)) return;
  if (!['g', 's', 'safe', 'general'].includes(row.rating)) return;
  const tags = String(row.tag_string || row.tags || '').split(/\s+/).filter(Boolean);
  const url = site === 'danbooru' ? 'https://danbooru.donmai.us/posts/' + id : 'https://safebooru.org/index.php?page=post&s=view&id=' + id;
  const absolute = (value, base) => value ? new URL(value, base).href : undefined;
  const original = site === 'safebooru' && row.image ? 'https://safebooru.org/images/' + row.directory + '/' + row.image : undefined;
  const file = absolute(row.large_file_url || row.file_url, url) || original;
  const size = type => row.media_asset?.variants?.find(variant => variant.type === type)?.url;
  const variants = [size('720x720'), size('sample'), row.sample_url, file, original, row.file_url, size('360x360'), row.preview_file_url]
    .map(value => absolute(value, url)).filter(Boolean);
  const preview = variants[0];
  const artist = row.tag_string_artist || '';
  const characters = String(row.tag_string_character || '').split(/\s+/).filter(Boolean);
  const title = [characters[0], artist].filter(Boolean).join(' · ').replaceAll('_', ' ') || referenceSites[site].label + ' #' + id;
  return { title, url, file, preview, variants, tags, characters, artist };
}

function normalizeCandidate(site, item) {
  const source = artwork(site, item.url);
  const variants = unique([...(item.variants || []), item.file, item.preview].map(url => referenceAsset(site, url)).filter(Boolean));
  if (!source || !variants.length) return;
  const tags = (Array.isArray(item.tags) ? item.tags : []).filter(tag => typeof tag === 'string').map(toTag).slice(0, 160);
  if (tags.some(tag => /^(?:rating:[eq]|rating:explicit|rating:questionable|r-18g?)$/.test(tag))) return;
  return {
    site, url: source.url, file: referenceAsset(site, item.file) || variants[0], preview: variants[0], variants,
    title: String(item.title || referenceSites[site].label).slice(0, 180), artist: String(item.artist || '').slice(0, 120),
    tags, characters: item.characters, thumbnailOnly: item.thumbnailOnly === true,
  };
}

const ENTITY_STOP = new Set([
  'wiki', 'fandom', 'danbooru', 'safebooru', 'pixiv', 'artstation', 'zerochan', 'hoyowiki', 'prydwen', 'game8', 'bilibili', 'moegirl',
  'official', 'character', 'characters', 'profile', 'agent', 'operator', 'guide', 'build', 'art', 'artwork', 'portrait', 'design', 'sheet',
  'gallery', 'images', 'image', 'illustration', 'anime', 'game', 'play', 'news', 'home', 'category', 'tags', 'posts', 'list', 'full', 'body',
  'zenless', 'zone', 'zero', 'genshin', 'impact', 'honkai', 'star', 'rail', 'arknights', 'endfield', 'wuthering', 'waves', 'blue', 'archive',
  'azur', 'lane', 'nikke', 'snowbreak', 'fate', 'grand', 'order', 'punishing', 'gray', 'raven', 'reverse', 'girls', 'frontline', 'hoyoverse',
]);
const CJK_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const KANA_RE = /[\p{Script=Katakana}\p{Script=Hiragana}][\p{Script=Katakana}\p{Script=Hiragana}ー・]{1,20}/gu;

function extractEntityHints(results = [], workKeys = []) {
  const directTags = [], englishNames = [], japaneseNames = [];
  for (const row of results) {
    const href = String(row.url || '');
    try {
      const parsed = new URL(href);
      if (parsed.hostname === 'danbooru.donmai.us') {
        const wikiTag = /^\/wiki_pages\/([^/?#]+)/.exec(parsed.pathname)?.[1];
        if (wikiTag) directTags.push(decodeURIComponent(wikiTag).toLowerCase());
        const queryTag = parsed.searchParams.get('tags')?.trim().split(/\s+/)[0];
        if (queryTag && !queryTag.includes(':')) directTags.push(queryTag.toLowerCase());
      }
      if (parsed.hostname.endsWith('fandom.com')) {
        const page = /^\/wiki\/([^/?#]+)/.exec(parsed.pathname)?.[1];
        if (page && !page.includes(':')) englishNames.push(decodeURIComponent(page).replaceAll('_', ' '));
      }
    } catch {}
    const text = `${row.title || ''}\n${String(row.snippet || '').slice(0, 700)}`;
    for (const match of text.matchAll(/\b([A-Z][a-zA-Z'-]{1,18}(?:\s+[A-Z][a-zA-Z'-]{1,18}){0,2})\b/g)) {
      const candidate = match[1].trim();
      const words = candidate.toLowerCase().split(/\s+/);
      if (words.every(word => ENTITY_STOP.has(word))) continue;
      if (words.some(word => ENTITY_STOP.has(word))) continue;
      const key = candidate.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (key.length < 3 || workKeys.includes(key)) continue;
      englishNames.push(candidate);
    }
    for (const match of text.matchAll(KANA_RE)) japaneseNames.push(match[0]);
  }
  return {
    directTags: unique(directTags).slice(0, 5),
    englishNames: unique(englishNames).slice(0, 6),
    japaneseName: unique(japaneseNames)[0] || '',
  };
}

export function createReferenceSources({ search, fetcher = fetch }) {
  const tagSearches = new Map();
  const entityCache = new Map();
  async function fetchPage(url, signal, { json = false, referer, timeout = 6500 } = {}) {
    const res = await fetcher(url, { redirect: 'manual', signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
      headers: { Accept: json ? 'application/json' : 'text/html,application/xhtml+xml',
        'User-Agent': 'CourtyardTavern/1.0 (local drawing reference finder)', ...(referer && { Referer: referer }) } });
    if (!res.ok) throw Error('网站返回 HTTP ' + res.status);
    if (Number(res.headers.get('content-length')) > 4_000_000) throw Error('站点页面过大。');
    const body = await res.text();
    if (!json) return body;
    if (!body.trim()) return null;
    try { return JSON.parse(body); }
    catch { throw Error('网站返回的结果格式无法读取。'); }
  }
  function tagRows(endpoint, params) {
    const url = 'https://danbooru.donmai.us/' + endpoint + '.json?' + new URLSearchParams({ ...params, limit: '6' });
    const old = tagSearches.get(url);
    if (old && old.expires > Date.now()) return old.rows;
    if (tagSearches.size >= 80) tagSearches.delete(tagSearches.keys().next().value);
    const rows = fetchPage(url, AbortSignal.timeout(8500), { json: true, timeout: 8500 })
      .then(result => Array.isArray(result) ? result : [])
      .catch(error => { tagSearches.delete(url); throw error; });
    tagSearches.set(url, { rows, expires: Date.now() + 15 * 60000 });
    return rows;
  }
  async function characterTags(key) {
    const params = { 'search[category]': '4', 'search[order]': 'count' };
    const rows = await Promise.allSettled([key, key + '_(*)'].map(name =>
      tagRows('tags', { ...params, 'search[name_matches]': name })));
    if (rows.every(row => row.status === 'rejected')) throw rows[0].reason;
    return rows.flatMap(row => row.status === 'fulfilled' ? row.value : [])
      .map(row => row.name).filter(name => typeof name === 'string');
  }
  const aliases = name => tagRows('wiki_pages', { 'search[other_names_match]': name });

  async function resolveEntityViaExa(input, plan, signal) {
    if (typeof search?.exa?.search !== 'function') return null;
    const subjectText = plan.clean || input.subject || plan.query;
    if (!subjectText) return null;
    const cacheKey = `${plan.work || plan.englishWork || ''}|${subjectText}`.toLowerCase();
    const cached = entityCache.get(cacheKey);
    if (cached && cached.expires > Date.now()) return cached.value;
    const lookupQuery = unique([plan.work, plan.englishWork, subjectText, 'official English name character Danbooru wiki']).join(' ').slice(0, 180);
    try {
      const found = await search.exa.search(lookupQuery, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
        purpose: 'character-appearance',
      });
      const hints = extractEntityHints(found?.results || [], plan.workKeys || []);
      let resolvedTag = '';
      for (const directTag of hints.directTags) {
        const verified = await characterTags(directTag.replace(/_\([^)]*\)$/, '')).catch(() => []);
        if (verified.includes(directTag)) { resolvedTag = directTag; break; }
      }
      if (!resolvedTag) {
        for (const name of hints.englishNames.slice(0, 4)) {
          const key = toTag(name);
          const variants = (await characterTags(key).catch(() => [])).filter(tag => tag === key || tag.startsWith(key + '_('));
          if (!variants.length) continue;
          const workMatch = (plan.workKeys || []).length && variants.find(tag => {
            const q = /_\(([^)]+)\)$/.exec(tag)?.[1]?.toLowerCase().replace(/[^a-z0-9]/g, '') || '';
            return q && plan.workKeys.some(wk => wk.includes(q) || q.includes(wk));
          });
          resolvedTag = workMatch || variants.find(tag => tag === key) || (variants.length === 1 ? variants[0] : '');
          if (resolvedTag) break;
        }
      }
      const value = (resolvedTag || hints.englishNames[0] || hints.japaneseName) ? {
        ...(resolvedTag && { character: resolvedTag }),
        ...(hints.englishNames[0] && { englishName: hints.englishNames[0] }),
        ...(hints.japaneseName && { japaneseName: hints.japaneseName }),
        ...(hints.englishNames.length > 1 && { aliases: hints.englishNames }),
      } : null;
      if (entityCache.size >= 80) entityCache.delete(entityCache.keys().next().value);
      entityCache.set(cacheKey, { value, expires: Date.now() + 15 * 60000 });
      return value;
    } catch {
      signal.throwIfAborted();
      return null;
    }
  }

  async function booruPosts(site, requested, signal, id, rating = 'rating:g') {
    const filter = id ? 'id:' + id : requested.slice(0, 2).join(' ');
    const danbooruTags = id ? filter : filter + ' ' + rating;
    const url = site === 'danbooru'
      ? 'https://danbooru.donmai.us/posts.json?' + new URLSearchParams({ tags: danbooruTags, limit: id ? '1' : '60' })
      : 'https://safebooru.org/index.php?' + new URLSearchParams({ page: 'dapi', s: 'post', q: 'index', json: '1',
        ...(id ? { id } : { tags: requested.join(' '), limit: '60' }) });
    const data = await fetchPage(url, signal, { json: true, timeout: 8500 });
    const posts = Array.isArray(data) ? data : data?.post || [];
    return posts.map(row => booruInfo(site, row)).filter(Boolean);
  }
  async function taggedWorks(site, plan, signal) {
    const hard = plan.tags, soft = plan.preferred.filter(tag => !hard.includes(tag));
    const pick = hard.length < 2 ? unique([...hard, soft[0]]) : hard;
    const fallback = hard.length > 2 && site === 'danbooru' ? [hard[0], hard.at(-1)] : hard;
    const out = new Map();
    const queries = unique([pick, fallback].map(tags => (site === 'danbooru' ? tags.slice(0, 2) : tags).join(' '))).filter(Boolean);
    const used = [];
    let failure, responded = false;
    async function runPass(rating) {
      for (const terms of queries) {
        if (rating === 'rating:g') used.push(terms);
        try {
          const rows = await booruPosts(site, terms.split(' '), signal, undefined, rating);
          responded = true;
          for (const row of rows) if (hard.every(tag => row.tags.includes(tag))) out.set(row.url, row);
        } catch (error) { signal.throwIfAborted(); failure = error; }
        if (out.size >= 8) break;
      }
    }
    await runPass('rating:g');
    if (site === 'danbooru' && !out.size) {
      await runPass('rating:s');
    }
    if (!out.size && failure && !responded) throw failure;
    return { rows: rankReferenceTags([...out.values()], plan), used };
  }
  async function inspectArtwork(site, page, signal, title) {
    if (booru(site)) return booruPosts(site, [], signal, page.id);
    if (site === 'artstation') {
      const project = await fetchPage('https://www.artstation.com/projects/' + page.id + '.json', signal, { json: true }).catch(() => null);
      if (Array.isArray(project?.assets)) return project.assets.flatMap(asset => asset.image_url ? [{
        url: page.url, title: unique([project.title, asset.title].filter(Boolean)).join(' · ') || title,
        artist: project.user?.full_name, file: asset.image_url,
        preview: asset.image_url,
      }] : []).slice(0, 6);
    }
    const html = await fetchPage(page.url, signal);
    const $ = require('cheerio').load(html);
    const meta = name => $('meta[property="' + name + '"]').attr('content');
    if (/R-18|NSFW/i.test(meta('og:title') || '')) return [];
    const file = meta('og:image');
    return file ? [{ url: page.url, title: meta('og:title') || title, file, preview: file, thumbnailOnly: site === 'artstation' }] : [];
  }
  async function discover(site, input, signal, shared = {}) {
    const spec = referenceSites[site];
    const direct = input.url ? artwork(site, input.url) : null;
    let plan = direct ? null : await planReferenceQuery(input, { aliases, characterTags }, signal);
    if (!direct && !plan.character && (plan.unresolved || (CJK_RE.test(plan.query) && !plan.tags.length)) && typeof search?.exa?.search === 'function') {
      shared.resolved ??= resolveEntityViaExa(input, plan, signal);
      const resolved = await shared.resolved;
      if (resolved) plan = await planReferenceQuery({ ...input, ...resolved }, { aliases, characterTags }, signal);
    }
    const query = direct ? spec.label : booru(site) ? plan.tags.join(' ') : site === 'pixiv' ? plan.pixiv : plan.artTerms[0];
    let native = direct?.url || nativeReferenceSearch(site, query || input.query, plan?.tags);
    if (booru(site) && !direct && (plan.invalid.length || !query && (plan.unresolved || !plan.preferred.length))) {
      return { site, provider: '站点公开接口', native, terms: query, results: [], issue: plan.invalid.length
        ? '未识别交叉标签中的' + plan.invalid.join('、') + '。请填写该图站的标签。'
        : (plan.lookupIssue || '未找到对应标签。') + '可补全作品和角色名，或填写站点的角色标签。' };
    }
    let rows = [], sourceError = '', tried = [];
    try {
      if (direct) rows = await inspectArtwork(site, direct, signal, spec.label);
      else if (booru(site)) ({ rows, used: tried } = await taggedWorks(site, plan, signal));
      else {
        const exaTerms = site === 'artstation'
          ? unique([query, plan.englishWork || plan.work])
          : unique([query, plan.names[0], plan.work, plan.englishWork]);
        const found = await search.exa.search(
          (exaTerms.filter(Boolean).join(' ') +
            ' site:' + spec.domain + ' ' + spec.focus).slice(0, 240),
          { signal: AbortSignal.any([signal, AbortSignal.timeout(input.automatic ? 8000 : 13000)]), purpose: 'drawing-reference' });
        const samples = found.results.map(result => ({ page: artwork(site, result.url), title: result.title }))
          .filter(result => result.page).slice(0, 3);
        const raw = await Promise.allSettled(samples.map(row => inspectArtwork(site, row.page, signal, row.title)));
        rows = raw.flatMap(result => result.status === 'fulfilled' ? result.value : []);
      }
    } catch (error) { signal.throwIfAborted(); sourceError = error.message; }
    const clean = items => items.map(item => normalizeCandidate(site, item)).filter(row => row &&
      (direct || (booru(site) ? plan.tags.every(tag => row.tags.includes(tag))
        : site !== 'artstation' || matchesArtworkTitle(row.title, plan))));
    let results = clean(rows), provider = booru(site) ? '站点公开接口' : direct ? '站点公开页面' : 'Exa';
    const incomplete = !booru(site) || sourceError || (site === 'danbooru' && !direct && plan.tags.length > 2);
    let terms = direct?.url || tried.join(' ｜ ') || query || plan?.preferred?.[0] || '';
    if (!results.length && incomplete && input.chrome !== false) {
      provider = 'Chrome';
      const attempts = !direct && site === 'artstation' ? (input.automatic ? plan.artTerms.slice(0, 1) : plan.artTerms) : [query || input.query];
      for (const n of attempts) {
        terms = direct?.url || n;
        native = direct?.url || nativeReferenceSearch(site, n, plan?.tags);
        try {
          const response = await search.chrome.search(n || spec.label, signal, { url: native, referenceSite: site });
          results = clean(response.results);
          if (site === 'artstation' && !direct && results.length) {
            const time = AbortSignal.any([signal, AbortSignal.timeout(7400)]);
            const covers = [...new Map(results.map(row => [row.url, { ...row, thumbnailOnly: true }])).values()];
            const expanded = await Promise.all(covers.slice(0, 3).map(async row => {
              try {
                const assets = clean(await inspectArtwork(site, artwork(site, row.url), time, row.title))
                  .filter(asset => !asset.thumbnailOnly);
                if (assets.length) return assets.slice(0, 3);
              } catch { signal.throwIfAborted(); }
              return [row];
            }));
            if (search.chrome.connected && search.chrome.access?.artstation) {
              const browserTime = AbortSignal.any([signal, AbortSignal.timeout(15500)]);
              for (const [index, row] of covers.slice(0, 2).entries()) {
                if (browserTime.aborted) break;
                if (expanded[index].some(asset => !asset.thumbnailOnly)) continue;
                try {
                  const project = await search.chrome.search(row.title, browserTime, { url: row.url, referenceSite: site });
                  const assets = clean(project.results).filter(asset => asset.url === row.url && asset.file !== row.file);
                  if (assets.length) expanded[index] = assets.slice(0, 3);
                } catch { signal.throwIfAborted(); }
              }
            }
            results = [...Array.from({ length: 3 }, (_, index) => expanded.flatMap(group => group.slice(index, index + 1))).flat(),
              ...covers.slice(3)];
          }
          sourceError = '';
          if (results.length) break;
        } catch (error) {
          signal.throwIfAborted();
          sourceError = error.message;
          if (!/未找到|没有找到/.test(sourceError)) break;
        }
      }
    }
    return { site, provider, native, terms, results: [...new Map(results.map(row => [row.file, row])).values()].slice(0, 10),
      issue: results.length ? '' : sourceError || '未找到匹配作品。可调整词条或粘贴作品链接。' };
  }
  async function find(input, signal) {
    const query = String(input.query || '').trim().slice(0, 180);
    const sites = unique(Array.isArray(input.sites) ? input.sites.filter(site => Object.hasOwn(referenceSites, site)) : Object.keys(referenceSites));
    if (!query && !input.url) throw Error('请填写参考图搜索词或作品链接。');
    const selected = input.url ? sites.filter(site => artwork(site, input.url)) : sites;
    if (!selected.length) throw Error('请选择来源，或粘贴支持的网站作品链接。');
    const shared = {};
    return Promise.all(selected.map(site => discover(site, { ...input, query: query || referenceSites[site].label }, signal, shared)));
  }
  return { find };
}
