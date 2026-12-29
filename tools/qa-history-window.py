"""Synthetic, local-only post-F1 functional/performance run. Never attaches to production."""
import importlib.util,json,hashlib,shutil,time,uuid
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
src=Path(__file__).resolve().parents[1];root=src.parent
s=importlib.util.spec_from_file_location('isolated',src/'tools/qa-p04-native-standalone.py');q=importlib.util.module_from_spec(s);s.loader.exec_module(q)
def run():
    out=root/'Cache/S0-QA'/('History-Window-'+uuid.uuid4().hex[:10]);out.mkdir()
    st,node,_,_=q.preflight('D11-1228-r7a',out,True)
    files=['SillyTavern/src/endpoints/chats.js','tavern-kit/core/history-window.mjs','tavern-kit/core/s0-role-data-roots.mjs','SillyTavern/src/managed-runtime.js','extensions/courtyard-workspace/history-manager.js','extensions/courtyard-workspace/st-history-adapter.js']
    for rel in files:
        d=out/'App'/rel;shutil.copyfile(src/rel,d)
        if rel.startswith('extensions/'):shutil.copyfile(src/rel,st/'public/scripts/extensions/third-party'/Path(rel).relative_to('extensions'))
    profile,cfg=q.prepare(out,st);proc,origin,token,eps=q.start(st,node,out,profile,cfg,'window')
    report={'scope':'post-F1 overlay on r7a standalone real ST, real local Edge, synthetic, not Programs desktop','overlays':{r:q.sha(src/r) for r in files},'sets':[]}
    try:
        with sync_playwright() as pw:
            b,ctx,page,trace=q.open_page(pw,origin,eps,out,'window');cdp=ctx.new_cdp_session(page);cdp.send('Performance.enable')
            def heap():return next(m['value'] for m in cdp.send('Performance.getMetrics')['metrics'] if m['name']=='JSHeapUsedSize')
            anchor=q.native.open_parent(page,'character',create=True);avatar=anchor['avatar'];folder=profile/'web/default-user/chats'/Path(avatar).stem
            sources={}
            for n in [1000,10000]:
                name=f'QA-长历史-{n}';f=folder/(name+'.jsonl');head={'chat_metadata':{'integrity':'test'},'character_name':'合成甲','user_name':'Storage QA'}
                with f.open('wb') as fp:
                    for row in [head]+[{'name':'合成甲','mes':f'定位第{i:05}条 '+'工程测试🌏'*15,'send_date':'2026-01-01T00:00:00Z'} for i in range(1,n+1)]:fp.write((json.dumps(row,ensure_ascii=False,separators=(',',':'))+'\r\n').encode('utf8'))
                sources[n]=(name,f,q.sha(f))
            for n,(name,f,rev) in sources.items():
                ls_started=time.perf_counter();page.locator('#cw-history').click()
                dlg=page.locator('#cw-history-manager');row=dlg.locator('[data-history-id="'+name+'"]');expect(row).to_be_visible(timeout=20000)
                list_ms=round((time.perf_counter()-ls_started)*1000,2);samples=[]
                for trial in range(3):
                    h0=heap();t=time.perf_counter()
                    with page.expect_response(lambda r:r.url==origin+'/api/chats/window' and r.request.method=='POST') as response:row.click()
                    expect(dlg.locator('pre')).to_contain_text(f'定位第{n:05}条')
                    elapsed=round((time.perf_counter()-t)*1000,2);r=response.value;page_data=r.json();assert r.ok and page_data['revision']==rev and len(page_data['rows'])==24
                    assert page_data['coldBytes']==0,(n,page_data['coldBytes'])
                    samples.append({'clickToRenderedMs':elapsed,'windowBytes':page_data['windowBytes'],'returnedBytes':len(r.body()),'heapBytesBefore':h0,'heapBytesAfter':heap()})
                    dlg.get_by_role('button',name='上一页').click();expect(dlg.locator('pre')).to_contain_text(f'定位第{n-24:05}条')
                    content=dlg.locator('pre').inner_text();assert len(content.splitlines())==24 and f'定位第{n:05}条' not in content
                    dlg.get_by_role('button',name='下一页').click();expect(dlg.locator('pre')).to_contain_text(f'定位第{n:05}条')
                page.screenshot(path=str(out/f'合成历史-{n}-条.png'));assert q.sha(f)==rev
                report['sets'].append({'n':n,'fileBytes':f.stat().st_size,'listAndRenderMs':list_ms,'samples':samples,'sourceUnchanged':True})
                dlg.get_by_role('button',name='关闭',exact=True).click()
            # Verify a same-size external record change invalidates a previously displayed selection.
            name,f,rev=sources[10000];page.locator('#cw-history').click();dlg=page.locator('#cw-history-manager');row=dlg.locator('[data-history-id="'+name+'"]');expect(row).to_be_visible()
            data=f.read_bytes();f.write_bytes(data.replace('定位第10000条'.encode(),'定位第20000条'.encode()))
            with page.expect_response(lambda r:r.url==origin+'/api/chats/window') as bad:row.click()
            assert bad.value.status==409;expect(dlg.locator('pre')).to_contain_text('已更新');expect(dlg.get_by_role('button',name='删除',exact=True)).to_have_count(0)
            dlg.get_by_role('button',name='关闭',exact=True).click()
            group=q.native.open_parent(page,'group',create=True);gf=profile/'web/default-user/group chats'/(group['parent']+'.jsonl')
            boundaries=page.evaluate("""async cfg=>{const s=await import('/script.js'),post=async obj=>{const r=await fetch('/api/chats/window',{method:'POST',headers:s.getRequestHeaders(),body:JSON.stringify(obj)});return r.status;};return [await post({group_id:cfg.id,file_name:cfg.g,revision:cfg.rev}),await post({group_id:cfg.id,file_name:cfg.a,revision:cfg.w}),await post({group_id:cfg.id,avatar_url:cfg.avatar,file_name:cfg.g,revision:cfg.rev})]}""",{'id':group['group'],'g':group['parent'],'rev':q.sha(gf),'a':name,'w':rev,'avatar':avatar})
            assert boundaries==[200,404,404];report['groupMembershipChecks']=boundaries
            report['staleStatus']=409;report['remoteProviderResponses']=sum(1 for e in trace['requests'] if not e['url'].startswith((origin+'/','data:','blob:')));assert report['remoteProviderResponses']==0
            cdp.detach();ctx.close();b.close()
    finally:report['stop']=q.stop(proc,origin,token);(out/'report.json').write_text(json.dumps(report,indent=2,ensure_ascii=False),'utf8')
    print(json.dumps(report,ensure_ascii=False));print(out)
if __name__=='__main__':run()
