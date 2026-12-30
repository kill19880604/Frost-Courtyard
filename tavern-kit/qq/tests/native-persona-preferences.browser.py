import argparse,json,os,subprocess
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
a=argparse.ArgumentParser();a.add_argument('--node',required=True);a.add_argument('--out',required=True);o=a.parse_args();HERE=Path(__file__).resolve().parent;OUT=Path(o.out).resolve();OUT.mkdir();NODE=Path(o.node).resolve(strict=True)
env={k:os.environ[k] for k in ('SystemRoot','WINDIR','ComSpec','USERPROFILE','LOCALAPPDATA','APPDATA','TEMP','TMP','SystemDrive','ProgramFiles','ProgramFiles(x86)','ProgramData') if k in os.environ};env['PATH']=str(NODE.parent)+r';C:\Windows\System32;C:\Windows';env['FROST_MANAGED_INSTALL']='1'
proc=subprocess.Popen([str(NODE),str(HERE/'native-persona-preset-parity-fixture.mjs')],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,encoding='utf8',env=env,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
def read():
 line=proc.stdout.readline();assert line,proc.stderr.read();d=json.loads(line);assert d['synthetic'];return d
def cmd(x):proc.stdin.write(x+'\n');proc.stdin.flush();return read()
cases=[];outside=[];errors=[]
try:
 info=read();origin=info['origin']
 with sync_playwright() as p:
  b=p.chromium.launch(channel='msedge',headless=True,chromium_sandbox=True,env=env,args=['--disable-background-networking','--disable-gpu','--disable-component-update','--no-first-run']);c=b.new_context(viewport={'width':1100,'height':860});c.route('**/*',lambda r:r.continue_() if r.request.url.startswith((origin+'/','data:','blob:')) else (outside.append(r.request.url),r.abort())[1]);page=c.new_page();page.on('pageerror',lambda e:errors.append(str(e)));page.set_default_timeout(15000);btn=lambda n:page.get_by_role('button',name=n,exact=True)
  def mark(s):cases.append(s);page.screenshot(path=str(OUT/(str(len(cases)).zfill(2)+'.png')))
  def prefs(multi,auto):
   btn('人设行为设置').click();m=page.get_by_label('允许同一角色或群聊关联多个人设');al=page.get_by_label('切换人设时自动锁定当前原单聊');m.set_checked(multi);al.set_checked(auto);btn('保存人设行为').click();expect(btn('人设行为设置')).to_be_visible();s=cmd('snapshot');assert s['multiConnections']==multi and s['autoLock']==auto
  def create(name,desc):
   btn('新建人设').click();page.get_by_label('称呼').fill(name);page.get_by_label('人设描述').fill(desc);btn('保存人设').click();expect(page.get_by_role('heading',name=name)).to_be_visible();return next(x['id'] for x in cmd('snapshot')['personas'] if x['name']==name)
  def associate(id):
   page.get_by_label('选择人设').select_option(id);btn('关联角色或群聊').click();page.get_by_label('关联目标').select_option(value=json.dumps(['character','actor-b.png'],separators=(',',':')));btn('保存关联').click();expect(page.get_by_role('button',name='解除关联',exact=False)).to_be_visible()
  def open_history(role='actor-a.png'):
   btn('角色资料').click();page.locator("[data-role-id='"+role+"']").click();btn('查看聊天记录').click();page.locator("[data-history-id='原历史.jsonl']").click();expect(btn('发送本机测试消息')).to_be_enabled()
  page.goto(origin+'/native/#launch='+info['ticket']);expect(page.get_by_text('你好，合成主人',exact=True)).to_be_visible();btn('我的设定').click();prefs(True,True);mark('actual original multi association and auto-lock preference bits explicit save')
  A=create('合成人设偏好甲','其他合成描述');B=create('合成人设偏好乙','第二套纯合成描述');associate(A);associate(B);s=cmd('snapshot');assert s['descriptions'][A]['connections']==s['descriptions'][B]['connections']==[{'type':'character','id':'actor-b.png'}]
  open_history('actor-b.png');chooser=page.locator('[data-native-persona-choice=v1]');expect(chooser).to_be_visible();choose=chooser.get_by_label('选择当前原会话的人设');assert set(choose.locator('option').evaluate_all('(xs)=>xs.map(x=>x.value)'))=={'',A,B}
  page.get_by_role('textbox',name='本机合成消息').fill('多关联选择的单聊合成');choose.select_option(A);btn('取消人设选择').click();btn('发送本机测试消息').click();expect(page.locator('#status')).to_contain_text('请先明确选择当前原会话关联的人设');assert cmd('snapshot')['requestCount']==0
  choose.select_option(A);btn('发送本机测试消息').click();expect(page.get_by_text('多关联选择的单聊合成',exact=True)).to_be_visible();expect(btn('发送本机测试消息')).to_be_enabled();s=cmd('snapshot');assert s['b'][0]['name']=='合成人设偏好甲' and s['bLock'] is None and s['user_avatar']==info['user_avatar'] and s['requestCount']==1;mark('third active: actual solo chooser cancel sends nothing then explicit related A produces only scoped speaker, no hidden profile or chat lock')
  btn('我的设定').click()
  for ident in [A,B]:
   page.get_by_label('选择人设').select_option(ident);btn('关联角色或群聊').click();page.get_by_label('关联目标').select_option(value=json.dumps(['group','group-fixture'],separators=(',',':')));btn('保存关联').click();expect(page.get_by_role('button',name='解除关联 群',exact=True)).to_be_visible()
  btn('最近与群聊').click();page.locator('[data-native-group="group-fixture"]').click();page.locator('[data-group-history="group-fixture"]').click();chooser=page.locator('[data-native-persona-choice=v1]');expect(chooser).to_be_visible();choose=chooser.get_by_label('选择当前原会话的人设');assert set(choose.locator('option').evaluate_all('(xs)=>xs.map(x=>x.value)'))=={'',A,B}
  page.get_by_role('textbox',name='群消息').fill('多关联选择的群聊合成');choose.select_option(A);btn('取消人设选择').click();btn('发送本机测试消息').click();expect(page.locator('#status')).to_contain_text('请先明确选择当前原会话关联的人设');assert cmd('snapshot')['requestCount']==1
  choose.select_option(B);btn('发送本机测试消息').click();expect(page.get_by_text('多关联选择的群聊合成',exact=True)).to_be_visible();expect(btn('发送本机测试消息')).to_be_enabled();s=cmd('snapshot');assert s['groupLastUser']=='合成人设偏好乙' and s['groupLock'] is None and s['user_avatar']==info['user_avatar'] and s['requestCount']==2;mark('actual group candidates are only group-linked A/B; cancel no send then explicit B exact scoped group speaker; no hidden group/profile state')
  btn('我的设定').click()
  prefs(False,True);s=cmd('snapshot');assert s['descriptions'][A]['connections']==s['descriptions'][B]['connections']==[{'type':'character','id':'actor-b.png'},{'type':'group','id':'group-fixture'}];mark('multi allows exact shared target; disable multi preserves both existing original rows')
  open_history();btn('我的设定').click();page.get_by_label('选择人设').select_option(B);btn('设为当前人设').click();expect(btn('解除当前原会话人设锁')).to_be_enabled();s=cmd('snapshot');assert s['aLock']==B and s['bLock'] is None
  open_history();box=page.get_by_role('textbox',name='本机合成消息');box.fill('自动锁定当前单聊的合成核验');btn('发送本机测试消息').click();expect(page.get_by_text('自动锁定当前单聊的合成核验',exact=True)).to_be_visible();expect(btn('发送本机测试消息')).to_be_enabled();s=cmd('snapshot');assert s['a'][0]['name']=='合成人设偏好乙' and s['calls'][-1]['persona'] is True and s['bLock'] is None;mark('explicit switch from current solo auto-locks only that original header, actual fake turn uses exact persona')
  btn('我的设定').click();prefs(False,False);page.get_by_label('选择人设').select_option(A);btn('设为当前人设').click();expect(btn('设为当前人设')).to_be_disabled();s=cmd('snapshot');assert s['aLock']==B and s['user_avatar']==A;mark('disable auto-lock and select another active persona preserves pre-existing original solo lock')
  info=cmd('restart');origin=info['origin'];page.goto(origin+'/native/#launch='+info['ticket']);expect(page.get_by_text('你好，合成人设偏好甲',exact=True)).to_be_visible();btn('我的设定').click();btn('人设行为设置').click();expect(page.get_by_label('允许同一角色或群聊关联多个人设')).not_to_be_checked();expect(page.get_by_label('切换人设时自动锁定当前原单聊')).not_to_be_checked();assert info['aLock']==B and info['bLock'] is None;mark('restart persisted original behavior fields and only explicit solo lock')
  assert not outside and not errors;c.close();b.close()
 (OUT/'result.json').write_text(json.dumps({'scope':'actual isolated headless native + synthetic local SSE','cases':cases,'outside':outside,'errors':errors},ensure_ascii=False,indent=2),'utf8');print(json.dumps({'passed':len(cases)}))
finally:
 if proc.poll() is None:
  proc.stdin.write('stop\n');proc.stdin.flush();proc.stdin.close()
  try:proc.wait(timeout=20)
  except subprocess.TimeoutExpired:proc.terminate();proc.wait(timeout=8)

