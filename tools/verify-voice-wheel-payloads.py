"""Hash publisher wheels then match payloads to the old environment, without importing or installing.
Default skips large archives (no silent full CUDA download); temporary archive bytes are not retained."""
import argparse,concurrent.futures,hashlib,json,os,stat,tempfile,zipfile
from pathlib import Path,PurePosixPath
from urllib.parse import urlsplit
from urllib.request import Request,urlopen
HOSTS={'files.pythonhosted.org','download.pytorch.org','download-r2.pytorch.org'}
def good(u):
 p=urlsplit(u);return p.scheme=='https' and p.hostname in HOSTS and p.port in [None,443] and not p.password and not p.username
def digest(f):
 h=hashlib.sha256()
 while b:=f.read(1024*1024):h.update(b)
 return h.hexdigest()
def audit(item,site,cap):
 r={k:item[k] for k in ('name','version','sha256')};size=item['bytes']
 if size>cap:return {**r,'state':'not-downloaded-over-explicit-cap','publisherBytes':size}
 if not good(item['url']):raise ValueError('non-publisher source')
 try:
  with tempfile.TemporaryFile() as spool:
   with urlopen(Request(item['url'],headers={'User-Agent':'Frost-byte-compatibility-audit/1'}),timeout=36) as dl:
    if not good(dl.url):raise ValueError('unexpected URL redirection')
    got=0;h=hashlib.sha256()
    while b:=dl.read(1024*1024):
     got+=len(b)
     if got>size:raise ValueError('over declared publisher length')
     spool.write(b);h.update(b)
   if got!=size or h.hexdigest()!=item['sha256']:raise ValueError('wheel digest/length mismatch')
   equal=0;missing=[];changed=[];excluded=0;seen=set();matchedBytes=0
   spool.seek(0)
   with zipfile.ZipFile(spool) as z:
    if sum(e.file_size for e in z.infolist())>max(3500000000,size*240):raise ValueError('archive bounds')
    for e in z.infolist():
     p=PurePosixPath(e.filename)
     if p.is_absolute() or '..' in p.parts or '\\' in e.filename or ':' in e.filename or ((e.external_attr>>16)&0o170000)==stat.S_IFLNK:raise ValueError('nonordinary wheel entry')
     if e.is_dir():continue
     parts=p.parts
     if parts[0].endswith('.dist-info') or p.suffix in ('.pyc','.pyo') or '__pycache__' in parts:excluded+=1;continue
     if parts[0].endswith('.data'):
      if len(parts)<3 or parts[1] not in ('purelib','platlib'):excluded+=1;continue
      parts=parts[2:]
     key='/'.join(parts);f=site.joinpath(*parts)
     if key in seen:raise ValueError('duplicate runtime entry')
     seen.add(key)
     if not f.exists():missing.append(key);continue
     if f.is_symlink() or f.resolve(strict=True)!=f or not f.is_file():raise ValueError('nonordinary installed payload')
     if f.stat().st_size!=e.file_size:changed.append(key);continue
     with z.open(e) as a,f.open('rb') as b:
      if digest(a)!=digest(b):changed.append(key);continue
     matchedBytes+=e.file_size;equal+=1
   return {**r,'state':'archive-and-present-payloads-verified' if not missing and not changed else 'archive-verified-local-differences','publisherBytes':size,'matchedRuntimeFiles':equal,'matchedBytes':matchedBytes,'missing':missing,'different':changed,'excludedMetadataAndNonSite':excluded}
 except (OSError,ValueError,zipfile.BadZipFile) as err:return {**r,'state':'unverified-error','kind':type(err).__name__}
def main():
 p=argparse.ArgumentParser();p.add_argument('lock',type=Path);p.add_argument('site',type=Path);p.add_argument('out',type=Path);p.add_argument('--max-artifact-mib',type=int,default=128);a=p.parse_args();lock=json.loads(a.lock.read_text(encoding='utf8'));site=a.site.absolute();cap=a.max_artifact_mib*(1024**2)
 if site!=site.resolve(strict=True) or cap<=0 or a.out.exists() or len(lock['components'])!=120 or lock['target']!='CPython 3.12 Windows x64':raise ValueError('unexpected scope')
 rows=[x for x in lock['components'] if x['kind']=='wheel']
 with concurrent.futures.ThreadPoolExecutor(max_workers=5) as pool:out=list(pool.map(lambda x:audit(x,site,cap),rows))
 with a.out.open('x',encoding='utf8') as f:json.dump({'schema':1,'scope':'static upstream comparison; no wheel executed or retained; excludes packaging metadata/non-site wrappers','capBytes':cap,'components':out},f,indent=2)
 print({s:sum(x['state']==s for x in out) for s in sorted({x['state'] for x in out})})
if __name__=='__main__':main()
