"""Assemble the single pinned Windows CUDA wheel as bytes. Does not install or import torch.
Use a mainland mirror directly, no system proxy, no authentication, exact final publisher digest.
Only the known wheel in voice-windows-cp312.lock.json is supported. Ctrl-C leaves resumable work."""
import argparse, concurrent.futures, hashlib, json, os, re, subprocess, sys, uuid
from pathlib import Path
import tempfile
from urllib.parse import urlsplit
import ctypes

ROOT=Path(__file__).resolve().parents[1]
LOCK=ROOT/"deployment/release-inputs/voice-windows-cp312.lock.json"
SIZE=3273024349
SHA="2bb8c05d48ba815b316879a18195d53a6472a03e297d971e916753f8e1053d30"
CHUNK=8*1024**2

def hashfile(p):
    with p.open("rb") as f:
        h=hashlib.sha256()
        while b:=f.read(2**20):h.update(b)
    return h.hexdigest()

def download(cache, workers, seed_prefix=False):
    if os.name!="nt" or not 1<=workers<=6:raise ValueError("requires Windows and one to six workers")
    rows=json.loads(LOCK.read_text(encoding="utf-8"))["components"]
    row=next(x for x in rows if x["name"]=="torch")
    if (row["bytes"],row["sha256"],row["version"])!=(SIZE,SHA,"2.7.1+cu128"):raise ValueError("change of dependency requires a newly reviewed fetch contract")
    leaf=urlsplit(row["url"]).path.split("/")[-1]
    if leaf!="torch-2.7.1%2Bcu128-cp312-cp312-win_amd64.whl": raise ValueError("unexpected target")
    urls=["https://mirrors.aliyun.com/pytorch-wheels/cu128/"+leaf,"https://mirrors.nju.edu.cn/pytorch/whl/cu128/"+leaf]
    s=ctypes.create_unicode_buffer(32768);n=ctypes.WinDLL("kernel32").GetSystemDirectoryW(s,len(s))
    if not 0<n<len(s): raise OSError("system directory unavailable")
    curl=Path(s.value)/"curl.exe"
    env={k:v for k,v in os.environ.items() if k.lower() not in ("https_proxy","http_proxy","all_proxy")}
    cache=cache.absolute()
    if cache!=cache.resolve(strict=True) or not cache.is_dir():raise ValueError("use an existing ordinary cache")
    final=cache/SHA; work=cache/(SHA+".ranged"); journal=cache/(SHA+".ranges.json")
    def check(p):
        if p!=p.resolve(strict=True) or not p.is_file() or p.stat().st_nlink!=1:raise ValueError("must be an ordinary unique artifact")
    if final.exists():
        check(final)
        if final.stat().st_size==SIZE and hashfile(final)==SHA:return "already verified"
        raise ValueError("existing hash-addressed object changed")
    def dump(done,prefix):
        q=cache/(SHA+"."+uuid.uuid4().hex+".tmp")
        with q.open("x",encoding="utf-8") as f:json.dump({"size":SIZE,"sha256":SHA,"chunk":CHUNK,"prefix":prefix,"done":sorted(done)},f);f.flush();os.fsync(f.fileno())
        q.replace(journal)
    if journal.exists():
        check(journal);check(work)
        j=json.loads(journal.read_text())
        if (j["size"],j["sha256"],j["chunk"],work.stat().st_size)!=(SIZE,SHA,CHUNK,SIZE):raise ValueError("old partial state not recognized")
        prefix=j["prefix"];done=set(j["done"])
    else:
        prefix=0;done=set()
        if work.exists():raise ValueError("unrecognized transfer in progress")
        old=cache/(SHA+".partial")
        if seed_prefix and old.exists():
            check(old);prefix=old.stat().st_size
            if not 0<=prefix<SIZE:raise ValueError("source prefix has wrong size")
            old.rename(work)
        else:
            with work.open("xb"):pass
        with work.open("r+b") as f:f.truncate(SIZE)
        dump(done,prefix)
    if type(prefix) is not int or not 0<=prefix<SIZE:raise ValueError("invalid transfer prefix")
    ranges=list(range(prefix,SIZE,CHUNK))
    if not done<=set(ranges):raise ValueError("invalid completed offset")
    if not ranges:raise ValueError("invalid range list")
    with tempfile.TemporaryDirectory(prefix="d5-direct-range-",dir=cache) as tm:
        tmp=Path(tm)
        def get(start):
            end=min(start+CHUNK,SIZE)-1;sz=end-start+1
            for attempt in range(4):
                if attempt<2:url=urls[1-(ranges.index(start)%2)]
                else:url=urls[ranges.index(start)%2]
                h=tmp/(str(start)+".head");part=tmp/(str(start)+".part")
                r=subprocess.run([str(curl),"-q","--proto","=https","--noproxy","*","-sS","--fail","--range",f"{start}-{end}","--connect-timeout","6","--max-time","90","--max-filesize",str(sz),"-D",str(h),"-o",str(part),url],env=env,capture_output=True)
                if r.returncode:continue
                head=h.read_bytes().decode("latin1")
                if not re.search(r"^HTTP/\S+ 206(?:\s|$)",head,re.M) or f"bytes {start}-{end}/{SIZE}".lower() not in [v.strip().lower() for v in re.findall(r"^Content-Range:([^\r\n]+)",head,re.M|re.I)] or part.stat().st_size!=sz:
                    continue
                with work.open("r+b",buffering=0) as out,part.open("rb") as inp:
                    out.seek(start)
                    while b:=inp.read(1024**2):out.write(b)
                part.unlink();h.unlink()
                return start
            raise OSError("no verified direct range at offset "+str(start)+"; may resume later")
        with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
            tasks=[pool.submit(get,i) for i in ranges if i not in done]
            for f in concurrent.futures.as_completed(tasks):
                done.add(f.result());dump(done,prefix)
                if len(done)%24==0: print(f"{len(done)}/{len(ranges)} ranges",flush=True)
    if len(done)!=len(ranges) or work.stat().st_size!=SIZE or hashfile(work)!=SHA:
        raise ValueError("incomplete or wrong publisher bytes; candidate not accepted")
    work.rename(final);journal.unlink()
    return "complete: exact publisher SHA-256 and byte length"
if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__);p.add_argument("cache",type=Path);p.add_argument("--workers",type=int,default=4);p.add_argument("--resume-linear-prefix",action="store_true")
    args=p.parse_args();print(download(args.cache,args.workers,args.resume_linear_prefix))

