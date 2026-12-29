import json,subprocess,sys,urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
node=Path(__file__).with_suffix('.mjs')
p=subprocess.Popen(['node',str(node)],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
try:
 auth=json.loads(p.stdout.readline());origin='http://127.0.0.1:'+str(auth['port']);local=urllib.request.build_opener(urllib.request.ProxyHandler({}))
 def ctl(x):
  req=urllib.request.Request(origin+'/test/'+x,data=b'',headers={'x-qa-secret':auth['secret']});return json.load(local.open(req,timeout=4))
 with sync_playwright() as q:
  b=q.chromium.launch(channel='msedge',headless=True,args=['--disable-background-networking']);page=b.new_page();page.route('**/*',lambda r:r.continue_() if r.request.url.startswith(origin+'/') else r.abort());page.goto(origin)
  expect(page.locator('output')).to_have_text('快照 0');ctl('normal');expect(page.locator('output')).to_have_text('起点');ctl('recover')
  page.wait_for_function("events.some(e=>e.p?.label==='错过乙')");hist=page.evaluate("events.filter(e=>e.k==='history').map(e=>e.p.label)");assert hist==['起点','错过甲','错过乙'];seen=ctl('state');assert 'run1:1' in seen['ids']
  ctl('overflow');page.wait_for_function("events.some(e=>e.k==='cw:bridge-resync' && e.p?.reason==='gap_evicted')");expect(page.locator('output')).to_have_text('快照 13')
  slow=ctl('slow');page.wait_for_function("events.some(e=>e.p?.label==='受压事件6')");assert slow['writes']==1 and slow['dropped'] and slow['drains']==0
  ctl('restart');page.wait_for_function("events.some(e=>e.k==='cw:bridge-restarted' && e.p?.serverId==='run2')");expect(page.locator('output')).to_have_text('快照 0');b.close()
 print(json.dumps({'actualEdgeEventSource':True,'sdk':'actual bridge-client + endpoints','server':'actual production bus in local synthetic HTTP harness, not full QQ server','cursorReplayedOnce':hist,'evictedSnapshot':13,'syntheticBackpressuredWrites':slow['writes'],'slowDrainListenersAfterClose':slow['drains'],'unaffectedFastPage':True,'restartObserved':True},ensure_ascii=False))
finally:
 p.stdin.close()
 try:p.wait(timeout=6)
 except subprocess.TimeoutExpired:p.terminate();p.wait(timeout=6)
