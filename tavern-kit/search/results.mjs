// Pure result normalization shared by Exa and Chrome; no browser/server dependency.
export function cleanResults(items, snippetLength = 1200) {
  const seen = new Set();
  return (Array.isArray(items) ? items : []).flatMap(item => {
    try {
      const url = new URL(item.url);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || seen.has(url.href)) return [];
      seen.add(url.href);
      const title = String(item.title || '').trim().slice(0, 240);
      return title ? [{ title, url: url.href, snippet: String(item.snippet || '').trim().slice(0, snippetLength) }] : [];
    } catch { return []; }
  }).slice(0, 6);
}
