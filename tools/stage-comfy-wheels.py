"""Static expanded wheel projection with no pip/site/import or actual model calls.
Separate package lanes let the large torch input finish once, without duplicating other bytes."""
import argparse,email.parser,hashlib,importlib.util,json,os,re,stat,zipfile
from pathlib import Path
BASE=Path(__file__).resolve().parent
ROOT=BASE.parent;p=BASE/"stage-media-host-components.py"
s=importlib.util.spec_from_file_location("component_stage",p);m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
LOCK=ROOT/"deployment/release-inputs/comfy-windows-cp313.lock.json";prefix="engines/comfyui/python/site-packages"
MODEL=re.compile(r"\.(safetensors|ckpt|pth|pt|onnx|gguf)$",re.I)
def expanded(t):
 a,b,c=t.split("-");return {i+"-"+j+"-"+k for i in a.split(".")for j in b.split(".")for k in c.split(".")}
def canon(n):return re.sub("[-_.]+","-",n).lower()
def artifact(row,raw_inputs):
 f=m.plain(raw_inputs/row["sha256"],file=True)
 return f,"existing-protected-official-raw"
def stage(mode,raw_inputs,out):
 data=json.loads(LOCK.read_text("utf8"));rows=data["components"]
 if mode=="except-torch":rows=[r for r in rows if canon(r["name"])!="torch"]
 else:rows=[r for r in rows if canon(r["name"])=="torch"]
 # Refuse incomplete staging rather than label a partial production engine complete.
 args=[(r,*artifact(r,raw_inputs))for r in rows];add,finish=m.make_stager(out);packages=[];seen=set();duplicate=[]
 for row,path,tag in args:
  name=row["name"];comp="comfy-torch" if mode=="torch" else "comfy-deps";omitted=[];count=0
  with m.checked_archive(path,row) as f,zipfile.ZipFile(f) as z:
   infos=z.infolist();assert len(infos)<100000
   metas=[x for x in infos if re.fullmatch(r"[^/]+\.dist-info/METADATA",x.filename)]
   assert len(metas)==1 and metas[0].file_size<=4_000_000
   md=email.parser.BytesParser().parsebytes(z.read(metas[0]));assert canon(md["Name"])==canon(name)and md["Version"]==row["version"]
   dw=email.parser.BytesParser().parsebytes(z.read(metas[0].filename.split("/")[0]+"/WHEEL"));assert {t for x in dw.get_all("Tag",[])for t in expanded(x)}==set(row["tags"])
   for entry in infos:
    rel=m.clean(entry.filename.rstrip("/"));kind=stat.S_IFMT(entry.external_attr>>16)
    if entry.flag_bits&1 or kind not in (0,stat.S_IFREG,stat.S_IFDIR):raise ValueError("nonordinary wheel member")
    if entry.is_dir():continue
    parts=rel.split("/")
    if parts[0].endswith(".data"):
     if len(parts)<3:raise ValueError("invalid wheel install scheme")
     if parts[1] not in ("platlib","purelib"):omitted.append(rel);continue
     parts=parts[2:];rel="/".join(parts)
    if MODEL.search(rel) or "__pycache__" in parts or rel.endswith((".pyc",".pyo")) or len(parts)==1 and rel.lower() in ("sitecustomize.py","usercustomize.py"):
     omitted.append(rel);continue
    key=rel.casefold()
    if key in seen:raise ValueError("duplicate program path across packages: "+rel)
    seen.add(key)
    with z.open(entry) as member:add(prefix+"/"+rel,entry.file_size,member,comp)
    count+=1
   packages.append({"name":name,"version":row["version"],"sha256":row["sha256"],"archiveBytes":row["bytes"],"input":tag,"requiresPython":md.get("Requires-Python"),"requiresDist":md.get_all("Requires-Dist",[]),"files":count,"excluded":omitted})
  print(name,count,flush=True)
 return finish({"schema":1,"kind":"comfy-wheel-"+mode,"roots":[prefix],"completeRuntime":False,"packages":packages,"unapprovedDataExcluded":True,"requiresIndependentReview":True})
if __name__=="__main__":
 p=argparse.ArgumentParser(description=__doc__);p.add_argument("mode",choices=["except-torch","torch"]);p.add_argument("raw_inputs",type=Path);p.add_argument("out",type=Path);a=p.parse_args();r=stage(a.mode,a.raw_inputs,a.out)
 print(json.dumps({k:r[k] for k in ("kind","fileCount","logicalBytes","enabled","executed")}))

