"""Loopback-only GPT-SoVITS v5 service. Models are loaded on first synthesis."""
from pathlib import Path
import gc
import io
import json
import os
import sys
import threading
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / 'GPT-SoVITS'
HERE = Path(__file__).resolve().parent
RUNTIME = ROOT / 'cache' / 'voice-runtime'
RUNTIME.mkdir(parents=True, exist_ok=True)
os.environ.update(TEMP=str(RUNTIME), TMP=str(RUNTIME), MPLCONFIGDIR=str(RUNTIME / 'matplotlib'), CUDAGraph='0', GSVV5_CFM_STATIC_CACHE='0', G2PW='0')
sys.path[:0] = [str(SOURCE), str(SOURCE / 'GPT_SoVITS')]
os.chdir(SOURCE)

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
import uvicorn
import jieba
import jieba.posseg
from download_models import FILES, present

# The same segmentation API without requiring a Windows C++ compiler for jieba_fast.
sys.modules['jieba_fast'] = jieba
sys.modules['jieba_fast.posseg'] = jieba.posseg

app = FastAPI(docs_url=None, redoc_url=None)
WEB_PORT = int(os.getenv('TAVERN_WEB_PORT', '8000'))
WORKER_PORT = int(os.getenv('TAVERN_WORKER_PORT', '8001'))
COMFY = os.getenv('TAVERN_COMFY_URL') or 'http://127.0.0.1:' + os.getenv('TAVERN_COMFY_PORT', '8188')
LOCAL_ORIGINS = [f'http://127.0.0.1:{WEB_PORT}', f'http://localhost:{WEB_PORT}', f'http://127.0.0.1:{WORKER_PORT}']
app.add_middleware(CORSMiddleware, allow_origins=LOCAL_ORIGINS, allow_methods=['GET', 'POST'], allow_headers=['Content-Type'])
lock = threading.Lock()
engine = None
engine_mode = None
idle_timer = None
cancelled = threading.Event()
PROFILE = json.loads((HERE / 'profile.json').read_text(encoding='utf-8-sig'))
MODES = PROFILE['presets']
VOICE_NAME = PROFILE['name']
GPT_WEIGHTS = HERE / 'models' / PROFILE['gpt']['file']
SOVITS_WEIGHTS = HERE / 'models' / PROFILE['sovits']['file']
VOICE_DATA = Path(os.getenv('TAVERN_DATA_DIR') or HERE.parent) / 'data' / 'voice'
REFERENCE = VOICE_DATA / 'reference.json'

def reference_file():
    if not REFERENCE.is_file() and not os.getenv('TAVERN_DATA_DIR'):
        return HERE / 'reference.json'
    return REFERENCE

@app.middleware('http')
async def local_origin(request: Request, call_next):
    if request.headers.get('origin') is not None and request.headers['origin'] not in LOCAL_ORIGINS:
        return Response('Only the local tavern is allowed.', status_code=403)
    if request.method == 'POST':
        limit = MAX_REFERENCE_B64_CHARS + 16384 if request.url.path == '/reference' else 65536
        length = request.headers.get('content-length', '')
        if not length.isdigit() or int(length) > limit:
            return Response('Invalid request size.', status_code=413)
    return await call_next(request)

def reference():
    if not reference_file().is_file():
        raise HTTPException(503, '请先设置参考音色。')
    return json.loads(reference_file().read_text(encoding='utf-8'))

def unload():
    global engine, engine_mode
    engine = None
    engine_mode = None
    gc.collect()
    if 'torch' in sys.modules:
        sys.modules['torch'].cuda.empty_cache()

def release_idle():
    if lock.acquire(blocking=False):
        try:
            unload()
        finally:
            lock.release()

def model_ready():
    return all(present(name) for name in FILES) and all(
        path.is_file() and path.stat().st_size == size
        for path, size in [(GPT_WEIGHTS, PROFILE['gpt']['bytes']), (SOVITS_WEIGHTS, PROFILE['sovits']['bytes'])])

@app.get('/health')
def health():
    ready = model_ready()
    return {'status': 'ok', 'pid': os.getpid(), 'loaded': engine_mode, 'busy': lock.locked(), 'reference': reference_file().is_file(),
            'models': {mode: ready for mode in MODES},
            'voice_name': VOICE_NAME, 'engine_label': PROFILE['label'], 'presets': MODES,
            'reference_name': reference().get('name', '参考音色') if reference_file().is_file() else ''}

@app.post('/unload')
def release():
    if not lock.acquire(blocking=False):
        raise HTTPException(409, '语音仍在合成，请先停止或等待完成。')
    try:
        unload()
        return {'ok': True}
    finally:
        lock.release()

@app.post('/stop')
def stop():
    cancelled.set()
    if engine:
        engine.stop()
    return {'ok': True}

class SpeechRequest(BaseModel):
    text: str = Field(min_length=1, max_length=3000)
    mode: str = 'preview'
    speed: float = Field(default=1.0, ge=0.5, le=2.0)

@app.post('/synthesize')
def synthesize(body: SpeechRequest):
    global engine, engine_mode, idle_timer
    if body.mode not in MODES:
        raise HTTPException(400, '请选择快速或高质量语音。')
    if not model_ready():
        raise HTTPException(503, '所选语音模型仍在准备，请等下载完成后再试。')
    ref = reference()
    if not lock.acquire(blocking=False):
        raise HTTPException(409, '已有语音任务，请稍后重试。')
    cancelled.clear()
    if idle_timer:
        idle_timer.cancel()
    try:
        # Release idle image weights before loading speech, without interrupting an image job.
        if os.getenv('TAVERN_SHARED_COMFY') != '1':
            try:
                with urllib.request.urlopen(COMFY + '/queue', timeout=3) as response:
                    queue = json.load(response)
                if queue.get('queue_running') or queue.get('queue_pending'):
                    raise HTTPException(409, '本机正在绘图，请在图片完成后生成语音。')
                req = urllib.request.Request(COMFY + '/free', data=b'{"unload_models":true,"free_memory":true}', headers={'Content-Type': 'application/json'})
                urllib.request.urlopen(req, timeout=15).close()
            except (OSError, TimeoutError):
                pass  # Speech also works when the image service is stopped.
        if engine is None:
            from tools.portable_runtime import activate
            activate(change_cwd=True)
            from GPT_SoVITS.TTS_infer_pack.TTS import TTS, TTS_Config
            config = TTS_Config({'custom': {
                'version': PROFILE['version'], 'device': 'cuda', 'is_half': True,
                't2s_weights_path': str(GPT_WEIGHTS),
                'vits_weights_path': str(SOVITS_WEIGHTS),
                'bert_base_path': 'GPT_SoVITS/pretrained_models/chinese-roberta-wwm-ext-large',
                'cnhuhbert_base_path': 'GPT_SoVITS/pretrained_models/chinese-hubert-base',
            }})
            config.configs_path = str(HERE / 'inference.yaml')
            engine = TTS(config)
        engine_mode = body.mode
        if cancelled.is_set():
            raise HTTPException(409, '语音合成已停止。')
        import numpy as np
        import soundfile as sf
        steps, cfg = MODES[body.mode]['steps'], MODES[body.mode]['cfg']
        parts, rate = [], 48000
        for rate, audio in engine.run({
            'text': body.text, 'text_lang': 'zh', 'ref_audio_path': str(reference_file().parent / ref['file']),
            'prompt_text': ref['text'], 'prompt_lang': ref.get('language', 'zh'),
            'text_split_method': 'cut5', 'batch_size': 1, 'speed_factor': body.speed,
            'fragment_interval': 0.2, 'return_fragment': False, 'parallel_infer': False,
            'sample_steps': steps, 'cfg_rate': cfg, 'seed': -1, 'use_cuda_graph': False, 'use_flash_attention': False,
        }):
            if cancelled.is_set():
                raise HTTPException(409, '语音合成已停止。')
            parts.append(audio)
        if not parts:
            raise HTTPException(500, '没有生成有效音频，请检查文本与参考音色。')
        output = io.BytesIO()
        sf.write(output, np.concatenate(parts), rate, format='WAV', subtype='PCM_16')
        return Response(output.getvalue(), media_type='audio/wav')
    except HTTPException:
        raise
    except Exception as error:
        import traceback
        traceback.print_exc()
        raise HTTPException(500, f'本机语音合成失败：{error}') from error
    finally:
        lock.release()
        idle_timer = threading.Timer(120, release_idle)
        idle_timer.daemon = True
        idle_timer.start()

MAX_REFERENCE_BYTES = 10 * 1024 * 1024
MAX_REFERENCE_B64_CHARS = (MAX_REFERENCE_BYTES * 4) // 3 + 64

class ReferenceRequest(BaseModel):
    text: str = Field(min_length=1, max_length=500)
    audio: str = Field(min_length=16, max_length=MAX_REFERENCE_B64_CHARS)

@app.post('/reference')
def set_reference(body: ReferenceRequest):
    import base64
    import binascii
    import soundfile as sf
    if len(body.audio) > MAX_REFERENCE_B64_CHARS:
        raise HTTPException(413, '请选择小于 10MB 的 WAV 参考音频。')
    try:
        data = base64.b64decode(body.audio, validate=True)
    except (binascii.Error, ValueError) as error:
        raise HTTPException(400, '参考音频 Base64 编码无效。') from error
    if len(data) > MAX_REFERENCE_BYTES or data[:4] != b'RIFF':
        raise HTTPException(400, '请选择小于 10MB 的 WAV 参考音频。')
    try:
        info = sf.info(io.BytesIO(data))
    except RuntimeError as error:
        raise HTTPException(400, '无法读取这个 WAV，请重新导出音频。') from error
    if not 3 <= info.duration <= 10:
        raise HTTPException(400, '参考音频需要为 3–10 秒。')
    if not lock.acquire(blocking=False):
        raise HTTPException(409, '请在语音完成后更换音色。')
    try:
        VOICE_DATA.mkdir(parents=True, exist_ok=True)
        filename = 'reference-b.wav' if REFERENCE.exists() and reference().get('file') == 'reference-a.wav' else 'reference-a.wav'
        (VOICE_DATA / filename).write_bytes(data)
        staging = REFERENCE.with_suffix('.tmp')
        staging.write_text(json.dumps({'file': filename, 'text': body.text, 'language': 'zh', 'name': '我的音色'}, ensure_ascii=False), encoding='utf-8')
        staging.replace(REFERENCE)
        unload()
        return {'ok': True}
    finally:
        lock.release()

if __name__ == '__main__':
    uvicorn.run(app, host='127.0.0.1', port=int(os.getenv('TAVERN_VOICE_PORT', '9880')), access_log=False)
