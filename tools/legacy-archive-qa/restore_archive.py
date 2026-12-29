"""Strict inert archive alternative to the unchanged historical Git restore route.
No extraction APIs which materialize tar metadata, no subprocess, no imported archive code."""
from pathlib import Path
import argparse, gzip, hashlib, json, os, re, stat, sys, tarfile, urllib.request
A=Path(__file__).resolve().parent
PIN='f852edd92b7196c44f8ee23dc49bfa0ab82226e54fb3160cdba40d077c8dd04b'
OLD_LOCK='8726e42b05adc36759db500329626deb1ea4c827e027db0a14c9284f1cd83b41'
COMMIT='06bde939fb1e9c4c8d8641d810f0a916b5bce127'
URL='https://codeload.github.com/SillyTavern/SillyTavern/tar.gz/'+COMMIT
EXCLUDES={'Remote-Link.cmd','Start.bat','UpdateAndStart.bat','UpdateForkAndStart.bat','backups/!README.md','data/.gitkeep','start.sh'}
def need(x,m):
 if not x:raise RuntimeError(m)
def sha(b):return hashlib.sha256(b).hexdigest()
def hfile(p):
 with p.open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def physical(p,dir=False):
 s=p.lstat()
 need((stat.S_ISDIR(s.st_mode) if dir else stat.S_ISREG(s.st_mode) and s.st_nlink==1) and not getattr(s,'st_file_attributes',0)&0x400 and p.resolve(strict=True)==p,'Nonordinary recovery input or output: '+p.name)
 return s
def parts(n):
 a=n.split('/')
 need(isinstance(n,str) and 0<len(n)<400 and all(x and x not in ('.','..') and x.casefold()!='.git' and not re.search(r'[\\:\x00-\x1f*?"<>|]',x) and not x.endswith(('.',' ')) and not re.fullmatch(r'(?i:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])',x.split('.')[0]) for x in a),'Unsafe archive/recovery relative path')
 return a
def load(p,want):
 physical(p);b=p.read_bytes();need(sha(b)==want,'Pinned input differs: '+p.name);return json.loads(b)
def ordinary_read(root,n,want=None):
 p=root.joinpath(*parts(n));s=physical(p);need(s.st_size<=256*1024*1024,'Unexpected oversized locked file: '+n);b=p.read_bytes();need(len(b)==s.st_size and (want is None or sha(b)==want),'Locked physical file changed: '+n);return b
def put(root,n,b):
 a=parts(n);p=root
 for x in a[:-1]:
  p=p/x
  if not p.exists():p.mkdir()
  physical(p,True)
 f=p/a[-1]
 with f.open('xb') as out:out.write(b)
 physical(f);need(hfile(f)==sha(b),'Materialized byte changed: '+n)
def physical_scan(root):
 files={};seen=set()
 for d,dirs,names in os.walk(root,followlinks=False):
  here=Path(d);physical(here,True)
  for n in dirs+names:
   p=here/n;rel=p.relative_to(root).as_posix();parts(rel);key=rel.casefold()
   need(key not in seen,'Case-ambiguous physical recovery path: '+rel);seen.add(key)
   if n in dirs:physical(p,True)
   else:
    s=physical(p);files[rel]={'sha256':hfile(p),'bytes':s.st_size}
 return dict(sorted(files.items()))
def no_case_paths(names):
 seen=set()
 for n in names:
  parts(n);k=n.casefold();need(k not in seen,'Duplicate/case-ambiguous locked path: '+n);seen.add(k)
class NoRedirect(urllib.request.HTTPRedirectHandler):
 def redirect_request(self,*a,**k):raise RuntimeError('Unexpected official archive redirect')
def fetch(p,a):
 need(not p.exists(),'Fresh archive download path required');physical(p.parent,True)
 opener=urllib.request.build_opener(urllib.request.ProxyHandler({}),NoRedirect());total=0;dig=hashlib.sha256()
 with opener.open(urllib.request.Request(URL,headers={'User-Agent':'Frost-S0-Archive-QA/1','Accept-Encoding':'identity'}),timeout=90) as r,p.open('xb') as f:
  need(r.status==200 and r.geturl()==URL,'Unexpected official archive response')
  while True:
   b=r.read(1024*1024)
   if not b:break
   total+=len(b);need(total<=a['archiveBytes'],'Archive exceeds exact pinned length');f.write(b);dig.update(b)
 need(total==a['archiveBytes'] and dig.hexdigest()==a['archiveSha256'],'Official archive compressed bytes differ')
def octal(b):
 x=b.strip(b'\0 ');need(bool(x) and re.fullmatch(rb'[0-7]+',x) is not None,'Unexpected tar octal numeric encoding');return int(x,8)
def raw_tar_validate(p,a):
 meta=a['tarMetadata'];types={b'0':0,b'5':0,b'g':0};zero=0;position=0
 with gzip.open(p,'rb') as z:
  while True:
   h=z.read(512)
   if not h:break
   need(len(h)==512,'Incomplete raw tar header')
   if h==bytes(512):zero+=1;continue
   need(zero==0 and h[257:265]==b'ustar\00000','Unexpected raw tar metadata or trailing archive data')
   typ=h[156:157];need(typ in types,'Special tar member/extended header type prohibited');types[typ]+=1
   n=octal(h[124:136]);need(octal(h[148:156])==sum(h[:148]+b'        '+h[156:]),'Raw tar checksum mismatch')
   need(n<=256*1024*1024 and (typ!=b'5' or n==0),'Invalid raw tar member length')
   b=z.read(n);pad=z.read((-n)%512);need(len(b)==n and len(pad)==(-n)%512 and not any(pad),'Truncated or nonzero tar padding')
   if typ==b'g':
    need(position==0 and types[typ]==1 and h[:100].rstrip(b'\0')==meta['globalPaxName'].encode('ascii') and b==meta['globalPaxRaw'].encode('ascii'),'Unexpected PAX metadata; only the frozen Git commit comment is permitted')
   position+=1
 need(types=={b'0':1010,b'5':86,b'g':1} and zero==meta['trailingZeroBlocks'],'Raw tar ordinary member counts or ending padding differ')
def pack_scope(pack,lock):
 maps={k:lock[k] for k in ('firstParty','stOverlay','stExpected','seeds','legal')}
 for k,m in maps.items():
  need(isinstance(m,dict) and all(re.fullmatch(r'[0-9a-f]{64}',v) for v in m.values()),'Invalid locked map: '+k);no_case_paths(m)
 expected={'README.md','recovery.lock.json','restore.mjs'}
 for key,root in [('firstParty','first-party'),('stOverlay','st-overlay'),('seeds','seeds'),('legal','licenses')]:
  for n,h in maps[key].items():
   if key=='firstParty':
    need(n!='tavern-kit/voice/profile.json' and not re.search(r'(?:^|/)(?:Data|Models|node_modules|secrets|accounts|reference\.wav)(?:/|$)',n,re.I) and not n.lower().endswith('.exe'),'Forbidden old source recovery input: '+n)
   if key=='stOverlay':need(maps['stExpected'].get(n)==h,'Overlay is not locked old ST output')
   expected.add(root+'/'+n);ordinary_read(pack,root+'/'+n,h)
 got=physical_scan(pack);need(set(got)==expected and len(got)==317,'The reviewed 317-file old pack contains missing or undeclared content')
 need(got['README.md']['sha256']=='aaeb61ee6ddcbb5781e0f17adefd4ecabe5995a921b5109078f7ccca0c75f0bd' and got['restore.mjs']['sha256']=='2b91ba291372e147fe714f60ae93af74a0214ba6ef0bbeaee55cfa0f755e26b6','Original reviewed old documentation/Git route changed')
 need(maps['legal']['SillyTavern-AGPL-3.0.txt']==maps['stExpected']['LICENSE'],'Frozen upstream AGPL notice mismatch')
 return maps
def restore(args):
 a=load(A/'archive-inputs.lock.json',PIN)
 need(a['officialURL']==URL and a['officialCommit']==COMMIT and a['oldRecoveryLockSha256']==OLD_LOCK and a['archiveSha256']=='d3c5b32e7a1b649366d7d35eaaf877b06376864aacd8713ee8e670ff8ee4099c' and a['archiveBytes']==38087675,'Unexpected known official archive/old lock')
 pack=args.pack.resolve(strict=True);physical(pack,True);lock=load(pack/'recovery.lock.json',OLD_LOCK)
 need(lock['schema']==1 and lock['upstream']=={'repository':'https://github.com/SillyTavern/SillyTavern.git','commit':COMMIT} and set(lock['excludedUpstream'])==EXCLUDES and len(lock['excludedUpstream'])==7,'Old official source or exact exclusions differ')
 maps=pack_scope(pack,lock);expected=maps['stExpected'];overlay=maps['stOverlay'];eol=set(lock['lineEndingOnly'])
 need(len(eol)==794 and len(lock['lineEndingOnly'])==794 and eol<=set(expected) and len(expected)==1009 and len(overlay)==52 and len(maps['firstParty'])==258 and len(maps['seeds'])==len(maps['legal'])==2,'Original S0 lock populations differ')
 archive=args.archive.absolute();physical(archive.parent,True)
 if args.download:fetch(archive,a)
 p=archive.resolve(strict=True);physical(p);need(p.stat().st_size==a['archiveBytes'] and hfile(p)==a['archiveSha256'],'The actual compressed official archive differs')
 raw_tar_validate(p,a)
 dst=args.out.absolute();physical(dst.parent,True);need(not dst.exists() and dst!=pack and not dst.is_relative_to(pack) and not p.is_relative_to(dst),'Fresh isolated output must be outside reviewed source and archive')
 dst.mkdir();physical(dst,True)
 for n,h in maps['firstParty'].items():put(dst,n,ordinary_read(pack,'first-party/'+n,h))
 changed=set();seen=set();allnames=set();dirs=[];count=0;rawbytes=0;stroot=dst/'SillyTavern';stroot.mkdir();physical(stroot,True);root=a['archiveRoot']
 no_case_paths(a['directories']+list(a['regularMembers']));need((set(a['regularMembers'])-EXCLUDES|set(overlay))==set(expected),'Frozen archive/exclusions/overlay path set differs from old ST lock')
 with tarfile.open(p,'r:gz') as t:
  for m in t:
   need(m.name==root or m.name.startswith(root+'/'),'Unexpected tar root')
   name=m.name[len(root)+1:] if m.name!=root else ''
   key=m.name.casefold();need(key not in allnames,'Repeated or case-ambiguous raw archive member');allnames.add(key)
   need(m.uid==0 and m.gid==0 and m.uname=='root' and m.gname=='root' and m.mtime==a['tarMetadata']['mtime'] and m.pax_headers=={'comment':COMMIT} and not m.linkname,'Unexpected tar metadata')
   if m.isdir():
    need(m.type==tarfile.DIRTYPE and m.size==0 and m.mode==a['tarMetadata']['directoryMode'],'Unapproved directory')
    if name:parts(name);dirs.append(name)
    else:need(count==0 and not dirs,'Unexpected repeated/noninitial archive root')
    continue
   need(m.type==tarfile.REGTYPE and m.isfile() and name,'Links, devices, sparse or non-regular archive members prohibited');parts(name)
   pin=a['regularMembers'].get(name);need(pin and name not in seen and m.size==pin['bytes'] and m.mode==pin['mode'],'Raw regular member metadata differs: '+name);seen.add(name)
   b=t.extractfile(m).read();need(len(b)==pin['bytes'] and sha(b)==pin['sha256'],'Raw archived source member differs: '+name);rawbytes+=len(b);count+=1
   if name in EXCLUDES or name in overlay:continue
   want=expected[name]
   if sha(b)!=want:
    need(name in eol and b'\0' not in b[:8192],'Unexpected non-EOL upstream divergence: '+name)
    lf=b.replace(b'\r\n',b'\n');crlf=lf.replace(b'\n',b'\r\n');matches=[v for v in (lf,crlf) if sha(v)==want]
    need(bool(matches),'Old exact EOL policy cannot be reproduced: '+name);b=matches[0];changed.add(name)
   put(stroot,name,b)
  need(t.pax_headers=={'comment':COMMIT},'Unexpected global PAX metadata')
 need(count==1010 and rawbytes==61993044 and seen==set(a['regularMembers']) and dirs==a['directories'] and len(allnames)==1096,'Raw archived source population differs')
 need(changed==eol and len(changed)==794,'Exactly 794 reviewed EOL transformations must be observed')
 for n,h in overlay.items():put(stroot,n,ordinary_read(pack,'st-overlay/'+n,h))
 for n,h in maps['seeds'].items():put(dst,'recovery-public-seeds/'+n,ordinary_read(pack,'seeds/'+n,h))
 for n,h in maps['legal'].items():put(dst,'recovery-public-licenses/'+n,ordinary_read(pack,'licenses/'+n,h))
 wanted={**maps['firstParty'],**{'SillyTavern/'+n:h for n,h in expected.items()},**{'recovery-public-seeds/'+n:h for n,h in maps['seeds'].items()},**{'recovery-public-licenses/'+n:h for n,h in maps['legal'].items()}}
 got=physical_scan(dst);need(len(got)==1271 and {k:v['sha256'] for k,v in got.items()}==wanted,'Restored ordinary old files do not match the complete 1271-file output lock')
 rows=[[k,v['sha256'],v['bytes']] for k,v in got.items()]
 receipt={'schema':1,'scope':'inert official archive alternative, actual historical S0 source only; original Git route, installer refusal and tags unchanged','officialURL':URL,'officialCommit':COMMIT,'archiveSha256':a['archiveSha256'],'archiveBytes':a['archiveBytes'],'archiveManifestSha256':PIN,'lockedSourceSha256':OLD_LOCK,'officialArchiveFreshDownloadThisInvocation':args.download,'archiveRegular':count,'archiveDirectory':len(dirs)+1,'rawTarBytes':rawbytes,'globalPaxCommentVerified':True,'oldPackFiles':317,'firstParty':258,'stInputs':1009,'overlay':52,'overlaidExistingRaw':len(set(overlay)&seen),'overlaidAdded':len(set(overlay)-seen),'originalLineEndingRestored':len(changed),'explicitlyExcludedUpstream':7,'seeds':2,'legal':2,'physicalFiles':len(got),'physicalBytes':sum(v['bytes'] for v in got.values()),'physicalLedgerDigest':sha(json.dumps(rows,ensure_ascii=False,separators=(',',':')).encode('utf8')),'archiveCodeExecuted':False,'oldGitInstalledOrExecuted':False,'privateDataRead':False,'programStarted':False,'files':got}
 print(json.dumps(receipt,ensure_ascii=False,indent=2))
if __name__=='__main__':
 need(sys.platform=='win32','Historical S0 exact path/bytes recovery requires Windows')
 p=argparse.ArgumentParser();p.add_argument('--pack',type=Path,required=True);p.add_argument('--archive',type=Path,required=True);p.add_argument('--out',type=Path,required=True);p.add_argument('--download',action='store_true');restore(p.parse_args())

