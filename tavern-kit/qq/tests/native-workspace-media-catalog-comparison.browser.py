"""Real headless native Web/Edge, synthetic owned Bridge, no real account/GPU/voice."""
import json, os, subprocess, sys
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
HERE=Path(__file__).resolve().parent
OUT=Path(sys.argv[1]).resolve(); NODE=Path(sys.argv[2]).resolve(strict=True)
if OUT.exists(): raise RuntimeError("fresh result directory required")
OUT.mkdir(parents=True)
env={k:os.environ[k] for k in ("SystemRoot","WINDIR","ComSpec","USERPROFILE","LOCALAPPDATA","APPDATA","TEMP","TMP","SystemDrive","ProgramFiles","ProgramFiles(x86)","ProgramData") if k in os.environ}
env["PATH"]=str(NODE.parent)+r";C:\Windows\System32;C:\Windows";env["FROST_MANAGED_INSTALL"]="1"
proc=subprocess.Popen([str(NODE),str(HERE/"native-workspace-media-trash-fixture.mjs")],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,encoding="utf-8",env=env,creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
steps=[]; photos=[]; banned=[]; errors=[]
def read():
    line=proc.stdout.readline()
    if not line: raise RuntimeError("synthetic Bridge stopped: "+proc.stderr.read()[:800])
    return json.loads(line)
def cmd(s):proc.stdin.write(s+"\n");proc.stdin.flush();return read()
def mark(x):steps.append(x);print("PASS",x,flush=True)
def shot(p,n):p.screenshot(path=str(OUT/(n+".png")));photos.append(n+".png")
try:
    info=read();assert info["synthetic"] and info["noRealEngine"];origin=info["origin"]
    with sync_playwright() as p:
        b=p.chromium.launch(channel="msedge",headless=True,chromium_sandbox=True,env=env,args=["--disable-background-networking","--disable-component-update","--no-first-run","--no-default-browser-check","--disable-gpu"])
        c=b.new_context(viewport={"width":1100,"height":900},accept_downloads=True)
        def route(r):
            u=r.request.url
            if u.startswith(origin+"/") or u.startswith("blob:"+origin+"/") or u.startswith("data:"):r.continue_()
            else:banned.append(u);r.abort()
        c.route("**/*",route);page=c.new_page();page.on("pageerror",lambda e:errors.append(str(e)));page.set_default_timeout(15000)
        def btn(x):return page.get_by_role("button",name=x,exact=True)
        def media_status():return page.locator(".cw-native-media [role=status]")
        page.goto(origin+"/native/#launch="+info["ticket"]);btn("素材库").click();expect(btn("合成封面")).to_be_visible()
        channel=page.get_by_label("素材渠道");expect(channel.locator("option[value=qq]")).to_have_count(1)
        expect(btn("QQ外号图")).to_have_count(0);assert "绝不可见" not in page.get_by_label("按标签筛选").inner_text()
        channel.select_option("qq");expect(btn("QQ本机图")).to_be_visible();expect(btn("合成封面")).to_have_count(0)
        btn("QQ本机图").click();expect(page.get_by_role("img",name="QQ本机图")).to_be_visible()
        btn("本机重新生成").click();expect(btn("确认本机重新生成")).to_be_visible();expect(page.get_by_label("确认 QQ 素材本机重新生成")).to_contain_text("旧记录未保存负词");assert cmd("snapshot")["qqRegenerations"]==[]
        btn("取消重新生成").click();assert cmd("snapshot")["qqRegenerations"]==[]
        btn("本机重新生成").click();btn("确认本机重新生成").click();expect(media_status()).to_contain_text("不发送 QQ")
        assert len(cmd("snapshot")["qqRegenerations"])==1 and cmd("snapshot")["queueLaunches"]==1
        mark("actual current QQ media filter, foreign exclusion, preview, explicit local regeneration warning and actual durable queue callback/cancel; no external QQ")
        btn("定位原会话").click();expect(page.get_by_text("合成QQ原位历史",exact=True)).to_be_visible()
        mark("QQ original history navigates exact active account and binding through native private QQ backplane")
        btn("素材库").click();page.get_by_label("素材渠道").select_option("qq");expect(btn("QQ本机图")).to_be_visible()
        before=cmd("snapshot");btn("移到回收区 QQ引用图").click();btn("确认移到回收区").click();expect(media_status()).to_contain_text("仍引用此原件");assert cmd("snapshot")==before;btn("取消").click()
        btn("移到回收区 QQ本机图").click();btn("确认移到回收区").click();expect(media_status()).to_contain_text("仍引用此原配方");btn("取消").click();assert cmd("snapshot")["qqSource"]==before["qqSource"];cmd("finish-local-queue");btn("移到回收区 QQ本机图").click();btn("确认移到回收区").click();expect(media_status()).to_contain_text("素材已进入回收区");moved=cmd("snapshot");assert moved["qqSource"] is None and any(x["title"]=="QQ本机图" and x["payload"]==before["qqSource"] for x in moved["trash"])
        btn("回收区").click();expect(btn("恢复素材 QQ本机图")).to_be_visible()
        cmd("switch-to-B");btn("刷新").click();expect(btn("恢复素材 QQ本机图")).to_have_count(0)
        btn("已保存素材").click();page.get_by_label("素材渠道").select_option("qq");expect(btn("QQ外号图")).to_be_visible();expect(btn("QQ本机图")).to_have_count(0)
        cmd("switch-to-A");cmd("change-binding");btn("回收区").click();expect(btn("恢复素材 QQ本机图")).to_have_count(0);cmd("restore-binding");btn("刷新").click();expect(btn("恢复素材 QQ本机图")).to_be_visible()
        new=cmd("restart");origin=new["origin"];page.goto(origin+"/native/#launch="+new["ticket"]);btn("素材库").click();btn("回收区").click();expect(btn("恢复素材 QQ本机图")).to_be_visible();btn("恢复素材 QQ本机图").click();btn("确认恢复").click();expect(media_status()).to_contain_text("素材已恢复")
        assert cmd("snapshot")["qqSource"]==before["qqSource"] and len(cmd("snapshot")["qqRegenerations"])==1
        shot(page,"00-qq-trash-reopen");mark("actual QQ owned physical delete/restore after restart, references and changed account/binding deny, queue receipt persists")
        btn("已保存素材").click();channel=page.get_by_label("素材渠道");
        channel.select_option("web");expect(btn("合成封面")).to_be_visible();page.get_by_label("按角色筛选").select_option("雪");expect(btn("合成封面")).to_be_visible()
        page.get_by_label("按模型筛选").select_option("anima-aesthetic");page.get_by_label("按标签筛选").select_option("封面");expect(btn("合成封面")).to_be_visible()
        btn("编辑标签 合成封面").click();page.get_by_label("编辑素材标签").fill("雪，封面,新标签");btn("保存标签").click();expect(media_status()).to_contain_text("标签已保存")
        assert cmd("snapshot")["tags"]["合成封面"]==["雪","封面","新标签"];btn("合成封面").click()
        page.get_by_text("文字来源与参数",exact=True).click();expect(page.locator(".cw-native-media pre")).to_contain_text("明确合成原配方")
        with page.expect_download() as dl:page.get_by_text("下载原文件",exact=True).click()
        assert dl.value.suggested_filename=="合成封面.png"
        shot(page,"01-catalog-tags-recipe");mark("actual roles/models/tags facets, explicit edit, source/recipe and original-byte download")
        btn("定位原会话").click();expect(page.get_by_text("A 原位消息 42",exact=False)).to_be_visible();mark("selected Web original role and history from material origin")
        btn("素材库").click();btn("合成封面").click();btn("再次生成（使用原配方）").click()
        expect(btn("明确应用原素材配方到草稿")).to_be_visible();btn("明确应用原素材配方到草稿").click()
        expect(page.locator('#status')).to_contain_text("原配方已填入当前草稿（未保存/未运行）")
        assert page.get_by_label("正向提示词（原样使用）").input_value()=="明确合成原配方"
        mark("old recipe goes to native workbench preview then explicit draft; no automatic execution")
        panel=page.get_by_role("region",name="绘图多方案对照")
        base=panel.get_by_role("group",name="方案 A");alt=panel.get_by_role("group",name="方案 B")
        alt.get_by_label("档位",exact=True).select_option("anima-turbo");alt.get_by_label("CFG（留空继承）").fill("4")
        btn("预览对照配方").click();expect(panel).to_contain_text("不适用");shot(page,"02-comparison-plan")
        btn("开始多方案对照").click();expect(panel.locator('[data-comparison-status="done"]')).to_have_count(2,timeout=20000)
        btn("查看 基准方案").click();im=panel.get_by_role("img",name="基准方案 隔离合成色卡");expect(im).to_be_visible();page.wait_for_function("document.querySelector('img[alt=\"基准方案 隔离合成色卡\"]')?.naturalWidth===512")
        shot(page,"03-comparison-preview");btn("单独保存 基准方案").click()
        expect(panel.get_by_role("button",name="单独保存 基准方案",exact=True)).to_have_count(0)
        saved=cmd("snapshot")["comparisonSaved"];assert len(saved)==1 and len(saved[0]["sha"])==64
        mark("actual 2-slot plan, distillation inapplicable disclosure, serial synthetic PNG generation, preview and save exactly one physical image")
        btn("开始多方案对照").click();btn("停止对照").click();expect(panel.locator('[data-comparison-status="cancelled"]')).to_have_count(2,timeout=15000)
        mark("real native cancellation through comparison owner")
        btn("素材库").click();expect(btn("同步历史素材")).to_be_visible();btn("同步历史素材").click();expect(media_status()).to_contain_text("历史素材同步完成",timeout=15000)
        snap=cmd("snapshot");assert "合成历史新增图" in snap["listed"] and "QQ待同步" in snap["listed"];assert snap["tags"]["合成封面"]==["雪","封面","新标签"]
        shot(page,"04-sync");mark("actual native local history synchronization, current QQ journal callback and existing tags retained")
        assert not banned and not errors,(banned,errors)
        c.close();b.close()
    (OUT/"receipt.json").write_text(json.dumps({"scope":"actual headless Edge native Web + owned loopback Bridge synthetic-only","steps":steps,"photos":photos,"comparisonSaved":saved,"noExternalBrowserRequests":not banned,"pageErrors":errors,"realGPU":False,"realQQ":False,"realUserData":False},ensure_ascii=False,indent=2),encoding="utf-8")
    print(json.dumps({"result":"pass","steps":len(steps)},ensure_ascii=True))
except Exception:
    try:shot(page,"red-state");print("ACTUAL red page "+page.locator("body").inner_text()[-2400:],flush=True)
    except Exception:pass
    raise
finally:
    if proc.poll() is None:
        proc.stdin.write("stop\n");proc.stdin.flush()
        try:proc.wait(timeout=15)
        except subprocess.TimeoutExpired:proc.terminate();proc.wait(timeout=5)
    if proc.returncode!=0:
        print(proc.stderr.read()[:1200],file=sys.stderr)
        if sys.exc_info()[0] is None:raise RuntimeError("fixture exit nonzero")

