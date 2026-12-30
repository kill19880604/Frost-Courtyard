// Shared index filters only; no filesystem, network or private account lookup.
export function queryMediaRecords(records,params){
    const query = (params.get('q') || '').toLocaleLowerCase();
    const type = params.get('type');
    const channel = params.get('channel');
    const character = (params.get('character') || '').toLocaleLowerCase();
    const model = (params.get('model') || '').toLocaleLowerCase();
    const tag = (params.get('tag') || '').toLocaleLowerCase();
    const from = Date.parse((params.get('from') || '') + 'T00:00:00') || 0;
    const to = Date.parse((params.get('to') || '') + 'T23:59:59.999') || Infinity;
    const allVisible = records.filter(m => !m.origin?.diagnostic);
    const facets = {
      characters: [...new Set(allVisible.map(m => m.origin?.name).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN')),
      models: [...new Set(allVisible.map(m => String(m.recipe?.engine || m.recipe?.workflow || m.recipe?.voice || '')).filter(Boolean))].sort(),
      tags: [...new Set(allVisible.flatMap(m => Array.isArray(m.tags) ? m.tags : []))].sort((a, b) => a.localeCompare(b, 'zh-CN')),
    };
    const items = allVisible.filter(m => {
      if (m.created < from || m.created > to) return false;
      if (type && m.type !== type) return false;
      if (channel && m.channel !== channel) return false;
      if (character && String(m.origin?.name || '').toLocaleLowerCase() !== character) return false;
      if (model && String(m.recipe?.engine || m.recipe?.workflow || m.recipe?.voice || '').toLocaleLowerCase() !== model) return false;
      if (tag && !(Array.isArray(m.tags) && m.tags.some(t => t.toLocaleLowerCase() === tag))) return false;
      if (query && ![m.title, m.origin?.name, m.origin?.chatId, ...(m.tags || [])].join(' ').toLocaleLowerCase().includes(query)) return false;
      return true;
    }).sort((a, b) => b.created - a.created);
    const offset = Math.max(0, Number(params.get('offset')) || 0);
    return { items: items.slice(offset, offset + 40), total: items.length, next: offset + 40 < items.length ? offset + 40 : null, facets };
}
