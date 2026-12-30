"""Protected native voice contract. No vendor import or model load at service startup.
The legacy server.py remains deliberately unavailable in managed slots.
"""
import base64
import contextlib
import hashlib
import hmac
import io
import json
import os
from pathlib import Path
import re
import stat
import struct
import sys
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = Path(__file__).resolve().parents[2]
ENTRY = 'tavern-kit/voice/managed_voice_entry.py'
BACKEND = 'tavern-kit/voice/managed_voice_backend.py'
EXE = 'engines/voice/python/python.exe'
FFMPEG = 'engines/media/ffmpeg.exe'
FFPROBE = 'engines/media/ffprobe.exe'
RECEIPT = 'engines/voice/model-receipt.json'
OVERLAY = 'engines/voice/source/frost-managed-voice-overlay.json'
ARGS = ['-I', '-B', '-S', ENTRY]
HEX = re.compile(r'[0-9a-f]{64}')
ID = re.compile(r'[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}')
LIMIT = 10 * 1024 * 1024
# Only data formats used by the approved v5-turbo adapter; no Python/config.py/ DLL.
DATA_EXT = {'.json', '.txt', '.onnx', '.bin', '.pth', '.ckpt', '.safetensors', '.model'}
REQUIRED_BASE = {
    'Base/chinese-hubert-base/config.json', 'Base/chinese-hubert-base/preprocessor_config.json',
    'Base/chinese-hubert-base/pytorch_model.bin', 'Base/chinese-roberta-wwm-ext-large/config.json',
    'Base/chinese-roberta-wwm-ext-large/tokenizer.json', 'Base/chinese-roberta-wwm-ext-large/pytorch_model.bin',
    'Base/gsv-v5-pretrained/vocoder.pth', 'Base/gsv-v5-pretrained/s2Gv5turbo.pth',
     'Base/G2PWModel/config.json', 'Base/G2PWModel/POLYPHONIC_CHARS.txt', 'Base/G2PWModel/MONOPHONIC_CHARS.txt',
    'Base/fast_langdetect/lid.176.bin',
    'Base/nltk_data/corpora/cmudict.zip',
    'Base/nltk_data/taggers/averaged_perceptron_tagger_eng/averaged_perceptron_tagger_eng.weights.json',
    'Base/nltk_data/taggers/averaged_perceptron_tagger_eng/averaged_perceptron_tagger_eng.tagdict.json',
    'Base/nltk_data/taggers/averaged_perceptron_tagger_eng/averaged_perceptron_tagger_eng.classes.json' 
}


def approved_data_name(rel):
    return Path(rel).suffix.lower() in DATA_EXT or rel in {'Base/nltk_data/corpora/cmudict.zip','Base/nltk_data/corpora/cmudict/cmudict'}

class Rejected(Exception):
    def __init__(self, status, detail):
        self.status, self.detail = status, detail


def deny(detail='未取得完整本机语音组件及模型数据许可。'):
    raise Rejected(503, detail)


def ordinary(root, relative, directory=False):
    root = Path(root).absolute()
    def plain(p):
        st = p.lstat()
        if p.is_symlink() or getattr(st,'st_file_attributes',0) & 0x400 or os.path.normcase(str(p.resolve(strict=True))) != os.path.normcase(str(p)):
            raise ValueError('nonphysical path')
        return st
    if not plain(root).st_mode & stat.S_IFDIR:
        raise ValueError('ordinary root required')
    if not isinstance(relative, str) or '\\' in relative or ':' in relative or relative.startswith('/') or not relative:
        raise ValueError('relative path required')
    parts = relative.split('/')
    if any(not p or p in {'.','..'} or p.endswith(('.', ' ')) or not re.fullmatch(r'[^<>:"|?*\x00-\x1f]+',p) or re.match(r'(?i)^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)',p) for p in parts):
        raise ValueError('invalid relative path')
    p=root
    for i, part in enumerate(parts):
        p = p / part
        st=plain(p)
        if i<len(parts)-1 and not stat.S_ISDIR(st.st_mode):
            raise ValueError('invalid parent')
    if directory and not stat.S_ISDIR(st.st_mode) or not directory and (not stat.S_ISREG(st.st_mode) or st.st_nlink != 1):
        raise ValueError('invalid physical type')
    return p


def read_json(root, rel, max_bytes=2*1024*1024):
    p=ordinary(root,rel)
    if p.stat().st_size > max_bytes: raise ValueError('oversized metadata')
    def pairs(xs):
        out={}
        for k,v in xs:
            if k in out: raise ValueError('duplicate json key')
            out[k]=v
        return out
    with p.open('r',encoding='utf-8') as fh:
        return json.load(fh, object_pairs_hook=pairs)


@contextlib.contextmanager
def frozen_read(p):
    """On Windows deny concurrent writes/deletes while held; no read through reparse/hard links."""
    if os.name == 'nt':
        import ctypes, msvcrt
        from ctypes import wintypes
        k = ctypes.WinDLL('kernel32',use_last_error=True)
        k.CreateFileW.argtypes=[wintypes.LPCWSTR,wintypes.DWORD,wintypes.DWORD,wintypes.LPVOID,wintypes.DWORD,wintypes.DWORD,wintypes.HANDLE]
        k.CreateFileW.restype=wintypes.HANDLE
        k.CloseHandle.argtypes=[wintypes.HANDLE]
        h=k.CreateFileW(str(p),0x80000000,1,None,3,0x00200000,None)
        if h==ctypes.c_void_p(-1).value:
            raise OSError('file is not exclusively readable')
        try:
            fd=msvcrt.open_osfhandle(h,os.O_RDONLY|os.O_BINARY)
        except BaseException:
            k.CloseHandle(h);raise
        with os.fdopen(fd,'rb') as fh:
            st=os.fstat(fh.fileno()); now=p.lstat()
            if not stat.S_ISREG(st.st_mode) or st.st_nlink!=1 or (st.st_dev,st.st_ino)!=(now.st_dev,now.st_ino) or getattr(now,'st_file_attributes',0)&0x400:
                raise ValueError('asset was replaced')
            yield fh
    else:
        with p.open('rb') as fh:
            st=os.fstat(fh.fileno()); now=p.lstat()
            if (st.st_dev,st.st_ino)!=(now.st_dev,now.st_ino) or st.st_nlink!=1: raise ValueError('asset changed')
            yield fh


def stamp(st):
    return (st.st_dev,st.st_ino,st.st_size,st.st_mtime_ns,st.st_ctime_ns,st.st_nlink)


def cross_view_stamp(st):
    # Windows path and handle ctime can mean different timestamps. Identity,
    # size, mtime and link count agree across views; each view keeps its ctime.
    return (st.st_dev,st.st_ino,st.st_size,st.st_mtime_ns,st.st_nlink)


def check_bytes(fh,row,cache=None,key=None,physical_path=None):
    st=os.fstat(fh.fileno())
    if type(row.get('bytes')) is not int or not 0<row['bytes']<=16*1024**3 or not HEX.fullmatch(str(row.get('sha256',''))) or st.st_size!=row['bytes']:
        raise ValueError('approved asset size or receipt invalid')
    before=stamp(st)
    path_before=None
    if cache is not None:
        if physical_path is None:raise ValueError('physical asset required')
        separate=physical_path.lstat()
        if not stat.S_ISREG(separate.st_mode) or getattr(separate,'st_file_attributes',0)&0x400 or cross_view_stamp(separate)!=cross_view_stamp(st) or st.st_nlink!=1:
            raise ValueError('asset path and handle disagree')
        path_before=stamp(separate)
    cached=(before,path_before,row['sha256'])
    if cache is None or cache.get(key)!=cached:
        if hashlib.file_digest(fh,'sha256').hexdigest()!=row['sha256']:
            raise ValueError('approved asset changed')
    if stamp(os.fstat(fh.fileno()))!=before or physical_path is not None and stamp(physical_path.lstat())!=path_before:
        raise ValueError('approved asset changed')
    if cache is not None:cache[key]=cached
    fh.seek(0)


def speaker_asset_path(value,ext):
    # Old profiles may select a named speaker directory, or an existing flat leaf.
    if not isinstance(value,str) or not value.startswith('Speakers/'):
        return False
    parts=value.split('/')[1:]
    if len(parts) not in (1,2) or not parts[-1].lower().endswith('.'+ext) or len(parts[-1])<=len(ext)+1:
        return False
    return all(p not in {'.','..'} and not p.endswith(('.', ' ')) and re.fullmatch(r'[^<>:"|?*\\\x00-\x1f]+',p) and not re.match(r'(?i)^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)',p) for p in parts)


def parse_models(receipt):
    if receipt.get('schema')!=1 or receipt.get('kind')!='frost-local-voice-model-receipt' or receipt.get('loader')!='forced-weights-only-v1' or receipt.get('version')!='v5turbo' or receipt.get('backend')!='gpt-sovits-v5':
        raise ValueError('voice receipt schema')
    speaker=receipt.get('speaker',{})
    gpt,sovits=speaker.get('gpt'),speaker.get('sovits')
    if not speaker_asset_path(gpt,'ckpt') or not speaker_asset_path(sovits,'pth'):
        raise ValueError('fixed speaker asset roles missing')
    files=receipt.get('files')
    if not isinstance(files,dict) or not REQUIRED_BASE|{gpt,sovits} <= files.keys() or not ({'Base/G2PWModel/g2pW.onnx','Base/G2PWModel/g2pw.onnx'} & files.keys()) or len(files)>1500:
        raise ValueError('model closure incomplete')
    seen=set()
    for rel,row in files.items():
        if not isinstance(row,dict) or rel.casefold() in seen or not rel.startswith(('Base/','Speakers/')) or not approved_data_name(rel) or rel.startswith('Speakers/') and rel not in {gpt,sovits}:
            raise ValueError('unapproved model asset path')
        seen.add(rel.casefold())
        if type(row.get('bytes')) is not int or not 0<row['bytes']<=16*1024**3 or not HEX.fullmatch(str(row.get('sha256',''))): raise ValueError('model asset receipt')
    presets=receipt.get('presets')
    if not isinstance(presets,dict) or set(presets)!={'preview','quality'}:
        raise ValueError('two approved presets required')
    for p in presets.values():
        if not isinstance(p,dict) or set(p)!={'steps','cfg'} or type(p['steps']) is not int or not 1<=p['steps']<=128 or type(p['cfg']) not in (float,int) or not 0<=p['cfg']<=10:
            raise ValueError('invalid fixed preset')
    return receipt


class ModelAssets:
    def __init__(self,storage,receipt):
        self.root=ordinary(storage,'Models/Voice',True)
        self.receipt=parse_models(receipt)
        self.cache={}
    def present(self):
        try:
            for rel,row in self.receipt['files'].items():
                p=ordinary(self.root,rel);st=p.stat()
                if st.st_size!=row['bytes']: return False
                if not approved_data_name(rel):return False
            return True
        except (ValueError,OSError):return False
    @contextlib.contextmanager
    def locked(self):
        with contextlib.ExitStack() as stack:
            out={}
            for rel,row in self.receipt['files'].items():
                p=ordinary(self.root,rel);fh=stack.enter_context(frozen_read(p))
                check_bytes(fh,row,self.cache,rel,p);out[rel]=p
            yield out


def trusted_program(root,env,with_qualification=False):
    """Defense-in-depth. Rust/Node must already have passed independent full closure admission."""
    profile=env.get('FROST_MANAGED_PROFILE');marker=read_json(root,'frost-install-v2.json');q=marker.get('localMediaQualification');expected_root=Path(root).absolute()
    qualified=profile=='synthetic' and isinstance(q,dict) and q.get('schema')==1 and q.get('kind')=='local-media-qualification-v1' and q.get('releaseId')==expected_root.name and HEX.fullmatch(str(q.get('reviewSha256','')))
    if env.get('FROST_MANAGED_INSTALL')!='1' or not ((profile=='production' and q is None) or qualified):deny()
    if expected_root.parent.name.lower()!='versions' or expected_root.parent.parent.name.lower()!=('frost courtyard qa' if qualified else 'frost courtyard') or expected_root.parent.parent.parent.name.lower()!='programs':deny()
    if marker.get('schema')!=2 or marker.get('profile')!=profile or marker.get('mode')!='managed' or marker.get('desktopTopology')!='native-no-st' or marker.get('releaseId')!=expected_root.name or marker.get('distributionDigest')!=env.get('FROST_DISTRIBUTION_SHA256'):
        deny()
    data=Path(marker.get('storageRoot',''))
    if not data.is_absolute() or str(data).startswith('\\\\') or os.path.normcase(str(data.resolve(strict=True)))!=os.path.normcase(str(data)) or os.path.normcase(str(data))!=os.path.normcase(env.get('FROST_MANAGED_STORAGE','')) or data==root or root in data.parents or data in root.parents or ((data/'.frost-b-synthetic').exists()!=bool(qualified)):
        deny()
    if qualified and ordinary(data,'.frost-b-synthetic').read_bytes()!=b'FROST_SYNTHETIC_B_V2':deny()
    book=read_json(root,'.frost-program-v2.json',64*1024*1024)
    state=read_json(root.parent.parent,'managed-state-v2.json',8*1024*1024)
    known=state.get('known',{}).get(root.name,{})
    with frozen_read(ordinary(root,'.frost-program-v2.json')) as f:
        if (not qualified and state.get('current')!=root.name) or known.get('scope')!='specified-full' or known.get('bookSha256')!=hashlib.file_digest(f,'sha256').hexdigest():deny()
    for rel,hk in [('frost-execution-v2.json','executionSha256'),('frost-install-v2.json','installSha256')]:
        with frozen_read(ordinary(root,rel)) as f:
            if hashlib.file_digest(f,'sha256').hexdigest()!=book.get(hk):deny()
    execution=read_json(root,'frost-execution-v2.json')
    voice=execution.get('engines',{}).get('voice',{})
    required={ENTRY,BACKEND,FFMPEG,FFPROBE,RECEIPT,OVERLAY}
    if voice.get('state')!='enabled' or voice.get('dataLoaderVerified') is not True or voice.get('executable')!=EXE or voice.get('cwd')!='.' or voice.get('fixedArgs')!=ARGS or not required<=set(voice.get('entryFiles',[])):
        deny()
    for rel in required|{EXE}:
        f=ordinary(root,rel);row=book.get('files',{}).get(rel)
        if not isinstance(row,dict):deny()
        with frozen_read(f) as fh:check_bytes(fh,row)
    if os.path.normcase(str(Path(sys.executable).resolve()))!=os.path.normcase(str(ordinary(root,EXE))) or not sys.flags.isolated or not sys.flags.no_site or not sys.dont_write_bytecode or os.path.normcase(str(Path.cwd().resolve()))!=os.path.normcase(str(root)):deny()
    receipt=parse_models(read_json(root,RECEIPT));return (data,receipt,q if qualified else None) if with_qualification else (data,receipt)


def valid_wav(data,reference):
    if not isinstance(data,bytes) or len(data)<44 or data[:4]!=b'RIFF' or data[8:12]!=b'WAVE' or struct.unpack_from('<I',data,4)[0]+8!=len(data):
        raise Rejected(400 if reference else 500,'WAV 格式无效。')
    fmt=None; audio=None; i=12
    while i+8<=len(data):
        n=struct.unpack_from('<I',data,i+4)[0];start=i+8;end=start+n
        if end>len(data):raise Rejected(400 if reference else 500,'WAV 数据不完整。')
        if data[i:i+4]==b'fmt ':
            if fmt or n<16:raise Rejected(400 if reference else 500,'WAV 参数异常。')
            fmt=struct.unpack_from('<HHIIHH',data,start)
            if fmt[0]==65534:
                if n<40 or data[start+26:start+40]!=bytes.fromhex('000000001000800000aa00389b71'):
                    raise Rejected(400 if reference else 500,'不支持此 WAV 参数。')
                fmt=(struct.unpack_from('<H',data,start+24)[0],*fmt[1:])
        elif data[i:i+4]==b'data':
            if audio is not None:raise Rejected(400 if reference else 500,'WAV 音频块重复。')
            audio=n
        i=end+(n&1)
    if not fmt or not audio:raise Rejected(400 if reference else 500,'WAV 没有有效音频。')
    code,channels,rate,byte_rate,align,bits=fmt
    if code not in (1,3) or channels not in (1,2) or not 8000<=rate<=192000 or bits not in (8,16,24,32,64) or code==3 and bits not in (32,64) or align!=channels*(bits//8) or byte_rate!=rate*align or audio%align:
        raise Rejected(400 if reference else 500,'不支持此 WAV 编码。')
    duration=audio/byte_rate
    if reference and not 3<=duration<=10:raise Rejected(400,'参考音频需要为 3–10 秒。')
    return duration


class References:
    """Only this bridge's canonical saved samples. No sample copy; selected receipt is separate."""
    def __init__(self,storage):
        self.root=storage
        self.base=ordinary(storage,'Library/References/Voice',True)
        self.state=ordinary(storage,'Data/Settings/VoiceFallback',True)
        self.receipt=self.state/'managed-reference-v1.json'
    def lookup(self,profile):
        if not isinstance(profile,str) or not ID.fullmatch(profile):raise Rejected(400,'参考音色编号无效。')
        try:
            book=read_json(self.base,'profiles.json',4*1024*1024)
            rows=[r for r in book.get('profiles',[])if isinstance(r,dict)and r.get('id')==profile]
            if len(rows)!=1:raise ValueError()
            row=rows[0];leaf=row.get('file');text=row.get('text')
            if not isinstance(leaf,str)or not re.fullmatch(r'[\w.-]+\.wav',leaf,re.I)or not isinstance(text,str)or not 1<=len(text)<=500:raise ValueError()
            path=ordinary(self.base,'samples/'+leaf)
            with frozen_read(path) as fh:
                if os.fstat(fh.fileno()).st_size>LIMIT:raise ValueError()
                data=fh.read(LIMIT+1)
            valid_wav(data,True)
            return row,path,hashlib.sha256(data).hexdigest(),data
        except Rejected:raise
        except (ValueError,OSError,TypeError):raise Rejected(503,'已保存的参考音色不可用。')
    def active(self):
        try:
            if not self.receipt.exists() and not self.receipt.is_symlink():
                # Restore the previous applied canonical selection, not an unacknowledged desired choice.
                book=read_json(self.base,'profiles.json',4*1024*1024)
                selected=book.get('appliedId') if 'appliedId' in book else book.get('activeId')
                if not selected:return None
                row,path,digest,_=self.lookup(selected);return row,path,digest
            rec=read_json(self.state,self.receipt.name,4096)
            row,path,digest,_=self.lookup(rec.get('id'))
            if rec.get('schema')!=1 or rec.get('sha256')!=digest:return None
            return row,path,digest
        except (Rejected,OSError,ValueError,TypeError):return None
    def select(self,profile,audio,text,before_commit=lambda:None):
        row,path,digest,expected=self.lookup(profile)
        if not isinstance(audio,str)or len(audio)>LIMIT*4//3+64:raise Rejected(413,'参考音频超过限制。')
        try:data=base64.b64decode(audio,validate=True)
        except (ValueError,TypeError):raise Rejected(400,'参考音频编码无效。')
        if not isinstance(text,str)or row['text']!=text or not hmac.compare_digest(expected,data):
            raise Rejected(409,'参考音色与当前已保存的档案不一致，原音色未更换。')
        before_commit()
        if self.receipt.exists()or self.receipt.is_symlink():ordinary(self.state,self.receipt.name)
        tmp=self.state/(self.receipt.name+'.'+uuid.uuid4().hex+'.tmp')
        try:
            with tmp.open('x',encoding='utf8') as f:
                json.dump({'schema':1,'id':profile,'sha256':digest},f);f.flush();os.fsync(f.fileno())
            os.replace(tmp,self.receipt)
        finally:
            if tmp.exists():tmp.unlink()
        return profile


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

class QualificationReference:
    def __init__(self,storage,q):
        owner=Path(q['ownerStorageRoot']);self.base=ordinary(owner,'Library/References/Voice',True);self.row=q['voice']['reference']
        if storage in self.base.parents or self.base in storage.parents:deny()
    def active(self):
        try:
            r=self.row;leaf=r['file'];text=r['text']
            if not ID.fullmatch(r['id']) or not re.fullmatch(r'[\w.-]+\.wav',leaf,re.I) or not 1<=len(text)<=500:deny()
            p=ordinary(self.base,'samples/'+leaf)
            with frozen_read(p) as f:
                if os.fstat(f.fileno()).st_size!=r['bytes'] or r['bytes']>LIMIT:deny()
                data=f.read(LIMIT+1)
            if hashlib.sha256(data).hexdigest()!=r['sha256']:deny()
            valid_wav(data,True);return {'id':r['id'],'name':'本次允许的固定参考音色','text':text},p,r['sha256']
        except (Rejected,ValueError,OSError,TypeError,KeyError):return None
    def select(self,*args,**kwargs):deny('本次验收只读固定原参考音色。')

class VoiceService:
    def __init__(self,assets,refs,backend_factory,token,shutdown,run_id,synthetic=False,qualification=None,qualification_state_dir=None):
        self.assets,self.refs,self.factory=assets,refs,backend_factory
        self.token,self.shutdown,self.run_id,self.synthetic=token,shutdown,run_id,synthetic
        self.lock=threading.Lock();self.cancelled=threading.Event()
        self.backend=None;self.mode=None;self.timer=None;self.qualification=qualification;self.qualification_used=False;self.qualification_state_dir=qualification_state_dir
    def health(self):
        ref=self.refs.active(); ready=self.assets.present()
        checked=ready and len(self.assets.cache)==len(self.assets.receipt['files'])
        if checked:
            try:checked=all(self.assets.cache.get(rel,())[1:]==(stamp(ordinary(self.assets.root,rel).lstat()),row['sha256']) for rel,row in self.assets.receipt['files'].items())
            except (OSError,ValueError):checked=False
        return {'status':'ok','appIdentity':'frost-native-voice','protocol':1,'runId':self.run_id,'synthetic':self.synthetic,'pid':os.getpid(),'loaded':self.mode,'busy':self.lock.locked(),'reference':bool(ref),'reference_name':str(ref[0].get('name','参考音色'))[:60] if ref else '', 'modelVerification':'verified' if checked else ('present-awaiting-byte-verification' if ready else 'missing'), 'models':{m:ready for m in self.assets.receipt['presets']},'voice_name':'本机音色','engine_label':'GPT-SoVITS v5 Turbo','presets':self.assets.receipt['presets'],'reference_profile_id':ref[0]['id'] if ref else ''}
    def _unload(self):
        if self.timer:self.timer.cancel();self.timer=None
        if self.backend:
            b=self.backend
            try:b.unload()
            finally:self.backend=None;self.mode=None
    def release_idle(self):
        if self.lock.acquire(False):
            try:self._unload()
            finally:self.lock.release()
    def stop(self):
        self.cancelled.set()
        if self.backend:
            try:self.backend.stop()
            except Exception:pass
    def call(self,route,body):
        if route=='/stop':
            if body!={}:raise Rejected(400,'请求字段无效。')
            self.stop();return {'ok':True}
        if route not in ('/reference','/unload','/synthesize'):raise Rejected(404,'未知语音接口。')
        if not isinstance(body,dict):raise Rejected(400,'请求格式无效。')
        if not self.lock.acquire(False):raise Rejected(409,'已有本机语音任务。')
        try:
            if route=='/unload':
                if body:raise Rejected(400,'请求字段无效。')
                self._unload();return {'ok':True}
            if route=='/reference':
                if set(body)!={'profile_id','audio','text'}:raise Rejected(400,'参考音色参数不全。')
                # Selecting an exact canonical sample has no vendor dependency; failed selection does not discard the current reference.
                id=self.refs.select(body['profile_id'],body['audio'],body['text'],self._unload);return {'ok':True,'applied_profile_id':id}
            if set(body)-{'text','mode','speed','gpu_managed'} or body.get('gpu_managed') is not True:
                raise Rejected(403,'语音合成需要已经获得宿主的独占 GPU 任务许可。')
            words=body.get('text');mode=body.get('mode','preview');speed=body.get('speed',1.0)
            if not isinstance(words,str)or not words.strip()or len(words)>3000 or mode not in self.assets.receipt['presets'] or type(speed) not in (float,int)or not .5<=speed<=2:
                raise Rejected(400,'文字、档位或语速无效。')
            if self.qualification:
                expected=self.qualification['voice']
                if self.qualification_used or (words,mode,speed)!=(expected['text'],expected['mode'],expected['speed']):raise Rejected(403,'本次只允许明确授权的单次语音。')
                try:qualification_dispatch(self.qualification_state_dir,self.qualification,'voice')
                except OSError:raise Rejected(409,'本次语音已发送，不会重复。')
                self.qualification_used=True
            ref=self.refs.active()
            if not ref:raise Rejected(503,'当前参考音色需要重新确认。')
            self.cancelled.clear()
            if self.timer:self.timer.cancel();self.timer=None
            started=time.perf_counter()
            try:
                with self.assets.locked() as locked, frozen_read(ref[1]) as audio:
                    if hashlib.file_digest(audio,'sha256').hexdigest()!=ref[2]:raise Rejected(409,'参考音色已变化。')
                    if self.cancelled.is_set():raise Rejected(409,'语音任务已停止。')
                    if self.backend is None:self.backend=self.factory(locked)
                    if self.cancelled.is_set():raise Rejected(409,'语音任务已停止。')
                    result=self.backend.synthesize(words,mode,speed,ref[0]['text'],ref[1],self.cancelled)
                    if self.cancelled.is_set():raise Rejected(409,'语音任务已停止。')
                    if len(result)>64*1024*1024:raise Rejected(500,'语音结果超出大小限制。')
                    valid_wav(result,False);self.mode=mode
            except Rejected:raise
            except (OSError,ValueError):raise Rejected(503,'本机语音权重、参考音色或安全加载校验未通过。')
            except Exception:raise Rejected(500,'本机语音合成未完成，未启用不安全的备用加载方式。')
            return result, str(round((time.perf_counter()-started)*1000))
        finally:
            if route=='/synthesize' and self.backend:
                self.timer=threading.Timer(120,self.release_idle);self.timer.daemon=True;self.timer.start()
            self.lock.release()


def serve(service,port):
    class Handler(BaseHTTPRequestHandler):
        protocol_version='HTTP/1.0'
        def log_message(self,*args):pass
        def reply(self,status,data,mime='application/json',timing=None):
            output=json.dumps(data,ensure_ascii=False,separators=(',',':')).encode() if mime=='application/json' else data
            self.send_response(status);self.send_header('Content-Type',mime);self.send_header('Cache-Control','no-store');self.send_header('Content-Length',str(len(output)))
            if timing:self.send_header('X-Tavern-Timing',timing)
            self.end_headers()
            with contextlib.suppress(BrokenPipeError,ConnectionResetError):self.wfile.write(output)
        def dispatch(self,method):
            try:
                if self.headers.get_all('Host')!=[f'127.0.0.1:{self.server.server_port}'] or any(self.headers.get(k) is not None for k in ('Origin','Referer','Cookie','Sec-Fetch-Site')):
                    raise Rejected(403,'仅允许受管本机服务内部协议。')
                key='X-Tavern-Shutdown-Token' if self.path=='/shutdown' else 'X-Tavern-Token'
                expected=service.shutdown if self.path=='/shutdown' else service.token
                given=self.headers.get_all(key,[])
                if len(given)!=1 or not hmac.compare_digest(given[0],expected):raise Rejected(403,'本机语音宿主授权不匹配。')
                if method=='GET' and self.path=='/health':self.reply(200,service.health());return
                if method!='POST' or self.path not in ('/reference','/synthesize','/stop','/unload','/shutdown'):raise Rejected(404,'未知语音接口。')
                sizes=self.headers.get_all('Content-Length',[])
                if len(sizes)!=1 or not sizes[0].isdigit() or self.headers.get('Transfer-Encoding') is not None:raise Rejected(411,'请求长度无效。')
                size=int(sizes[0]); limit=LIMIT*4//3+2048 if self.path=='/reference' else 65536
                if size>limit:raise Rejected(413,'请求过大。')
                if self.headers.get('Content-Type','').split(';')[0]!='application/json':raise Rejected(415,'请求类型无效。')
                body=json.loads(self.rfile.read(size))
                if self.path=='/shutdown':
                    if body!={}:raise Rejected(400,'请求参数无效。')
                    service.stop();self.reply(200,{'ok':True});threading.Thread(target=self.server.shutdown,daemon=True).start();return
                value=service.call(self.path,body)
                if self.path=='/synthesize':self.reply(200,value[0],'audio/wav',value[1])
                else:self.reply(200,value)
            except Rejected as e:self.reply(e.status,{'detail':e.detail})
            except (ValueError,TypeError,OSError):self.reply(400,{'detail':'本机语音请求无效。'})
            except Exception:self.reply(500,{'detail':'本机语音服务请求未完成。'})
        def do_GET(self):self.dispatch('GET')
        def do_POST(self):self.dispatch('POST')
    class Server(ThreadingHTTPServer):
        daemon_threads=True
        allow_reuse_address=False
        permits=threading.BoundedSemaphore(32)
        def process_request(self,request,address):
            if not self.permits.acquire(False):
                self.shutdown_request(request);return
            try:super().process_request(request,address)
            except BaseException:self.permits.release();raise
        def process_request_thread(self,request,address):
            try:super().process_request_thread(request,address)
            finally:self.permits.release()
        def get_request(self):
            c,a=super().get_request();c.settimeout(15);return c,a
    return Server(('127.0.0.1',port),Handler)


def main():
    try:
        if len(sys.argv)!=1:deny()
        storage,receipt,qualification=trusted_program(ROOT,os.environ,with_qualification=True)
        token=os.environ.pop('TAVERN_VOICE_TOKEN','');shutdown=os.environ.pop('TAVERN_SHUTDOWN_TOKEN','');run=os.environ.get('TAVERN_RUN_ID','')
        port=int(os.environ.get('TAVERN_VOICE_PORT','0'))
        if not HEX.fullmatch(token) or not HEX.fullmatch(shutdown) or token==shutdown or not run or not 1024<=port<=65535:deny()
        sys.path.insert(0,str(ROOT/'tavern-kit'/'voice'))
        from managed_voice_backend import backend_factory
        model_storage=Path(qualification['ownerStorageRoot']) if qualification else storage
        assets=ModelAssets(model_storage,receipt);refs=QualificationReference(storage,qualification) if qualification else References(storage)
        q_state=qualification_state(ROOT,qualification,'voice') if qualification else None
        service=VoiceService(assets,refs,lambda paths:backend_factory(ROOT,storage,receipt,paths,model_storage=model_storage,qualification=qualification),token,shutdown,run,qualification=qualification,qualification_state_dir=q_state)
        with serve(service,port) as server:
            server.serve_forever()
        service.stop();service.release_idle()
    except (Rejected,ValueError,OSError,TypeError):
        print('托管语音入口未取得完整运行许可或固定本机资料合同。',file=sys.stderr)
        return 3
    return 0


if __name__=='__main__':
    raise SystemExit(main())

