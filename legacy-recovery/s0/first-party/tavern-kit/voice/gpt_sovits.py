"""GPT-SoVITS adapter. Importing the runtime never constructs a voice model."""
from tools.portable_runtime import activate

activate(change_cwd=True)
from GPT_SoVITS.TTS_infer_pack.TTS import TTS, TTS_Config


def load(profile, directory):
    config = TTS_Config({'custom': {
        'version': profile['version'], 'device': 'cuda', 'is_half': True,
        't2s_weights_path': str(directory / 'models' / profile['gpt']['file']),
        'vits_weights_path': str(directory / 'models' / profile['sovits']['file']),
        'bert_base_path': 'GPT_SoVITS/pretrained_models/chinese-roberta-wwm-ext-large',
        'cnhuhbert_base_path': 'GPT_SoVITS/pretrained_models/chinese-hubert-base',
    }})
    config.configs_path = str(directory / 'inference.yaml')
    return TTS(config)


def synthesize(engine, request, preset, reference, audio_path):
    return engine.run({
        'text': request.text, 'text_lang': 'zh', 'ref_audio_path': str(audio_path),
        'prompt_text': reference['text'], 'prompt_lang': reference.get('language', 'zh'),
        'text_split_method': 'cut5', 'batch_size': 1, 'speed_factor': request.speed,
        'fragment_interval': 0.2, 'return_fragment': False, 'parallel_infer': False,
        'sample_steps': preset['steps'], 'cfg_rate': preset['cfg'], 'seed': -1,
        'use_cuda_graph': False, 'use_flash_attention': False,
    })
