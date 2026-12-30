"""Actual Edge: immutable synthetic LoRA bytes, canonical host admission, explicit model writer, CPU graph and restart."""
import json,subprocess,sys,re
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
HERE=Path(__file__).resolve().parent;OUT=Path(sys.argv[1]).resolve();OUT.mkdir(parents=True,exist_ok=True)
p=subprocess.Popen(['node',str(HERE/'native-workspace-lora-fixture.mjs')],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,encoding='utf8')
cases=[]
def receive():
 while True:
  x=p.stdout.readline()
  if not x:raise RuntimeError(p.stderr.read())
  try:return json.loads(x)
  except json.JSONDecodeError:pass
def cmd(x):p.stdin.write(x+'\n');p.stdin.flush();return receive()
def mark(s):print('PASS',s,flush=True);cases.append(s)
try:
 info=receive();origins={info['origin']};baseline=cmd('snapshot');catalog=cmd('catalog');assert catalog['partial'] and catalog['errorCount']>=1;assert {i['name']:i['compatibleEngines'] for i in catalog['items']}=={'anima/fixture.safetensors':['anima-aesthetic','anima-turbo'],'anima/fixture-38.safetensors':['anima-3.8b']}
 errors=[];outside=[]
 with sync_playwright() as w:
  b=w.chromium.launch(channel='msedge',headless=True);ctx=b.new_context(viewport={'width':1280,'height':820});ctx.route('**/*',lambda r:r.continue_() if any(r.request.url.startswith(o+'/') for o in origins) else (outside.append(r.request.url),r.abort())[1])
  page=ctx.new_page();page.on('pageerror',lambda e:errors.append(str(e)));page.set_default_timeout(16000)
  btn=lambda s:page.get_by_role('button',name=s,exact=True)
  def go(s):btn(s).click()
  def boot(i):page.goto(i['origin']+'/native/#launch='+i['ticket']);go('创作工具')
  boot(info);engine=page.get_by_label('绘图模型 / 档位');lora=page.locator('.tool-loras select').first;strength=page.locator('.tool-loras input[type=number]').first;trigger=page.locator('.tool-loras input[type=text]').first;pos=page.get_by_label('正向提示词（原样使用）');neg=page.get_by_label('负向提示词（留空使用模型默认）')
  engine.select_option('anima-turbo');expect(page.locator('.tool-loras p').nth(1)).to_contain_text('部分');assert lora.locator('option[value="anima/fixture-38.safetensors"]').count()==0
  expect(lora.locator('option[value="anima/fixture.safetensors"]')).to_have_count(1);lora.select_option('anima/fixture.safetensors');expect(trigger).to_have_value('synthetic tags');strength.fill('0.75');trigger.fill('synthetic crystal tags');pos.fill('original positive');neg.fill('original negative')
  engine.select_option('anima-3.8b');expect(lora).to_have_value('anima/fixture.safetensors');expect(strength).to_have_value('0.75');expect(trigger).to_have_value('synthetic crystal tags');expect(lora.locator('option:checked')).to_contain_text('原选择未核验');assert lora.locator('option[value="anima/fixture-38.safetensors"]').count()==1
  go('编译绘图工作流');expect(page.locator('.native-tools > [role=status]')).to_contain_text('未提交');assert page.locator('.tool-job').count()==0;assert cmd('snapshot')['wire']==[]
  page.screenshot(path=str(OUT/'24-native-lora-mismatch.png'),full_page=True);mark('actual partial catalog still lists real compatible synthetic asset; 2B→3.8B preserves old choice/strength/trigger and rejects compile without a job')
  engine.select_option('anima-turbo');expect(lora.locator('option:checked')).not_to_contain_text('原选择未核验');expect(strength).to_have_value('0.75');expect(trigger).to_have_value('synthetic crystal tags')
  writer=page.locator('.tool-writer');writer.get_by_label('画面需求').fill('带水晶标记的安静图书馆');go('用已选模型写提示词');done=writer.locator('[data-writer-status="done"]');expect(done).to_have_count(1);expect(pos).to_have_value('original positive');expect(neg).to_have_value('original negative')
  wire=cmd('snapshot')['wire'];assert len(wire)==1 and wire[0]['model']=='gpt-6.2-sol' and wire[0]['effort']=='high' and wire[0]['description']=='带水晶标记的安静图书馆',wire
  guide=' '.join(wire[0]['selectedGuide']);assert 'anima/fixture.safetensors' in guide and '0.75' in guide and 'synthetic crystal tags' in guide,wire
  done.get_by_role('button',name='应用到当前工作流草稿').click();expect(pos).to_have_value(re.compile('synthetic crystal tags.*'));expect(neg).to_have_value('original negative');go('保存草稿')
  saved=pos.input_value();fresh=cmd('restart');origins.add(fresh['origin']);boot(fresh);expect(lora).to_have_value('anima/fixture.safetensors');expect(trigger).to_have_value('synthetic crystal tags');expect(strength).to_have_value('0.75');expect(pos).to_have_value(saved);expect(neg).to_have_value('original negative')
  go('编译绘图工作流');expect(page.locator('[data-tool-status=done]').first).to_be_visible();go('查看结果');go('查看完整工作流 / 请求参数') if page.get_by_role('button',name='查看完整工作流 / 请求参数').count() else page.get_by_text('查看完整工作流 / 请求参数',exact=True).click()
  payload=json.loads(page.locator('.native-tools details').filter(has_text='查看完整工作流 / 请求参数').locator('pre').inner_text());nodes=[n for n in payload['workflow'].values() if n.get('class_type')=='LoraLoaderModelOnly'];assert len(nodes)==1 and nodes[0]['inputs']['lora_name'].replace('\\','/')=='anima/fixture.safetensors' and nodes[0]['inputs']['strength_model']==0.75,nodes
  assert any('synthetic crystal tags' in str(v) for v in payload['workflow'].values());snap=cmd('snapshot');assert snap['weights']==baseline['weights'] and snap['engineCalls']==0 and len(snap['wire'])==1
  page.screenshot(path=str(OUT/'25-native-lora-writer-compiled.png'),full_page=True);mark('exact selected model/effort + canonical LoRA guide on wire, explicit apply, saved/reopen same recipe, CPU graph exact loader/strength/trigger; zero GPU calls or weight mutation')
  assert not errors and not outside,(errors,outside);ctx.close();b.close()
 (OUT/'native-lora-results.json').write_text(json.dumps({'scope':'actual Edge and canonical local media catalog/link, selected synthetic wire, CPU compiled workflow, synthetic safetensors headers only','cases':cases},ensure_ascii=False,indent=2),encoding='utf8')
finally:
 if p.poll() is None:
  try:p.stdin.write('stop\n');p.stdin.flush();p.wait(timeout=10)
  except Exception:p.terminate();p.wait(timeout=10)

