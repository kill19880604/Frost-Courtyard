"""Compare only the two fixed upstream source distributions to existing Linux/Windows-neutral package files.
Never execute setup.py, bytecode, jieba's data models, or files in the existing runtime."""
import argparse,hashlib,io,json,tarfile,zipfile,os
from pathlib import Path,PurePosixPath
from urllib.parse import urlsplit
from urllib.request import Request,urlopen
PINS={'distance':('Distance','0.1.3'),'jieba':('jieba','0.42.1')}
sha=lambda b:hashlib.sha256(b).hexdigest()
def get(u,host,limit):
 def valid(x):
  s=urlsplit(x);return s.scheme=='https' and s.hostname==host and s.port in [443,None] and not s.password and not s.username
 if not valid(u):raise ValueError('bad upstream source')
 with urlopen(Request(u,headers={'User-Agent':'Frost-source-byte-audit/1'}),timeout=30) as r:
  if not valid(r.url):raise ValueError('unexpected upstream redirect')
  b=r.read(limit+1)
 if len(b)>limit:raise ValueError('source exceeds bound')
 return b
def members(data):
 if zipfile.is_zipfile(io.BytesIO(data)):
  with zipfile.ZipFile(io.BytesIO(data)) as a:
   for m in a.infolist():
    if not m.is_dir():yield m.filename,m.file_size,lambda m=m:a.read(m)
 else:
  with tarfile.open(fileobj=io.BytesIO(data),mode='r:*') as a:
   for m in a:
    if m.isfile():yield m.name,m.size,lambda m=m:a.extractfile(m).read()
def verify(pkg,site):
 title,ver=PINS[pkg];meta='https://pypi.org/pypi/'+title+'/'+ver+'/json'
 j=json.loads(get(meta,'pypi.org',4000000));items=[f for f in j['urls'] if f['packagetype']=='sdist' and not f['yanked']]
 if len(items)!=1:raise ValueError('source distribution ambiguous')
 f=items[0];raw=get(f['url'],'files.pythonhosted.org',40000000)
 if sha(raw)!=f['digests']['sha256'] or len(raw)!=f['size']:raise ValueError('publisher source hash mismatch')
 available={};suffix={};total=0
 for name,n,read in members(raw):
  p=PurePosixPath(name)
  if p.is_absolute() or '..' in p.parts or len(p.parts)<3 or p.parts[1]!=pkg:continue
  relative='/'.join(p.parts[1:]);total+=n
  if n>48000000 or total>160000000 or relative in available:raise ValueError('upstream package tree exceeds bounds or duplicates')
  b=read()
  if len(b)!=n:raise ValueError('incomplete upstream entry')
  available[relative]=(sha(b),n);suffix.setdefault(p.suffix or '(no extension)',0);suffix[p.suffix or '(no extension)']+=1
 target=site/pkg
 if target.resolve(strict=True)!=target or not target.is_dir():raise ValueError('unexpected runtime location')
 checked=[];missing=[];mismatch=[]
 for file in target.rglob('*'):
  rel=file.relative_to(site);key=rel.as_posix()
  if '__pycache__' in rel.parts or file.suffix in ['.pyc','.pyo'] or file.is_dir():continue
  if file.resolve(strict=True)!=file or file.is_symlink() or not file.is_file():raise ValueError('unexpected installed link')
  if key not in available:missing.append(key);continue
  h,n=available[key];b=file.read_bytes()
  if sha(b)!=h or len(b)!=n:mismatch.append(key);continue
  checked.append({'file':key,'bytes':n,'sha256':h})
 return {'project':title,'version':ver,'upstream':f['url'],'sdistSha256':sha(raw),'sdistBytes':len(raw),'actualInstalledFilesVerified':checked,'installedNotInSource':missing,'installedDiffer':mismatch,'sourceOtherThanInstalledCount':len(available)-len(checked),'bound':'exact bytes of listed installed modules/resources only; authorizer did not run setup.py or invoke package'}
def main():
 a=argparse.ArgumentParser();a.add_argument('site',type=Path);a.add_argument('out',type=Path);v=a.parse_args();site=v.site.absolute()
 rows=[verify(k,site) for k in PINS];res={'schema':1,'scope':'static byte comparison; no third-party code executed or redistributed','components':rows}
 with v.out.open('x',encoding='utf8') as f:json.dump(res,f,indent=2)
 print([(x['project'],len(x['actualInstalledFilesVerified']),len(x['installedNotInSource']),len(x['installedDiffer'])) for x in rows])
 if any(x['installedNotInSource'] or x['installedDiffer'] for x in rows):raise SystemExit(2)
if __name__=='__main__':main()
