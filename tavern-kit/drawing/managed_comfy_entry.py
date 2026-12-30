"""Fixed first-party native ComfyUI entry. No mutable code/plugin paths or user-controlled argv.
Only an independently approved Programs slot may invoke main. QA can exercise the pure mapping
and a fake folder_paths module without importing or executing upstream Python/GPU code.
"""
import contextlib
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import stat
import sys

ROOT=Path(__file__).resolve().parents[2]
ENTRY='tavern-kit/drawing/managed_comfy_entry.py'
EXE='engines/comfyui/python/python.exe'
SOURCE='engines/comfyui/source'
MAIN=SOURCE+'/main.py'
PLUGIN='comfyui-anima-3-8B'
PLUGIN_ROOT=SOURCE+'/custom_nodes'
FIXED=['-I','-B','-S',ENTRY,'--listen','127.0.0.1','--port','@FROST_SERVICE_PORT@','--disable-auto-launch','--disable-partner-nodes','--offline']
GROUPS={
    'checkpoints':['checkpoints'],'configs':['configs'],'vae':['vae'],'text_encoders':['text_encoders','clip'],
    'diffusion_models':['unet','diffusion_models'],'clip_vision':['clip_vision'],'style_models':['style_models'],
    'embeddings':['embeddings'],'vae_approx':['vae_approx'],'controlnet':['controlnet','t2i_adapter'],
    'gligen':['gligen'],'upscale_models':['upscale_models'],'latent_upscale_models':['latent_upscale_models'],
    'hypernetworks':['hypernetworks'],'photomaker':['photomaker'],'classifiers':['classifiers'],'model_patches':['model_patches'],
    'audio_encoders':['audio_encoders'],'background_removal':['background_removal'],'frame_interpolation':['frame_interpolation'],
    'geometry_estimation':['geometry_estimation'],'optical_flow':['optical_flow'],'detection':['detection']
}
SAFE_MODEL={'.safetensors'}
def same(a,b):return os.path.normcase(str(a))==os.path.normcase(str(b))
def inside(p,root):return same(p,root)or any(same(x,root)for x in p.parents)
def proper_path(path):
    st=path.lstat()
    if path.is_symlink()or getattr(st,'st_file_attributes',0)&0x400 or not same(path.resolve(strict=True),path):
        raise ValueError('redirected physical path')
    return st
def relparts(rel):
    if not isinstance(rel,str)or not rel or rel.startswith('/')or '\\'in rel or ':'in rel:raise ValueError('relative path required')
    parts=rel.split('/')
    if any(not p or p in {'.','..'} or p.endswith(('.', ' '))or not re.fullmatch(r'[^<>:"|?*\x00-\x1f]+',p)or re.match(r'(?i)^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)',p)for p in parts):raise ValueError('invalid relative path')
    return parts
def ordinary(root,rel,directory=False):
    root=Path(root).absolute()
    if not stat.S_ISDIR(proper_path(root).st_mode):raise ValueError('invalid physical root')
    parts=relparts(rel);p=root
    for i,n in enumerate(parts):
        p=p/n;st=proper_path(p)
        if (i<len(parts)-1 or directory) and not stat.S_ISDIR(st.st_mode):raise ValueError('physical directory required')
    if not directory and (not stat.S_ISREG(st.st_mode)or st.st_nlink!=1):raise ValueError('ordinary unique file required')
    return p
def ensure_dir(root,relative):
    p=root
    for n in relparts(relative):
        p=p/n
        if not p.exists() and not p.is_symlink():p.mkdir()
        ordinary(root,p.relative_to(root).as_posix(),True)
    return p
def read_json(root,rel,limit=4*1024*1024):
    f=ordinary(root,rel)
    if f.stat().st_size>limit:raise ValueError('oversize receipt')
    def pairs(items):
        value={}
        for k,v in items:
            if k in value:raise ValueError('duplicate JSON field')
            value[k]=v
        return value
    with f.open('r',encoding='utf8')as h:return json.load(h,object_pairs_hook=pairs)
def digest_file(f):
    with f.open('rb')as h:return hashlib.file_digest(h,'sha256').hexdigest()
def approved_bytes(root,book,rel):
    row=book.get('files',{}).get(rel);file=ordinary(root,rel)
    if not isinstance(row,dict)or row.get('bytes')!=file.stat().st_size or row.get('sha256')!=digest_file(file):raise ValueError('program input differs from approval')
    return file
def host_gate(root,env,with_qualification=False):
    root=root.absolute()
    profile=env.get('FROST_MANAGED_PROFILE');marker=read_json(root,'frost-install-v2.json');q=marker.get('localMediaQualification')
    qualified=profile=='synthetic' and isinstance(q,dict) and q.get('schema')==1 and q.get('kind')=='local-media-qualification-v1' and q.get('releaseId')==root.name and re.fullmatch('[a-f0-9]{64}',str(q.get('reviewSha256','')))
    if env.get('FROST_MANAGED_INSTALL')!='1' or not ((profile=='production' and q is None) or qualified) or root.parent.name.lower()!='versions' or root.parent.parent.name.lower()!=('frost courtyard qa' if qualified else 'frost courtyard') or root.parent.parent.parent.name.lower()!='programs':
        raise ValueError('production or independently qualified local synthetic media host required')
    if marker.get('schema')!=2 or marker.get('mode')!='managed'or marker.get('profile')!=profile or marker.get('desktopTopology')!='native-no-st'or marker.get('releaseId')!=root.name or marker.get('distributionDigest')!=env.get('FROST_DISTRIBUTION_SHA256'):
        raise ValueError('program identity mismatch')
    value=marker.get('storageRoot');storage=Path(value)if isinstance(value,str)else Path()
    if not storage.is_absolute()or str(storage).startswith('\\\\')or not same(storage,env.get('FROST_MANAGED_STORAGE',''))or not same(storage.resolve(strict=True),storage)or inside(storage,root)or inside(root,storage)or ((storage/'.frost-b-synthetic').exists()!=bool(qualified)):
        raise ValueError('disjoint approved storage required')
    if qualified and ordinary(storage,'.frost-b-synthetic').read_bytes()!=b'FROST_SYNTHETIC_B_V2':raise ValueError('wrong isolated storage marker')
    book=read_json(root,'.frost-program-v2.json',64*1024*1024)
    state=read_json(root.parent.parent,'managed-state-v2.json',8*1024*1024)
    known=state.get('known',{}).get(root.name,{})
    if (not qualified and state.get('current')!=root.name) or known.get('scope')!='specified-full' or known.get('bookSha256')!=digest_file(ordinary(root,'.frost-program-v2.json')):
        raise ValueError('independent current release required')
    for rel,key in [('frost-install-v2.json','installSha256'),('frost-execution-v2.json','executionSha256')]:
        if digest_file(ordinary(root,rel))!=book.get(key):raise ValueError('policy receipt changed')
    execution=read_json(root,'frost-execution-v2.json')
    row=execution.get('engines',{}).get('comfyui',{})
    if row.get('state')!='enabled'or row.get('executable')!=EXE or row.get('cwd')!='.'or row.get('fixedArgs')!=FIXED or row.get('pluginRoot')!=PLUGIN_ROOT or not {ENTRY,MAIN}<=set(row.get('entryFiles',[])):
        raise ValueError('complete fixed Comfy bootstrap approval required')
    pluginids=row.get('pluginIds')
    if not isinstance(pluginids,list)or len(pluginids)!=1:raise ValueError('exact Anima plugin approval required')
    plugin=execution.get('plugins',{}).get(pluginids[0],{})
    if plugin.get('state')!='enabled'or plugin.get('root')!=PLUGIN_ROOT+'/'+PLUGIN or not plugin.get('entryFiles'):
        raise ValueError('exact approved protected plugin required')
    for rel in [ENTRY,EXE,MAIN,*plugin['entryFiles']]:approved_bytes(root,book,rel)
    if not same(Path(sys.executable).resolve(),ordinary(root,EXE))or not sys.flags.isolated or not sys.flags.no_site or not sys.dont_write_bytecode or not same(Path.cwd().resolve(),root):
        raise ValueError('protected isolated interpreter required')
    return (storage,q if qualified else None) if with_qualification else storage

def qualification_state(root,q,kind):
    state=Path(root).parents[3]/'Frost Courtyard QA'/'ManagedState'/Path(root).name
    marker=read_json(state,'.frost-managed-state-v2.json',4096)
    if marker!={'schema':2,'purpose':'fresh-program-browser-state','profile':'synthetic','stateId':Path(root).name}:raise ValueError('qualification normal state mismatch')
    reservation=read_json(state,'.local-media-qualification-'+kind+'.json',4096)
    if reservation.get('schema')!=1 or reservation.get('kind')!=kind or reservation.get('reviewSha256')!=q['reviewSha256'] or reservation.get('consumed') is not True:raise ValueError('qualification has no explicit current reservation')
    return state

def qualification_dispatch(state,q,kind):
    f=state/('.local-media-qualification-'+kind+'-dispatched.json')
    with f.open('x',encoding='utf8') as h:
        json.dump({'schema':1,'kind':kind,'reviewSha256':q['reviewSha256'],'dispatched':True},h);h.flush();os.fsync(h.fileno())

def install_qualification_prompt_guard(root,q,port,token):
    # Installed before native main imports its pinned server; preserves upstream import order.
    # The normal-state dispatch file survives engine or window restart. One accepted local prompt only.
    import builtins,hmac
    if not re.fullmatch('[a-f0-9]{64}',token):raise ValueError('qualified drawing owner token missing')
    state=qualification_state(root,q,'image');original=builtins.__import__;installed=False
    def patch_server(server):
        from aiohttp import web
        init=server.PromptServer.__init__
        @web.middleware
        async def only_one(req,handler):
            if req.method not in ('GET','HEAD','OPTIONS'):
                allowed=req.path in ('/prompt','/queue','/interrupt','/free','/history')
                if not allowed or req.remote!='127.0.0.1' or req.host!='127.0.0.1:'+str(port) or any(k in req.headers for k in ('Origin','Cookie','Referer','Sec-Fetch-Site')) or not hmac.compare_digest(req.headers.get('X-Frost-Qualification-Comfy',''),token):return web.Response(status=403,text='qualification local owner only')
                if req.path=='/prompt':
                    try:qualification_dispatch(state,q,'image')
                    except OSError:return web.Response(status=409,text='one local image already dispatched')
            return await handler(req)
        def init_guarded(self,*args,**kwargs):
            init(self,*args,**kwargs);self.app.middlewares.insert(0,only_one)
        server.PromptServer.__init__=init_guarded
    def intercepted(name,globals=None,locals=None,fromlist=(),level=0):
        nonlocal installed
        mod=original(name,globals,locals,fromlist,level)
        if not installed and level==0 and name=='server' and getattr(mod,'PromptServer',None) is not None:
            patch_server(mod);installed=True;builtins.__import__=original
        return mod
    if getattr(sys.modules.get('server'),'PromptServer',None) is not None:patch_server(sys.modules['server']);installed=True
    else:builtins.__import__=intercepted

def exact_qualification_image(q,storage):
    owner=Path(q['ownerStorageRoot']);image=ordinary(owner,'Models/Image',True)
    if inside(image,storage) or inside(storage,image):raise ValueError('original and isolated model roots overlap')
    categories={'model':'diffusion_models','encoder':'text_encoders','vae':'vae'};selected=set()
    rows=q.get('image',{}).get('assets',[])
    if len(rows)!=3 or {v.get('kind')for v in rows}!=set(categories):raise ValueError('exact three approved drawing assets required')
    for row in rows:
        name=row['name'];parts=relparts(name)
        if len(parts)!=1 or not name.lower().endswith('.safetensors'):raise ValueError('only exact reviewed local weight path')
        f=ordinary(image,categories[row['kind']]+'/'+name)
        if f.stat().st_size!=row.get('bytes') or not re.fullmatch('[a-f0-9]{64}',str(row.get('sha256',''))):raise ValueError('approved local drawing weight identity has changed')
        selected.add(str(f))
    return image,selected

@contextlib.contextmanager
def lock_qualification_assets(q,plan):
    if q is None:yield;return
    from pathlib import Path
    with contextlib.ExitStack() as stack:
        for text in sorted(plan['qualificationAssets']):
            f=Path(text);row=next(x for x in q['image']['assets']if x['name']==f.name and {'model':'diffusion_models','encoder':'text_encoders','vae':'vae'}[x['kind']]==f.parent.name)
            if os.name=='nt':
                import ctypes,msvcrt
                from ctypes import wintypes
                k=ctypes.WinDLL('kernel32',use_last_error=True)
                k.CreateFileW.argtypes=[wintypes.LPCWSTR,wintypes.DWORD,wintypes.DWORD,wintypes.LPVOID,wintypes.DWORD,wintypes.DWORD,wintypes.HANDLE];k.CreateFileW.restype=wintypes.HANDLE;k.CloseHandle.argtypes=[wintypes.HANDLE]
                h=k.CreateFileW(str(f),0x80000000,1,None,3,0x00200000,None)
                if h==ctypes.c_void_p(-1).value:raise OSError('read-only model handle unavailable')
                try:fd=msvcrt.open_osfhandle(h,os.O_RDONLY|os.O_BINARY)
                except BaseException:k.CloseHandle(h);raise
                file=stack.enter_context(os.fdopen(fd,'rb'))
            else:file=stack.enter_context(f.open('rb'))
            st=os.fstat(file.fileno());now=proper_path(f)
            if (st.st_dev,st.st_ino)!=(now.st_dev,now.st_ino) or st.st_nlink!=1 or st.st_size!=row['bytes'] or hashlib.file_digest(file,'sha256').hexdigest()!=row['sha256']:raise ValueError('qualified original model file changed')
        yield

def build_plan(root,storage,port,argv,qualification=None):
    root=Path(root).absolute();storage=Path(storage).absolute()
    if inside(root,storage)or inside(storage,root)or not stat.S_ISDIR(proper_path(root).st_mode)or not stat.S_ISDIR(proper_path(storage).st_mode):
        raise ValueError('disjoint physical program/data roots required')
    if type(port)is not int or not 1024<=port<=65535 or argv!=['--listen','127.0.0.1','--port',str(port),'--disable-auto-launch','--disable-partner-nodes','--offline']:
        raise ValueError('only host-assigned loopback port and fixed arguments are allowed')
    src=ordinary(root,SOURCE,True);python=ordinary(root,'engines/comfyui/python',True)
    main=ordinary(root,MAIN);plugins=ordinary(root,PLUGIN_ROOT,True)
    if set(p.name for p in plugins.iterdir())!={PLUGIN}:raise ValueError('unexpected custom node')
    ordinary(root,PLUGIN_ROOT+'/'+PLUGIN,True)
    ordinary(root,PLUGIN_ROOT+'/'+PLUGIN+'/qwen35_tokenizer/tokenizer.json')
    extra=src/'extra_model_paths.yaml'
    if extra.exists()or extra.is_symlink():raise ValueError('implicit extra model path file forbidden')
    if qualification:models,selected=exact_qualification_image(qualification,storage);loras=ensure_dir(storage,'Models/LoRA')
    else:models=ordinary(storage,'Models/Image',True);loras=ordinary(storage,'Models/LoRA',True);selected=None
    inp=ensure_dir(storage,'Library/References/ComfyUI');out=ensure_dir(storage,'Library/Images/ComfyUI')
    user=ensure_dir(storage,'Data/Settings/ComfyUI');temp=ensure_dir(storage,'Cache/ComfyUI/Managed');ensure_dir(storage,'Cache/ComfyUI/Managed/temp');preview=ensure_dir(storage,'Cache/ComfyUI/Managed/Previews')
    # Build only known data directories. Existing Models/Image/loras may be a legacy junction;
    # it is intentionally not inspected, used or followed, even if it points to the correct root.
    mapping={}
    for kind,foldernames in GROUPS.items():
        paths=[]
        for folder in foldernames:
            candidate=models/folder
            if candidate.exists()or candidate.is_symlink():ordinary(models,folder,True)
            paths.append(str(candidate))
        mapping[kind]=(paths,{'.yaml','.yml','.json'}if kind=='configs'else set(SAFE_MODEL))
    mapping['loras']=([str(loras)],set(SAFE_MODEL))
    mapping['custom_nodes']=([str(plugins)],set())
    mapping['diffusers']=([],{'folder'})
    mapping['datasets']=([],set())
    args=[str(main),'--listen','127.0.0.1','--port',str(port),'--disable-auto-launch','--disable-partner-nodes','--offline',
          '--disable-assets','--disable-all-custom-nodes','--whitelist-custom-nodes',PLUGIN,
          '--models-directory',str(models),'--input-directory',str(inp),'--output-directory',str(out),
          '--temp-directory',str(temp),'--previews-directory',str(preview),'--user-directory',str(user),
          '--lowvram','--enable-dynamic-vram','--preview-method','latent2rgb']
    return {'source':src,'python':python,'main':main,'models':models,'loras':loras,'pluginRoot':plugins,
            'input':inp,'output':out,'user':user,'temp':temp,'preview':preview,'mapping':mapping,'upstreamArgv':args,'qualificationAssets':selected}

def install_folder_guards(fp,plan):
    expected={name:(list(paths),set(ext))for name,(paths,ext)in plan['mapping'].items()}
    fp.folder_names_and_paths.clear();fp.folder_names_and_paths.update(expected)
    # Upstream imports logging/database/node modules before main.apply_custom_paths().
    # Those early imports must already see the fixed writable routes, not protected source defaults.
    fp.input_directory=str(plan['input']);fp.output_directory=str(plan['output']);fp.user_directory=str(plan['user'])
    fp.temp_directory=str(plan['temp']/'temp');fp.previews_directory=str(plan['preview'])
    initial={name:tuple(rows[0]) for name,rows in expected.items()}
    allowed={os.path.normcase(p)for name,(paths,ext)in expected.items()for p in paths}
    data_root={'custom_nodes':plan['pluginRoot'],'loras':plan['loras']}
    exports={'checkpoints','text_encoders','vae','diffusion_models','loras'}
    def path_key(name):return fp.map_legacy(name)if hasattr(fp,'map_legacy') else name
    def add(kind,target,is_default=False):
        kind=path_key(kind);p=Path(target).absolute()
        # Upstream apply_custom_paths unconditionally proposes these writable output directories
        # for training/export models. Frost uses only canonical read-only Models; do not adopt them.
        if inside(p,plan['output']) and p.parent==plan['output'] and kind in exports:return
        if kind not in initial or not any(same(p,x)for x in initial[kind]):
            raise ValueError('external or unregistered model directory refused')
    def full(kind,filename):
        kind=path_key(kind)
        if kind in ('custom_nodes','datasets','diffusers') or kind not in expected:return None
        if not isinstance(filename,str):return None
        try:
            parts=relparts(filename.replace('\\','/'))
            for path in initial[kind]:
                base=Path(path)
                if not base.exists():continue
                if Path(parts[-1]).suffix.lower()not in expected[kind][1]:return None
                try:
                    if kind=='loras':ordinary(plan['loras'],'/'.join(parts))
                    else:
                        relative=base.relative_to(plan['models']).as_posix()+'/'+('/'.join(parts))
                        ordinary(plan['models'],relative)
                    actual=str(base.joinpath(*parts))
                    if plan.get('qualificationAssets') is not None and kind!='loras' and actual not in plan['qualificationAssets']:continue
                    if plan.get('qualificationAssets') is not None and kind=='loras':return None
                    return actual
                except (ValueError,OSError):continue
        except (ValueError,OSError):pass
        return None
    def get_paths(kind):
        return list(initial[path_key(kind)])
    def recursive(directory,excluded_dir_names=None):
        root=Path(directory).absolute()
        if os.path.normcase(str(root))not in allowed:raise ValueError('search outside approved roots')
        if not root.exists():return [],{}
        if plan.get('qualificationAssets') is not None and not same(root,plan['pluginRoot']):
            return [Path(f).relative_to(root).as_posix() for f in plan['qualificationAssets'] if inside(Path(f),root)],{str(root):root.stat().st_mtime}
        root_owner=plan['loras']if same(root,plan['loras']) else plan['pluginRoot']if same(root,plan['pluginRoot'])else plan['models']
        if not same(root,root_owner):ordinary(root_owner,root.relative_to(root_owner).as_posix(),True)
        else:proper_path(root)
        dirs={str(root):root.stat().st_mtime};files=[];excluded=set(excluded_dir_names or [])
        for current,children,leaves in os.walk(root,followlinks=False,topdown=True):
            d=Path(current);keep=[]
            for n in children:
                child=d/n
                if n in excluded:continue
                try:ordinary(root,child.relative_to(root).as_posix(),True);dirs[str(child)]=child.stat().st_mtime;keep.append(n)
                except (OSError,ValueError):continue
            children[:]=keep
            for n in leaves:
                child=d/n
                try:ordinary(root,child.relative_to(root).as_posix());files.append(os.path.relpath(child,root))
                except (OSError,ValueError):continue
        return files,dirs
    fp.add_model_folder_path=add;fp.get_full_path=full;fp.get_folder_paths=get_paths;fp.recursive_search=recursive
    # No mutable directory may enter the runtime's model/category map.
    fp.filename_list_cache.clear()

def disable_external_calls(plan,port):
    protected=(plan['source'].parents[2],plan['models'].parent)
    write_bits=os.O_WRONLY|os.O_RDWR|os.O_CREAT|os.O_TRUNC|os.O_APPEND
    def protected_path(value):
        if isinstance(value,int):return False
        try:
            p=Path(os.fsdecode(value)).absolute()
            actual=p.resolve(strict=False)
            return any(inside(p,r)or inside(actual,r)for r in protected)
        except (TypeError,ValueError,OSError):return True
    def guard(event,args):
        if event=='open' and len(args)>=3:
            mode,flags=args[1:3]
            if (isinstance(flags,int)and flags&write_bits or isinstance(mode,str)and any(k in mode for k in ('w','a','x','+')))and protected_path(args[0]):
                raise PermissionError('protected program and Models are read-only')
        if event in ('os.remove','os.rmdir','os.mkdir','os.chmod','os.truncate','os.symlink','os.link','os.rename','os.utime'):
            indices=(0,1)if event in ('os.symlink','os.link','os.rename')else (0,)
            if any(protected_path(args[i])for i in indices if i<len(args)):
                raise PermissionError('protected program and Models are read-only')
        if event=='socket.bind':
            target=args[1]if len(args)>1 else None
            if not isinstance(target,tuple)or target[0]not in ('127.0.0.1','::1')or target[1]not in (0,port):
                raise PermissionError('only assigned local listener permitted')
        # Python-level defense in depth; independently reviewed actual CPU isolation is still required.
        if event in ('socket.connect','socket.connect_ex','socket.sendto'):
            target=args[1] if len(args)>1 else None
            if not isinstance(target,tuple)or target[0]not in ('127.0.0.1','::1'):raise PermissionError('external network disabled')
        if event in ('socket.getaddrinfo','socket.gethostbyname','socket.gethostbyaddr'):
            if not args or args[0]not in (None,'','127.0.0.1','::1','localhost'):raise PermissionError('external DNS disabled')
        if event in ('subprocess.Popen','os.system','os.exec','os.spawn','os.posix_spawn'):
            raise PermissionError('Comfy runtime cannot start unapproved child processes')
    sys.addaudithook(guard)

def main():
    try:
        storage,qualification=host_gate(ROOT,os.environ,with_qualification=True)
        port=int(os.environ.get('TAVERN_COMFY_PORT','0'))
        plan=build_plan(ROOT,storage,port,sys.argv[1:],qualification)
        if any(not isinstance(p,str)or not p or not inside(Path(p).resolve(),ROOT)for p in sys.path):
            raise ValueError('untrusted Python module path')
        for k in list(os.environ):
            if k.upper()in {'PYTHONPATH','PYTHONHOME','VIRTUAL_ENV','HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','HF_TOKEN','HUGGING_FACE_HUB_TOKEN','HUGGINGFACE_TOKEN','OPENAI_API_KEY','ANTHROPIC_API_KEY'}:os.environ.pop(k,None)
        os.environ.update({'HF_HUB_OFFLINE':'1','TRANSFORMERS_OFFLINE':'1','HF_DATASETS_OFFLINE':'1','HF_HUB_DISABLE_TELEMETRY':'1','DO_NOT_TRACK':'1','NO_PROXY':'*','TORCH_FORCE_WEIGHTS_ONLY_LOAD':'1'})
        os.environ.pop('TORCH_FORCE_NO_WEIGHTS_ONLY_LOAD',None)
        os.chdir(plan['source']);sys.path.insert(0,str(plan['source']));sys.argv[:]=plan['upstreamArgv']
        disable_external_calls(plan,port)
        import comfy.options
        comfy.options.enable_args_parsing()
        import folder_paths
        install_folder_guards(folder_paths,plan)
        if qualification:install_qualification_prompt_guard(ROOT,qualification,port,os.environ.pop('TAVERN_QUALIFICATION_COMFY_TOKEN',''))
        with lock_qualification_assets(qualification,plan):runpy.run_path(str(plan['main']),run_name='__main__')
        return 0
    except (ValueError,OSError,TypeError,KeyError):
        print('托管绘图入口缺少独立许可或固定本机程序/模型资料合同。',file=sys.stderr);return 3

if __name__=='__main__':raise SystemExit(main())

