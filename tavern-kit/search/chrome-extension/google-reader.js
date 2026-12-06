// Chrome injects this function into its own Google results tab.
export function readGoogleSearch() {
  const body = document.body?.innerText || '';
  if (location.pathname.startsWith('/sorry/') ||
    document.querySelector('#captcha-form, iframe[src*="recaptcha"]') ||
    /我们的系统检测到.*异常流量|unusual traffic from your computer network/i.test(body.slice(0, 1800))) return { challenge: true };
  const results = [], seen = new Set();
  const root = document.querySelector('#search') || document.querySelector('#rso');
  for (const title of root?.querySelectorAll('a[href] h3') || []) {
    const link = title.closest('a');
    const target = new URL(link.href, location.origin);
    const url = target.origin === location.origin
      ? target.pathname === '/url' ? target.searchParams.get('q') || target.searchParams.get('url') : null
      : target.href;
    if (!url || !/^https?:\/\//i.test(url) || seen.has(url) || !title.textContent.trim()) continue;
    seen.add(url);
    const card = link.closest('.MjjYud, .g, [data-snc]');
    const snippet = card?.querySelector('[data-sncf], .VwiC3b, .yXK7lf')?.textContent.trim() || '';
    results.push({ title: title.textContent.trim(), url, snippet });
    if (results.length === 6) break;
  }
  return { results, empty: !results.length && /did not match any documents|no results found|找不到和.*相符|没有找到相关结果/i.test(body) };
}
