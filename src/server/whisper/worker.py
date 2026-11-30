"""On-device dictation worker (Just Learn Things): Whisper on Apple silicon via mlx-whisper.

Started by src/server/whisper.ts with the runtime's whisper env, offline, as
    python -I worker.py <model snapshot folder>
Reads one JSON request per line on stdin: {"id": str, "path": str, "language": str | null}
(path is a 16 kHz mono 16-bit WAV). Writes one JSON reply per line on stdout:
{"id": str, "text": str} or {"id": str, "error": str}. The first line written is
{"ready": true}, after the model has loaded.
"""
import json
import sys
import wave

import numpy as np
import mlx_whisper

REPO = sys.argv[1] if len(sys.argv) > 1 else "mlx-community/whisper-large-v3-turbo"


def transcribe(audio, language):
    out = mlx_whisper.transcribe(
        audio,
        path_or_hf_repo=REPO,
        language=language,
        condition_on_previous_text=False,
        verbose=None,
    )
    # Drop segments Whisper itself thinks are not speech (silence hallucinations).
    texts = [
        s.get("text", "").strip()
        for s in out.get("segments", [])
        if s.get("no_speech_prob", 0) < 0.6
    ]
    return " ".join(t for t in texts if t)


# Load the model once, up front, so the first real request is fast.
transcribe(np.zeros(16000, dtype=np.float32), "en")
print(json.dumps({"ready": True}), flush=True)

for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    req = json.loads(line)
    try:
        with wave.open(req["path"], "rb") as w:
            frames = w.readframes(w.getnframes())
        audio = np.frombuffer(frames, dtype=np.int16).astype(np.float32) / 32768.0
        print(json.dumps({"id": req["id"], "text": transcribe(audio, req.get("language"))}), flush=True)
    except Exception as error:  # report, keep serving
        print(json.dumps({"id": req["id"], "error": str(error)}), flush=True)
