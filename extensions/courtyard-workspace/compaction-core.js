export const DEFAULT_CONTEXT_K = 256;
export const COMPACTION_KEY = 'courtyardCompaction';

export function isCompactionCommand(value) {
    const text = String(value).trim();
    if (text.length > 100 || /[?？“”"`\n]|不要|不用|别|如何|怎么/.test(text)) return false;
    return /^\/(?:compact|compress)$/i.test(text) || /^(?:(?:请|帮我|麻烦你|现在|姐姐|先)[，,\s]*)*(?:压缩|整理并压缩)(?:一下)?(?:当前|这段|本次|聊天|对话|会话|的)*(?:上下文|记忆|聊天记录|对话记录)(?:一下|吧|[。！!\s])*$/.test(text);
}

export function canonicalPrefix(messages, through) {
    return JSON.stringify(messages.slice(0, through).map(m => [m.is_user === true ? 1 : 0, String(m.name || ''), String(m.mes || '')]));
}
export async function prefixHash(messages, through) {
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonicalPrefix(messages, through)));
    return [...new Uint8Array(bytes)].map(n => n.toString(16).padStart(2, '0')).join('');
}
export function transcript(messages) {
    return messages.filter(m => !(m.is_user && isCompactionCommand(m.mes))).map(m => `[${m.is_user ? '用户' : '角色'} · ${m.name || ''}]\n${m.mes || ''}`).join('\n\n');
}
export async function validMemory(messages, memory) {
    return memory?.summary && Number.isInteger(memory.through) && memory.through > 0 && memory.through <= messages.length
        && memory.hash === await prefixHash(messages, memory.through) ? memory : null;
}
async function chunksByTokens(text, limit, count) {
    if (await count(text) <= limit) return [text];
    const middle = Math.floor(text.length / 2);
    const newline = text.lastIndexOf('\n', middle);
    const split = newline > middle / 2 ? newline : middle;
    if (!split) throw Error('有无法分割的过长内容。');
    return [...await chunksByTokens(text.slice(0, split), limit, count), ...await chunksByTokens(text.slice(split), limit, count)];
}

// Only prompt history is replaced. The original messages are never edited or deleted.
export async function planCompaction(messages, memory, { force = false, threshold = DEFAULT_CONTEXT_K * 1024, contextSize = 16384, count, summarize }) {
    const previous = await validMemory(messages, memory);
    const budget = Math.max(1024, Math.min(threshold, Math.floor(contextSize * .75)));
    const active = `${previous?.summary || ''}\n${transcript(messages.slice(previous?.through || 0))}`;
    const before = await count(active);
    const unchanged = reason => ({ changed: false, memory: previous, before, after: before, budget, threshold, reason });
    if (!force && before < budget) return unchanged('under-limit');
    if (messages.length < 3) {
        if (before >= budget) throw Error('最近的单条消息已接近上下文上限，请缩短消息或提高连接的上下文设置。');
        return unchanged('short-history');
    }
    const keep = Math.min(8, Math.max(2, Math.floor(messages.length / 3)));
    let through = Math.max(previous?.through || 0, messages.length - keep);
    const tailBudget = Math.floor(budget * .55);
    while (through < messages.length - 1 && await count(transcript(messages.slice(through))) > tailBudget) {
        through += Math.max(1, Math.floor((messages.length - through) / 2));
    }
    const tailTokens = await count(transcript(messages.slice(through)));
    if (tailTokens >= budget * .85) throw Error('最新消息过长，无法在保留原意的同时压入当前窗口；原记录已保留。');
    if (through <= (previous?.through || 0)) {
        if (before >= budget) throw Error('摘要与最近消息超出当前安全预算，请缩短最新消息或提高连接的上下文设置。');
        return unchanged('already-compacted');
    }
    const summaryBudget = Math.max(256, Math.min(2048, Math.floor(budget * .25)));
    const chunkBudget = Math.max(512, Math.min(24576, Math.floor(contextSize * .6) - summaryBudget));
    const chunks = await chunksByTokens(transcript(messages.slice(previous?.through || 0, through)), chunkBudget, count);
    let summary = previous?.summary || '';
    for (const text of chunks) {
        summary = String(await summarize({ previous: summary, text, maxTokens: summaryBudget })).trim();
        if (!summary) throw Error('压缩模型没有返回摘要，原上下文未替换。');
        if (await count(summary) > summaryBudget) {
            summary = String(await summarize({ previous: '', text: summary, maxTokens: summaryBudget })).trim();
            if (!summary || await count(summary) > summaryBudget) throw Error('摘要仍然过长，未替换原上下文，请重试。');
        }
    }
    const after = await count(`${summary}\n${transcript(messages.slice(through))}`);
    if (after >= budget) throw Error('压缩后的内容仍超出当前安全预算，原上下文未替换。');
    if (after >= before) return unchanged('not-smaller');
    return { changed: true, before, after, budget, threshold, memory: { summary, through, hash: await prefixHash(messages, through), before, after, budget, threshold, updated: Date.now() } };
}

export function createCompactionController({ getState, count, summarize, commit }) {
    let pending;
    return {
        get busy() { return !!pending; },
        async run(options = {}) {
            const state = getState();
            if (!state.identity) throw Error('请先选择一个聊天。');
            if (pending) {
                if (pending.identity !== state.identity) throw Error('正在压缩另一段会话，请等待完成。');
                return pending.promise;
            }
            const job = { identity: state.identity };
            job.promise = (async () => {
                const result = await planCompaction(state.messages, state.memory, { ...options, count, summarize });
                if (result.changed) {
                    const current = getState();
                    if (current.identity !== state.identity || await prefixHash(current.messages, result.memory.through) !== result.memory.hash) {
                        throw Error('会话已切换或旧消息已修改，压缩结果未应用；原记录保留。');
                    }
                    result.memory = await commit(state, result.memory);
                }
                return result;
            })().finally(() => { if (pending === job) pending = undefined; });
            pending = job; return job.promise;
        },
    };
}

export function formatCompactionResult(result) {
    if (!result.changed) return result.memory ? '当前会话已使用历史摘要，暂不需要再次压缩。' : '当前对话较短，暂不需要压缩；原记录保持完整。';
    return `上下文已压缩：约 ${result.before.toLocaleString()} → ${result.after.toLocaleString()} token。历史原文完整保留，最近对话继续使用原文。`;
}
