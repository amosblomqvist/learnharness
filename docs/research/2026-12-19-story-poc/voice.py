# /// script
# requires-python = "==3.11.*"
# dependencies = ["pocket-tts==4.0.1", "tokenizers<1", "scipy", "torch"]
# [[tool.uv.index]]
# url = "https://download.pytorch.org/whl/cpu"
# [tool.uv]
# index-strategy = "unsafe-best-match"
# ///
"""Speak lines with Pocket TTS. stdin: [{"text", "out"}], writes one WAV per line."""
import json, sys
import scipy.io.wavfile as wav
from pocket_tts import TTSModel

model = TTSModel.load_model()
voice = model.get_state_for_audio_prompt(sys.argv[1])
for line in json.load(sys.stdin):
    audio = model.generate_audio(voice, line["text"])
    wav.write(line["out"], model.sample_rate, audio.numpy())
    print(f'{len(audio) / model.sample_rate:5.1f}s  {line["text"][:70]}', flush=True)
