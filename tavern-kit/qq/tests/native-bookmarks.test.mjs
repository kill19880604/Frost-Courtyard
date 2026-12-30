import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = p => fs.readFileSync(new URL('../../../SillyTavern/public/' + p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const bookmarks = read('scripts/bookmarks.js');
const groups = read('scripts/group-chats.js');
const script = read('script.js');
const extract = (source, from, to) => {
    const start = source.indexOf(from), end = source.indexOf(to, start);
    assert.ok(start >= 0 && end > start, from);
    return source.slice(start, end).replace(/^export /gm, '');
};
const childCode = extract(bookmarks, 'function getBranchChatSnapshot(', '/**\n * Updates the display of the bookmark')
    + '\n' + extract(bookmarks, 'export async function branchChat(', 'function registerBookmarksSlashCommands');
const groupCode = extract(groups, 'export async function saveGroupBookmarkChat(', 'function onSendTextareaInput');
const A = 'a'.repeat(64), B = 'b'.repeat(64), C = 'c'.repeat(64), D = 'd'.repeat(64);
const response = (status, body, revision) => new Response(JSON.stringify(body), { status, headers: revision ? { 'X-Frost-Revision': revision } : {} });

function harness(mode, behavior = {}) {
    const group = mode === 'group';
    const parent = [{mes:'start', extra:{branches:['older'], bookmark_link:'old bookmark'}, swipes:['start','other']}, {mes:'future'}];
    const original = structuredClone(parent), chat = parent.map(x=>structuredClone(x));
    const metadata = {integrity:'parent-integrity', extension:'keep'};
    const g = {id:'g',chat_id:'same-name',chats:['same-name','other'],frostRevision:C};
    const chars = [{avatar:'Fixture.png',chat:'same-name'},{avatar:'Other.png',chat:'same-name'}];
    const history = [], errors = [], success = [], opens = [], cache = [], localUpdates = [];
    let rev = A, h;
    const assertUnpublished = () => {
        assert.deepEqual(chat, original);
        assert.equal(localUpdates.length, 0);
    };
    const deps = {
        chat, chat_metadata: metadata, groups:[g], characters:chars,
        selected_group:group?'g':null, this_chid:0, isChatSaving:false,
        isGenerating:()=>false, currentRevision:()=>rev, rememberRevision:(avatar,id,r,expected)=>{
            assert.equal(expected,A);assert.equal(id,'same-name');rev = r.headers.get('X-Frost-Revision');
        },
        getExistingChatNames:async()=>{if(behavior.switchAt==='name')h.switchParent();return ['same-name','other'];},
        getUniqueName:()=> 'new child', getBookmarkName:async()=>{if(behavior.switchAt==='name')h.switchParent();return 'new checkpoint';},
        syncSwipeToMes:(_,i,m)=>{m.mes=m.swipes[i];return true;},
        uuidv4:()=> 'new-integrity', crypto:{randomUUID:()=> 'test-op'},
        compressRequest:async r=>{if(behavior.switchAt==='parent-compression' && JSON.parse(r.body).revision)h.switchParent();return r;},
        getRequestHeaders:()=>({}), fetch:async(route,r)=>{
            const body=JSON.parse(r.body), child=route.endsWith('/bookmark');
            history.push({route,body});
            if(child) {
                assert.equal(body.parentRevision,A); assert.equal(body.parentId,'same-name');
                assert.equal(body.chat[0].chat_metadata.main_chat,'same-name');assert.equal(body.chat[0].chat_metadata.integrity,'new-integrity');
                assert.equal(body.chat[0].chat_metadata.extension,'keep');assert.equal(body.chat.length,2);
                if(group)assert.equal(body.groupRevision,C);else assert.equal(body.avatar_url,'Fixture.png');
                if(behavior.switchAt==='child-response')h.switchParent();
                if(behavior.child==='offline')throw Error('offline');
                if(behavior.child==='409')return response(409,{ok:false});
                if(behavior.child==='missing')return response(200,{ok:false});
                if(behavior.child==='malformed')return new Response('not-json');
                if(behavior.child==='wrong')return group ? response(200,{ok:true,name:'wrong',group:{...g,chats:['same-name','wrong']},groupRevision:D}) : response(200,{ok:true,name:'wrong',revision:B},B);
                return group ? response(200,{ok:true,name:body.id,group:{...g,chat_id:'same-name',chats:[...g.chats,body.id]},groupRevision:D})
                    : response(200,{ok:true,name:body.name,revision:B},B);
            }
            assertUnpublished();
            assert.equal(body.revision,A);assert.equal(body.id??body.file_name,'same-name');assert.equal(body.force,undefined);
            assert.equal(body.chat.length,3);assert.equal(body.chat[2].mes,'future');assert.equal(body.chat[0].chat_metadata.integrity,'parent-integrity');
            if(behavior.switchAt==='parent-response')h.switchParent();
            if(behavior.parent==='409')return response(409,{ok:false});
            if(behavior.parent==='offline')throw Error('offline');
            if(behavior.parent==='missing')return response(200,{ok:true});
            return response(200,{ok:true},B);
        },
        toastr:{warning:msg=>errors.push(msg),error:msg=>errors.push(msg),success:msg=>success.push(msg)},
        console:{error:()=>{}}, $:()=>({}),
        updateBookmarkDisplay:(_,name)=>localUpdates.push(name),
        saveItemizedPrompts:async(name)=>{cache.push(name);if(behavior.switchAt==='cache')h.switchParent();},
        openGroupChat:async(id,name,guard)=>{assert.equal(id,'g');assert.ok(guard.matchesBeforeClear());opens.push(name);return behavior.open!==false;},
        openCharacterChat:async(name,guard)=>{assert.ok(guard.matchesBeforeClear());opens.push(name);return behavior.open!==false;},
    };
    h = new Function(...Object.keys(deps), groupCode+'\n'+childCode+'\nreturn {createBranch,createNewBookmark,branchChat,saveGroupBookmarkChat,switchParent(){if(selected_group){groups[0].chat_id="other";}else{this_chid=1;}}};')(...Object.values(deps));
    return {...h, history, errors, success, opens, cache, localUpdates, chat, original, g, assertUnpublished};
}

for(const mode of ['character','group']) {
    for(const action of ['branchChat','createNewBookmark']) {
        for(const child of ['409','offline','missing','malformed','wrong']) {
            test(mode+' '+action+' child '+child+' never publishes or saves parent',async()=>{
                const h=harness(mode,{child});assert.equal(await h[action](0),null);
                h.assertUnpublished();assert.equal(h.history.length,1);assert.equal(h.opens.length,0);assert.equal(h.cache.length,0);
                assert.equal(h.success.length,0);assert.ok(h.errors.length);
            });
        }
        for(const parent of ['409','offline','missing']) {
            test(mode+' '+action+' confirmed child but parent '+parent+' remains recoverable, no ghost UI',async()=>{
                const h=harness(mode,{parent});assert.equal(await h[action](0),null);h.assertUnpublished();
                assert.equal(h.history.length,2);assert.equal(h.opens.length,0);assert.equal(h.success.length,0);assert.ok(h.errors.length);
            });
        }
        for(const switchAt of ['name','child-response','parent-compression','parent-response','cache']) {
            test(mode+' '+action+' switch at '+switchAt+' does not navigate another parent',async()=>{
                const h=harness(mode,{switchAt});assert.equal(await h[action](0),null);assert.equal(h.opens.length,0);assert.equal(h.success.length,0);
                assert.equal(h.history.length,{name:0,'child-response':1,'parent-compression':1,'parent-response':2,cache:2}[switchAt]);
                if(switchAt!=='cache')h.assertUnpublished();
                assert.ok(h.errors.length);
            });
        }
    }
    test(mode+' successful native branch has full parent and selected swipe child',async()=>{
        const h=harness(mode);assert.equal(await h.branchChat(0,{swipeId:1}),'new child');
        assert.equal(h.history.length,2);assert.equal(h.history[0].body.chat[1].mes,'other');
        assert.equal(h.history[1].body.chat[1].mes,'start');assert.deepEqual(h.history[1].body.chat[1].extra.branches,['older','new child']);
        assert.deepEqual(h.chat[0].extra.branches,['older','new child']);assert.equal(h.chat[0].extra.bookmark_link,'old bookmark');assert.deepEqual(h.opens,['new child']);
        assert.deepEqual(h.cache,['new child']);assert.equal(h.errors.length,0);
        if(mode==='group'){assert.equal(h.g.chat_id,'same-name');assert.ok(h.g.chats.includes('new child'));assert.equal(h.g.frostRevision,D);}
    });
    test(mode+' successful checkpoint replaces pointer, never opens; exported Timelines branch does not open',async()=>{
        const h=harness(mode);assert.equal(await h.createNewBookmark(0),'new checkpoint');assert.equal(h.history.length,2);
        assert.equal(h.chat[0].extra.bookmark_link,'new checkpoint');assert.deepEqual(h.chat[0].extra.branches,['older']);
        assert.deepEqual(h.localUpdates,['new checkpoint']);assert.equal(h.opens.length,0);assert.equal(h.success.length,1);
        const t=harness(mode);assert.equal(await t.createBranch(0),'new child');assert.equal(t.opens.length,0);assert.deepEqual(t.chat[0].extra.branches,['older','new child']);
    });
    test(mode+' navigation failure does not claim branch opened',async()=>{
        const h=harness(mode,{open:false});assert.equal(await h.branchChat(0),null);assert.equal(h.history.length,2);
        assert.deepEqual(h.chat[0].extra.branches,['older','new child']);assert.equal(h.success.length,0);assert.ok(h.errors.length);
    });
}

test('actual guarded clearChat leaves another selection intact if switch happens while awaiting prompt cache',async()=>{
    const body=extract(script,'export async function clearChat(', 'export async function deleteLastMessage');
    let active=true, dom=0;
    const refs={chat:['new message'],itemizedPrompts:['new prompts'],is_delete_mode:false,extension_prompts:{},getCurrentChatId:()=> 'parent',
        saveItemizedPrompts:async()=>{active=false;},cancelDebouncedChatSave:()=>dom++,cancelDebouncedMetadataSave:()=>dom++,closeMessageEditor:()=>dom++};
    const clear=new Function(...Object.keys(refs),body+'\nreturn clearChat;')(...Object.values(refs));
    assert.equal(await clear({clearData:true,expectedParent:()=>active}),false);
    assert.deepEqual(refs.chat,['new message']);assert.deepEqual(refs.itemizedPrompts,['new prompts']);assert.equal(dom,0);
});

for(const mode of ['character','group']) {
    test(mode+' actual open function calls no clear/navigation after selection changes during wait',async()=>{
        const group=mode==='group', source=group?groups:script, fn=group?'openGroupChat':'openCharacterChat';
        const end=group?'/**\n * Renames a group chat':'////////// OPTIMZED';
        const body=extract(source,'export async function '+fn+'(',end);let active=true, cleared=0;
        const refs={waitUntilCondition:async()=>{active=false;},isChatSaving:false,debounce_timeout:{extended:10},groups:[{id:'g',chats:['child']}],clearChat:async()=>{cleared++;}};
        const open=new Function(...Object.keys(refs),body+'\nreturn '+fn+';')(...Object.values(refs));
        const guard={matchesBeforeClear:()=>active,matchesScope:()=>active,matchesTarget:()=>active};
        assert.equal(await (group?open('g','child',guard):open('child',guard)),false);assert.equal(cleared,0);
    });
}

const groupEditCode=extract(groups,'async function requestGroupEdit(', '// Group chats');
const openGroupCode=extract(groups,'export async function openGroupChat(', '/**\n * Renames a group chat');
function groupNavigationHarness({result='ok',switchDuring=false,cross=false}={}) {
    const group={id:'g',chat_id:'parent',chats:['parent','child'],frostRevision:A,date_last_chat:1};
    const calls=[], warnings=[];let h;
    const refs={groups:[group],selected_group:cross?null:'g',this_chid:cross?0:undefined,isChatSaving:false,
        getCurrentChatId:()=>h.active(),waitUntilCondition:async()=>{},debounce_timeout:{extended:10},
        getRequestHeaders:()=>({}),fetch:async(route,req)=>{
            assert.equal(route,'/api/groups/edit');const body=JSON.parse(req.body);calls.push('request');
            assert.equal(body.id,'g');assert.equal(body.frostRevision,A);
            assert.equal(group.chat_id,'parent');assert.equal(group.frostRevision,A);
            if(switchDuring)h.switchAway();
            if(result==='offline')throw Error('offline');
            if(result==='409')return response(409,{ok:false});
            if(result==='malformed')return new Response('not JSON');
            const receipt={ok:true,groupId:'g',chatId:body.chat_id,groupRevision:B};
            if(result==='empty')return response(200,{});
            if(result==='missing-revision'){delete receipt.groupRevision;}
            if(result==='wrong-group'){receipt.groupId='other';}
            if(result==='wrong-chat'){receipt.chatId='other';}
            if(result==='bad-sha'){receipt.groupRevision='invalid';}
            if(result==='no-ok'){delete receipt.ok;}
            calls.push('ack');return response(200,receipt);
        },
        clearChat:async options=>{assert.ok(calls.includes('ack'));assert.ok(options.expectedParent());
            assert.equal(group.chat_id,'parent');assert.equal(group.frostRevision,A);calls.push('clear');return true;},
        updateChatMetadata:()=>calls.push('metadata'),getGroupChat:async(id)=>{assert.equal(id,'g');assert.equal(group.chat_id,'child');assert.equal(group.frostRevision,B);calls.push('load');return true;},
        openGroupById:async id=>{assert.equal(id,'g');assert.equal(group.chat_id,'child');assert.equal(group.frostRevision,B);h.enterGroup();calls.push('select-other-group');return true;},
        getCharacters:async()=>calls.push('reload'),toastr:{warning:x=>warnings.push(x)},
    };
    h=new Function(...Object.keys(refs),groupEditCode+'\n'+openGroupCode+'\nreturn {_save,openGroupChat,active(){return selected_group==="g"?groups[0].chat_id:"another";},switchAway(){selected_group=null;this_chid=7;},enterGroup(){selected_group="g";this_chid=undefined;}};')(...Object.values(refs));
    return {...h,group,calls,warnings};
}
for(const result of ['empty','missing-revision','wrong-group','wrong-chat','bad-sha','no-ok','409','offline','malformed']) {
    test('native group navigation rejects '+result+' before clearing or changing group',async()=>{
        const h=groupNavigationHarness({result});assert.equal(await h.openGroupChat('g','child'),false);
        assert.equal(h.group.chat_id,'parent');assert.equal(h.group.frostRevision,A);assert.ok(h.warnings.length);
        assert.deepEqual(h.calls.filter(x=>['clear','load','metadata','select-other-group'].includes(x)),[]);
    });
    test('generic group save rejects '+result+' without erasing last revision',async()=>{
        const h=groupNavigationHarness({result});await assert.rejects(h._save(h.group,true));
        assert.equal(h.group.frostRevision,A);assert.ok(!h.calls.includes('reload'));
    });
}
test('native group navigation verifies acknowledgment before clearing and keeps new index revision',async()=>{
    const h=groupNavigationHarness();const expected={matchesBeforeClear:()=>h.group.chat_id==='parent',matchesScope:()=>h.group.chat_id==='parent',matchesTarget:()=>h.group.chat_id==='child'};
    assert.equal(await h.openGroupChat('g','child',expected),true);assert.deepEqual(h.calls,['request','ack','clear','metadata','load']);assert.equal(h.group.frostRevision,B);
    const plain=groupNavigationHarness({cross:true});assert.equal(await plain.openGroupChat('g','child'),true);assert.deepEqual(plain.calls,['request','ack','select-other-group']);assert.equal(plain.active(),'child');
    const edit=groupNavigationHarness();assert.equal(await edit._save(edit.group,true),true);assert.equal(edit.group.frostRevision,B);assert.deepEqual(edit.calls,['request','ack','reload']);
});
test('group navigation acknowledgment arriving after another selection never clears the other editor',async()=>{
    const h=groupNavigationHarness({switchDuring:true});assert.equal(await h.openGroupChat('g','child'),false);
    assert.equal(h.group.chat_id,'parent');assert.equal(h.group.frostRevision,A);assert.deepEqual(h.calls,['request','ack']);
});
