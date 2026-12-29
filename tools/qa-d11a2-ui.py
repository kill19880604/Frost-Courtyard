"""Read/write only the explicitly initialized synthetic desktop QA account."""
from pathlib import Path
from urllib.parse import urlparse
import argparse, hashlib, json, re
from playwright.sync_api import sync_playwright,expect

def sha(p): return hashlib.sha256(p.read_bytes()).hexdigest()

def native_fixture():
    # Deliberately not canonical JSON: a real user's backup may have all four.
    return ('\ufeff'+'\r\n'.join(json.dumps(x,ensure_ascii=False,separators=(', ', ' : ')) for x in [
        {'user_name':'Storage QA','chat_metadata':{'integrity':'D2-import-test','thirdParty':'kept'}},
        {'name':'FrostHistoryQA','mes':'导入预览标记：D2-A2','extra':{},'is_user':False}])+'\r\n').encode('utf-8')

def verify_download(dl,path,expected):
    dl.save_as(path)
    assert path.read_bytes()==expected, 'Downloaded native JSONL changed (BOM/CRLF/spacing/extension fields)'

def run(o):
    profile=o.profile.resolve(strict=True)
    assert profile.parent.name=='S0-QA' and profile.name.startswith('isolated-') and (profile/'synthetic-s0.marker').is_file()
    assert not profile.is_symlink() and not profile.is_junction()
    prefs=json.loads((profile/'web/default-user/settings.json').read_text(encoding='utf-8-sig'))
    assert prefs.get('username')=='Storage QA' and prefs.get('firstRun') is False
    for x in [o.cdp,o.origin]:
        u=urlparse(x);assert u.scheme=='http' and u.hostname=='127.0.0.1' and 18000<u.port<48000 and not u.username and not u.password
    o.out.mkdir(parents=True,exist_ok=True)
    with sync_playwright() as pw:
        browser=pw.chromium.connect_over_cdp(o.cdp,timeout=20000)
        pages=[p for ctx in browser.contexts for p in ctx.pages if p.url.startswith(o.origin+'/')]
        assert len(pages)==1
        page=pages[0]; page.wait_for_function("!!window.SillyTavern?.getContext?.()?.getRequestHeaders")
        # Prepare a throwaway card by the genuine local creation API. The test's
        # user-visible action always starts at the actual header history button.
        result=page.evaluate("""async ({mode,tag})=>{
          const st=await import('/script.js'), c=window.SillyTavern.getContext();
          if(c.name1!=='Storage QA')throw Error('Not the designated synthetic user');
          const post=(u,b)=>fetch(u,{method:'POST',headers:st.getRequestHeaders(),body:JSON.stringify(b)});
          const avatar='FrostHistoryQA.png', name='FrostHistoryQA', file='qa-history-old', text='A2 历史正文标记';
          if(mode==='write'){
             if(c.characters.some(x=>x.avatar===avatar))throw Error('Test actor already exists; require a fresh profile');
             const r=await post('/api/characters/create',{ch_name:name,first_mes:'A2 初始问候',description:'isolated '+tag});if(!r.ok||await r.text()!==avatar)throw Error('Fixture creation failed');
             const rows=[{user_name:'Storage QA',character_name:name,chat_metadata:{integrity:'A2-fixture',keep:'unknown-field'}},{name,mes:text,is_user:false,is_system:false,send_date:'2026-12-28',extra:{}}];
             const s=await post('/api/chats/save',{avatar_url:avatar,file_name:file,revision:'missing',chat:rows});if(!s.ok)throw Error('Fixture write failed');
          }
          await st.getCharacters();const i=st.characters.findIndex(x=>x.avatar===avatar); if(i<0)throw Error('Missing fixture');
          await st.selectCharacterById(i,{switchMenu:false});return {avatar,file,text};
        }""",{'mode':o.mode,'tag':profile.name})
        file=profile/'web/default-user/chats/FrostHistoryQA'/(result['file']+'.jsonl')
        assert file.is_file();before=sha(file)
        page.locator('#cw-chat-home').click(); trigger=page.locator('#cw-history');expect(trigger).to_be_enabled()
        trigger.click()
        dlg=page.locator('#cw-history-manager');expect(dlg).to_be_visible()
        assert not page.locator('#select_chat_popup:visible').count()
        dlg.get_by_role('searchbox').fill('qa-history-old')
        dlg.locator('button[data-history-id="qa-history-old"]').click()
        expect(dlg.locator('pre')).to_contain_text(result['text'])
        page.screenshot(path=str(o.out/('history-'+o.mode+'.png')))
        dlg.get_by_role('button',name='删除',exact=True).click();dlg.get_by_role('button',name='取消',exact=True).click()
        expect(dlg.locator('pre')).to_contain_text(result['text'])
        dlg.get_by_role('button',name='关闭',exact=True).click()
        expect(trigger).to_be_focused()
        assert sha(file)==before, 'Merely opening/previewing/cancelling rewrote the original'
        if o.mode=='write':
            trigger.click()
            up=dlg.locator('input[type=file]')
            fixture_bytes=native_fixture()
            up.set_input_files({'name':'qa-input.jsonl','mimeType':'application/jsonl','buffer':fixture_bytes})
            expect(dlg.locator('[role=status]')).to_contain_text('已导入')
            dlg.get_by_role('searchbox').fill('导入预览标记')
            expect(dlg.locator('.h-row')).to_have_count(1);dlg.locator('.h-row').click()
            expect(dlg.locator('pre')).to_contain_text('D2-A2')
            with page.expect_download() as d:dlg.get_by_role('button',name='导出 JSONL',exact=True).click()
            verify_download(d.value,o.out/'synthetic-history-export.jsonl',fixture_bytes)
            dlg.get_by_role('button',name='改名',exact=True).click();dlg.get_by_label('新会话名').fill('qa-renamed')
            dlg.get_by_role('button',name='保存新名称',exact=True).click()
            expect(dlg.locator('[role=status]')).to_contain_text('已改名');dlg.locator('[data-history-id="qa-renamed"]').click()
            dlg.get_by_role('button',name='删除',exact=True).click();dlg.get_by_role('button',name='移除会话',exact=True).click()
            expect(dlg.locator('[role=status]')).to_contain_text('已移除')
            dlg.get_by_role('button',name='备份与冲突副本',exact=True).click()
            archived=dlg.locator('[data-history-id^="chat_deleted_"]')
            assert archived.count()>=1
            # Select by actual fixture text, not whatever happens to sort first.
            found=False
            for row in archived.all():
                row.click()
                try:expect(dlg.locator('pre')).to_contain_text('D2-A2',timeout=1000);found=True;break
                except AssertionError:continue
            assert found
            dlg.get_by_role('button',name='恢复为新会话',exact=True).click()
            dlg.get_by_role('button',name='另存为新会话',exact=True).click()
            expect(dlg.locator('[role=status]')).to_contain_text('已恢复为')
            dlg.get_by_role('button',name='关闭',exact=True).click()
            assert sha(file)==before
            # The independent local write uses a different throwaway session. The real editor's
            # ordinary save handler is left with a legitimately stale snapshot, not a forged token.
            conflict=page.evaluate("""async () => {
              const st=await import('/script.js'),c=window.SillyTavern.getContext(),avatar='FrostHistoryQA.png',id='qa-history-conflict';
              if(c.name1!=='Storage QA'||st.characters[st.this_chid]?.avatar!==avatar)throw Error('Wrong fixture');
              const p=(u,b)=>fetch(u,{method:'POST',headers:st.getRequestHeaders(),body:JSON.stringify(b)});
              const who={avatar_url:avatar,file_name:id};
              const start=await p('/api/chats/get',who);if(start.headers.get('X-Frost-Revision')!=='missing')throw Error('Conflict fixture already used');
              const rows=[{user_name:'Storage QA',character_name:'FrostHistoryQA',chat_metadata:{integrity:'A2-conflict'}},{name:'FrostHistoryQA',is_user:false,is_system:false,mes:'最初的两个编辑窗口',send_date:'2026-12-28',extra:{}}];
              if(!(await p('/api/chats/save',{...who,revision:'missing',chat:rows})).ok)throw Error('Could not create conflict fixture');
              await st.openCharacterChat(id);
              const r=await p('/api/chats/get',who),revision=r.headers.get('X-Frost-Revision'),disk=await r.json();
              const copy=structuredClone(st.chat);if(!copy.length || st.getCurrentChatId()!==id)throw Error('Editor not initialized');
              disk[1].mes='磁盘保留的先到更新';copy[0].mes='编辑保留的冲突草稿';
              const updated=await p('/api/chats/save',{...who,revision,chat:disk});if(!updated.ok)throw Error('Second normal editor did not save');
              const ok=await st.saveChat({chatData:copy});if(ok!==false)throw Error('Stale save was incorrectly accepted');
              return {id,revision:updated.headers.get('X-Frost-Revision')};
            }""")
            current_file=file.parent/(conflict['id']+'.jsonl')
            assert sha(current_file)==conflict['revision']
            notice=page.locator('#toast-container .toast').filter(has_text='比较与恢复').last
            expect(notice).to_be_visible()
            with page.expect_download() as draft_dl:notice.get_by_text('下载编辑副本',exact=True).click()
            draft_path=o.out/'synthetic-editor-draft.jsonl';draft_dl.value.save_as(draft_path)
            saved=draft_path.read_bytes()
            assert json.loads(saved.decode().splitlines()[1])['mes']=='编辑保留的冲突草稿'
            notice.get_by_role('button',name='比较与恢复').click()
            recover=page.locator('#cw-conflict-recovery');expect(recover).to_be_visible()
            recover.get_by_role('button',name='比较内容').click()
            expect(recover.locator('pre')).to_contain_text('磁盘保留的先到更新')
            expect(recover.locator('pre')).to_contain_text('编辑保留的冲突草稿')
            expect(recover.locator('[role=status]')).to_contain_text('磁盘 1 条 · 本次编辑 1 条')
            assert not recover.locator('details').get_attribute('open') and not recover.locator('textarea').count()
            page.screenshot(path=str(o.out/'history-conflict.png'))
            recover.locator('summary').click()
            expect(recover.get_by_role('textbox',name='磁盘元数据')).to_have_value(re.compile('A2-conflict'))
            recover.locator('summary').click()
            with page.expect_download() as disk_dl:recover.get_by_role('button',name='下载磁盘原件').click()
            verify_download(disk_dl.value,o.out/'synthetic-compared-disk.jsonl',current_file.read_bytes())
            recover.get_by_role('button',name='另存为新会话').click()
            expect(recover).to_contain_text('原会话未被覆盖')
            assert [p for p in file.parent.glob('导入-*.jsonl') if p.read_bytes()==saved], 'Draft not restored as independent exact bytes'
            recover.get_by_role('button',name='重载磁盘版本').click();expect(recover).not_to_be_visible()
            assert sha(current_file)==conflict['revision'] and sha(file)==before
        else:
            trigger.click();dlg.get_by_role('searchbox').fill('导入预览标记')
            expect(dlg.locator('.h-row')).to_have_count(1);dlg.locator('.h-row').click()
            expect(dlg.locator('pre')).to_contain_text('D2-A2')
            with page.expect_download() as dl:dlg.get_by_role('button',name='导出 JSONL',exact=True).click()
            verify_download(dl.value,o.out/'synthetic-history-restored-after-restart.jsonl',native_fixture())
            dlg.get_by_role('button',name='关闭',exact=True).click()
        output={'mode':o.mode,'initializedSynthetic':True,'activeWebView':True,'origin':o.origin,
           'unchangedPreviewBytes':before,'safeClickPath':'聊天 → 选择角色 → 顶栏时钟 → 搜索/预览 → 取消或关闭',
           'verified':['open','search','preview','cancel-delete','keyboard-focus','same-file-bytes']+(['upload','jsonl-exact-download','rename','delete','backup-restore','real-save-conflict','frozen-draft-download','compare','bounded-body-first','raw-meta-on-demand','compared-disk-exact','draft-as-new','reload-without-overwrite'] if o.mode=='write' else ['restored-file-reopened','exact-archived-JSONL-after-restart']),
           'legacyWindowShown':False,'scope':'isolated local app; no live QQ, inference or user data'}
        (o.out/('history-'+o.mode+'.json')).write_text(json.dumps(output,indent=2,ensure_ascii=False),encoding='utf-8')
        print(json.dumps(output,ensure_ascii=False))
if __name__=='__main__':
    a=argparse.ArgumentParser();a.add_argument('--cdp',required=True);a.add_argument('--origin',required=True);a.add_argument('--profile',required=True,type=Path);a.add_argument('--out',required=True,type=Path);a.add_argument('--mode',choices=['write','reopen'],required=True);run(a.parse_args())
