// Fixed sites and canonical artwork/asset URL validation, shared by both typed client and canonical server.
export const referenceSites = {
  pixiv: { label: 'Pixiv', domain: 'pixiv.net', host: 'www.pixiv.net', focus: 'character illustration, official design, model sheet' },
  danbooru: { label: 'Danbooru', domain: 'danbooru.donmai.us', host: 'danbooru.donmai.us', focus: 'tagged character design or full-body reference' },
  safebooru: { label: 'Safebooru', domain: 'safebooru.org', host: 'safebooru.org', focus: 'general-audience character design or full-body reference' },
  artstation: { label: 'ArtStation', domain: 'artstation.com', host: 'www.artstation.com', focus: 'character turnaround, costume and weapon design, model sheet, process work' },
};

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
