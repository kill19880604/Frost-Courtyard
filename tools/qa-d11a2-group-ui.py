"""Optional G2: group history via the actual candidate. Run centrally after single-actor QA.
No production App is launched here. Requires the same verified synthetic profile in both phases.
"""
from pathlib import Path
from urllib.parse import urlparse
import argparse,hashlib,json
from playwright.sync_api import sync_playwright,expect

def run(o):
    profile=o.profile.resolve(strict=True); assert profile.parent.name=='S0-QA' and profile.name.startswith('isolated-')
    assert (profile/'synthetic-s0.marker').is_file() and not profile.is_junction() and not profile.is_symlink()
    cfg=json.loads((profile/'web/default-user/settings.json').read_text(encoding='utf-8-sig'));assert cfg.get('username')=='Storage QA' and cfg.get('firstRun') is False
    for target in (o.cdp,o.origin):
        u=urlparse(target);assert u.scheme=='http' and u.hostname=='127.0.0.1' and 18000<u.port<48000 and not u.username and not u.password
    o.out.mkdir(parents=True,exist_ok=True)
    same=profile/'web/default-user/chats/FrostHistoryQA/qa-history-old.jsonl'
    assert same.is_file();actor_hash=hashlib.sha256(same.read_bytes()).hexdigest()
    def group_path(name):
        assert Path(name).name==name and name.endswith('.jsonl')
        return profile/'web/default-user/group chats'/name
    with sync_playwright() as pw:
        browser=pw.chromium.connect_over_cdp(o.cdp,timeout=20000)
        pages=[p for c in browser.contexts for p in c.pages if p.url.startswith(o.origin+'/')]
        assert len(pages)==1;page=pages[0]
        page.wait_for_function("!!window.SillyTavern?.getContext?.()?.getRequestHeaders")
        result=page.evaluate("""async mode=>{
             const st=await import('/script.js'), gs=await import('/scripts/group-chats.js'), c=window.SillyTavern.getContext();
             if(c.name1!=='Storage QA'||!c.characters.some(x=>x.avatar==='FrostHistoryQA.png'))throw Error('Missing designated synthetic account/actor; run main history case first');
             const h=st.getRequestHeaders(),p=async (u,b)=>{const r=await fetch(u,{method:'POST',headers:h,body:JSON.stringify(b)});if(!r.ok)throw Error(u+': '+r.status);return r;};
             const name='FrostHistoryG2QA', old='qa-history-old', fixed='qa-g2-anchor', alt='qa-g2-work', avatar='FrostHistoryQA.png';
             await gs.getGroups();let g=gs.groups.find(x=>x.name===name);
             if(mode==='write'){
               if(g)throw Error('A new QA profile is required');
               const fixture=await(await p('/api/groups/create',{name,members:[avatar],chats:[fixed,old,alt],chat_id:fixed})).json();g=fixture;
               for(const [id,body] of [[fixed,'G2 群活动会话'],[old,'同名群档标记：不是角色历史'],[alt,'G2 群待改移的记录']]){
                 const prior=await p('/api/chats/group/get',{id});if(prior.headers.get('X-Frost-Revision')!=='missing')throw Error('Synthetic file already used');
                 const chat=[{user_name:'Storage QA',chat_metadata:{integrity:'G2-'+id,vendorKey:'留存'}},{name:'FrostHistoryQA',is_user:false,is_system:false,mes:body,extra:{},send_date:'2026-12-28'}];
                 await p('/api/chats/group/save',{id,revision:'missing',chat});
               }
             }
             if(!g)throw Error('Missing group');await gs.getGroups();
             if(gs.selected_group!==g.id&&!await gs.openGroupById(g.id))throw Error('Group failed to open');
             if(gs.selected_group!==g.id||st.getCurrentChatId()!==fixed)throw Error('Wrong group or current history');
             return {group:g.id,fixed,old,alt};
        }""",o.mode)
        assert result['group'].isdecimal()
        group_index=profile/'web/default-user/groups'/(result['group']+'.json')
        assert group_index.is_file()
        fixed=group_path(result['fixed']+'.jsonl');group_old=group_path('qa-history-old.jsonl');assert fixed.is_file() and group_old.is_file()
        old_bytes=group_old.read_bytes();fixed_bytes=fixed.read_bytes()
        page.locator('#cw-chat-home').click();trigger=page.locator('#cw-history');trigger.click()
        d=page.locator('#cw-history-manager');expect(d).to_be_visible()
        d.get_by_role('searchbox').fill('qa-history-old');d.locator('[data-history-id="qa-history-old"]').click()
        expect(d.locator('pre')).to_contain_text('同名群档标记')
        expect(d.locator('pre')).not_to_contain_text('A2 历史正文标记')
        assert not page.locator('#select_chat_popup:visible').count()
        page.screenshot(path=str(o.out/('history-group-'+o.mode+'.png')))
        if o.mode=='write':
            d.get_by_role('searchbox').fill('G2 群待改');d.locator('[data-history-id="qa-g2-work"]').click()
            target=group_path('qa-g2-work.jsonl');work=target.read_bytes()
            d.get_by_role('button',name='改名',exact=True).click();d.get_by_label('新会话名').fill('qa-g2-renamed');d.get_by_role('button',name='保存新名称').click()
            expect(d.locator('[role=status]')).to_contain_text('已改名')
            changed=group_path('qa-g2-renamed.jsonl');assert not target.exists() and changed.read_bytes()==work
            idx=json.loads(group_index.read_bytes());assert idx['chat_id']==result['fixed'] and 'qa-g2-renamed' in idx['chats'] and 'qa-g2-work' not in idx['chats']
            d.locator('[data-history-id="qa-g2-renamed"]').click();d.get_by_role('button',name='删除',exact=True).click();d.get_by_role('button',name='取消',exact=True).click()
            assert changed.read_bytes()==work
            d.get_by_role('button',name='删除',exact=True).click();d.get_by_role('button',name='移除会话').click()
            expect(d.locator('[role=status]')).to_contain_text('已移除')
            assert not changed.exists()
            d.get_by_role('button',name='备份与冲突副本').click()
            rows=d.locator('[data-history-id^="archive-"]');expect(rows.first).to_be_visible()
            restored=False
            for row in rows.all():
                if (row.get_attribute('title') or '')!='qa-g2-renamed.jsonl':continue
                row.click();expect(d.locator('pre')).to_contain_text('G2 群待改移')
                d.get_by_role('button',name='恢复为新会话').click();d.get_by_role('button',name='另存为新会话').click()
                expect(d.locator('[role=status]')).to_contain_text('已恢复为');restored=True;break
            assert restored
        d.get_by_role('searchbox').fill('G2 群待改');expect(d.locator('.h-row')).to_have_count(1)
        row=d.locator('.h-row');restored_id=row.get_attribute('data-history-id');assert restored_id.startswith('导入-')
        row.click();expect(d.locator('pre')).to_contain_text('G2 群待改移')
        index=json.loads(group_index.read_bytes());assert index['chat_id']==result['fixed'] and set(index['chats'])=={result['old'],result['fixed'],restored_id}
        # Restore is an independent file with the exact archived bytes and an updated group index.
        backups=list((profile/'web/default-user/backups/frost-history').glob('*/qa-g2-renamed.jsonl'))
        assert len(backups)==1 and group_path(restored_id+'.jsonl').read_bytes()==backups[0].read_bytes()
        assert group_old.read_bytes()==old_bytes and fixed.read_bytes()==fixed_bytes and hashlib.sha256(same.read_bytes()).hexdigest()==actor_hash
        d.get_by_role('button',name='关闭',exact=True).click();expect(trigger).to_be_focused()
        rec={'mode':o.mode,'verified':['same-title group/actor isolation','indexes and files agree','selected history retained','group recovery archive exact','actor counterpart unchanged','focus']+(['rename','cancel-delete','delete','restore-as-new'] if o.mode=='write' else ['restored record after actual relaunch']),'scope':'designated synthetic account and CDP WebView only'}
        (o.out/('history-group-'+o.mode+'.json')).write_text(json.dumps(rec,ensure_ascii=False,indent=2),encoding='utf8');print(json.dumps(rec,ensure_ascii=False))

if __name__=='__main__':
    a=argparse.ArgumentParser();a.add_argument('--cdp',required=True);a.add_argument('--origin',required=True);a.add_argument('--profile',type=Path,required=True);a.add_argument('--out',type=Path,required=True);a.add_argument('--mode',choices=['write','reopen'],required=True);run(a.parse_args())
