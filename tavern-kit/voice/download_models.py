"""Download the v5 Turbo base and the shared components used by both presets."""
from pathlib import Path
import hashlib
import os

_ROOT = Path(__file__).resolve().parents[2]
if os.getenv('FROST_MANAGED_INSTALL') == '1' or os.getenv('FROST_MANAGED_STORAGE') or any((_ROOT / name).exists() for name in ('frost-install-v2.json', '.frost-program-v2.json', '.frost-distribution.json', 'frost-execution-v2.json')):
    raise RuntimeError('托管语音权重下载器尚未取得独立运行及模型数据写入批准。')

MODEL_DIR = Path(__file__).resolve().parents[2] / 'GPT-SoVITS' / 'GPT_SoVITS' / 'pretrained_models'
FILES = {
    'chinese-hubert-base/config.json': 1449,
    'chinese-hubert-base/preprocessor_config.json': 212,
    'chinese-hubert-base/pytorch_model.bin': 188811417,
    'chinese-roberta-wwm-ext-large/config.json': 963,
    'chinese-roberta-wwm-ext-large/tokenizer.json': 268962,
    'chinese-roberta-wwm-ext-large/pytorch_model.bin': 651225145,
    'gsv-v5-pretrained/vocoder.pth': 57761163,
    'gsv-v5-pretrained/s2Gv5turbo.pth': 766406144,
}
HASHES = {
    'gsv-v5-pretrained/vocoder.pth': 'b7543c83222aa2105bb4efb56845086bc5f2eeba61243d723ffa062052b3221f',
    'gsv-v5-pretrained/s2Gv5turbo.pth': '287b32a06b7d486f5303ec520468b0728fb01aac8b0f5d86fd5455c9a1d3e022',
}

def present(name):
    path = MODEL_DIR / name
    return path.is_file() and path.stat().st_size == FILES[name]

if __name__ == '__main__':
    from huggingface_hub import snapshot_download
    missing = [name for name in FILES if not present(name)]
    if missing:
        snapshot_download('lj1995/GPT-SoVITS', allow_patterns=missing, local_dir=MODEL_DIR, max_workers=2)
    for name, expected in HASHES.items():
        with (MODEL_DIR / name).open('rb') as source:
            if hashlib.file_digest(source, 'sha256').hexdigest() != expected:
                raise ValueError(f'模型校验失败：{name}')
    print('v5 Turbo 与共享组件已下载并校验；两档使用已有艾维文娜权重。', flush=True)
