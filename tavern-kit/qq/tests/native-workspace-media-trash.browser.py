"""Headless Edge actual native media UI over an isolated owned fake Bridge and genuine HTTP.
Never open the user's program/profile or real engine. All files here are synthetic.
"""
import json
import os
from pathlib import Path
import subprocess
import sys
from playwright.sync_api import sync_playwright, expect

HERE = Path(__file__).resolve().parent
OUT = Path(sys.argv[1]).resolve()
NODE = Path(sys.argv[2]).resolve(strict=True)
if OUT.exists():
    raise RuntimeError("Fresh receipt directory required")
OUT.mkdir(parents=True)
safe_env = {k:os.environ[k] for k in ("SystemRoot","WINDIR","ComSpec","USERPROFILE","LOCALAPPDATA","APPDATA","TEMP","TMP","SystemDrive","ProgramFiles","ProgramFiles(x86)","ProgramData") if k in os.environ}
safe_env["PATH"] = str(NODE.parent) + r";C:\Windows\System32;C:\Windows"
safe_env["FROST_MANAGED_INSTALL"] = "1"
proc = subprocess.Popen([str(NODE),str(HERE/"native-workspace-media-trash-fixture.mjs")],
                        stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,
                        text=True,encoding="utf-8",env=safe_env,creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
steps=[];banned=[];errors=[];photos=[]
def read():
    line=proc.stdout.readline()
    if not line:
        raise RuntimeError("Synthetic owned Bridge stopped before receipt: "+proc.stderr.read()[:500])
    return json.loads(line)
def cmd(value):
    proc.stdin.write(value+"\n");proc.stdin.flush();return read()
def mark(value):
    steps.append(value);print("PASS",value,flush=True)
def shot(page,name):
    file=OUT/(name+".png");page.screenshot(path=str(file));photos.append(file.name)

try:
    info=read();assert info["synthetic"] and info["managedProfile"]=="synthetic" and info["noRealEngine"]
    origins={info["origin"]};initial=info["initial"]
    assert all(isinstance(x,str) and len(x)==64 for x in initial.values())
    with sync_playwright() as p:
        browser=p.chromium.launch(channel="msedge",headless=True,chromium_sandbox=True,env=safe_env,
                                  args=["--disable-background-networking","--disable-component-update","--no-first-run","--no-default-browser-check","--disable-gpu"])
        context=browser.new_context(viewport={"width":1080,"height":800})
        def route(r):
            u=r.request.url
            allowed=any(u.startswith(o+"/") or u.startswith("blob:"+o+"/") for o in origins) or u.startswith("data:")
            if allowed:r.continue_()
            else:banned.append(u);r.abort()
        context.route("**/*",route)
        page=context.new_page();page.on("pageerror",lambda e:errors.append(str(e)))
        page.set_default_timeout(10000)
        def btn(label):return page.get_by_role("button",name=label,exact=True)
        def status():return page.locator(".cw-native-media [role=status]")
        def goto(data):
            page.goto(data["origin"]+"/native/#launch="+data["ticket"])
            btn("素材库").click()
            expect(btn("已保存素材")).to_be_visible()
        goto(info)
        before=cmd("snapshot")
        assert before["source"]==initial and before["trash"]==[]
        btn("合成封面").click()
        im=page.get_by_role("img",name="合成封面")
        expect(im).to_be_visible();page.wait_for_function("document.querySelector('img[alt=合成封面]')?.naturalWidth===1")
        btn("关闭预览").click()
        mark("actual published media PNG decodes in isolated native Edge")
        btn("移到回收区 合成封面").click()
        expect(btn("确认移到回收区")).to_be_visible()
        assert cmd("snapshot")==before
        shot(page,"01-explicit-delete-confirmation")
        btn("取消").click()
        expect(status()).to_contain_text("已取消")
        assert cmd("snapshot")==before
        mark("click and cancel confirmation leave physical file and index bytes unchanged")
        btn("移到回收区 合成封面").click();btn("确认移到回收区").click()
        try:
            expect(btn("合成封面")).to_have_count(0)
        except Exception:
            print("ACTUAL deletion status="+json.dumps(status().inner_text(),ensure_ascii=True),flush=True)
            print("ACTUAL deletion snapshot="+json.dumps(cmd("snapshot"),ensure_ascii=True),flush=True)
            shot(page,"red-delete-state")
            raise
        expect(status()).to_contain_text("素材已进入回收区")
        deleted=cmd("snapshot")
        assert deleted["source"]["image"] is None and deleted["source"]["audio"]==initial["audio"] and deleted["source"]["referenced"]==initial["referenced"]
        record=next(r for r in deleted["trash"] if r["title"]=="合成封面")
        assert record["kind"]=="Images" and record["state"]=="trashed" and record["sha256"]==initial["image"] and record["payload"]==initial["image"]
        assert "合成封面" not in deleted["listed"]
        btn("回收区").click();expect(btn("恢复素材 合成封面")).to_be_visible()
        shot(page,"02-actual-trash")
        mark("confirmed deletion moves exact original bytes to current-account image trash via owned HTTP Bridge")
        new=cmd("restart");origins.add(new["origin"]);goto(new);btn("回收区").click()
        expect(btn("恢复素材 合成封面")).to_be_visible()
        on_restart=cmd("snapshot")
        assert on_restart==deleted
        shot(page,"03-trash-after-restart")
        mark("new actual Web and Bridge process session reads persisted trash and unchanged original hash")
        btn("恢复素材 合成封面").click();expect(btn("确认恢复")).to_be_visible()
        btn("确认恢复").click();expect(btn("恢复素材 合成封面")).to_have_count(0);expect(status()).to_contain_text("素材已恢复")
        restored=cmd("snapshot")
        assert restored["source"]==initial and "合成封面" in restored["listed"]
        record=next(r for r in restored["trash"] if r["title"]=="合成封面")
        assert record["state"]=="restored" and record["payload"] is None and record["cleanupPending"] is False
        btn("已保存素材").click();btn("合成封面").click();expect(page.get_by_role("img",name="合成封面")).to_be_visible()
        page.wait_for_function("document.querySelector('img[alt=合成封面]')?.naturalWidth===1")
        shot(page,"04-restored-original-preview")
        btn("关闭预览").click()
        mark("explicit restore returns exact original path/hash, clears trash copy and previews again")
        before_ref=cmd("snapshot")
        btn("移到回收区 引用封面").click();btn("确认移到回收区").click()
        expect(status()).to_contain_text("仍引用此文件")
        assert cmd("snapshot")==before_ref
        shot(page,"05-reference-rejected")
        btn("取消").click()
        mark("actual linked chat reference refuses deletion and preserves the original store/index bytes")
        assert cmd("corrupt-history")=={"created":True}
        before_bad=cmd("snapshot")
        btn("移到回收区 静音样本").click();btn("确认移到回收区").click()
        expect(status()).to_contain_text("无法完整核对当前会话和历史备份")
        assert cmd("snapshot")==before_bad and before_bad["source"]["audio"]==initial["audio"]
        shot(page,"06-incomplete-retention-rejected")
        btn("取消").click()
        mark("malformed actual JSONL is distinguished from found reference; audio remains unchanged")
        assert not banned, "nonlocal browser requests observed"
        assert not errors, "browser page errors observed"
        context.close();browser.close()
    receipt={"schema":1,"scope":"headless Edge actual synthetic native UI + owned HTTP trash Bridge only","steps":steps,
             "photos":photos,"actualOriginalSha":initial,"deletedPhysical":deleted,"restoredPhysical":restored,
             "restartPhysicalIdentical":on_restart==deleted,"noExternalBrowserRequests":not banned,"pageErrors":errors,
             "realApplicationOpened":False,"realMediaEngine":False,"realQQ":False,"realUserData":False}
    (OUT/"receipt.json").write_text(json.dumps(receipt,ensure_ascii=False,indent=2),encoding="utf-8")
    print(json.dumps({"result":"pass","steps":len(steps),"files":photos+["receipt.json"]},ensure_ascii=True))
finally:
    if proc.poll() is None:
        proc.stdin.write("stop\n");proc.stdin.flush()
        try:proc.wait(timeout=15)
        except subprocess.TimeoutExpired:proc.terminate();proc.wait(timeout=5)
    if proc.returncode != 0:
        print("synthetic fixture exit="+str(proc.returncode),file=sys.stderr)
        print(proc.stderr.read()[:1200],file=sys.stderr)
        if sys.exc_info()[0] is None:raise RuntimeError("Synthetic fixture did not exit normally")

