"""Data-only cold input materialization: exact public file hashes, official locked archives, no subprocess or imports from downloaded files."""
import argparse, hashlib, json, os, pathlib, re, shutil, stat, tarfile, tomllib, urllib.parse, urllib.request, zipfile
P=pathlib.Path
ROOT=P(__file__).resolve().parent
RECIPE_SHA='7a87f49ca9e9fff7f9284bd28ba5d6b459eb380d98f0cdcf7b48108ce3288a69'
MANIFEST_SHA='786d028af11b2efa3be4993cd36ebcdf76a1170bb8bbfda8ed418c689b1d4265'
ALIAS=('static_vcruntime-3.0.0','README.md','Readme.md','45b9cf6dfd289cf7da6aa64fdc7a152c52cd779af7fa9fb0a1a5d5469bbaa9c2')
def need(flag,msg):
 if not flag:raise RuntimeError(msg)
def hash_bytes(data):return hashlib.sha256(data).hexdigest()
def hfile(p):
 with p.open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def read_pin(p,sha):
 need(hfile(p)==sha,'QA control pin changed: '+p.name);return json.loads(p.read_text('utf-8-sig'))
def physical(p,dir=False):
 s=p.lstat();need((stat.S_ISDIR(s.st_mode) if dir else stat.S_ISREG(s.st_mode) and s.st_nlink==1) and not getattr(s,'st_file_attributes',0)&0x400 and p.resolve(strict=True)==p,'Nonphysical input: '+p.name)
 return s
def paths(name):
 parts=name.split('/')
 need(bool(parts) and all(part and part not in ('.','..') and not re.search(r'[\\:\x00-\x1f*?"<>|]',part) and not part.endswith(('.',' ')) and not re.fullmatch(r'(?i:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])',part.split('.')[0]) for part in parts),'Unsafe relative data path')
 return parts
def put(root,n,b):
 cur=root
 for x in paths(n)[:-1]:
  cur=cur/x
  if not cur.exists():cur.mkdir()
  physical(cur,True)
 p=cur/paths(n)[-1]
 with p.open('xb') as f:f.write(b)
 physical(p);need(hfile(p)==hash_bytes(b),'Data write changed: '+p.name)
def jwrite(p,v):put(p.parent,p.name,(json.dumps(v,ensure_ascii=False,indent=2)+'\n').encode('utf8'))
def copy_scope(checkout,lane,m):
 selected=P(lane/'source')
 seen=set();rows={}
 for n,v in m['sourceFiles'].items():
  parts=paths(n);need(n.casefold() not in seen,'Case alias in reviewed source');seen.add(n.casefold())
  f=checkout.joinpath(*parts);s=physical(f);b=f.read_bytes();need(s.st_size==len(b)==v['bytes'] and hash_bytes(b)==v['sha256'],'Public frozen input differs: '+n)
  put(selected,n,b);rows[n]=v['sha256']
  if n in m['desktopFiles']:put(lane/'work',n,b)
 need(len(rows)==823 and len(m['desktopFiles'])==40 and hash_bytes(json.dumps(rows,ensure_ascii=False,separators=(',',':')).encode('utf8'))==m['sourceDigest'],'823/40 or D12 frozen source digest mismatch')
 return selected
class NoRedirect(urllib.request.HTTPRedirectHandler):
 def redirect_request(self,*a,**k):raise RuntimeError('Official archive redirect was not approved')
def download(url,dst,host,maxbytes,sha=None,sri=None):
 u=urllib.parse.urlsplit(url);need(u.scheme=='https' and u.hostname==host and not u.username and not u.password and not u.query and not u.fragment and not u.port,'Unapproved official endpoint')
 need(not dst.exists(),'Archive cache already exists')
 opener=urllib.request.build_opener(urllib.request.ProxyHandler({}),NoRedirect());got=0;dig=hashlib.sha256();strong=hashlib.sha512()
 with opener.open(urllib.request.Request(url,headers={'User-Agent':'Frost-Courtyard-QA-normal-vendor/1','Accept-Encoding':'identity'}),timeout=90) as r,dst.open('xb') as out:
  need(r.status==200 and r.geturl()==url,'Unexpected archive response')
  while True:
   b=r.read(1024*1024)
   if not b:break
   got+=len(b);need(got<=maxbytes,'Official archive exceeds budget');out.write(b);dig.update(b);strong.update(b)
 physical(dst);h=dig.hexdigest();need(not sha or sha==h,'Official archive SHA256 mismatch: '+dst.name)
 if sri:
  import base64
  need(sri=='sha512-'+base64.b64encode(strong.digest()).decode(),'Locked npm SRI mismatch: '+dst.name)
 return got,h
def cargo_rows(lock):
 p=tomllib.loads(lock.read_text('utf8'));rows=[];local=[]
 for x in p['package']:
  if 'source' not in x:
   local.append(x['name']);continue
  need(x['source']=='registry+https://github.com/rust-lang/crates.io-index' and re.fullmatch(r'[A-Za-z0-9_-]+',x['name']) and re.fullmatch(r'[0-9A-Za-z.+-]+',x['version']) and re.fullmatch(r'[0-9a-f]{64}',x['checksum']),'Unexpected Cargo source')
  rows.append((x['name'],x['version'],x['checksum']))
 need(local==['frost-courtyard'] and len(rows)==393 and len(set((a,b) for a,b,_ in rows))==393,'Locked Cargo population differs')
 return rows
def crate_extract(archive,root,name,checksum):
 dest=root/name;dest.mkdir();seen={};hashes={};total=aliases=0
 with tarfile.open(archive,'r:gz') as arc:
  for member in arc:
   need(member.isfile() and member.name.startswith(name+'/'),'Cargo crate includes unapproved member type/prefix')
   rel=member.name[len(name)+1:];paths(rel);need(rel not in hashes and member.size<=128*1024*1024,'Duplicate or oversized member')
   data=arc.extractfile(member).read();h=hash_bytes(data);need(len(data)==member.size,'Truncated cargo member')
   k=rel.casefold()
   if k in seen:
    need((name,seen[k],rel,h)==ALIAS and hashes[seen[k]]==h,'Unapproved Windows case alias')
    aliases+=1
   else:put(dest,rel,data);seen[k]=rel
   hashes[rel]=h;total+=len(data)
 put(dest,'.cargo-checksum.json',json.dumps({'files':hashes,'package':checksum},ensure_ascii=False,separators=(',',':')).encode('utf8'))
 return len(hashes),total,aliases
def npm_rows(lock):
 o=json.loads(lock.read_text('utf8'));rows={}
 for name,v in o['packages'].items():
  if not name:continue
  u=v.get('resolved');sri=v.get('integrity')
  need(name.startswith('node_modules/') and not v.get('link') and isinstance(u,str) and re.fullmatch(r'sha512-[A-Za-z0-9+/]{86}==',sri or ''),'Unexpected locked npm source')
  need(u not in rows or rows[u]==sri,'Conflicting locked npm URI');rows[u]=sri
 need(len(rows)==25,'Locked npm raw population differs');return list(rows.items())
def extract_node(archive,sdk,version):
 prefix='node-v'+version+'-win-x64/';seen={}
 with zipfile.ZipFile(archive) as z:
  for m in z.infolist():
   n=m.filename
   if n==prefix:continue
   need(n.startswith(prefix),'Node SDK ZIP member outside pinned root')
   rel=n[len(prefix):].rstrip('/');parts=paths(rel)
   mode=m.external_attr>>16
   need(not stat.S_ISLNK(mode) and m.file_size<=128*1024*1024,'Disallowed SDK ZIP entry')
   if m.is_dir():continue
   need(rel.casefold() not in seen,'Node ZIP case alias');seen[rel.casefold()]=rel
   put(sdk,rel,z.read(m))
def run(args):
 r=read_pin(ROOT/'recipe.json',RECIPE_SHA);m=read_pin(ROOT/'frozen-inputs.json',MANIFEST_SHA)
 checkout=physical(args.checkout,True) and args.checkout;lane=physical(args.lane,True) and args.lane
 need(not any(lane.iterdir()),'Cold lane must be empty')
 for name in ['source','work','vendor','home','local','roaming','tmp','cargo-home','target','archives','sdk','rustup-home','rustup-cargo','native-build-home-f11','npm-cache-native-f11']:(lane/name).mkdir()
 selected=copy_scope(checkout,lane,m);cargo=selected/'desktop-app/src-tauri/Cargo.lock';npm=selected/'tavern-kit/package-lock.json'
 need(hfile(cargo)==r['lock']['cargo'] and hfile(npm)==r['lock']['npm'],'Frozen Cargo/npm lock bytes changed')
 # Use exactly one official archive and one physical fresh vendor folder per locked crate in this lane.
 members=memberbytes=aliases=rawbytes=0;crateRows=[]
 for name,ver,pin in cargo_rows(cargo):
  code=name+'-'+ver;paths(code);archive=lane/'archives'/(code+'.crate')
  count,h=download('https://static.crates.io/crates/'+name+'/'+code+'.crate',archive,'static.crates.io',128*1024*1024,sha=pin)
  n,b,a=crate_extract(archive,lane/'vendor',code,pin);members+=n;memberbytes+=b;aliases+=a;rawbytes+=count;crateRows.append({'name':code,'sha256':h,'bytes':count,'members':n})
 need(rawbytes==m['rustArchiveBytes'] and members==21710 and memberbytes==636878711 and aliases==1,'Actual Cargo tar count/bytes/case alias differs')
 cfg=r['normalVendor']['cargoConfig'].replace('${LANE_TOML_ESCAPED}',str(lane).replace('\\','\\\\'))
 need('${' not in cfg,'Unexpanded cargo vendor config');put(lane/'cargo-home','config.toml',cfg.encode('utf8'))
 npmfiles=[];total=0
 for i,(url,sri) in enumerate(npm_rows(npm)):
  leaf=f'npm-{i:02}.tgz';n,h=download(url,lane/'archives'/leaf,'registry.npmjs.org',128*1024*1024,sri=sri);total+=n;npmfiles.append({'leaf':leaf,'url':url,'integrity':sri,'sha256':h,'bytes':n})
 need(total==r['node']['rawBytes'],'Actual npm tar bytes differ')
 jwrite(lane/'archives'/'npm.json',{'schema':1,'lock':r['lock']['npm'],'files':npmfiles})
 version='24.20.0';leaf=f'node-v{version}-win-x64.zip';archive=lane/'archives'/leaf
 n,h=download(f'https://nodejs.org/dist/v{version}/{leaf}',archive,'nodejs.org',128*1024*1024,sha=r['node']['officialZipSha256']);extract_node(archive,lane/'sdk',version)
 for n,k in [('node.exe','nodeExeSha256'),('LICENSE','licenseSha256'),('node_modules/npm/bin/npm-cli.js','npmCliSha256')]:
  f=lane/'sdk'/n;physical(f);need(hfile(f)==r['node'][k],'Official Node SDK member changed: '+n)
 home=lane/'native-build-home-f11'
 for n in ['local','roaming','tmp']:(home/n).mkdir()
 for n in ['empty-user.npmrc','empty-global.npmrc']:put(home,n,b'')
 result={'schema':1,'sourceCommit':m['sourceCommit'],'sourceDigest':m['sourceDigest'],'sourceFiles':len(m['sourceFiles']),'desktopFiles':len(m['desktopFiles']),'cargoLockSha256':r['lock']['cargo'],'npmLockSha256':r['lock']['npm'],'cargoArchives':len(crateRows),'cargoArchiveBytes':rawbytes,'logicalTarMembers':members,'logicalTarBytes':memberbytes,'sameByteCaseAliases':aliases,'npmArchives':len(npmfiles),'npmArchiveBytes':total,'nodeZipSha256':r['node']['officialZipSha256'],'officialCrates':crateRows,'officialNpm':[{k:v for k,v in x.items() if k!='leaf'} for x in npmfiles]}
 jwrite(lane/'input-receipt.json',result);print('Verified cold input data: 823 source, 40 desktop, 393 Cargo archives, 25 locked npm archives, one signed SDK candidate (signature checked separately).')
if __name__=='__main__':
 p=argparse.ArgumentParser();p.add_argument('--checkout',type=lambda x:P(x).resolve(strict=True),required=True);p.add_argument('--lane',type=lambda x:P(x).resolve(strict=True),required=True);run(p.parse_args())

