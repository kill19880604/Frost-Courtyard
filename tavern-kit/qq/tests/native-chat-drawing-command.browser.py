"""Actual Edge native command entry + same-run synthetic Work/Agent/Bridge. No real provider or GPU."""
import json,subprocess,sys,shutil
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
HERE=Path(__file__).resolve().parent;OUT=Path(sys.argv[1]).resolve();OUT.mkdir(parents=True,exist_ok=True)
nodeArg=sys.argv[sys.argv.index('--node')+1] if '--node' in sys.argv else shutil.which('node')
if not nodeArg:raise RuntimeError('Supply reviewed Node via --node')
child=subprocess.Popen([str(Path(nodeArg).resolve(strict=True)),str(HERE/'native-chat-drawing-review-fixture.mjs')],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,encoding='utf8')
cases=[];outside=[];errors=[]
def cmd(x):child.stdin.write(x+'\n');child.stdin.flush();return json.loads(child.stdout.readline())
def mark(s):cases.append(s);print('PASS',s,flush=True)
try:
 line=child.stdout.readline()
 if not line:raise RuntimeError('fixture failed: '+child.stderr.read()[:1000])
 info=json.loads(line);origin=info['origin'];baseline=info['baseline']
 with sync_playwright() as p:
  browser=p.chromium.launch(channel='msedge',headless=True,args=['--mute-audio']);ctx=browser.new_context(viewport={'width':1120,'height':820});ctx.route('**/*',lambda r:r.continue_() if r.request.url.startswith(origin+'/') or r.request.url.startswith('blob:') else (outside.append(r.request.url),r.abort())[1]);page=ctx.new_page();page.set_default_timeout(20000);page.on('pageerror',lambda e:errors.append(str(e)))
  btn=lambda n:page.get_by_role('button',name=n,exact=True);status=page.locator('#status')
  page.goto(origin+'/native/#launch='+info['ticket']);expect(page.locator('#page-title')).to_have_text('工作区',timeout=25000);btn('角色资料').click();page.locator('[data-role-id="actor-b.png"]').click();btn('查看聊天记录').click();page.locator('[data-history-id="原历史.jsonl"]').click();draft=page.get_by_label('本机合成消息',exact=True);send=btn('发送本机测试消息');expect(draft).to_be_enabled()
  def submit(field,text):field.fill(text);send.click()
  submit(draft,'/icw anima-quality.json');expect(status).to_contain_text('已选择聊天配图精画档',timeout=30000);expect(draft).to_have_value('');x=cmd('snapshot');assert x['mode']=='quality' and x['tools']==baseline['tools'] and x['rows']['solo']['sha']==baseline['rows']['solo']['sha'];mark('real composer /icw changes only fixed chat drawing mode; no ordinary response or history mutation')
  submit(draft,'/icw arbitrary.json');expect(status).to_contain_text('没有发送普通模型',timeout=30000);expect(draft).to_have_value('/icw arbitrary.json');x=cmd('snapshot');assert x['rows']['solo']['sha']==baseline['rows']['solo']['sha'] and x['mode']=='quality';mark('unsupported slash retained as unsent editable draft; unchanged history')
  submit(draft,'/sd last');expect(status).to_contain_text('合成配图测试原件已加入当前聊天',timeout=60000);expect(draft).to_have_value('');expect(page.get_by_text('/sd last',exact=True)).to_be_visible();btn('查看原图片').click();picture=page.locator('[data-message-number] .cw-native-history-media img');expect(picture).to_be_visible(timeout=20000);expect(picture).not_to_have_js_property('naturalWidth',0);x=cmd('snapshot');assert x['rows']['solo']['count']==baseline['rows']['solo']['count']+2 and x['rows']['solo']['matchesPrefix'] and x['rows']['solo']['media']==[{'type':'image','exists':True}] and x['rows']['solo']['lastUser']=='/sd last' and x['rows']['other']['sha']==baseline['rows']['other']['sha'] and x['tools']==baseline['tools'];mark('real composer /sd last writes one canonical synthetic image in selected role history, exact old prefix and other role retained')
  draft.fill('独立未发送草稿必须保留');btn('保存草稿').click();btn('为本条配图').click();dialog=page.get_by_role('dialog');expect(dialog).to_be_visible();dialog.get_by_role('button',name='取消',exact=True).click();expect(dialog).to_have_count(0);assert cmd('snapshot')['rows']['solo']['sha']==x['rows']['solo']['sha'];expect(draft).to_have_value('独立未发送草稿必须保留');btn('为本条配图').click();expect(dialog).to_be_visible();dialog.get_by_role('button',name='确认配图',exact=True).click();expect(status).to_contain_text('合成配图测试原件已加入当前聊天',timeout=60000);expect(draft).to_have_value('独立未发送草稿必须保留');x2=cmd('snapshot');assert x2['rows']['solo']['count']==x['rows']['solo']['count']+2 and x2['rows']['solo']['media']==[{'type':'image','exists':True}] and x2['rows']['other']['sha']==baseline['rows']['other']['sha'];x=x2;mark('actual old header draw confirmation: cancel no change, confirmed image keeps independent unsent draft')
  btn('最近与群聊').click();page.locator('[data-native-group="group-fixture"]').click();page.locator('[data-group-history="group-fixture"]').click();group=page.get_by_label('群消息',exact=True);expect(group).to_be_enabled();submit(group,'/sd face');expect(status).to_contain_text('合成配图测试原件已加入当前聊天',timeout=60000);expect(group).to_have_value('');expect(page.get_by_text('/sd face',exact=True)).to_be_visible();btn('查看原图片').click();expect(picture).to_be_visible();expect(picture).not_to_have_js_property('naturalWidth',0);final=cmd('snapshot');assert final['rows']['group']['matchesPrefix'] and final['rows']['group']['media']==[{'type':'image','exists':True}] and final['rows']['group']['lastUser']=='/sd face' and final['rows']['solo']['sha']==x['rows']['solo']['sha'] and final['rows']['other']['sha']==baseline['rows']['other']['sha'] and final['worker']==final['qq']==0 and final['tools']==baseline['tools'];assert not outside and not errors,(outside,errors);mark('real group /sd face appends only group image, no worker/QQ/network, auto tools remain off')
  ctx.close();browser.close()
 (OUT/'results.json').write_text(json.dumps({'cases':cases,'externalRequests':len(outside),'pageErrors':len(errors),'workerCalls':0,'qqCalls':0,'actualGpuCalls':0,'syntheticOnly':True},ensure_ascii=False,indent=2),encoding='utf8')
except Exception:
 print('browser errors',errors,'outside count',len(outside),flush=True);raise
finally:
 if child.poll() is None:
  try:child.stdin.write('stop\n');child.stdin.flush();child.wait(timeout=12)
  except Exception:child.terminate();child.wait(timeout=10)
