"""Discover publisher-pinned binary inputs for the existing Windows voice stack.
Reads the project's version lock only. No pip install, wheel import, execution, credentials, user weights or files.
Build with an explicitly chosen standalone Python and packaging (pip's vendored copy is also supported)."""
import argparse, concurrent.futures, hashlib, json, re, ssl
from pathlib import Path
from html.parser import HTMLParser
from urllib.parse import quote, unquote, urljoin, urlsplit, parse_qs
from urllib.request import Request, urlopen
from urllib.error import HTTPError, URLError
try:
 from packaging.tags import cpython_tags,compatible_tags
 from packaging.utils import parse_wheel_filename,canonicalize_name
 from packaging.version import Version
except ImportError:
 from pip._vendor.packaging.tags import cpython_tags,compatible_tags
 from pip._vendor.packaging.utils import parse_wheel_filename,canonicalize_name
 from pip._vendor.packaging.version import Version
TARGET=list(cpython_tags((3,12),abis=['cp312'],platforms=['win_amd64']))+list(compatible_tags((3,12),interpreter='cp312',platforms=['win_amd64']))
RANK={t:i for i,t in enumerate(TARGET)}
def origin(url,hosts):
 v=urlsplit(url)
 if v.scheme!='https' or v.hostname not in hosts or v.username or v.password or v.port not in [None,443]:raise ValueError('unexpected official URL')
 return v
def fetch(url,hosts):
 origin(url,hosts)
 with urlopen(Request(url,headers={'User-Agent':'Frost-Courtyard-source-verifier/1 (public package metadata only)'}),timeout=18,context=ssl.create_default_context()) as r:
  origin(r.url,hosts);b=r.read(12_000_001)
  if len(b)>12_000_000:raise ValueError('publisher metadata too large')
  return b
class Hrefs(HTMLParser):
 def __init__(self):super().__init__();self.refs=[]
 def handle_starttag(self,tag,attrs):
  if tag=='a' and (u:=dict(attrs).get('href')):self.refs.append(u)
def pick(name,version,items):
 matches=[]
 for filename,url,digest,size in items:
  if not re.fullmatch('[a-fA-F0-9]{64}',digest or ''):continue
  try:n,v,_,tags=parse_wheel_filename(filename)
  except Exception:continue
  if canonicalize_name(name)!=n or v!=Version(version):continue
  rank=min((RANK[t] for t in tags if t in RANK),default=None)
  if rank is not None:matches.append((rank,filename,{'filename':filename,'url':url,'sha256':digest.lower(),'bytes':size,'compatibleTag':str(TARGET[rank])}))
 return min(matches,key=lambda x:x[:2])[-1] if matches else None
def resolve(item):
 name,version=item;out={'name':name,'version':version}
 try:
  if '+' in version:
   suffix=version.split('+',1)[1]
   if name not in ('torch','torchaudio') or suffix!='cu128':return {**out,'status':'unsupported-specific-channel'}
   url='https://download.pytorch.org/whl/cu128/'+name+'/';hosts={'download.pytorch.org','download-r2.pytorch.org'};html=Hrefs();html.feed(fetch(url,hosts).decode())
   items=[]
   for h in html.refs:
    link=urljoin(url,h);u=origin(link,hosts);filename=unquote(u.path.split('/')[-1]);dg=parse_qs(u.fragment).get('sha256',[None])[0];items.append((filename,link.partition('#')[0],dg,None))
  else:
   url='https://pypi.org/pypi/'+quote(name,safe='')+'/'+quote(version,safe='')+'/json';pkg=json.loads(fetch(url,{'pypi.org'}));meta=pkg['info']
   if canonicalize_name(meta['name'])!=canonicalize_name(name) or Version(meta['version'])!=Version(version):raise ValueError('metadata identity mismatch')
   items=[]
   for f in pkg.get('urls',[]):
    if f.get('packagetype')!='bdist_wheel' or f.get('yanked'):continue
    origin(f['url'],{'files.pythonhosted.org'});items.append((f['filename'],f['url'],f.get('digests',{}).get('sha256'),f.get('size')))
  choice=pick(name,version,items)
  return {**out,'publisherMetadata':url,'status':'publisher-hash-recorded' if choice else 'no-supported-hashed-wheel',**(choice or {})}
 except (URLError,ValueError,KeyError,OSError) as e:
  return {**out,'status':'publisher-unreachable-or-unverified','error':('HTTP '+str(e.code) if isinstance(e,HTTPError) else type(e).__name__)}
def main():
 parser=argparse.ArgumentParser();parser.add_argument('requirements',type=Path);parser.add_argument('new_output',type=Path);a=parser.parse_args()
 exact=a.requirements.read_bytes();lines=exact.decode('utf-8-sig').splitlines();pairs=[]
 for l in lines:
  m=re.fullmatch(r'([A-Za-z0-9_.-]+)==([0-9a-zA-Z+_.-]+)',l)
  if not m:raise ValueError('require exact version lock with no alternate URLs/commands')
  pairs.append(m.groups())
 if len({canonicalize_name(n) for n,_ in pairs})!=len(pairs):raise ValueError('duplicate name in lock')
 if a.new_output.exists():raise FileExistsError('will not overwrite previous review')
 with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:rows=list(pool.map(resolve,pairs))
 counts={s:sum(x['status']==s for x in rows) for s in sorted(set(x['status'] for x in rows))}
 with a.new_output.open('x',encoding='utf8') as out:json.dump({'schema':1,'scope':'publisher hashes only; wheel contents not downloaded or executable approval','target':'CPython 3.12 Windows x64','inputSha256':hashlib.sha256(exact).hexdigest(),'counts':counts,'components':rows},out,indent=2,ensure_ascii=False)
 print(json.dumps(counts))
if __name__=='__main__':main()
