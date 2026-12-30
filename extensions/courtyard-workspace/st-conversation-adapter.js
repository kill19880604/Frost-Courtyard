import { sameChat } from './conversation-commands.js';

// JSON object key order has no persistence meaning; array order (messages,
// swipes, tool calls) does. Compare one JSONL record at a time.
function sameJson(a, b) {
    if (a === b) return true;
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object'
        || Array.isArray(a) !== Array.isArray(b)) return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every(k => Object.hasOwn(b, k) && sameJson(a[k], b[k]));
}
const matchesWireRecord = (disk, live) => {
    const wire = JSON.stringify(live);
    return wire !== undefined && sameJson(disk, JSON.parse(wire));
};

// This single port owns all legacy imports and endpoints used by Frost's "new
// chat" command. No selector, popup template, file format change, or second writer.
export async function loadStConversationAdapter(workspaceBusy) {
    const [core, extensions, groups] = await Promise.all([
        import('/script.js'), import('/scripts/extensions.js'), import('/scripts/group-chats.js'),
    ]);
    return createStConversationAdapter({
        getContext: extensions.getContext, startNew: core.doNewChat, deleteGroup: groups.deleteGroupChatByName,
        busy: () => core.isChatSaving ? '当前聊天正在保存，请稍后再试。'
            : core.isGenerating() || workspaceBusy() ? '当前任务尚未结束，请稍后再新建聊天。' : '',
    });
}

export function createStConversationAdapter({ getContext, startNew, deleteGroup, busy, events = document, fetcher = fetch }) {
    function snapshot() {
        const ctx = getContext(), group = ctx.groupId ? ctx.groups?.find(g => String(g.id) === String(ctx.groupId)) : null;
        const character = ctx.characters?.[ctx.characterId];
        return { kind: ctx.groupId ? 'group' : 'character',
            ownerId: ctx.groupId ? group && String(group.id) : character?.avatar,
            chatId: ctx.getCurrentChatId(), label: group?.name || character?.name || ctx.name2 || '当前角色',
            blocked: ctx.menuType === 'create' ? '请先结束角色新建，再打开聊天。' : busy() };
    }
    function subscribe(change) {
        const { eventSource, eventTypes } = getContext();
        const scope = () => change('scope');
        const generating = () => change('busy');
        const agy = e => { if (e.detail?.busy) generating(); };
        eventSource.on(eventTypes.CHAT_CHANGED, scope);
        eventSource.on(eventTypes.GENERATION_STARTED, generating);
        events.addEventListener('cw:agy-state', agy);
        return () => {
            eventSource.removeListener(eventTypes.CHAT_CHANGED, scope);
            eventSource.removeListener(eventTypes.GENERATION_STARTED, generating);
            events.removeEventListener('cw:agy-state', agy);
        };
    }
    async function post(path, body) {
        const response = await fetcher(path, { method: 'POST', cache: 'no-store',
            headers: getContext().getRequestHeaders(), body: JSON.stringify(body) });
        if (!response.ok) throw Error('聊天存储未确认请求（HTTP ' + response.status + '）。');
        return response.json();
    }
    const read = ref => ref.kind === 'group' ? post('/api/chats/group/get', { id: ref.chatId })
        : post('/api/chats/get', { file_name: ref.chatId, avatar_url: ref.ownerId });
    const hasHeader = rows => Array.isArray(rows) && rows[0]?.chat_metadata != null;
    // ST clearChat cancels debounced writes. Check only the selected chat; flush
    // through its normal save path if necessary. Never force a conflicting write.
    function matchesCurrent(rows) {
        const ctx = getContext();
        return hasHeader(rows) && rows.length === ctx.chat.length + 1
            && matchesWireRecord(rows[0].chat_metadata, ctx.chatMetadata)
            && ctx.chat.every((msg, i) => matchesWireRecord(rows[i + 1], msg));
    }
    async function create(origin, { deletePrevious }) {
        let phase = 'original', interrupted = false, arrived;
        const off = subscribe(reason => {
            const live = snapshot();
            if (phase === 'opening' && reason === 'scope' && !arrived
                && live.kind === origin.kind && live.ownerId === origin.ownerId && live.chatId && live.chatId !== origin.chatId) {
                arrived = live;
            } else interrupted = true;
        });
        const guard = ref => {
            const live = snapshot();
            if (interrupted || !sameChat(ref, live) || live.blocked) {
                throw Error(live.blocked || '聊天状态已变化，已停止操作；不会继续删除旧记录。');
            }
        };
        try {
            guard(origin);
            const stored = await read(origin); guard(origin);
            // Identical integrity tags identify a file, not its revision. Without
            // a verified loaded revision we cannot tell a local pending edit from
            // a newer remote edit. Never flush a stale snapshot from this command.
            const emptyOrigin = Array.isArray(stored) && !stored.length && !getContext().chat.length;
            if (!matchesCurrent(stored) && !(emptyOrigin && !deletePrevious)) {
                throw Error('当前页面与已保存的聊天不一致，本次未新建。请等待保存；仍不一致时请保留草稿，再重新打开记录核对。');
            }
            // A switch to another *existing* file for the same character is not
            // proof of creation. Fetch IDs only, never history previews.
            let previousIds;
            if (deletePrevious === true) {
                const ids = origin.kind === 'group'
                    ? getContext().groups.find(g => String(g.id) === origin.ownerId)?.chats
                    : await post('/api/characters/chats', { avatar_url: origin.ownerId, simple: true })
                        .then(rows => Array.isArray(rows) && rows.map(row => row.file_id));
                guard(origin);
                if (!Array.isArray(ids) || !ids.includes(origin.chatId)) {
                    throw Error('无法确认旧聊天的归属，本次未新建，也未删除。');
                }
                previousIds = new Set(ids);
            }
            phase = 'opening';
            // Never pass true here: legacy deletion resolves the target via live
            // globals *after* awaiting clearChat and creating the new conversation.
            await startNew({ deleteCurrentChat: false });
            phase = 'verify';
            if (!arrived) throw Error('没有收到新聊天的切换确认。旧聊天未删除，请在聊天记录中核对。');
            guard(arrived);
            const newRows = await read(arrived); guard(arrived);
            const newContext = getContext();
            const expectsGreeting = arrived.kind === 'character'
                && Boolean(newContext.characters?.[newContext.characterId]?.first_mes?.trim());
            if (!matchesCurrent(newRows) || (expectsGreeting && newRows.length < 2)) throw Error('新聊天尚未确认写入。旧聊天未删除，请在聊天记录中核对。');
            if (deletePrevious !== true) return;
            if (previousIds.has(arrived.chatId)) throw Error('打开的是已有聊天，旧记录未删除。');
            // The server rechecks both exact snapshots synchronously immediately
            // before deletion. A second window can write between any two fetches.
            const digest = async rows => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
                new TextEncoder().encode(JSON.stringify(rows)))), b => b.toString(16).padStart(2,'0')).join('');
            const frostGuard = { old: await digest(stored), next: await digest(newRows), nextId: arrived.chatId };
            guard(arrived);
            if (origin.kind === 'character') {
                // Both target fields are immutable, including for equal file names on two characters.
                const result = await post('/api/chats/delete', { avatar_url: origin.ownerId, chatfile: origin.chatId + '.jsonl', frostGuard })
                    .catch(() => null);
                if (!result?.ok) throw Error('新聊天已打开，未收到删除旧记录的确认。请在聊天记录中核对。');
                const ctx = getContext();
                await ctx.eventSource.emit(ctx.eventTypes.CHAT_DELETED, origin.chatId);
            } else {
                const ctx = getContext(), group = ctx.groups.find(g => String(g.id) === origin.ownerId);
                if (!group?.chats?.includes(origin.chatId)) throw Error('无法确认旧群聊文件，本次没有删除。');
                // Keep the group's persisted chat index and the file in sync using
                // the native named-group operation, never the selected-group action.
                let deleted = false;
                const ack = id => { if (id === origin.chatId) deleted = true; };
                ctx.eventSource.on(ctx.eventTypes.GROUP_CHAT_DELETED, ack);
                const index = group.chats.indexOf(origin.chatId);
                try { await deleteGroup(group.id, origin.chatId, frostGuard); }
                catch { /* A transport exception is not a deletion receipt either. */ }
                finally { ctx.eventSource.removeListener(ctx.eventTypes.GROUP_CHAT_DELETED, ack); }
                if (!deleted) {
                    // The legacy helper removes the entry in memory before its
                    // request. Preserve the old index unless a read confirms
                    // the old file is gone. Do not send another delete/save.
                    const original = await read(origin).catch(() => null);
                    if ((!Array.isArray(original) || original.length > 0)
                        && group === getContext().groups.find(g => String(g.id) === origin.ownerId)
                        && !group.chats.includes(origin.chatId)) group.chats.splice(index, 0, origin.chatId);
                    throw Error('新群聊已打开，未收到旧群聊删除确认。请重新打开聊天记录核对。');
                }
            }
        } finally { off(); }
    }
    return { snapshot, subscribe, create };
}
