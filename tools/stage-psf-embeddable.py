"""Pinned PSF original embeddable interpreter. Data-only reviewed staging.
Without destination, read/archive-member verification only; no PE execution or extraction.
"""
import argparse,hashlib,importlib.util,io,json,stat,zipfile
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location("reviewed_component_stager",Path(__file__).with_name("stage-media-host-components.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
def stage(archive,dest=None):
    loc=json.loads((ROOT/"deployment/release-inputs/comfy-python-host.lock.json").read_text(encoding="utf-8"))
    src=loc["source"];expected=loc["selectedArchiveMembers"];generated=loc["generatedFirstPartyBootstrap"]
    if src["publisher"]!="Python Software Foundation" or src["version"]!="3.13.14" or src["bytes"]!=10964839 or src["sha256"]!="90b4e5b9898b72d744650524bff92377c367f44bd5fbd09e3148656c080ad907":
        raise ValueError("not the exact reviewed original PSF embeddable release")
    pth=b"python313.zip\r\n.\r\nsite-packages\r\n../source\r\n"
    if generated["path"]!="engines/comfyui/python/python313._pth" or generated["bytes"]!=len(pth) or generated["sha256"]!=hashlib.sha256(pth).hexdigest() or generated["contentAscii"].encode("ascii")!=pth or generated["component"]!="comfy-bootstrap-config":
        raise ValueError("generated bootstrap differs from separately reviewed first-party config")
    projected={};seen=set();prefix="engines/comfyui/python/"
    with m.checked_archive(archive,src) as f,zipfile.ZipFile(f) as z:
        entries=z.infolist()
        if len(entries)!=34 or len(expected)!=33 or sum(i.file_size for i in entries)>128*1024**2:
            raise ValueError("unexpected PSF archive population")
        for i in entries:
            n=m.clean(i.filename);key=n.casefold();kind=stat.S_IFMT(i.external_attr>>16)
            if "/" in n or key in seen or i.is_dir() or i.flag_bits&1 or kind not in (0,stat.S_IFREG):
                raise ValueError("nonordinary or duplicate PSF embed member")
            seen.add(key)
            if n=="python313._pth":continue
            target=prefix+n;want=expected.get(target)
            if not want or want["archiveMember"]!=n or want["bytes"]!=i.file_size:
                raise ValueError("missing/changed exact official interpreter member")
            with z.open(i) as member:
                if m.hash_stream(member)!=want["sha256"]:raise ValueError("official interpreter member hash differs")
            projected[target]={"relativePath":target,"bytes":i.file_size,"sha256":want["sha256"],"component":"comfy-interpreter","generated":False}
        if set(projected)!=set(expected) or "python313._pth" not in seen:raise ValueError("official interpreter closure incomplete")
        projected[generated["path"]]={"relativePath":generated["path"],"bytes":len(pth),"sha256":generated["sha256"],"component":"comfy-bootstrap-config","generated":True}
        receipt={"schema":1,"kind":"comfy-psf-embed-static-projection","source":src,"roots":[prefix[:-1]],"siteStartup":False,"requiresIndependentExecutableAndRuntimeClosureReview":True}
        if dest is None:return {**receipt,"files":projected,"fileCount":len(projected),"logicalBytes":sum(v["bytes"] for v in projected.values()),"enabled":False,"executed":False,"archiveExpanded":False}
        add,finish=m.make_stager(dest)
        for target,row in projected.items():
            if row["generated"]:add(target,len(pth),io.BytesIO(pth),"comfy-bootstrap-config",True)
            else:
                with z.open(expected[target]["archiveMember"]) as member:add(target,row["bytes"],member,"comfy-interpreter")
    result=finish(receipt)
    if result["files"]!=projected:raise ValueError("materialized old ABI interpreter differs")
    return result
if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__);p.add_argument("archive",type=Path);p.add_argument("destination",nargs="?",type=Path);a=p.parse_args()
    r=stage(a.archive,a.destination)
    print(json.dumps({k:r[k]for k in ("kind","fileCount","logicalBytes","enabled","executed")} | {"archiveExpanded":a.destination is not None},ensure_ascii=False))
