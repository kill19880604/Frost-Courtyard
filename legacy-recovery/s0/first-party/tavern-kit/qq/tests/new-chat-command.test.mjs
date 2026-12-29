import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import { createNewChatCommand } from '../../../extensions/courtyard-workspace/conversation-commands.js';
import { createStConversationAdapter } from '../../../extensions/courtyard-workspace/st-conversation-adapter.js';

const defer = () => Promise.withResolvers();
const initial = { kind: 'character', ownerId: 'fixture.png', chatId: 'synthetic-old', label: '测试角色', blocked: '' };
const tick = () => new Promise(resolve => setImmediate(resolve));
function harness() {
    const state = { current: { ...initial }, calls: [], notices: [], sheets: [], listeners: new Set() };
    const port = {
        snapshot: () => ({ ...state.current }),
        subscribe: listener => { state.listeners.add(listener); return () => state.listeners.delete(listener); },
        create: async (origin, decision) => { state.calls.push([origin, decision]); await state.writing?.promise; },
    };
    const run = createNewChatCommand({ port, notify: (...args) => state.notices.push(args), openSheet() {
        const choice = defer(), sheet = { decision: choice.promise, accept: choice.resolve, dismiss: () => choice.resolve(null), close() { this.closed = true; } };
        state.sheets.push(sheet); return sheet;
    } });
    return { state, run, port };
}

test('new-chat command: foreground entry cannot open legacy newChatConfirm; history remains available', async () => {
    const app = await readFile(new URL('../../../extensions/courtyard-workspace/app.js', import.meta.url), 'utf8');
    assert.doesNotMatch(app, /nativeClick\(['"]#option_start_new_chat/);
    assert.match(app, /nativeClick\(['"]#option_select_chat/);
});

test('new-chat command: cancel does not write, always detaches listeners; rerun can keep the old chat', async () => {
    const { state, run } = harness();
    const first = run();
    state.sheets[0].dismiss();
    await first;
    assert.deepEqual(state.calls, []);
    assert.equal(state.sheets[0].closed, true);
    assert.equal(state.listeners.size, 0);
    const next = run(); state.sheets[1].accept('keep'); await next;
    assert.equal(state.calls.length, 1);
    assert.deepEqual(state.calls[0], [initial, { deletePrevious: false }]);
});

test('new-chat command: ignores double activation both during confirmation and while writing', async () => {
    const { state, run } = harness(); state.writing = defer();
    const a = run(); await run();
    state.sheets[0].accept('delete'); await tick(); await run();
    assert.equal(state.calls.length, 1); assert.equal(state.sheets.length, 1);
    assert.equal(state.calls[0][1].deletePrevious, true); assert.ok(!state.sheets[0].closed);
    state.writing.resolve(); await a; assert.equal(state.sheets[0].closed, true);
});

test('new-chat command: foreign owner, changed chat, busy and unrecognized confirmation never write', async () => {
    for (const change of [{ownerId:'other.png'}, {chatId:'other-chat'}, {blocked:'正在生成'}, {kind:'group'}]) {
        const { state, run } = harness();
        const p = run(); Object.assign(state.current, change); state.sheets[0].accept('delete'); await p;
        assert.deepEqual(state.calls, []);
    }
    const { state, run } = harness(); const p = run();
    state.sheets[0].accept(false); await p; assert.deepEqual(state.calls, []);
    state.current.blocked = '正在保存'; await run(); assert.equal(state.sheets.length,1);
});

test('new-chat command: changing away and back invalidates an open confirmation even if IDs match again', async () => {
    const { state, run } = harness(); const p = run();
    for (const f of state.listeners) f('scope');
    state.sheets[0].accept('delete'); await p;
    assert.deepEqual(state.calls, []); assert.equal(state.listeners.size, 0);
});

test('new-chat command: a storage failure releases the dialog and does not report success', async () => {
    const { state, run, port } = harness(); port.create = async () => { throw Error('合成存储故障'); };
    const first=run(); state.sheets[0].accept('keep'); await first;
    assert.deepEqual(state.notices.at(-1), ['合成存储故障', true]); assert.equal(state.sheets[0].closed, true);
    port.create = () => {}; const retry=run(); state.sheets[1].accept('keep'); await retry;
    assert.equal(state.sheets[1].closed, true);
});

// In-memory local HTTP contract; no live model, QQ client, or real profile.
function storage(kind = 'character') {
    const eventTypes = { CHAT_CHANGED: 'changed', GENERATION_STARTED: 'busy', CHAT_DELETED: 'deleted', GROUP_CHAT_DELETED: 'groupDeleted' };
    const bus = new EventEmitter(), events = new EventTarget(), files = new Map();
    const owner = kind === 'character' ? 'fixture.png' : 'group-7';
    const live = { chatId: 'old', blocked: '', saves: 0, creates: 0, deletes: [], requests: [] };
    const group = { id: 'group-7', name: '合成群', chats: ['old'] };
    const ctx = { eventSource: bus, eventTypes, characters: [{ avatar: 'fixture.png', name: '合成角色' }],
        characterId: kind === 'character' ? 0 : undefined, groupId: kind === 'group' ? group.id : null, groups: [group],
        chatMetadata: { fixture: true, integrity: 'old' }, chat: [{ mes:'仅合成记录', extra: { a: 1, b: [2,3] } }],
        getCurrentChatId: () => live.chatId, getRequestHeaders: () => ({}),
        saveChat: async () => { live.saves++; if (!live.ignoreSave) files.set(key(owner, live.chatId), rows()); } };
    const key = (actor, id) => JSON.stringify([actor,id]);
    const rows = () => JSON.parse(JSON.stringify([{ chat_metadata: ctx.chatMetadata }, ...ctx.chat]));
    files.set(key(owner,'old'), rows()); files.set(key('other.png','old'), [{chat_metadata:{fixture:'other'}}]);
    const fetcher = async (path, options) => {
        const body = JSON.parse(options.body); live.requests.push({path,body});
        if (live.onRequest) await live.onRequest(path,body);
        if (path === '/api/chats/get' || path === '/api/chats/group/get') {
            return Response.json(files.get(key(body.avatar_url || owner, body.file_name || body.id)) || []);
        }
        if (path === '/api/characters/chats') {
            assert.equal(body.simple, true);
            return Response.json([...files.keys()].map(JSON.parse).filter(([actor]) => actor === body.avatar_url).map(([,id])=>({file_id:id})));
        }
        assert.equal(path, '/api/chats/delete'); live.deletes.push(body);
        if (live.failDelete) return new Response(null,{status:500});
        return Response.json({ok:files.delete(key(body.avatar_url,body.chatfile.replace(/\.jsonl$/u,'')))});
    };
    const port = createStConversationAdapter({getContext:()=>ctx, busy:()=>live.blocked, fetcher, events,
        async startNew(options) {
            assert.deepEqual(options,{deleteCurrentChat:false}); live.creates++;
            live.chatId = live.openId || 'new'; ctx.chatMetadata = {integrity:'new'}; ctx.chat = [];
            if (live.expectedGreeting) ctx.chat=[{mes:'合成开场'}];
            if (!live.missingNew) files.set(key(owner,live.chatId), live.missingGreeting ? rows().slice(0,1) : rows());
            if (kind === 'group') group.chats.push(live.chatId);
            if (!live.noSwitchEvent) bus.emit('changed',live.chatId);
            if (live.switchTwice) { bus.emit('changed',live.chatId); }
        },
        async deleteGroup(id,chatId) {
            live.deletes.push({id,chatId}); group.chats.splice(group.chats.indexOf(chatId),1);
            if (live.transport) {
                if (live.transport === 'lost-reply') files.delete(key(id,chatId));
                if (live.transport === 'offline') live.onRequest = () => { throw Error('合成离线'); };
                throw TypeError('合成连接中断');
            }
            if (!live.failDelete) { files.delete(key(id, chatId)); bus.emit('groupDeleted',chatId); }
        },
    });
    return { port, ctx, group, files, live, bus, events, owner, key, old:()=>files.get(key(owner,'old')), other:()=>files.get(key('other.png','old')) };
}

test('legacy port: exact old contents survive default creation; JSON key order is not a failed save', async () => {
    const f=storage(); const persistentOld=f.old();
    f.ctx.chatMetadata = { integrity:'old', fixture:true };
    f.ctx.chat = [{extra:{b:[2,3],a:1},mes:'仅合成记录', notOnDisk:undefined}];
    await f.port.create(f.port.snapshot(),{deletePrevious:false});
    assert.equal(f.live.saves,0); assert.equal(f.live.creates,1); assert.deepEqual(f.old(),persistentOld);
    assert.ok(f.files.has(f.key(f.owner,'new'))); assert.equal(f.live.deletes.length,0);
    assert.equal(f.bus.listenerCount('changed')+f.bus.listenerCount('busy'),0);
});

test('legacy port: unsaved local edits and newer same-integrity disk versions both stop without writing', async () => {
    for(const mode of ['local','disk','sameLengthEdit']){
        const f=storage();
        if(mode === 'local') f.ctx.chat[0].extra.b.reverse();
        else if(mode === 'disk') f.old().push({mes:'别处追加'});
        else f.old()[1].mes='另一窗口已修改';
        const saved=structuredClone(f.old()), current=structuredClone(f.ctx.chat);
        await assert.rejects(f.port.create(f.port.snapshot(),{deletePrevious:true}),/未新建/u);
        assert.deepEqual(f.old(),saved);assert.deepEqual(f.ctx.chat,current);
        assert.equal(f.live.saves,0);assert.equal(f.live.creates,0);assert.equal(f.live.deletes.length,0);
    }
});
test('legacy port: empty unsaved origin may be left; no phantom old file is written', async () => {
    const f=storage(); f.ctx.chat=[];f.files.delete(f.key(f.owner,'old'));
    await f.port.create(f.port.snapshot(),{deletePrevious:false});
    assert.equal(f.live.saves,0);assert.equal(f.old(),undefined);assert.equal(f.files.get(f.key(f.owner,'new')).length,1);
});
test('legacy port: header-only replacement does not authorize deletion when greeting is missing', async () => {
    for(const mode of ['liveGreeting','cardGreeting']) {
        const f=storage(); f.live.missingGreeting=true;
        if(mode==='liveGreeting')f.live.expectedGreeting=true;else f.ctx.characters[0].first_mes='合成开场';
        await assert.rejects(f.port.create(f.port.snapshot(),{deletePrevious:true}),/未删除/u);
        assert.ok(f.old());assert.equal(f.live.deletes.length,0);
    }
});

test('legacy port: unacknowledged save or different integrity tag must not create or delete', async () => {
    for (const mode of ['save','integrity']) {
        const f=storage(); const original=structuredClone(f.old());
        if (mode === 'save') { f.ctx.chat[0].mes='尚未保存'; f.live.ignoreSave=true; }
        else f.ctx.chatMetadata.integrity='different-writer';
        await assert.rejects(f.port.create(f.port.snapshot(),{deletePrevious:true}),/未新建/u);
        assert.deepEqual(f.old(),original); assert.equal(f.live.creates,0); assert.deepEqual(f.live.deletes,[]);
    }
});

test('legacy port: only explicit deletion applies to the captured owner/old ID, after a verified new file', async () => {
    for (const kind of ['character','group']) {
        const f=storage(kind), sibling=structuredClone(f.other());
        await f.port.create(f.port.snapshot(),{deletePrevious:true});
        assert.ok(!f.old()); assert.deepEqual(f.other(),sibling); assert.ok(f.files.has(f.key(f.owner,'new')));
        if(kind==='group') assert.deepEqual(f.live.deletes,[{id:'group-7',chatId:'old'}]);
        else { const [{frostGuard,...identity}]=f.live.deletes; assert.deepEqual(identity,{avatar_url:'fixture.png',chatfile:'old.jsonl'});
            assert.match(frostGuard.old,/^[a-f0-9]{64}$/);assert.match(frostGuard.next,/^[a-f0-9]{64}$/);assert.equal(frostGuard.nextId,'new'); }
        if (kind==='group') assert.deepEqual(f.group.chats,['new']);
    }
});

test('legacy port: missing new file, missing change receipt, preexisting target or extra scope change never deletes', async () => {
    for (const variant of ['missingNew','noSwitchEvent','existing','switchTwice','stateAfterRead']) {
        const f=storage();
        if (variant==='existing') { f.live.openId='another'; f.files.set(f.key(f.owner,'another'),[{chat_metadata:{}}]); }
        else if (variant==='stateAfterRead') {
            f.live.onRequest=(p,b)=>{ if(p==='/api/chats/get' && b.file_name==='new') f.bus.emit('busy'); };
        } else f.live[variant]=true;
        await assert.rejects(f.port.create(f.port.snapshot(),{deletePrevious:true}));
        assert.ok(f.old()); assert.ok(f.other()); assert.deepEqual(f.live.deletes,[]);
    }
});

test('legacy port: deletion without receipt reports partial progress; group memory retains confirmed old file', async () => {
    for (const kind of ['character','group']) {
        const f=storage(kind); f.live.failDelete=true;
        await assert.rejects(f.port.create(f.port.snapshot(),{deletePrevious:true}),/未收到/u);
        assert.ok(f.old()); assert.ok(f.files.has(f.key(f.owner,'new'))); assert.equal(f.live.creates,1);
        if (kind==='group') assert.deepEqual(f.group.chats,['old','new']);
    }
});

test('legacy port: native and AGY starts invalidate before confirmation; closing unsubscribes all events', () => {
    const f=storage(), signals=[]; const off=f.port.subscribe(reason=>signals.push(reason));
    f.bus.emit('busy'); f.bus.emit('changed','old');
    f.events.dispatchEvent(new CustomEvent('cw:agy-state',{detail:{busy:false}}));
    f.events.dispatchEvent(new CustomEvent('cw:agy-state',{detail:{busy:true}}));
    off(); f.bus.emit('busy'); f.events.dispatchEvent(new CustomEvent('cw:agy-state',{detail:{busy:true}}));
    assert.deepEqual(signals,['busy','scope','busy']); assert.equal(f.bus.listenerCount('changed'),0);
});

test('legacy port: group transport interruption keeps original index on uncertain/still present file; never retries', async () => {
    for (const failure of ['before-delete','offline','lost-reply']) {
        const f=storage('group'); f.live.transport=failure;
        await assert.rejects(f.port.create(f.port.snapshot(),{deletePrevious:true}),/未收到/u);
        const shouldRemain = failure !== 'lost-reply';
        assert.equal(Boolean(f.old()), shouldRemain);
        assert.equal(f.group.chats.includes('old'), shouldRemain);
        assert.ok(f.files.has(f.key(f.owner,'new'))); assert.equal(f.live.creates,1);
        assert.deepEqual(f.live.deletes,[{id:'group-7',chatId:'old'}]);
    }
});

test('new-chat command: partial failure stays on the owned sheet; only an explicit check opens history after closing', async () => {
    for (const action of ['return','history']) {
        const f=storage(); f.live.failDelete=true;
        const click=defer(), acknowledgment=defer(), shown=defer(), sequence=[];
        const run=createNewChatCommand({port:f.port, getHistoryAction:()=>()=>sequence.push('history'), openSheet:()=>({
            decision:click.promise, dismiss:()=>click.resolve(null), close:()=>sequence.push('close'),
            showProblem:(message,canInspect)=>{assert.match(message,/新聊天已打开/u); assert.equal(canInspect,true);
                sequence.push('visible-error'); shown.resolve(); return acknowledgment.promise;},
        })});
        const p=run(); click.resolve('delete'); await shown.promise;
        assert.deepEqual(sequence,['visible-error']); await run(); assert.equal(f.live.creates,1);
        acknowledgment.resolve(action); await p;
        assert.deepEqual(sequence, action === 'history' ? ['visible-error','close','history'] : ['visible-error','close']);
        assert.equal(f.live.deletes.length,1); assert.ok(f.old());
    }
});

