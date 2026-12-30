"""Verify each prepared old-ABI media byte against the exact upstream reference.
Only reads new ordinary isolated lane outputs and protected control metadata;
writes a local reviewed projection file, no program/runtime/model execution or copy.
"""
import argparse,hashlib,json,os,stat
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
def read(p):return json.loads(p.read_text(encoding="utf-8"))
def clean(n):
    if not isinstance(n,str) or not n or n.startswith("/") or "\\" in n or ":" in n or any(x in ("",".","..")or x.endswith((" ","."))for x in n.split("/")):raise ValueError("invalid relative media path")
def physical(p,directory=False):
    p=Path(os.path.abspath(p))
    if p.resolve(strict=True)!=p:raise ValueError("redirected path")
    for q in reversed((p,*p.parents)):
        s=q.lstat()
        if q.is_symlink() or getattr(s,"st_file_attributes",0)&0x400 or not (stat.S_ISDIR(s.st_mode) if q!=p or directory else stat.S_ISREG(s.st_mode) and s.st_nlink==1):raise ValueError("nonordinary component path")
    return p.lstat()
def hashfile(p):
    with p.open("rb")as f:return hashlib.file_digest(f,"sha256").hexdigest()
def expected_map():
    reviews=ROOT/"review-inputs";a=read(reviews/"comfy-static-full-review-input.json");b=read(reviews/"voice-static-closure-review-input.json")
    expected={}
    for obj in (a,b):
        for n,r in obj["files"].items():
            if r["component"] in ("comfy-interpreter","voice-interpreter","comfy-first-party-entry","voice-first-party-entry"):continue
            c="ffmpeg-gyan" if r["component"]=="ffmpeg" else "voice-bootstrap-config" if n=="engines/voice/python/site-packages/Distance-0.1.3.dist-info/METADATA" else r["component"]
            if n in expected:raise ValueError("duplicate old reference path")
            expected[n]={"bytes":r["bytes"],"sha256":r["sha256"],"component":c}
    loc=read(ROOT/"deployment/release-inputs/comfy-python-host.lock.json")
    for n,r in loc["selectedArchiveMembers"].items():expected[n]={"bytes":r["bytes"],"sha256":r["sha256"],"component":"comfy-interpreter"}
    gen=loc["generatedFirstPartyBootstrap"];expected[gen["path"]]={"bytes":gen["bytes"],"sha256":gen["sha256"],"component":"comfy-bootstrap-config"}
    loc=read(reviews/"astral-oldabi-selected-members-review-input.json")
    for n,r in loc["members"].items():expected[n]={"bytes":r["bytes"],"sha256":r["sha256"],"component":"voice-interpreter"}
    gen=loc["generatedSearchPathSeparateFirstParty"];expected[gen["path"]]={"bytes":gen["bytes"],"sha256":gen["sha256"],"component":"voice-bootstrap-config"}
    for comp in ("comfy-deps","comfy-torch","voice-deps"):
        lock=read(reviews/(comp+"-official-archive-members-DRAFT.json"))
        have={n:(v["sha256"],v["bytes"])for n,v in expected.items()if v["component"]==comp}
        want={n:(v["sha256"],v["bytes"])for n,v in lock["members"].items()}
        if have!=want:raise ValueError("locked package selected archive mapping differs")
    return expected
def verify(lane,out):
    lane=Path(os.path.abspath(lane));physical(lane,True);expected=expected_map();observed={}
    def add(n,row,source):
        clean(n)
        if n in observed:raise ValueError("duplicate selected media path: "+n)
        want=expected.get(n)
        if not want or any(row[k]!=want[k]for k in ("bytes","sha256","component")):raise ValueError("stage row differs: "+n)
        p=source.joinpath(*n.split("/"));s=physical(p)
        if s.st_size!=want["bytes"] or hashfile(p)!=want["sha256"]:raise ValueError("actual stage bytes differ: "+n)
        observed[n]={**want,"sourceRelative":p.relative_to(lane).as_posix()}
    def rows(stage,receipt="static-receipt.json"):
        base=lane/stage;physical(base,True);p=base/receipt;physical(p);return base,read(p)["files"]
    for stage in ("comfy-interpreter","comfy-deps","comfy-torch","voice-interpreter","ffmpeg"):
        base,obj=rows(stage)
        for n,row in obj.items():add(n,row,base)
    voice=lane/"voice-deps";projection=lane/"voice-deps-projection.json";physical(projection)
    for n,row in read(projection)["files"].items():add(n,row,voice)
    overlay=lane/"voice-overlay";rp=overlay/"overlay-review.json";physical(rp);patches=read(rp)["patches"]
    vendor,obj=rows("vendor-source")
    for n,row in obj.items():
        if n not in patches:add(n,row,vendor)
    for n,r in patches.items():add(n,{"bytes":r["patchedBytes"],"sha256":r["patchedSha256"],"component":"voice-source-reviewed-overlay-candidate"},overlay)
    marker="engines/voice/source/frost-managed-voice-overlay.json";mark=overlay/marker;st=physical(mark)
    add(marker,{"bytes":st.st_size,"sha256":hashfile(mark),"component":"voice-source-reviewed-overlay-candidate"},overlay)
    if set(observed)!=set(expected):raise ValueError("missing/extra selected media population")
    by={}
    for v in observed.values():
        row=by.setdefault(v["component"],{"files":0,"bytes":0});row["files"]+=1;row["bytes"]+=v["bytes"]
    result={"schema":1,"kind":"old-abi-media-lane-projection-review-only","files":dict(sorted(observed.items())),"fileCount":len(observed),"logicalBytes":sum(v["bytes"]for v in observed.values()),"components":by,"executed":False,"runtimeApproved":False,"productionWritten":False,"includesPrivateModels":False,"firstPartyEntryAlreadyInCore":True}
    with Path(out).open("x",encoding="utf-8")as f:json.dump(result,f,ensure_ascii=False)
    print(json.dumps({k:result[k]for k in ("kind","fileCount","logicalBytes","components","executed","runtimeApproved")},ensure_ascii=False))
if __name__=="__main__":
    ap=argparse.ArgumentParser(description=__doc__);ap.add_argument("lane",nargs="?",type=Path);ap.add_argument("receipt",nargs="?",type=Path);a=ap.parse_args()
    if a.lane is None and a.receipt is None:
        e=expected_map();print(json.dumps({"kind":"plan-metadata-review-only","files":len(e),"bytes":sum(v["bytes"]for v in e.values()),"runtimeApproved":False,"executed":False}))
    elif a.lane is not None and a.receipt is not None:verify(a.lane,a.receipt)
    else:ap.error("supply both lane and output receipt, or neither for metadata-only review")
