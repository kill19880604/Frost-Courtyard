import fs from 'node:fs';

export function createHistoryCache() {
  const cache = new Map();
  return {
    read(file) {
      if (!fs.existsSync(file)) return [];
      const stat = fs.statSync(file), version = stat.mtimeMs + ':' + stat.size;
      if (cache.get(file)?.version === version) return cache.get(file).messages;
      const messages = JSON.parse(fs.readFileSync(file, 'utf8'));
      cache.set(file, { version, messages });
      if (cache.size > 30) cache.delete(cache.keys().next().value);
      return messages;
    },
    invalidate: file => cache.delete(file),
  };
}
export function historyPage(messages, params) {
  const total = messages.length;
  const number = (name, fallback) => params.has(name) ? Math.max(0, Math.min(total, Number(params.get(name)) || 0)) : fallback;
  const after = number('after', -1), end = after >= 0 ? Math.min(total, after + 100) : number('before', total);
  const start = after >= 0 ? after : Math.max(0, end - 100);
  return { messages: messages.slice(start, end), start, end, total, hasOlder: start > 0 };
}
