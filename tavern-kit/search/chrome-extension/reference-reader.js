// This function is serialized by chrome.scripting and runs only in the authorized site tab.
export function readReferencePage(site) {
  if (!document.body) return { results: [] };
  const body = document.body.innerText.slice(0, 1700);
  if (document.querySelector('#b_captcha, #captcha, iframe[src*="captcha"]') || /验证您是真人|Verify you are human|请完成.*验证/i.test(body)) return { challenge: true };
  const path = location.pathname + location.search;
  if (location.hostname === 'accounts.pixiv.net' || /\/(?:log-?in|sign-?in|sign_in)(?:[/?]|$)/i.test(path)) return { login: true };
  const imageUrl = image => image?.currentSrc || image?.src || image?.getAttribute('data-src');
  const artMedia = url => /\/assets\/(?:images|covers)\//.test(url || '');
  const meta = name => document.querySelector('meta[property="' + name + '"]')?.content;
  const post = site === 'pixiv' ? /\/artworks\/\d+/ : site === 'danbooru' ? /\/posts\/\d+/ : site === 'artstation'
    ? /\/artwork\/[\w-]+/ : /\bpage=post.*\bs=view.*\bid=\d+/;
  const candidates = new Map();
  const add = (url, file, title, tags = [], preview = file, artist = '') => {
    if (!file || !/^https:\/\//i.test(file) || /\bR-18G?\b|\bNSFW\b/i.test(title || '')) return;
    if (site === 'artstation' && !artMedia(file)) return;
    candidates.set(file, { url, file, preview, title: title || document.title, tags, artist });
  };
  if (post.test(path)) {
    const tagRoot = document.querySelector('#tag-list, #tag-sidebar, .tag-list');
    const tags = [...(tagRoot?.querySelectorAll('a.search-tag, li[class*="tag-type"] a, li[data-tag-name]') || [])]
      .map(el => el.dataset.tagName || el.textContent.trim()).filter(Boolean);
    if (site === 'danbooru') {
      const rating = document.querySelector('[data-rating]')?.dataset.rating;
      if (rating && rating !== 'g') return { results: [], empty: true };
    }
    if (site === 'artstation') {
      for (const img of document.querySelectorAll('main img, .asset-image img, .project-asset img')) {
        add(location.href, imageUrl(img), img.alt || meta('og:title'), tags);
      }
    }
    const img = document.querySelector('#image, [id="image-container"] img, main figure img, main [data-testid="illust-image"] img');
    add(location.href, imageUrl(img) || meta('og:image'), meta('og:title'), tags);
  } else {
    for (const link of document.querySelectorAll('a[href]')) {
      if (!post.test(link.href)) continue;
      const image = site === 'artstation'
        ? link.querySelector('.gallery-grid-background-image') || [...link.querySelectorAll('img')].find(img => artMedia(imageUrl(img)))
        : link.querySelector('img');
      if (!image || (image.naturalWidth && image.naturalWidth < 64)) continue;
      const card = link.closest('article, .post-preview, .thumb');
      const data = card?.dataset || {};
      if (site === 'danbooru' && data.rating && data.rating !== 'g') continue;
      const tagText = data.tags || image.getAttribute('title') || image.alt || '';
      const tags = (site === 'danbooru' || site === 'safebooru') ? tagText.split(/\s+/).filter(Boolean) : [];
      const artist = site === 'artstation' ? link.querySelector('.gallery-grid-name > span')?.textContent.trim() : '';
      add(link.href, data.fileUrl || imageUrl(image), image.alt || link.title, tags, imageUrl(image), artist);
      if (candidates.size >= 8) break;
    }
  }
  if (!candidates.size && site !== 'artstation' && [...document.querySelectorAll('input[type="password"]')].some(input =>
    input.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))) return { login: true };
  return { ready: true, results: [...candidates.values()].slice(0, 8),
    empty: !candidates.size && /找不到相关|没有结果|No artwork found|No results found|No posts found|作品が見つかりません/i.test(body) };
}

export async function readReferenceAsset(url, signal) {
  const limit = 6 * 1024 * 1024;
  const response = await fetch(url, { credentials: 'include', redirect: 'error', signal });
  if (!response.ok) throw Error('Chrome 图片读取返回 HTTP ' + response.status);
  const type = response.headers.get('content-type')?.split(';')[0];
  if (!/^image\/(?:png|jpeg|webp)$/.test(type || '')) throw Error('这个地址没有返回可用图片。');
  if (Number(response.headers.get('content-length')) > limit) throw Error('参考图超过 6 MiB。');
  let size = 0, binary = '';
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw Error('参考图超过 6 MiB。');
    for (let offset = 0; offset < chunk.length; offset += 8192) binary += String.fromCharCode(...chunk.subarray(offset, offset + 8192));
  }
  return 'data:' + type + ';base64,' + btoa(binary);
}
