"""Create ordinary byte-checked build inputs only; no interpreter/package/import or model runs.
The input archives were pinned by independently sourced publisher metadata. These receipts
express provenance and projection, never grant execution or claim a model was restored."""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import re
import stat
import tarfile
import zipfile
import uuid
import importlib.util

ROOT=Path(__file__).resolve().parents[1]
LOCKS=ROOT/"deployment/release-inputs"
# Reuse the pure archive path validators of the existing reviewed materializer.
_spec=importlib.util.spec_from_file_location("provider_bytes",Path(__file__).with_name("stage-voice-components.py"))
_bytes=importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_bytes)
clean=_bytes.clean
plain=_bytes.plain
hash_stream=_bytes.hash_stream
VOICE_HOST="engines/voice/python"
VENDOR_MODEL=re.compile(r"\.(safetensors|ckpt|pth|pt|onnx|gguf)$",re.I)
NATIVE=re.compile(r"\.(dll|exe|pyd|lib|so|dylib)$",re.I)
HOST_KEEP={"python.exe","python3.dll","python312.dll","vcruntime140.dll","vcruntime140_1.dll","LICENSE.txt"}

def checked_archive(archive, info):
    p=plain(archive,file=True);f=p.open("rb")
    try:
        if os.fstat(f.fileno()).st_size!=info["bytes"] or hash_stream(f)!=info["sha256"]:
            raise ValueError("publisher byte/digest mismatch")
        f.seek(0);return f
    except:
        f.close();raise

def make_stager(dest):
    dest=Path(os.path.abspath(dest));parent=plain(dest.parent)
    if dest.exists() or dest.is_symlink():raise FileExistsError(dest)
    t=parent/(".media-stage-"+uuid.uuid4().hex)
    t.mkdir()
    files={};names=set()
    def add(name,size,inp,component,generated=False):
        name=clean(name)
        if name.casefold() in names or size<0 or size>1024**3:raise ValueError("duplicate or invalid member")
        p=t.joinpath(*name.split("/"));p.parent.mkdir(parents=True,exist_ok=True)
        count=0;h=hashlib.sha256()
        with p.open("xb") as out:
            while part:=inp.read(2**20):
                count+=len(part)
                if count>size:raise ValueError("member length mismatch")
                h.update(part);out.write(part)
        if count!=size:raise ValueError("member incomplete")
        names.add(name.casefold());files[name]={"relativePath":name,"bytes":size,"sha256":h.hexdigest(),"component":component,"generated":generated}
    def finish(info):
        out={**info,"files":dict(sorted(files.items())),"fileCount":len(files),"logicalBytes":sum(r["bytes"] for r in files.values()),"enabled":False,"executed":False}
        (t/"static-receipt.json").write_bytes((json.dumps(out,sort_keys=True,ensure_ascii=False,indent=2)+"\n").encode())
        if dest.exists():raise FileExistsError(dest)
        t.rename(dest)
        return out
    return add,finish

def stage_interpreter(archive,dest):
    loc=json.loads((LOCKS/"voice-python-host.lock.json").read_text(encoding="utf-8"))
    add,finish=make_stager(dest);component="voice-interpreter";kept=set();excluded=[]
    with checked_archive(archive,loc["source"]) as f,tarfile.open(fileobj=f,mode="r:gz") as z:
        members=z.getmembers()
        if len(members)>10000 or sum(m.size for m in members)>512*1024**2 or any(not(m.isdir() or m.isfile()) for m in members):raise ValueError("unsupported interpreter archive")
        for m in members:
            src=clean(m.name.rstrip("/"))
            if src=="python" and m.isdir():continue
            if not src.startswith("python/"):raise ValueError("unexpected interpreter archive root")
            rel=src[len("python/"):];parts=rel.split("/")
            if not m.isfile():continue
            if rel not in HOST_KEEP and (parts[0] not in ("Lib","DLLs") or
               (len(parts)>1 and parts[1] in ("site-packages","ensurepip","venv")) or
               "__pycache__" in parts or rel.endswith((".pyc",".pyo",".pdb",".pth",".exe")) or rel.lower().endswith(("sitecustomize.py","usercustomize.py"))):
                excluded.append(rel);continue
            with z.extractfile(m) as inp:add(VOICE_HOST+"/"+rel,m.size,inp,component)
            kept.add(rel)
    if not HOST_KEEP<=kept or "Lib/os.py" not in kept or "Lib/encodings/__init__.py" not in kept:raise ValueError("Python distribution incomplete")
    pth=b".\r\nLib\r\nDLLs\r\nsite-packages\r\n"
    add(VOICE_HOST+"/python312._pth",len(pth),io.BytesIO(pth),"voice-bootstrap-config",True)
    return finish({"schema":1,"kind":"voice-interpreter-candidate","source":loc["source"],"excludedCount":len(excluded),"roots":[VOICE_HOST],"siteStartup":False,"requiresIndependentExecutableAndRuntimeClosureReview":True})

def stage_vendor_sources(archives,dest):
    frozen=json.loads((LOCKS/"external-runtime-sources.lock.json").read_text(encoding="utf-8"))
    spec={r["id"]:r for r in frozen["components"]}
    jobs={"ComfyUI-source":("engines/comfyui/source","comfy-source"),
          "Anima-plugin-source":("engines/comfyui/source/custom_nodes/comfyui-anima-3-8B","anima-plugin"),
          "GPT-SoVITS-source":("engines/voice/source","voice-source")}
    add,finish=make_stager(dest);excluded={};receipts=[]
    for id,(prefix,comp) in jobs.items():
        info=spec[id];rows=set();seen=0;omitted=[]
        with checked_archive(archives/info["sha256"],info) as f,zipfile.ZipFile(f) as z:
            members=z.infolist();roots={clean(m.filename.rstrip("/")).split("/")[0]for m in members}
            if len(roots)!=1 or len(members)>20000 or sum(m.file_size for m in members)>512*1024**2:raise ValueError("upstream source archive exceeds reviewed bounds")
            root=next(iter(roots));expected=info["matchedGitBlobs"]
            for m in members:
                src=clean(m.filename.rstrip("/"));kind=stat.S_IFMT(m.external_attr>>16)
                if m.flag_bits&1 or kind not in (0,stat.S_IFREG,stat.S_IFDIR):raise ValueError("non-ordinary upstream source")
                if m.is_dir():continue
                if not src.startswith(root+"/"):raise ValueError("different source root")
                rel=src[len(root)+1:];seen+=1
                if rel.casefold() in rows:raise ValueError("duplicate upstream member")
                rows.add(rel.casefold())
                if VENDOR_MODEL.search(rel) or NATIVE.search(rel) or rel.endswith((".pyc",".pyo",".pth")) or (id=="ComfyUI-source" and rel in {"custom_nodes/example_node.py.example","custom_nodes/websocket_image_save.py"}):omitted.append(rel);continue
                with z.open(m) as inp:add(prefix+"/"+rel,m.file_size,inp,comp)
            if seen!=expected:raise ValueError("missing upstream source files")
        excluded[id]=omitted;receipts.append({"id":id,"commit":info["commit"],"sha256":info["sha256"],"bytes":info["bytes"],"included":seen-len(omitted),"excluded":omitted})
    return finish({"schema":1,"kind":"engine-source-candidate","sources":receipts,"roots":list(jobs.values()),"nativeBinariesFromGitSourceExcluded":True,"requiresVendorDependencyAndLoaderReview":True})

def project_deps(stage_dir,out):
    rpath=plain(stage_dir/"voice-stage-receipt.json",file=True)
    r=json.loads(rpath.read_text(encoding="utf-8"))
    expect=json.loads((LOCKS/"voice-windows-cp312.lock.json").read_text(encoding="utf-8"))
    if r.get("fullRequirements") is not True or sorted((v["name"],v["sha256"],v["bytes"]) for v in r["packages"])!=sorted((v["name"],v["sha256"],v["bytes"]) for v in expect["components"]):raise ValueError("voice dependency image incomplete")
    files={};excluded=[];seen=set()
    for rel,info in sorted(r["files"].items()):
        clean(rel)
        if not rel.startswith(VOICE_HOST+"/site-packages/") or rel.casefold() in seen:raise ValueError("dependency image namespace changed")
        seen.add(rel.casefold())
        p=plain(stage_dir/Path(rel),file=True)
        with p.open("rb") as f:
            if os.fstat(f.fileno()).st_size!=info["bytes"] or hash_stream(f)!=info["sha256"]:raise ValueError("staged dependency changed")
        if VENDOR_MODEL.search(rel):
            excluded.append({"relativePath":rel,**info});continue
        if rel==VOICE_HOST+"/site-packages/imageio_ffmpeg/binaries/ffmpeg-win-x86_64-v7.1.exe":
            if info["bytes"]!=87638016:raise ValueError("unexpected bundled ffmpeg exclusion")
            excluded.append({"relativePath":rel,**info});continue
        if rel==VOICE_HOST+"/site-packages/Distance-0.1.3.dist-info/METADATA":
            if info["sha256"]!="f553e6b2c79b0e68f770b0ba6119f9fe2155879eec03d233ac58923bb35117c9" or info["bytes"]!=94:raise ValueError("generated Distance metadata differs")
            files[rel]={"relativePath":rel,**info,"component":"voice-bootstrap-config","generated":True}
        else:files[rel]={"relativePath":rel,**info}
    # No working runtime copied. Just the explicit file map the coherent Programs packager can copy
    # after separate source approval. The six omitted third-party samples and unused bundled FFmpeg remain inert in the temporary stage; no payload membership.
    result={"schema":1,"kind":"voice-dependency-program-projection","engineEnabled":False,"executed":False,"files":files,"fileCount":len(files),"logicalBytes":sum(x["bytes"] for x in files.values()),"excludedModelSamples":excluded}
    with Path(out).open("x",encoding="utf-8") as f:json.dump(result,f,indent=2,ensure_ascii=False)
    return result

if __name__=="__main__":
    a=argparse.ArgumentParser(description=__doc__);sub=a.add_subparsers(dest="action",required=True)
    for id in ("interpreter","vendor-sources","dependency-projection"):
        p=sub.add_parser(id);p.add_argument("inputs",type=Path);p.add_argument("output",type=Path)
    p=a.parse_args()
    result={"interpreter":stage_interpreter,"vendor-sources":stage_vendor_sources,"dependency-projection":project_deps}[p.action](p.inputs,p.output)
    print(json.dumps({k:v for k,v in result.items() if k in ("kind","fileCount","logicalBytes","enabled","engineEnabled","executed")},ensure_ascii=False))

