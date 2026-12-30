"""Independently gated GPT-SoVITS adapter for the protected native service.
This module is safe to import on startup: vendor packages load only at explicit synthesis.
"""
import contextlib
import gc
import io
import os
from pathlib import Path
import sys
from types import SimpleNamespace

from managed_voice_entry import ordinary, read_json, FFMPEG, FFPROBE, OVERLAY

def _same(a,b):
    return os.path.normcase(str(a))==os.path.normcase(str(b))

def _under(p,root):
    return _same(p,root) or any(_same(parent,root) for parent in p.parents)

def _mkdir(cache,relative):
    p=cache
    for part in relative.split('/'):
        p=p/part
        p.mkdir(exist_ok=True)
        ordinary(cache,p.relative_to(cache).as_posix(),True)
    return p

def _directory_receipt(base,paths,relative):
    root=ordinary(base,relative,True)
    actual=set()
    for directory,subdirs,files in os.walk(root,followlinks=False):
        for n in subdirs:
            ordinary(base,(Path(directory)/n).relative_to(base).as_posix(),True)
        for n in files:
            rel=(Path(directory)/n).relative_to(base).as_posix()
            ordinary(base,rel)
            actual.add(rel)
    expected={n for n in paths if n.startswith(relative+'/')}
    if actual!=expected:
        raise ValueError('unapproved extra or missing provider model directory asset')
    return root

def _preload_g2p_en(nltk, loader=None):
    """The locked g2p_en 2.1.0 only probes the obsolete tagger ZIP at import.
    NLTK 3.10.4 actually reads the modern eng tagger JSONs. Confirm their
    concrete existence, then adapt just that obsolete probe during import;
    restore the normal loader before returning, with no pickle ZIP or download.
    """
    from importlib import import_module
    find=nltk.data.find
    modern='taggers/averaged_perceptron_tagger_eng/'
    for name in ('classes','tagdict','weights'):
        find(modern+'averaged_perceptron_tagger_eng.'+name+'.json')
    modern_dir=find(modern)
    def legacy_probe(resource,*args,**kwargs):
        if resource=='taggers/averaged_perceptron_tagger.zip' and not args and not kwargs:
            return modern_dir
        return find(resource,*args,**kwargs)
    nltk.data.find=legacy_probe
    try:(loader or import_module)('g2p_en')
    finally:nltk.data.find=find


_guard_added=False
def _install_guard(ffmpeg,ffprobe,qualification=None):
    global _guard_added
    if _guard_added:return
    allowed={os.path.normcase(str(ffmpeg)),os.path.normcase(str(ffprobe))}
    original=[]
    if qualification:
        owner=Path(qualification['ownerStorageRoot']);original=[ordinary(owner,'Models',True),ordinary(owner,'Library/References/Voice',True)]
    writes=os.O_WRONLY|os.O_RDWR|os.O_CREAT|os.O_TRUNC|os.O_APPEND
    def protected(value):
        if isinstance(value,int):return False
        try:
            f=Path(os.fsdecode(value)).absolute();actual=f.resolve(strict=False);return any(_under(f,p)or _under(actual,p)for p in original)
        except (OSError,ValueError,TypeError):return True
    def audit(event,args):
        if original and event=='open' and len(args)>=3 and (isinstance(args[2],int)and args[2]&writes or isinstance(args[1],str)and any(v in args[1] for v in 'wax+')) and protected(args[0]):raise PermissionError('original voice assets are read-only')
        if original and event in ('os.remove','os.rmdir','os.mkdir','os.chmod','os.truncate','os.symlink','os.link','os.rename','os.utime'):
            if any(protected(args[i])for i in ((0,1)if event in ('os.rename','os.symlink','os.link')else (0,))if i<len(args)):raise PermissionError('original voice assets are read-only')
        # Application guard only; native libraries require separate engine isolation/CPU review.
        if event in ('socket.connect','socket.connect_ex','socket.getaddrinfo','socket.gethostbyname','socket.gethostbyaddr','socket.sendto'):
            raise PermissionError('managed voice network disabled')
        if event in ('os.system','os.exec','os.spawn','os.posix_spawn'):
            raise PermissionError('managed voice forbids arbitrary child processes')
        if event=='subprocess.Popen':
            executable=args[0]
            if not isinstance(executable,(str,bytes,os.PathLike)) or os.path.normcase(os.fsdecode(executable)) not in allowed:
                raise PermissionError('only reviewed absolute FFmpeg/FFprobe entry allowed')
    sys.addaudithook(audit);_guard_added=True

class Backend:
    def __init__(self,root,storage,receipt,paths,model_storage=None,qualification=None):
        source=ordinary(root,'engines/voice/source',True)
        python=ordinary(root,'engines/voice/python',True)
        media=ordinary(root,FFMPEG);probe=ordinary(root,FFPROBE)
        overlay=read_json(root,OVERLAY,128*1024)
        if overlay.get('schema')!=1 or overlay.get('kind')!='frost-managed-voice-v1' or overlay.get('loader')!='forced-weights-only-v1' or overlay.get('sourceCommit')!='b4570b876f5c086819ba84e3215472733c6a7b70':
            raise ValueError('reviewed upstream overlay missing')
        # Vendor source roots are immutable Programs; no model or reference directory is on sys.path.
        if any(not isinstance(p,str) or not p or not _under(Path(p).resolve(),root) for p in sys.path):
            raise ValueError('unexpected Python module search path')
        model_storage=storage if model_storage is None else model_storage
        base=ordinary(model_storage,'Models/Voice/Base',True)
        weights=ordinary(model_storage,'Models/Voice',True)
        bert=_directory_receipt(weights,paths,'Base/chinese-roberta-wwm-ext-large')
        hubert=_directory_receipt(weights,paths,'Base/chinese-hubert-base')
        _directory_receipt(weights,paths,'Base/G2PWModel')
        # NLTK and language-ID data have their own fixed local receipt; no unrelated user cache.
        nltk_root=_directory_receipt(weights,paths,'Base/nltk_data')
        _directory_receipt(weights,paths,'Base/fast_langdetect')
        cache=ordinary(storage,'Cache',True)
        scratch=_mkdir(cache,'Voice/Managed')
        for k in list(os.environ):
            if k.upper() in {'PYTHONPATH','PYTHONHOME','VIRTUAL_ENV','HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','HF_TOKEN','HUGGING_FACE_HUB_TOKEN','HUGGINGFACE_TOKEN','OPENAI_API_KEY','ANTHROPIC_API_KEY'}:
                os.environ.pop(k,None)
        os.environ.update({'FROST_VOICE_MODEL_BASE':str(base),'FROST_VOICE_CACHE_DIR':str(scratch),
            'FROST_VOICE_FFMPEG':str(media),'FROST_VOICE_FFPROBE':str(probe),
            'TEMP':str(scratch),'TMP':str(scratch),'MPLCONFIGDIR':str(_mkdir(scratch,'matplotlib')),
            'NLTK_DATA':str(nltk_root),'HF_HOME':str(_mkdir(scratch,'huggingface')),'TORCH_HOME':str(_mkdir(scratch,'torch')),
            'HF_HUB_OFFLINE':'1','HF_DATASETS_OFFLINE':'1','TRANSFORMERS_OFFLINE':'1','HF_HUB_DISABLE_TELEMETRY':'1',
            'DO_NOT_TRACK':'1','NO_PROXY':'*','TORCH_FORCE_WEIGHTS_ONLY_LOAD':'1',
            'CUDAGraph':'0','GSVV5_CFM_STATIC_CACHE':'0','G2PW':'1'})
        os.environ.pop('TORCH_FORCE_NO_WEIGHTS_ONLY_LOAD',None)
        sys.path[:0]=[str(source),str(ordinary(source,'GPT_SoVITS',True))]
        os.chdir(source)
        _install_guard(media,probe,qualification)
        import nltk
        nltk.data.path[:]=[str(nltk_root)]
        def no_corpus_download(*args,**kwargs):
            raise PermissionError('approved offline NLTK corpus is unavailable')
        nltk.download=no_corpus_download
        _preload_g2p_en(nltk)
        import jieba
        import jieba.posseg
        sys.modules['jieba_fast']=jieba;sys.modules['jieba_fast.posseg']=jieba.posseg
        from tools.portable_runtime import activate
        activate(change_cwd=False)
        import torch
        if not torch.cuda.is_available():
            raise RuntimeError('approved GPU unavailable; no silent alternate backend')
        from GPT_SoVITS.TTS_infer_pack.TTS import TTS,TTS_Config
        # Upstream overlay disables unsafe pickle, external model config imports and network download paths.
        config=TTS_Config({'custom':{'version':'v5turbo','device':'cuda','is_half':True,
            't2s_weights_path':str(paths[receipt['speaker']['gpt']]),
            'vits_weights_path':str(paths[receipt['speaker']['sovits']]),
            'bert_base_path':str(bert),'cnhuhbert_base_path':str(hubert)}})
        config.configs_path=str(scratch/'inference.yaml')
        config.default_configs['v5turbo']['vits_weights_path']=str(paths['Base/gsv-v5-pretrained/s2Gv5turbo.pth'])
        self.engine=TTS(config)
        self.receipt=receipt
        self.torch=torch
    def synthesize(self,text,mode,speed,reference_text,reference_file,cancel):
        import numpy as np
        import soundfile as sf
        preset=self.receipt['presets'][mode]
        parts=[];rate=None;total=0
        for sample_rate,audio in self.engine.run({'text':text,'text_lang':'zh','ref_audio_path':str(reference_file),
            'prompt_text':reference_text,'prompt_lang':'zh','text_split_method':'cut5','batch_size':1,
            'speed_factor':speed,'fragment_interval':.2,'return_fragment':False,'parallel_infer':False,
            'sample_steps':preset['steps'],'cfg_rate':preset['cfg'],'seed':-1,
            'use_cuda_graph':False,'use_flash_attention':False}):
            if cancel.is_set():break
            chunk=np.asarray(audio)
            if chunk.ndim!=1 or not np.isfinite(chunk).all() or type(sample_rate) not in (int,np.int32,np.int64) or not 8000<=sample_rate<=192000 or rate is not None and sample_rate!=rate:
                raise ValueError('invalid provider audio')
            rate=int(sample_rate);total+=chunk.size
            if total>32*1024*1024:raise ValueError('provider audio exceeds output limit')
            parts.append(chunk)
        if not parts or cancel.is_set():raise RuntimeError('no completed synthesis')
        output=io.BytesIO()
        sf.write(output,np.concatenate(parts),rate,format='WAV',subtype='PCM_16')
        return output.getvalue()
    def stop(self):
        if self.engine is not None:self.engine.stop()
    def unload(self):
        self.engine=None
        gc.collect()
        self.torch.cuda.empty_cache()

def backend_factory(root,storage,receipt,paths,model_storage=None,qualification=None):
    return Backend(root,storage,receipt,paths,model_storage,qualification)

