"""Local voice-cloned TTS with Fish Audio S2-Pro (MLX, Apple Silicon) and word-timed cues.

Same interface and durations.json schema as tts_kokoro (sentences with "words", cues, "meta"):
- The voice is cloned zero-shot from a reference clip + its transcript, by default the
  user's own voice: voices/myvoice.wav + voices/myvoice.txt (next to this package).
- Word timings come from Whisper run on each generated sentence, mapped back onto the
  script's own words, so cues and captions are exact and spelled as written.
- A take whose transcript doesn't match the script (skipped or invented words) is regenerated.
- Speed changes use ffmpeg atempo (pitch-preserving), not the model's resampling.

Install:  separate venv (mlx-audio pins transformers 5.x; keep it apart from the Kokoro/Manim venv):
          uv venv --seed --python 3.12 ~/tools/.venv-fish
          ~/tools/.venv-fish/bin/pip install mlx-audio pydub soundfile
          Weights download on first run: mlx-community/fish-audio-s2-pro-8bit (~6 GB),
          mlx-community/whisper-large-v3-turbo (~1.6 GB) + the openai/whisper-large-v3-turbo tokenizer.
Run:      ~/tools/.venv-fish/bin/python intermediate/<project>/src/generate_tts_<project>.py
GPU:      or run S2-Pro on a CUDA machine with Fish Speech's tools/api_server.py, put the voice in
          references/<voice>/<voice>.wav + .lab there, and set FISH_TTS_URL=http://<host>:8080. Without MLX,
          word alignment uses faster-whisper (pip install faster-whisper pydub soundfile).
Speed:    ~4x real time on an M3 Pro with the 2-min myvoice reference (a 10-min video takes ~40 min),
          ~2.5x with the 25 s myvoice_v1; first sentence +~40 s warm-up.

Usage:
    from video_utils.tts_fish import generate_and_save
    timing = generate_and_save(SCENES, AUDIO_DIR)                                          # full video
    timing = generate_and_save(SCENES, AUDIO_DIR, speed=1.0, gap_ms=250, segment_gap_ms=400) # short (< 60 s)
"""
import io
import json
import os
import re
import urllib.request
import subprocess
import tempfile
from difflib import SequenceMatcher
from pathlib import Path

import numpy as np
from pydub import AudioSegment

from video_utils.tts_kokoro import _cue_time, _extract_cues, _split_sentences, _word_char_starts

MODEL_ID = "mlx-community/fish-audio-s2-pro-8bit"
WHISPER_ID = "mlx-community/whisper-large-v3-turbo"
WHISPER_TOKENIZER = "openai/whisper-large-v3-turbo"   # the MLX repo ships no tokenizer files
VOICES_DIR = Path(__file__).resolve().parents[1] / "voices"
VOICE = "myvoice"     # name in VOICES_DIR (<name>.wav + <name>.txt), or a path to a .wav with a .txt beside it
SPEED = 1.0
SR = 44100
GAP_MS = 350          # silence between sentences
SCENE_GAP_MS = 500    # silence between segments
LEAD_MS = 60          # silence kept before the first sound of each sentence
TAIL_MS = 150         # ... and after the last
MIN_MATCH = 0.8       # Whisper-vs-script word match below this → regenerate the sentence
MAX_TRIES = 3
TEMPERATURE = 0.7
TOP_P = 0.7
MAX_RATE = 1.05       # cap each sentence's speaking rate at this × the reference clip's own rate
                      # (S2-Pro rushes long sentences, ~25% faster than the speaker); None = no cap

_STATE = {}           # lazily loaded models + cached reference prompts


def _ref_wpm(voice: str) -> float:
    """Speaking rate of the reference clip (words per minute of audio) — the speaker's natural pace."""
    key = ("wpm", voice)
    if key not in _STATE:
        import soundfile as sf
        wav, txt = _voice_files(voice)
        _STATE[key] = len(txt.read_text().split()) / sf.info(str(wav)).duration * 60
    return _STATE[key]


def _voice_files(voice: str) -> tuple[Path, Path]:
    p = Path(voice).expanduser()
    wav = p if p.suffix else VOICES_DIR / f"{voice}.wav"
    txt = wav.with_suffix(".txt")
    if not wav.exists() or not txt.exists():
        raise FileNotFoundError(f"Voice '{voice}' needs {wav} and {txt} (reference clip + its transcript)")
    return wav, txt


def _tts_model():
    if "tts" not in _STATE:
        from mlx_audio.tts.utils import load_model
        print(f"  Loading {MODEL_ID}...")
        _STATE["tts"] = load_model(MODEL_ID)
    return _STATE["tts"]


def _whisper():
    if "stt" not in _STATE:
        from mlx_audio.stt.utils import load_model
        from transformers import WhisperProcessor
        print(f"  Loading {WHISPER_ID}...")
        m = load_model(WHISPER_ID)
        m._processor = WhisperProcessor.from_pretrained(WHISPER_TOKENIZER)
        _STATE["stt"] = m
    return _STATE["stt"]


def _synth_http(text: str, voice: str, url: str) -> np.ndarray:
    """One take from a Fish Speech API server (tools/api_server.py, e.g. on a CUDA GPU).

    The server needs the voice as a named reference: references/<voice>/<voice>.wav + <voice>.lab
    (the transcript), encoded once and cached (use_memory_cache="on").
    """
    import soundfile as sf
    body = json.dumps({"text": text, "reference_id": Path(voice).stem, "use_memory_cache": "on", "format": "wav",
                       "normalize": False, "temperature": TEMPERATURE, "top_p": TOP_P}).encode()
    req = urllib.request.Request(url.rstrip("/") + "/v1/tts", data=body, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=600) as r:
        audio, sr = sf.read(io.BytesIO(r.read()), dtype="float32")
    if audio.ndim > 1:
        audio = audio.mean(axis=1)
    if sr != SR:                                          # resample to the pipeline's rate
        n = int(round(len(audio) * SR / sr))
        audio = np.interp(np.linspace(0, len(audio) - 1, n), np.arange(len(audio)), audio).astype(np.float32)
    return audio


def _synth(text: str, voice: str) -> np.ndarray:
    """One take of `text` in the cloned voice, float32 @ SR.
    Set FISH_TTS_URL (e.g. http://localhost:8080) to use a Fish Speech API server instead of local MLX."""
    url = os.environ.get("FISH_TTS_URL")
    if url:
        return _synth_http(text, voice, url)
    import mlx.core as mx
    from mlx_audio.utils import load_audio
    model = _tts_model()
    key = ("ref", voice)
    if key not in _STATE:   # encode the reference clip once, not per sentence
        wav, txt = _voice_files(voice)
        ref = load_audio(str(wav), sample_rate=model.sample_rate)
        prompt = model._prepare_reference_prompt(ref, txt.read_text().strip())
        mx.eval(prompt[1])
        _STATE[key] = (ref, txt.read_text().strip(), prompt)
    ref, ref_text, prompt = _STATE[key]
    orig = model._prepare_reference_prompt
    model._prepare_reference_prompt = lambda *_: prompt
    try:
        parts = [np.array(r.audio, dtype=np.float32)
                 for r in model.generate(text=text, ref_audio=ref, ref_text=ref_text,
                                         temperature=TEMPERATURE, top_p=TOP_P, verbose=False)]
    finally:
        model._prepare_reference_prompt = orig
    return np.concatenate(parts) if parts else np.zeros(1, dtype=np.float32)


def _atempo(audio: np.ndarray, speed: float) -> np.ndarray:
    """Pitch-preserving speed change through ffmpeg."""
    if abs(speed - 1.0) < 1e-6:
        return audio
    steps, rest = [], speed                    # atempo takes 0.5–2.0 per filter; chain beyond that
    while rest < 0.5 or rest > 2.0:
        f = 0.5 if rest < 0.5 else 2.0
        steps.append(f); rest /= f
    chain = ",".join(f"atempo={f:.6f}" for f in steps + [rest])
    out = subprocess.run(
        ["ffmpeg", "-v", "error", "-f", "f32le", "-ar", str(SR), "-ac", "1", "-i", "pipe:0",
         "-filter:a", chain, "-f", "f32le", "pipe:1"],
        input=audio.astype(np.float32).tobytes(), capture_output=True, check=True)
    return np.frombuffer(out.stdout, dtype=np.float32).copy()


def _trim(audio: np.ndarray, thresh_db: float = -40.0) -> np.ndarray:
    """Cut leading/trailing silence so GAP_MS controls the pauses."""
    frame = int(SR * 0.01)
    n = len(audio) // frame
    if n == 0:
        return audio
    rms = np.sqrt(np.mean(audio[:n * frame].reshape(n, frame) ** 2, axis=1) + 1e-12)
    loud = np.where(20 * np.log10(rms) > thresh_db)[0]
    if len(loud) == 0:
        return audio
    lo = max(0, loud[0] * frame - int(SR * LEAD_MS / 1000))
    hi = min(len(audio), (loud[-1] + 1) * frame + int(SR * TAIL_MS / 1000))
    return audio[lo:hi]


def _faster_whisper():
    """Whisper on CUDA/CPU via faster-whisper: the alignment backend wherever MLX isn't available (Linux, GPUs)."""
    if "fw" not in _STATE:
        from faster_whisper import WhisperModel
        try:
            import torch
            dev = "cuda" if torch.cuda.is_available() else "cpu"
        except ImportError:
            dev = "cpu"
        print(f"  Loading faster-whisper large-v3-turbo on {dev}...")
        _STATE["fw"] = WhisperModel("large-v3-turbo", device=dev, compute_type="float16" if dev == "cuda" else "int8")
    return _STATE["fw"]


def _transcribe(audio: np.ndarray) -> list[dict]:
    """Whisper word timestamps: [{"text", "start", "end"}, ...]. MLX Whisper on Apple Silicon, faster-whisper elsewhere."""
    import soundfile as sf
    with tempfile.NamedTemporaryFile(suffix=".wav") as f:
        sf.write(f.name, audio, SR)
        try:
            import mlx_audio  # noqa: F401  (Apple Silicon path)
        except ImportError:
            # pass a 16 kHz float array, not a path: skips faster-whisper's PyAV decoder (version-fragile)
            n16 = int(round(len(audio) * 16000 / SR))
            a16 = np.interp(np.linspace(0, len(audio) - 1, n16), np.arange(len(audio)), audio).astype(np.float32)
            segs, _ = _faster_whisper().transcribe(a16, language="en", word_timestamps=True)
            return [{"text": w.word.strip(), "start": float(w.start), "end": float(w.end)}
                    for sg in segs for w in (sg.words or []) if w.word.strip()]
        r = _whisper().generate(f.name, language="en", word_timestamps=True)
    return [{"text": w["word"].strip(), "start": float(w["start"]), "end": float(w["end"])}
            for s in r.segments for w in s.get("words", []) if w["word"].strip()]


_ONES = ("zero one two three four five six seven eight nine ten eleven twelve thirteen "
         "fourteen fifteen sixteen seventeen eighteen nineteen").split()
_TENS = "_ _ twenty thirty forty fifty sixty seventy eighty ninety".split()


def _int_words(n: int) -> list[str]:
    if n < 20:
        return [_ONES[n]]
    if n < 100:
        return [_TENS[n // 10]] + (_int_words(n % 10) if n % 10 else [])
    for size, name in ((10**9, "billion"), (10**6, "million"), (1000, "thousand"), (100, "hundred")):
        if n >= size:
            return _int_words(n // size) + [name] + (_int_words(n % size) if n % size else [])
    return []


def _num_words(num: str) -> str:
    whole, _, frac = num.partition(".")
    out = _int_words(int(whole)) if whole else []
    if frac:
        out += ["point"] + [_ONES[int(d)] for d in frac]
    return " " + " ".join(out) + " "


def _spoken(tok: str) -> list[str]:
    """Matching keys for one written word: lowercase alphanumerics, numbers spelled out
    ("2.5" → two point five), so Whisper's digits match a script's words and vice versa."""
    tok = tok.lower()
    if "-" in tok.strip("-"):                      # "left-brained" vs Whisper's "left", "-brained": match by parts
        return [k for part in tok.split("-") for k in _spoken(part)]
    if not re.search(r"\d", tok):
        key = re.sub(r"[^0-9a-z]", "", tok)
        return [key] if key else []
    tok = re.sub(r"\d+(?:\.\d+)?|\.\d+", lambda m: _num_words(m.group()), tok)
    return [k for k in (re.sub(r"[^a-z]", "", p) for p in tok.split()) if k]


def _align_words(sentence: str, heard: list[dict], duration: float) -> tuple[list[dict], float]:
    """Give each word of the script sentence a time, from Whisper's words.

    Matched words take Whisper's times; mismatched runs share the span Whisper heard there;
    words Whisper missed are spread between their neighbours. Returns (words, match ratio).
    Matching runs on spoken keys (see _spoken); a word's time spans all of its keys.
    """
    src = sentence.split()
    if not src:
        return [], 1.0
    a, owner = [], []                         # script keys + the script word each came from
    for i, t in enumerate(src):
        keys = _spoken(t) or [""]
        a += keys
        owner += [i] * len(keys)
    b, bt = [], []                            # heard keys + their (split) times
    for w in heard:
        keys = _spoken(w["text"])
        step = (w["end"] - w["start"]) / max(len(keys), 1)
        for k, key in enumerate(keys):
            b.append(key)
            bt.append((w["start"] + k * step, w["start"] + (k + 1) * step))

    sm = SequenceMatcher(None, a, b, autojunk=False)
    times: list[tuple[float, float] | None] = [None] * len(a)
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag == "equal":
            for k in range(i2 - i1):
                times[i1 + k] = bt[j1 + k]
        elif tag == "replace":
            t0, t1 = bt[j1][0], bt[j2 - 1][1]
            weights = np.cumsum([0] + [max(len(x), 1) for x in a[i1:i2]], dtype=float)
            weights /= weights[-1]
            for k in range(i2 - i1):
                times[i1 + k] = (t0 + weights[k] * (t1 - t0), t0 + weights[k + 1] * (t1 - t0))
    i = 0
    while i < len(a):                         # spread unmatched keys over the gap they sit in
        if times[i] is not None:
            i += 1
            continue
        j = i
        while j < len(a) and times[j] is None:
            j += 1
        t0 = times[i - 1][1] if i > 0 else 0.0
        t1 = times[j][0] if j < len(a) else duration
        step = max(t1 - t0, 0.0) / (j - i)
        for k in range(i, j):
            times[k] = (t0 + (k - i) * step, t0 + (k - i + 1) * step)
        i = j

    words = []
    for i, t in enumerate(src):
        spans = [times[k] for k in range(len(a)) if owner[k] == i]
        words.append({"text": t, "start": round(float(min(s for s, _ in spans)), 3),   # plain floats,
                      "end": round(float(max(e for _, e in spans)), 3)})            # not np.float64
    return words, sm.ratio()


def _gen_one(text: str, voice: str, speed: float) -> tuple[np.ndarray, list[dict]]:
    """Synthesize one sentence, retrying takes that don't match the script."""
    best = None
    for attempt in range(MAX_TRIES):
        audio = _trim(_synth(text, voice))
        if MAX_RATE:                           # slow a rushed take down to the speaker's own pace
            cap = MAX_RATE * _ref_wpm(voice)
            wpm = len(text.split()) / max(len(audio) / SR, 1e-3) * 60
            if wpm > cap:
                audio = _atempo(audio, cap / wpm)
        audio = _trim(_atempo(audio, speed))
        words, ratio = _align_words(text, _transcribe(audio), len(audio) / SR)
        if best is None or ratio > best[2]:
            best = (audio, words, ratio)
        if ratio >= MIN_MATCH:
            break
        print(f"      take {attempt + 1} matched {ratio:.0%} of the script, regenerating")
    if best[2] < MIN_MATCH:
        print(f"      WARNING: best take matched only {best[2]:.0%}: {text[:60]}")
    return best[0], best[1]


def _to_segment(audio: np.ndarray) -> AudioSegment:
    pcm = (np.clip(audio, -1.0, 1.0) * 32767).astype(np.int16)
    return AudioSegment(pcm.tobytes(), frame_rate=SR, sample_width=2, channels=1)


def generate_segment(seg_key: str, narration: str, audio_dir: Path,
                     voice: str = VOICE, speed: float = SPEED, gap_ms: int = GAP_MS) -> dict:
    """Generate TTS for one segment with exact cue timing (same return shape as tts_kokoro)."""
    audio_dir = Path(audio_dir)
    audio_dir.mkdir(parents=True, exist_ok=True)

    clean_text, cues = _extract_cues(narration)
    sentences = _split_sentences(clean_text)

    sentence_data = []
    seg_audio = AudioSegment.empty()
    gap = AudioSegment.silent(duration=gap_ms, frame_rate=SR)
    cumulative = 0.0
    char_cursor = 0

    for i, sent in enumerate(sentences):
        sent_file = audio_dir / f"{seg_key}_s{i}.wav"
        words_file = audio_dir / f"{seg_key}_s{i}.words.json"
        # cache is keyed by position, so it also records the sentence text, voice, speed and rate cap:
        # editing the narration regenerates only the sentences whose text actually changed
        cache = json.loads(words_file.read_text()) if words_file.exists() else None
        if (sent_file.exists() and isinstance(cache, dict)
                and (cache.get("text"), cache.get("voice"), cache.get("speed"), cache.get("max_rate"))
                == (sent, voice, speed, MAX_RATE)):
            seg = AudioSegment.from_wav(str(sent_file))
            words = cache["words"]
        else:
            audio, words = _gen_one(sent, voice, speed)
            seg = _to_segment(audio)
            seg.export(str(sent_file), format="wav")
            words_file.write_text(json.dumps({"text": sent, "voice": voice, "speed": speed,
                                              "max_rate": MAX_RATE, "words": words}))
        dur = len(seg) / 1000.0

        if i > 0:
            seg_audio += gap
            cumulative += gap_ms / 1000.0

        start = cumulative
        seg_audio += seg
        cumulative += dur

        sent_start = clean_text.find(sent, char_cursor)
        if sent_start == -1:
            sent_start = char_cursor
        sentence_data.append({
            "text": sent,
            "start": round(start, 3),
            "end": round(cumulative, 3),
            "duration": round(dur, 3),
            "words": words,
            "_char_start": sent_start,
            "_words": words,
            "_word_pos": _word_char_starts(sent, words),
        })
        char_cursor = sent_start + len(sent)
        print(f"    [{start:5.1f}s-{cumulative:5.1f}s] {sent[:65]}")

    cue_times = {}
    for cue in cues:
        for sd in sentence_data:
            lo, hi = sd["_char_start"], sd["_char_start"] + len(sd["text"])
            if lo <= cue["char_pos"] < hi:
                cue_times[cue["name"]] = _cue_time(cue["char_pos"] - lo, sd)
                break
        else:
            nxt = [sd for sd in sentence_data if sd["_char_start"] >= cue["char_pos"]]
            cue_times[cue["name"]] = nxt[0]["start"] if nxt else round(cumulative, 3)

    if cue_times:
        print(f"    Cues: {cue_times}")

    seg_file = audio_dir / f"{seg_key}.mp3"
    seg_audio.export(str(seg_file), format="mp3")

    for sd in sentence_data:
        for k in ("_char_start", "_words", "_word_pos"):
            del sd[k]

    return {
        "duration": round(len(seg_audio) / 1000.0, 3),
        "sentences": sentence_data,
        "cues": cue_times,
        "file": str(seg_file),
    }


def generate_scene(scene_name: str, segments: dict[str, str], audio_dir: Path,
                   voice: str = VOICE, speed: float = SPEED,
                   gap_ms: int = GAP_MS, segment_gap_ms: int = SCENE_GAP_MS) -> dict:
    audio_dir = Path(audio_dir)
    scene_audio = AudioSegment.empty()
    scene_gap = AudioSegment.silent(duration=segment_gap_ms, frame_rate=SR)

    seg_results = {}
    for i, (seg_key, narration) in enumerate(segments.items()):
        print(f"  {seg_key}:")
        result = generate_segment(seg_key, narration, audio_dir, voice, speed, gap_ms)
        if i > 0:
            scene_audio += scene_gap
        scene_audio += AudioSegment.from_mp3(result["file"])
        seg_results[seg_key] = result

    scene_file = audio_dir / f"{scene_name}.mp3"
    scene_audio.export(str(scene_file), format="mp3")

    return {
        "scene_duration": round(len(scene_audio) / 1000.0, 3),
        "scene_file": str(scene_file),
        "segments": seg_results,
    }


def generate_and_save(scenes: dict, audio_dir: Path,
                      voice: str = VOICE, speed: float = SPEED,
                      gap_ms: int = GAP_MS, segment_gap_ms: int = SCENE_GAP_MS) -> dict:
    """Generate TTS for all scenes and save durations.json.

    Shorts: speed=1.0, gap_ms=250, segment_gap_ms=400.
    """
    audio_dir = Path(audio_dir)
    all_timing = {}
    flat_seg = {}

    for scene_name, scene_data in scenes.items():
        print(f"\n=== {scene_name} ===")
        result = generate_scene(scene_name, scene_data["segments"], audio_dir, voice, speed,
                                gap_ms, segment_gap_ms)
        all_timing[scene_name] = result
        for sk, sd in result["segments"].items():
            flat_seg[sk] = sd["duration"]

    all_timing["segments"] = flat_seg
    all_timing["meta"] = {"sentence_gap": gap_ms / 1000.0, "segment_gap": segment_gap_ms / 1000.0,
                          "speed": speed, "voice": f"fish:{voice}", "max_rate": MAX_RATE}
    with open(audio_dir / "durations.json", "w") as f:
        json.dump(all_timing, f, indent=2)
    return all_timing
