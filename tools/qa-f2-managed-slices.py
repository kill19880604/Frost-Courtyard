"""Extra actual desktop view checks. Strictly the isolated B profile and installed host identified by the supervising QA launcher."""
import argparse,json,hashlib,time,importlib.util
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright,expect
from qa_managed_fixture import checked
def digest(b):return hashlib.sha256(b).hexdigest()
def run(o):
 p=Path(o.program).absolute();s=Path(o.profile).absolute();out=Path(o.out).absolute();info=checked(p,s,out);out.mkdir(parents=True,exist_ok=True)
 for u in [o.origin,o.cdp]:
  v=urlparse(u);assert v.scheme=='http' and v.hostname=='127.0.0.1' and not v.username and not v.password and not v.query and v.path in ('','/') and 18000<v.port<48000
 root=info['project'];sp=importlib.util.spec_from_file_location('native',root/'Source/tools/qa-native-bookmarks-ui.py');native=importlib.util.module_from_spec(sp);sp.loader.exec_module(native)
 proofs={'phase':o.mode,'programReceiptHostSha':info['hostSha256'],'scope':'actual protected QA EXE and loaded UI, synthetic data; no provider or QQ'}
 def checkpoint():
  (out/(o.mode+'-f2-managed-ui.json')).write_text(json.dumps(proofs,indent=2,ensure_ascii=False),'utf8')
 proofs['result']='in-progress';checkpoint()
 with sync_playwright() as pw:
  b=pw.chromium.connect_over_cdp(o.cdp,timeout=14000);tabs=[(c,page) for c in b.contexts for page in c.pages if page.url.startswith(o.origin+'/')];assert len(tabs)==1
  c,page=tabs[0];assert page.evaluate('window.SillyTavern.getContext().name1')=='Storage QA'
  actor=native.open_parent(page,'character',False);avatar=actor['avatar'];assert avatar=='FrostP04NativeQA.png'
  base=info['web']/'chats'/Path(avatar).stem;physical=base.resolve(strict=True)
  allowed=[info['web']/'chats'/Path(avatar).stem,s/'Data/Conversations/Web/chats'/Path(avatar).stem]
  assert physical in allowed and physical.is_relative_to(s)
  name='F2-G2-合成万条历史';f=physical/(name+'.jsonl')
  rows=[{'chat_metadata':{'integrity':'f2-B-synthetic'}}]+[{'name':'合成甲','mes':f'第 {i:05} 条 · 霜庭 G2 测试','send_date':'2026-01-01T00:00:00Z'} for i in range(1,10001)]
  raw=('\r\n'.join(json.dumps(x,ensure_ascii=False,separators=(',',':')) for x in rows)+'\r\n').encode()
  if not f.exists():
   assert o.mode=='write'
   with f.open('xb') as fp:fp.write(raw)
  assert f.resolve(strict=True)==f and digest(f.read_bytes())==digest(raw)
  page.locator('#cw-history').click();dlg=page.locator('#cw-history-manager');row=dlg.locator('[data-history-id="'+name+'"]');expect(row).to_be_visible(timeout=17000)
  start=time.perf_counter()
  with page.expect_response(lambda r:r.url==o.origin+'/api/chats/window') as resp:row.click()
  expect(dlg.locator('pre')).to_contain_text('第 10000 条');elapsed=round((time.perf_counter()-start)*1000,2);response=resp.value;d=response.json();assert response.ok and d['revision']==digest(raw) and len(d['rows'])==24 and d['coldBytes']==0
  dlg.get_by_role('button',name='上一页').click();expect(dlg.locator('pre')).to_contain_text('第 09976 条');dlg.get_by_role('button',name='下一页').click();expect(dlg.locator('pre')).to_contain_text('第 10000 条')
  page.screenshot(path=str(out/f'{o.mode}-已安装EXE-万条历史.png'));dlg.get_by_role('button',name='关闭',exact=True).click();assert digest(f.read_bytes())==digest(raw)
  proofs['history']={'clickToRenderMs':elapsed,'diskBytes':len(raw),'windowBytes':d['windowBytes'],'returnedBytes':len(response.body()),'revision':d['revision'],'lastPageCount':len(d['rows'])}
  checkpoint()
  nav=page.locator('#rightNavDrawerIcon');entry=page.locator('#cw-role-vault-entry')
  if not entry.is_visible() and nav.is_visible():nav.click()
  if not entry.is_visible():
   role=page.get_by_text('角色',exact=True)
   if role.count()==1 and role.is_visible():role.click()
  expect(entry).to_be_visible();entry.click();vault=page.locator('dialog[aria-labelledby="cw-role-vault-title"]')
  expect(vault).to_be_visible();opt=vault.locator('#cw-vault-avatar option').evaluate_all('(xs)=>xs.map(x=>x.value)');assert avatar in opt
  button=vault.get_by_role('button',name='选择整角色归档文件');expect(button).to_be_visible();button.scroll_into_view_if_needed()
  rect=button.bounding_box();assert rect and rect['height']>=44;assert button.evaluate("(b)=>{const r=b.getBoundingClientRect();return b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));}")
  # Hit the real button and cancel the native picker via DevTools. No user files are opened.
  with page.expect_file_chooser() as chooser:button.click()
  chooser.value.set_files([]);expect(vault).to_be_visible();page.screenshot(path=str(out/f'{o.mode}-已安装EXE-角色归档入口.png'));vault.get_by_role('button',name='关闭',exact=True).click()
  proofs['vault']={'visibleButtonOpenedFileChooser':True,'targetHeight':rect['height'],'sameRoleAvatarListed':True,'noFileSelected':True}
  checkpoint()
  logicalWorlds=info['web']/'worlds';worlds=logicalWorlds.resolve(strict=True);assert worlds in [logicalWorlds,s/'Data/Memories/Web/worlds'] and worlds.is_relative_to(s)
  wname='F2-G2-合成世界书';wf=worlds/(wname+'.json')
  wb=(json.dumps({'entries':{'0':{'uid':0,'key':['霜庭合成'],'comment':'已安装入口','content':'F2 合成世界书原文','constant':False,'disable':False,'position':0,'order':100,'selective':True,'keysecondary':[],'probability':100,'useProbability':True,'privateTestOnly':{'large':'9007199254740993'}}}},ensure_ascii=False,indent=2)+'\n').encode()
  if not wf.exists():
   assert o.mode=='write'
   with wf.open('xb') as fp:fp.write(wb)
  assert wf.resolve(strict=True)==wf and digest(wf.read_bytes())==digest(wb)
  worldaction=page.locator('#right-nav-panel .cw-page-actions').get_by_role('button',name='世界书',exact=True)
  expect(worldaction).to_be_visible();worldaction.click();world=page.locator('#cw-worldbook-panel');expect(world).to_be_visible()
  world.locator('[data-refresh]').click();expect(world.locator('[data-book]')).to_be_visible();world.locator('[data-book]').select_option(wname);body=world.locator('textarea[name=content]');expect(body).to_have_value('F2 合成世界书原文')
  world.locator('[data-edit]').click();body.fill('临时草稿，不得落盘');world.locator('[data-cancel]').click();expect(body).to_have_value('F2 合成世界书原文');assert digest(wf.read_bytes())==digest(wb)
  page.screenshot(path=str(out/f'{o.mode}-已安装EXE-世界书.png'));proofs['worldbook']={'reloadedOriginal':True,'canceledDraftDidNotWrite':True,'sourceSha256':digest(wb)}
  page.locator('#cw-chat-home').click()
  # Inspect the actual V8 sources already active in this target, not a resource re-download.
  cdp=c.new_cdp_session(page);ids={};cdp.on('Debugger.scriptParsed',lambda e:ids.update({urlparse(e.get('url','')).path:e['scriptId']}) if e.get('url') else None);cdp.send('Debugger.enable')
  got={};ledger=json.loads((p/'.frost-program-v2.json').read_text(encoding='utf-8-sig'))['files']
  for n in ['history-manager.js','st-history-adapter.js','role-vault.js','worldbook-panel.js','worldbook-bridge.js']:
   matches=[(u,i) for u,i in ids.items() if u.endswith('/courtyard-workspace/'+n)];assert len(matches)==1,(n,list(ids)[-5:]);code=cdp.send('Debugger.getScriptSource',{'scriptId':matches[0][1]})['scriptSource'].encode()
   h=digest(code);rel='extensions/courtyard-workspace/'+n;assert h==ledger[rel]['sha256']==digest((p/rel).read_bytes());got[n]=h
  cdp.send('Debugger.disable');cdp.detach();proofs['actualV8']=got
 proofs['result']='pass';checkpoint()
if __name__=='__main__':
 a=argparse.ArgumentParser()
 for k in ['program','profile','out','origin','cdp']:a.add_argument('--'+k,required=True)
 a.add_argument('--mode',required=True,choices=['write','reopen']);run(a.parse_args())
