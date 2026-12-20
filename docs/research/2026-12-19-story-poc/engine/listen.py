"""Writes down what a listener hears. One JSON line in {wav, text}, one out {lost: [words missing from the recording]}."""
import difflib, json, re, sys
import numpy as np
from faster_whisper import WhisperModel

model = WhisperModel("base.en", device="cpu", compute_type="int8", cpu_threads=4)
words = lambda s: re.sub(r"[^a-z0-9 ]", "", s.lower().replace("-", " ")).split()
print(json.dumps({"ready": True}), flush=True)
for line in sys.stdin:
    job = json.loads(line)
    sound = np.fromfile(job["wav"], np.float32)
    size = len(sound) * 2 // 3  # 24 kHz -> 16 kHz
    sound = np.interp(np.arange(size) * 1.5, np.arange(len(sound)), sound).astype(np.float32)
    said, heard = words(job["text"]), words(" ".join(s.text for s in model.transcribe(sound, beam_size=1)[0]))
    gaps = [said[a:b] for op, a, b, _, _ in difflib.SequenceMatcher(None, said, heard, autojunk=False).get_opcodes() if op == "delete"]
    # One short word missing is how a listener mishears; a longer word or several in a row is a skip.
    print(json.dumps({"lost": [" ".join(g) for g in gaps if len(g) > 1 or len(g[0]) > 4]}), flush=True)
