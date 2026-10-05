"""Launch GPT-SoVITS with the configured CPU thread budget."""
import os
import runpy
import sys
from pathlib import Path

root = Path(os.environ['VOICE_TTS_UPSTREAM_ROOT'])
sys.path[:0] = [str(root), str(root / 'GPT_SoVITS')]

if os.environ.get('VOICE_TTS_DEVICE', 'cpu') == 'cpu':
    import torch

    threads = int(os.environ.get('VOICE_TTS_CPU_THREADS', '6'))
    if threads < 1:
        raise ValueError('VOICE_TTS_CPU_THREADS must be positive')
    torch.set_num_threads(threads)
    torch.set_num_interop_threads(threads)

sys.argv[0] = str(root / 'api_v2.py')
runpy.run_path(sys.argv[0], run_name='__main__')
