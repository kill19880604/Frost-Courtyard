"""Create a review-only deterministic patch overlay for pinned GPT-SoVITS source.
No vendor imports, executable launch, model read or in-place source modification.
Input is the ordinary, already hash-verified vendor-source candidate and its static receipt.
Output is a separate set of replaced source bytes + pre/post hashes; installer review remains required.
"""
import argparse
import ast
import hashlib
import json
from pathlib import Path
import re
import stat

COMMIT='b4570b876f5c086819ba84e3215472733c6a7b70'
PREFIX='engines/voice/source/'
def sha(b):return hashlib.sha256(b).hexdigest()
def replacement(text,old,new,n=1):
    actual=text.count(old)
    if actual!=n:raise ValueError('upstream source replacement count '+str(actual)+' expected '+str(n))
    return text.replace(old,new)
def rewrite(rel,text):
    R=lambda a,b,n=1:replacement(text,a,b,n)
    if rel=='tools/portable_runtime.py':
        text=R('RUNTIME_DIR = PROJECT_ROOT / "runtime"\nSITE_PACKAGES = RUNTIME_DIR / "Lib" / "site-packages"\nFFMPEG_EXE = RUNTIME_DIR / "ffmpeg.exe"\nFFPROBE_EXE = RUNTIME_DIR / "ffprobe.exe"', 'RUNTIME_DIR = PROJECT_ROOT.parent / "python"\nSITE_PACKAGES = RUNTIME_DIR / "site-packages"\nFFMPEG_EXE = PROJECT_ROOT.parent.parent / "media" / "ffmpeg.exe"\nFFPROBE_EXE = PROJECT_ROOT.parent.parent / "media" / "ffprobe.exe"')
        text=R('os.environ["NLTK_DATA"] = str(RUNTIME_DIR / "nltk_data")','os.environ["NLTK_DATA"] = str(Path(os.environ["FROST_VOICE_MODEL_BASE"]) / "nltk_data")')
    elif rel=='GPT_SoVITS/TTS_infer_pack/TTS.py':
        text=R('configs_base_path: str = "GPT_SoVITS/configs/"','configs_base_path: str = os.environ["FROST_VOICE_CACHE_DIR"]')
        text=R('AutoTokenizer.from_pretrained(base_path)','AutoTokenizer.from_pretrained(base_path, local_files_only=True, trust_remote_code=False)')
        text=R('AutoModelForMaskedLM.from_pretrained(base_path)','AutoModelForMaskedLM.from_pretrained(base_path, local_files_only=True, trust_remote_code=False)')
        text=R('version, model_version, if_lora_v3 = get_sovits_version_from_path_fast(weights_path)','version, model_version, if_lora_v3 = get_sovits_version_from_path_fast(weights_path)\n        if model_version != "v5turbo":\n            raise ValueError("Managed voice receipt allows v5turbo weights only")')
        text=R('weights_only=False','weights_only=True',3)
        text=R('"%s/GPT_SoVITS/pretrained_models/gsv-%s-pretrained/vocoder.pth" %\n                (now_dir, "v5" if version in V5_VERSIONS else version),','os.path.join(os.environ["FROST_VOICE_MODEL_BASE"], "gsv-v5-pretrained", "vocoder.pth"),')
        text=R('torchaudio.load(path)','torchaudio.load(path, backend="soundfile")')
        text=R('torchaudio.load(ref_audio_path)','torchaudio.load(ref_audio_path, backend="soundfile")')
    elif rel=='GPT_SoVITS/process_ckpt.py':
        text=R('weights_only=False','weights_only=True',2)
    elif rel=='GPT_SoVITS/text/LangSegmenter/langsegmenter.py':
        text=R('from pathlib import Path\nimport fast_langdetect','from pathlib import Path\nimport os\nimport fast_langdetect')
        text=R('cache_dir=Path(__file__).parent.parent.parent / "pretrained_models" / "fast_langdetect"','cache_dir=Path(os.environ["FROST_VOICE_MODEL_BASE"]) / "fast_langdetect"')
    elif rel=='GPT_SoVITS/text/chinese2.py':
        text=R('model_dir="GPT_SoVITS/text/G2PWModel",','model_dir=os.path.join(os.environ["FROST_VOICE_MODEL_BASE"], "G2PWModel"),')
        text=R('model_source=os.environ.get("bert_path", "GPT_SoVITS/pretrained_models/chinese-roberta-wwm-ext-large"),','model_source=os.path.join(os.environ["FROST_VOICE_MODEL_BASE"], "chinese-roberta-wwm-ext-large"),')
    elif rel=='GPT_SoVITS/text/g2pw/onnx_api.py':
        begin=text.index('def download_and_decompress(');end=text.index('\n\nclass _G2PWBaseOnnxConverter',begin)
        old=text[begin:end]
        text=R(old,'def download_and_decompress(model_dir: str = "G2PWModel/"):\n    if not os.path.isdir(model_dir):\n        raise FileNotFoundError("Approved offline G2PW weights are not installed")\n    return model_dir\n')
        text=R('os.path.join(self.model_dir, "config.py")','os.path.join(self.model_dir, "config.json")')
        text=R('AutoTokenizer.from_pretrained(self.model_source)','AutoTokenizer.from_pretrained(self.model_source, local_files_only=True, trust_remote_code=False)')
    elif rel=='GPT_SoVITS/text/g2pw/utils.py':
        begin=text.index('def _load_config(');end=text.index('\n\n\ndefault_config_dict',begin)
        old=text[begin:end]
        text=R(old,'def _load_config(config_path: os.PathLike):\n    import json\n    from types import SimpleNamespace\n    with open(config_path, "r", encoding="utf-8") as source:\n        values = json.load(source)\n    def checked(value, default):\n        if type(value) is not type(default):\n            return False\n        if isinstance(default, dict):\n            return all(k in default and checked(v, default[k]) for k, v in value.items())\n        return True\n    if not isinstance(values, dict) or not all(key in default_config_dict and checked(value, default_config_dict[key]) for key, value in values.items()):\n        raise ValueError("Unapproved G2PW JSON config fields")\n    if values.get("model_source", "bert-base-chinese") != "bert-base-chinese":\n        raise ValueError("Unapproved G2PW model source")\n    return SimpleNamespace(**values)')
        # The original offline G2PW config actually sets batch_size and param_pos.
        # The upstream default dictionary has an erroneous trailing space in param_pos.
        text=R('    "num_workers": 2,\n','    "num_workers": 2,\n    "batch_size": 256,\n')
        text=R('    "param_pos ": {','    "param_pos": {')
    else:raise ValueError('unreviewed upstream overlay file')
    ast.parse(text,filename=rel)
    return text
FILES=('tools/portable_runtime.py','GPT_SoVITS/TTS_infer_pack/TTS.py','GPT_SoVITS/process_ckpt.py','GPT_SoVITS/text/LangSegmenter/langsegmenter.py','GPT_SoVITS/text/chinese2.py','GPT_SoVITS/text/g2pw/onnx_api.py','GPT_SoVITS/text/g2pw/utils.py')
def physical(p):
    s=p.lstat()
    if not stat.S_ISREG(s.st_mode) or s.st_nlink!=1 or p.is_symlink() or getattr(s,'st_file_attributes',0)&0x400 or p.resolve()!=p.absolute() or s.st_size>4_000_000:
        raise ValueError('source must be ordinary and bounded')
    return p.read_bytes()
def build(vendor,out):
    vendor=vendor.absolute();out=out.absolute()
    if out.exists()or out.is_symlink()or out.parent.resolve()!=out.parent:raise ValueError('fresh ordinary overlay target required')
    receipt_path=vendor/'static-receipt.json'
    if receipt_path.stat().st_size>8*1024*1024:raise ValueError('unexpected vendor receipt')
    record=json.loads(receipt_path.read_text('utf8'))
    rows=[]
    for rel in FILES:
        full=PREFIX+rel;row=record['files'][full];raw=physical(vendor/full)
        if len(raw)!=row['bytes']or sha(raw)!=row['sha256']or row['generated'] is not False:raise ValueError('publisher source receipt mismatch')
        text=raw.decode('utf8')
        # Preserve original line endings in output; exact operation on normalized LF is deterministic.
        normalized=text.replace('\r\n','\n')
        if normalized==text and '\r' in text:raise ValueError('unexpected legacy line ending')
        updated=rewrite(rel,normalized)
        value=updated.replace('\n','\r\n').encode('utf8') if '\r\n' in text else updated.encode('utf8')
        rows.append((full,raw,value))
    out.mkdir()
    changes={}
    for rel,old,new in rows:
        p=out/rel;p.parent.mkdir(parents=True,exist_ok=True)
        with p.open('xb')as f:f.write(new)
        changes[rel]={'upstreamSha256':sha(old),'upstreamBytes':len(old),'patchedSha256':sha(new),'patchedBytes':len(new)}
    marker={'schema':1,'kind':'frost-managed-voice-v1','loader':'forced-weights-only-v1','sourceCommit':COMMIT,
        'patches':changes,'runtimeStatus':'unapproved-static-overlay','requiresIndependentCpuAndDataLoaderReview':True}
    with (out/(PREFIX+'frost-managed-voice-overlay.json')).open('x',encoding='utf8')as f:json.dump(marker,f,sort_keys=True,indent=2)
    (out/'overlay-review.json').write_text(json.dumps(marker,sort_keys=True,indent=2),encoding='utf8')
    return marker
if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('original',type=Path);p.add_argument('new',type=Path);a=p.parse_args();r=build(a.original,a.new);print(json.dumps({'files':len(r['patches']),'executedVendorCode':False,'approved':False}))

