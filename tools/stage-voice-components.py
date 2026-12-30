"""Stage *data bytes* from the frozen Windows inference dependencies. Never runs pip/setup hooks,
imports a package, accepts cache contents on trust, or changes a current installation. A completed
stage is a build input for separate Programs-B review, NOT a decision to permit execution."""
import argparse
from contextlib import nullcontext
import email.parser
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
import tarfile
import uuid
import zipfile

BASE = Path(__file__).resolve().parents[1]
LOCK = BASE / "deployment" / "release-inputs" / "voice-windows-cp312.lock.json"
REQUIREMENTS = BASE / "tavern-kit" / "voice" / "requirements.lock.txt"
PREFIX = "engines/voice/python/site-packages"
HEX = re.compile(r"[a-f0-9]{64}")
BAD_NAME = re.compile(r"""[<>:"\\|?*\x00-\x1f]|^(?:AUX|CON|PRN|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)""", re.I)
MAX_UNPACKED = 18 * 1024**3

def canon(name):
    return re.sub(r"[-_.]+", "-", name).lower()

def hash_stream(file):
    value = hashlib.sha256()
    while chunk := file.read(2**20):
        value.update(chunk)
    return value.hexdigest()

def clean(name):
    parts = name.split("/")
    if not name or len(name) > 450 or any(not s or s in (".","..") or s.endswith((" ", ".")) or BAD_NAME.search(s) for s in parts):
        raise ValueError("invalid component archive path")
    return "/".join(parts)

def plain(p, *, file=False):
    p = Path(os.path.abspath(p))
    for item in [*reversed(p.parents), p]:
        s = item.lstat()
        if getattr(s, "st_file_attributes", 0) & 0x400 or not (stat.S_ISDIR(s.st_mode) or file and item == p and stat.S_ISREG(s.st_mode)):
            raise ValueError("component source, output and ancestors must be ordinary paths")
    if file and (not p.is_file() or p.stat().st_nlink!=1):
        raise ValueError("expected unique ordinary artifact file")
    return p

def lock_rows(lock, requirements):
    m = json.loads(lock.read_bytes().decode("utf-8-sig"))
    requirements_bytes = requirements.read_bytes()
    # Git checkouts can be CRLF. The published lock records the exact logical LF text.
    if m.get("schema") != 1 or m.get("target") != "CPython 3.12 Windows x64" or m.get("requirementsDigest") not in {
        hashlib.sha256(requirements_bytes).hexdigest(), hashlib.sha256(requirements_bytes.replace(b"\r\n",b"\n")).hexdigest()
    }:
        raise ValueError("dependency lock does not match requirements")
    expected = [(canon(n),v) for n,v in [l.split("==") for l in requirements_bytes.decode("utf-8-sig").splitlines() if l]]
    rows = m["components"]
    actual = [(canon(r["name"]),r["version"]) for r in rows]
    if sorted(actual) != sorted(expected) or len(set(n for n,v in actual)) != len(expected):
        raise ValueError("missing, additional, or duplicate package in lock")
    for row in rows:
        if not HEX.fullmatch(row["sha256"]) or type(row["bytes"]) is not int or not 0 < row["bytes"] <= 4*1024**3:
            raise ValueError("invalid pinned package identity")
        if row.get("kind") not in ("wheel", "reviewed-source-file-set"):
            raise ValueError("unsupported package form")
    return rows

def confirm_metadata(raw, row):
    meta = email.parser.BytesParser().parsebytes(raw)
    if canon(meta.get("Name","")) != canon(row["name"]) or meta.get("Version") != row["version"]:
        raise ValueError("archive and lock metadata disagree")

class Payload:
    def __init__(self, destination):
        self.dest = destination
        self.rows = {}
        self.names = set()
        self.used = 0

    def add(self, name, size, stream, package, expected_hash=None):
        name = clean(name)
        key = name.casefold()
        if key in self.names:
            raise ValueError("two wheels supply the same import path: " + name)
        if size < 0 or self.used + size > MAX_UNPACKED or len(self.rows) >= 200_000:
            raise ValueError("voice dependency image exceeds budget")
        if self.dest is not None:
            p = self.dest.joinpath(*PREFIX.split("/"), *name.split("/"))
            p.parent.mkdir(parents=True, exist_ok=True)
        h = hashlib.sha256()
        count = 0
        with (p.open("xb") if self.dest is not None else nullcontext(None)) as out:
            while chunk := stream.read(2**20):
                count += len(chunk)
                if count > size: raise ValueError("incorrect expanded file length")
                if out is not None:out.write(chunk)
                h.update(chunk)
        if count != size or expected_hash and h.hexdigest() != expected_hash:
            raise ValueError("frozen member bytes changed")
        self.rows[PREFIX+"/"+name] = {"bytes":size,"sha256":h.hexdigest(),"component":"voice-deps","package":package}
        self.names.add(key); self.used += size

def wheel(f, row, payload):
    skipped = []
    package = row["name"]
    with zipfile.ZipFile(f) as z:
        infos = z.infolist()
        if len(infos) > 100_000: raise ValueError("too many wheel entries")
        metas = [i for i in infos if re.fullmatch(r"[^/]+\.dist-info/METADATA",i.filename)]
        if len(metas)!=1 or metas[0].file_size > 4_000_000: raise ValueError("wheel metadata missing/ambiguous")
        confirm_metadata(z.read(metas[0]), row)
        dist = metas[0].filename.split("/")[0]
        wheelfile = z.getinfo(dist+"/WHEEL")
        if wheelfile.file_size>50000:raise ValueError("unexpected WHEEL metadata")
        tagmeta = email.parser.BytesParser().parsebytes(z.read(wheelfile))
        def expand(t):
            py,abi,plat=t.split("-")
            return {p+"-"+a+"-"+w for p in py.split(".") for a in abi.split(".") for w in plat.split(".")}
        if not any(row["compatibleTag"] in expand(t) for t in tagmeta.get_all("Tag",[])): raise ValueError("unexpected wheel ABI: "+package)
        for i in infos:
            src = clean(i.filename[:-1] if i.is_dir() else i.filename)
            kind = stat.S_IFMT(i.external_attr>>16)
            if i.flag_bits & 1 or kind not in (0,stat.S_IFREG,stat.S_IFDIR):raise ValueError("nonregular wheel member")
            if i.is_dir():continue
            parts = src.split("/")
            if parts[0].endswith(".data"):
                if len(parts)<3:raise ValueError("malformed wheel install scheme")
                if parts[1] not in ("platlib","purelib"):
                    skipped.append(src);continue
                parts=parts[2:]
            name = "/".join(parts)
            # No site startup files are needed by the -I -S interpreter. Do not activate .pth,
            # sitecustomize, console wrappers or compiler hooks. Keep package-internal data.
            if len(parts)==1 and (parts[0].lower().endswith(".pth") or parts[0].lower() in ("sitecustomize.py","usercustomize.py")) or "__pycache__" in parts or name.endswith((".pyc",".pyo")):
                skipped.append(src);continue
            with z.open(i) as member:
                payload.add(name,i.file_size,member,package)
    return skipped

def sdist(f, row, payload):
    if canon(row["name"]) not in ("jieba","distance"): raise ValueError("source distribution not reviewed")
    expected = {clean(r["file"]):r for r in row["files"]}
    if not expected or len(expected)!=len(row["files"]) or not all(n.startswith(canon(row["name"])+"/") and HEX.fullmatch(x["sha256"]) for n,x in expected.items()):
        raise ValueError("invalid reviewed source membership")
    found = set()
    with tarfile.open(fileobj=f, mode="r:gz") as arc:
        infos = arc.getmembers()
        if len(infos)>10000 or sum(x.size for x in infos)>160_000_000: raise ValueError("source archive over budget")
        prefix = {clean(x.name.rstrip("/")).split("/")[0] for x in infos}
        if len(prefix)!=1:raise ValueError("ambiguous source root")
        root=next(iter(prefix))
        metadata=next((m for m in infos if m.name==root+"/PKG-INFO"),None)
        if metadata is None:
            # The original Distance sdist predates standard source metadata. Its pinned
            # seven implementation files and top-level LICENSE establish this specific build.
            if (canon(row["name"]),row["version"],len(expected))!=("distance","0.1.3",7):
                raise ValueError("source metadata missing for a non-reviewed exception")
            raw=b"Metadata-Version: 2.1\nName: Distance\nVersion: 0.1.3\nX-Frost-Source: frozen-requirements-lock\n\n"
            payload.add("Distance-0.1.3.dist-info/METADATA",len(raw),io.BytesIO(raw),row["name"])
        else:
            if not metadata.isfile() or metadata.size>500_000:raise ValueError("invalid source metadata")
            with arc.extractfile(metadata) as mf:confirm_metadata(mf.read(),row)
        for m in infos:
            if m.name == root:continue
            rel=clean(m.name[len(root)+1:].rstrip("/"))
            wanted=expected.get(rel)
            # Only independently reviewed entries. No setup.py, egg hooks, or C builds.
            # Preserve straightforward license and distribution metadata for local inspection.
            is_meta=rel in ("PKG-INFO","LICENSE","LICENSE.txt","COPYING","COPYING.txt")
            if wanted is None and not is_meta:continue
            if not m.isfile() or rel in found or wanted and wanted["bytes"]!=m.size:raise ValueError("source member doesn't match lock")
            qualified = (row["name"].replace("-","_")+"-"+row["version"]+".dist-info/"+("METADATA" if rel=="PKG-INFO" else "licenses/"+rel)) if is_meta else rel
            with arc.extractfile(m) as inp:payload.add(qualified,m.size,inp,row["name"],wanted["sha256"] if wanted else None)
            found.add(rel)
    if not set(expected)<=found: raise ValueError("reviewed sources missing")
    return ["unlisted-build-scripts-and-source-tree"]

def stage(lock, requirements, cache, dest=None, subset=None):
    rows=lock_rows(lock,requirements); cache=plain(cache)
    if dest is not None:
        dest=Path(os.path.abspath(dest)); parent=plain(dest.parent)
        if dest.exists() or dest.is_symlink():raise ValueError("output must be a new directory")
    if subset is not None:
        filt=set(map(canon,subset))
        if not filt or not filt<=set(canon(r["name"]) for r in rows): raise ValueError("unknown subset")
        rows=[r for r in rows if canon(r["name"]) in filt]
    # Check ALL inputs before writing anything. An unavailable component is never silently dropped.
    for row in rows:
        p=plain(cache/row["sha256"],file=True)
        if p.stat().st_size!=row["bytes"]:raise ValueError("wrong pinned length: "+row["name"])
    temp = parent/(".voice-stage-"+uuid.uuid4().hex) if dest is not None else None
    if temp is not None:temp.mkdir()
    payload = Payload(temp); receipts=[]
    for row in rows:
        p=plain(cache/row["sha256"],file=True)
        with p.open("rb") as f:
            prev=os.fstat(f.fileno())
            if hash_stream(f)!=row["sha256"]:raise ValueError("publisher digest mismatch: "+row["name"])
            f.seek(0)
            before=len(payload.rows)
            skips=(wheel if row["kind"]=="wheel" else sdist)(f,row,payload)
            now=os.fstat(f.fileno())
            if (prev.st_size,prev.st_mtime_ns,prev.st_ctime_ns,prev.st_ino)!=(now.st_size,now.st_mtime_ns,now.st_ctime_ns,now.st_ino):
                raise ValueError("source changed while staging")
            receipts.append({"name":row["name"],"version":row["version"],"sha256":row["sha256"],"bytes":row["bytes"],"kind":row["kind"],"files":len(payload.rows)-before,"excludedNonRuntime":skips})
    receipt={"schema":1,"kind":"voice-runtime-candidate","target":"cp312-win_amd64","fullRequirements":subset is None,"executed":False,"enabled":False,"provenance":"publisher-pinned package bytes; requires independent review and fixed interpreter","roots":[PREFIX],"packages":receipts,"allocationNotMeasured":True,"logicalBytes":payload.used,"files":dict(sorted(payload.rows.items()))}
    if temp is not None:
        (temp/"voice-stage-receipt.json").write_bytes((json.dumps(receipt,ensure_ascii=False,sort_keys=True,separators=(",",":"))+"\n").encode("utf-8"))
        if dest.exists():raise FileExistsError(dest)
        temp.rename(dest)
    return receipt

if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("cache",type=Path);p.add_argument("new_stage",type=Path,nargs="?",help="new ordinary local directory; omit for a verify-only stream without extra disk use")
    p.add_argument("--package",action="append",help="isolated review of a named package only; not a complete runtime")
    args=p.parse_args()
    r=stage(LOCK,REQUIREMENTS,args.cache,args.new_stage,args.package)
    print(json.dumps({"kind":r["kind"],"packages":len(r["packages"]),"files":len(r["files"]),"logicalBytes":r["logicalBytes"],"fullRequirements":r["fullRequirements"],"engineEnabled":False}))

