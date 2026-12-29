"""Verify real bundled jQuery + toastr with ST's real escape option, no real accounts.
Headless component only: not a substitute for the desktop G2 click-through.
"""
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread
from playwright.sync_api import sync_playwright,expect
import json
ROOT=Path(__file__).resolve().parents[1]/'SillyTavern'/'public'
FILES={'/jquery.js':ROOT/'lib/jquery-3.5.1.min.js','/toast.js':ROOT/'lib/toastr.min.js','/rev.js':ROOT/'scripts/frost-revisions.js'}
class Site(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path=='/':body=b'<meta charset=utf-8><script src=/jquery.js></script><script src=/toast.js></script><h1>Conflict QA</h1>';typ='text/html'
        elif self.path in FILES:body=FILES[self.path].read_bytes();typ='text/javascript'
        else:self.send_error(404);return
        self.send_response(200);self.send_header('Content-Type',typ+'; charset=utf-8');self.send_header('Content-Length',str(len(body)));self.end_headers();self.wfile.write(body)
    def log_message(self,*_):pass
if __name__=='__main__':
    server=ThreadingHTTPServer(('127.0.0.1',0),Site);Thread(target=server.serve_forever,daemon=True).start()
    try:
        with sync_playwright() as pw:
            b=pw.chromium.launch(channel='msedge',headless=True);p=b.new_page();p.goto('http://127.0.0.1:%d/'%server.server_port)
            p.evaluate("""async()=>{toastr.options={escapeHtml:true,timeOut:0,showDuration:0,hideDuration:0};
              const {showConflict}=await import('/rev.js'), rows=[{chat_metadata:{integrity:'test'}},{name:'Test',mes:'原始编辑内容'}];
              window.saved=[];window.reloaded=0;
              showConflict(rows,{error:{draft:'conflict-fixture.jsonl',error:'磁盘与编辑不同'},current:()=>true,
               read:async()=>[{chat_metadata:{integrity:'test'}},{name:'Test',mes:'磁盘新记录'}],
               saveAs:async(file,id)=>{saved.push({body:await file.text(),id});return ['独立副本']},reload:async()=>{reloaded++}});
              rows[1].mes='之后发生的编辑';}""")
            n=p.locator('#toast-container .toast');expect(n).to_be_visible()
            assert p.evaluate('toastr.options.escapeHtml===true')
            blob=p.evaluate("""async()=>await (await fetch(document.querySelector('#toast-container a[download]').href)).text()""")
            assert json.loads(blob.splitlines()[1])['mes']=='原始编辑内容'
            n.get_by_role('button',name='比较与恢复').click();d=p.locator('#cw-conflict-recovery')
            d.get_by_role('button',name='比较内容').click();expect(d.locator('pre')).to_contain_text('磁盘新记录');expect(d.locator('pre')).to_contain_text('原始编辑内容')
            d.get_by_role('button',name='另存为新会话').click();expect(d).to_contain_text('原会话未被覆盖')
            assert p.evaluate('saved[0].body')==blob
            d.get_by_role('button',name='重载磁盘版本').click();expect(d).not_to_be_visible();assert p.evaluate('reloaded')==1

            # Large metadata isn't rendered before expansion, and page navigation
            # exposes its untruncated tail without adding the entire transcript to DOM.
            p.evaluate("""async()=>{toastr.remove();const {showConflict}=await import('/rev.js');
              const m='X'.repeat(6300)+'META-END',a=[{chat_metadata:{unknown:m}},{name:'A',mes:'same'}],b=[{chat_metadata:{unknown:m}},{name:'A',mes:'same',extra:{vendor:1}}];
              Object.defineProperty(b,'loadedRevision',{value:'disk-rev'});window.reloaded=0;window.diskCalls=[];
              showConflict(a,{error:{},current:()=>true,read:async()=>b,downloadDisk:async v=>{diskCalls.push(v);return new Blob(['disk\u2011raw'])},saveAs:async()=>[],reload:async()=>{reloaded++}});}""")
            p.emulate_media(color_scheme='dark')
            p.evaluate("""()=>{const s=document.documentElement.style;s.colorScheme='dark';s.setProperty('--cw-surface','#20242b');s.setProperty('--cw-ink','#ebeef4');s.setProperty('--cw-muted','#c2c7d1');}""")
            n=p.locator('#toast-container .toast').last;n.get_by_role('button',name='比较与恢复').click();d=p.locator('#cw-conflict-recovery')
            colors=d.evaluate("""d=>{const s=getComputedStyle(d);return {alpha:s.opacity,bg:s.backgroundColor,fill:s.backgroundImage,ink:s.color,toast:document.querySelector('#toast-container .toast:last-child')?.style.visibility};}""")
            assert colors['alpha']=='1' and colors['bg']!='rgba(0, 0, 0, 0)' and '32, 36, 43' in colors['fill'] and colors['ink']=='rgb(235, 238, 244)'
            d.get_by_role('button',name='重载磁盘版本').click();expect(d).to_contain_text('请先另存');assert p.evaluate('reloaded')==0
            d.get_by_role('button',name='比较内容').click();expect(d.locator('pre')).to_contain_text('正文与署名相同');expect(d).to_contain_text('其他字段或排列不同 1 处')
            assert not d.locator('details').get_attribute('open') and not d.locator('textarea').count()
            d.locator('summary').click();last=d.get_by_role('textbox',name='磁盘元数据');assert 0<len(last.input_value())<=2048
            while d.get_by_role('button',name='下一页').is_enabled():d.get_by_role('button',name='下一页').click()
            assert 'META-END' in last.input_value();assert d.get_by_role('button',name='下一页').is_disabled()
            with p.expect_download():d.get_by_role('button',name='下载磁盘原件').click()
            assert p.evaluate('diskCalls')==['disk-rev'];d.get_by_role('button',name='关闭',exact=True).click()
            b.close()
        print(json.dumps({'passed':True,'realBundledToast':True,'escapeHtml':True,'downloadAndImportMatch':True,'diskComparison':True}))
    finally:server.shutdown();server.server_close()
