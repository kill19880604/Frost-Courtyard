// Zero-dependency CJK bigram + Latin word Okapi BM25 recall for workspace memories.

export const OWNER_MEMORY_SCOPE = '["owner","default","shared"]';

const CJK_RUN = /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]+/g;
const WORD_RUN = /[a-z0-9_]{2,}/g;

export function tokenizeBM25(text) {
  const value = String(text || '').toLocaleLowerCase();
  if (!value.trim()) return [];
  const tokens = [];
  for (const match of value.matchAll(WORD_RUN)) {
    tokens.push(match[0]);
  }
  for (const match of value.matchAll(CJK_RUN)) {
    const chars = [...match[0]];
    for (let i = 0; i < chars.length; i++) {
      tokens.push(chars[i]);
      if (i + 1 < chars.length) tokens.push(chars[i] + chars[i + 1]);
    }
  }
  return tokens;
}

export function recallFacts(facts, query, { limit = 8, minScore = 0.05, k1 = 1.5, b = 0.75 } = {}) {
  const list = Array.isArray(facts) ? facts.filter(f => f && typeof f.text === 'string' && f.text.trim()) : [];
  const cap = Math.max(1, Math.min(40, Number(limit) || 8));
  if (!list.length) return [];
  const qTokens = [...new Set(tokenizeBM25(query))];
  if (!qTokens.length) {
    return list.slice(-cap).reverse().map((fact, idx) => ({ ...fact, score: 1 / (idx + 1) }));
  }

  const docs = list.map(fact => {
    const terms = tokenizeBM25([fact.text, fact.source?.quote || ''].join(' '));
    const tf = new Map();
    for (const term of terms) tf.set(term, (tf.get(term) || 0) + 1);
    return { fact, len: terms.length, tf };
  });

  const N = docs.length;
  const avgdl = docs.reduce((sum, d) => sum + d.len, 0) / Math.max(1, N);
  const df = new Map();
  for (const term of qTokens) {
    let count = 0;
    for (const doc of docs) if (doc.tf.has(term)) count++;
    df.set(term, count);
  }

  const scored = [];
  for (const doc of docs) {
    if (!doc.len) continue;
    let score = 0;
    for (const term of qTokens) {
      const f = doc.tf.get(term) || 0;
      if (!f) continue;
      const n = df.get(term) || 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      const denom = f + k1 * (1 - b + b * (doc.len / Math.max(1, avgdl)));
      score += idf * ((f * (k1 + 1)) / denom);
    }
    if (score >= minScore) scored.push({ ...doc.fact, score: Number(score.toFixed(4)) });
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, cap);
}
