"""Headless component acceptance. Real Frost DOM, synthetic injected repository only."""
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread
from playwright.sync_api import sync_playwright, expect
import json
SRC=Path(__file__).resolve().parents[1]/'extensions'/'courtyard-workspace'
HTML="""<meta charset=utf-8><button id=h>历史</button><script type=module>
import {openHistory} from './history-manager.js';
window.ops=[];let entries=[{file_name:'示例 A',revision:'1',last_mes:1},{file_name:'示例 B',revision:'2',last_mes:2}];
const port={scope:{label:'合成角色'},current:()=>true,origin:()=>({id:'其他'}),subscribe:()=>()=>{},list:async q=>{ops.push('list');return entries.filter(r=>r.file_name.includes(q))},load:async row=>{ops.push('read');return [{chat_metadata:{}},{name:'标记',mes:'正文 '+row.file_name}]},backups:async()=>[],protectTransition:async()=>true,open:async()=>{ops.push('open');return true},rename:async(r,n)=>{ops.push('rename');r.file_name=n;},remove:async r=>{ops.push('delete');entries=entries.filter(x=>x!==r)}};
h.onclick=e=>openHistory({opener:e.currentTarget,port});</script>"""
class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        name=self.path.split('?',1)[0].lstrip('/')
        if not name: blob=HTML.encode();typ='text/html;charset=utf-8'
        elif name in {'history-manager.js','st-history-adapter.js'}:blob=(SRC/name).read_bytes();typ='text/javascript'
        else:self.send_error(404);return
        self.send_response(200);self.send_header('Content-Type',typ);self.send_header('Content-Length',str(len(blob)));self.end_headers();self.wfile.write(blob)
    def log_message(self,*a):pass
if __name__=='__main__':
    server=ThreadingHTTPServer(('127.0.0.1',0),Handler);Thread(target=server.serve_forever,daemon=True).start()
    try:
        with sync_playwright() as pw:
            b=pw.chromium.launch(channel='msedge',headless=True)
            for size in ((1024,600),(1366,768),(2560,1440)):
                p=b.new_page(viewport=dict(width=size[0],height=size[1]))
                p.goto('http://127.0.0.1:%s/'%server.server_port);p.locator('#h').click()
                d=p.locator('#cw-history-manager');expect(d).to_be_visible()
                expect(d.get_by_role('button',name='示例 A',exact=True)).to_be_visible()
                # Keystroke and a quick click can occupy the same browser frame.
                stale=p.evaluate("""()=>{const d=document.querySelector('#cw-history-manager'),s=d.querySelector('input[type=search]');s.value='示例 A';s.dispatchEvent(new Event('input',{bubbles:true}));return !!d.querySelector('[data-history-id]');}""")
                assert not stale,'An old result remains clickable during the debounced search'
                row=d.get_by_role('button',name='示例 A',exact=True);row.click()
                expect(d.get_by_role('button',name='删除',exact=True)).to_be_visible()
                expect(d.locator('pre')).to_contain_text('正文 示例 A')
                d.get_by_role('button',name='删除',exact=True).click()
                d.get_by_role('button',name='取消',exact=True).click()
                assert p.evaluate("ops.every(x=>['list','read'].includes(x))")
                d.get_by_role('searchbox').fill('');row.click();expect(d.locator('pre')).to_contain_text('正文 示例 A')
                d.get_by_role('button',name='改名',exact=True).click();d.get_by_label('新会话名').fill('新名称')
                d.get_by_role('button',name='保存新名称',exact=True).click()
                d.get_by_role('button',name='新名称',exact=True).click()
                assert p.evaluate('ops.filter(x=>x==="rename").length')==1
                d.get_by_role('button',name='删除',exact=True).click();d.get_by_role('button',name='移除会话',exact=True).click()
                expect(d.get_by_role('button',name='新名称',exact=True)).to_have_count(0)
                d.get_by_role('searchbox').fill('示例 B');expect(d.locator('.h-row')).to_have_count(1)
                d.get_by_role('button',name='关闭',exact=True).click()
                expect(p.locator('#h')).to_be_focused();p.close()
            b.close()
        print(json.dumps({'viewports':[[1024,600],[1366,768],[2560,1440]],'result':'pass','scope':'component with injected fixture port'}))
    finally:server.shutdown();server.server_close()
