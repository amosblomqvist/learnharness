"""Local TTS with Kokoro-82M and exact word-timestamp cues.

Word-timed cues in durations.json:
- Runs fully offline on CPU (Apple Silicon / CUDA also fine). No API key.
- Cue times come from Kokoro's per-word timestamps, not character-ratio estimates.

Install:  pip install "kokoro>=0.9.4" soundfile   (Python 3.10-3.12, venv with pip inside, short path)
          Weights and the spaCy model download automatically on first run.
          Optional: brew/apt install espeak-ng for out-of-vocabulary words.

Usage:
    from video_utils.tts_kokoro import generate_and_save
    timing = generate_and_save(SCENES, AUDIO_DIR, voice="af_heart")
"""
from __future__ import annotations

import json
import re
import tempfile
import threading
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path

import numpy as np

from video_utils.loudness import normalize

# pydub is imported where audio is assembled, so tts_zonos can reuse the sentence and cue
# helpers below in the Voice clone Python, which has no pydub.

VOICE = "af_heart"   # Kokoro's best-graded voice (A in VOICES.md). Others: af_bella (A-), am_puck, am_michael, am_fenrir (C+)
SPEED = 1.0
SR = 24000
GAP_MS = 350        # silence between runs of sentences (inside a run, Kokoro's own pauses)
SCENE_GAP_MS = 500  # silence between segments
LEAD_MS = 60        # leading silence kept before the first word of each sentence
TAIL_MS = 150       # silence kept after a sentence's last word timestamp when a run is cut (the word's decay)
RUN_CHARS = 320     # most characters spoken in one call (~100-200 tokens, where Kokoro's voices are best)
PAUSE_CUE = "PAUSE" # reserved cue: a thinking pause after the sentence it follows
PAUSE_MS = 3000     # its silence, on top of the normal gap

WORKERS = 2         # runs spoken at once, sharing torch's threads (Kokoro's forward pass leaves Python free): ~1.4x
FRAME = 600         # samples Kokoro's vocoder makes per predicted duration frame (24 kHz / 40)

_PIPELINES = {}
_AHEAD = {}         # (run text, voice, speed) -> Future of _gen_one, for runs generate_and_save started early


class _OneAtATime:
    """Kokoro's G2P for one caller at a time: its espeak-ng fallback isn't thread-safe."""

    def __init__(self, g2p):
        self.g2p, self.lock = g2p, threading.Lock()

    def __call__(self, *a, **kw):
        with self.lock:
            return self.g2p(*a, **kw)

    def __getattr__(self, name):
        return getattr(self.g2p, name)


def _pipeline(voice: str):
    """One KPipeline per language; the voice's first letter is Kokoro's lang code (a=US, b=UK, ...)."""
    lang = voice[0]
    if lang not in _PIPELINES:
        from kokoro import KPipeline
        print(f"  Loading Kokoro pipeline (lang={lang})...")
        _PIPELINES[lang] = KPipeline(lang_code=lang, repo_id="hexgrad/Kokoro-82M")
        _PIPELINES[lang].g2p = _OneAtATime(_PIPELINES[lang].g2p)
    return _PIPELINES[lang]


def respelled_sounds(voice: str, respell: dict) -> dict:
    """Kokoro's sounds for the writer's respellings ({"Nakamura": "nah kah MOO rah"}), each said as one word with
    the stress on its capitalized syllable (or its first). Capitals are never read as letters ("HEL" isn't
    "aitch ee el"). A word Kokoro's own dictionary knows keeps the dictionary's sound: the respelling is a guess."""
    from misaki.en import TokenContext

    g2p = _pipeline(voice).g2p
    out = {}
    for word, spelled in respell.items():
        if g2p.lexicon.get_word(word, "NNP" if word[:1].isupper() else "NN", None, TokenContext())[0] is not None:
            continue
        syllables = re.findall(r"[A-Za-z']+", spelled)
        if not syllables:
            continue
        sounds = [g2p(s.lower())[0].replace(" ", "") for s in syllables]
        main = next((i for i, s in enumerate(syllables) if s.isupper()), 0)
        out[word] = "".join(p.replace("ˌ", "ˈ") if i == main else p.replace("ˈ", "").replace("ˌ", "") for i, p in enumerate(sounds))
    return out


def _gen_one(text: str, voice: str, speed: float) -> tuple[np.ndarray, list[dict]]:
    """Synthesize one sentence. Returns (float audio @24kHz, [{"text", "start", "end"}, ...])."""
    chunks, words, offset = [], [], 0.0
    for r in _pipeline(voice)(text, voice=voice, speed=speed):
        audio = r.audio.numpy() if hasattr(r.audio, "numpy") else np.asarray(r.audio)
        for tk in (r.tokens or []):
            if tk.start_ts is not None and re.search(r"\w", tk.text):
                words.append({"text": tk.text, "start": offset + tk.start_ts,
                              "end": offset + (tk.end_ts or tk.start_ts)})
        chunks.append(audio)
        offset += len(audio) / SR
    audio = np.concatenate(chunks) if chunks else np.zeros(1, dtype=np.float32)

    # Trim Kokoro's variable lead-in so GAP_MS controls the pause between sentences
    if words:
        cut = max(0.0, words[0]["start"] - LEAD_MS / 1000.0)
        audio = audio[int(cut * SR):]
        for w in words:
            w["start"] = round(w["start"] - cut, 3)
            w["end"] = round(w["end"] - cut, 3)
    return audio, words


def _to_segment(audio: np.ndarray) -> AudioSegment:
    from pydub import AudioSegment
    pcm = (np.clip(audio, -1.0, 1.0) * 32767).astype(np.int16)
    return AudioSegment(pcm.tobytes(), frame_rate=SR, sample_width=2, channels=1)


def _split_sentences(text: str) -> list[str]:
    """Split clean text (no cue markers) into sentences."""
    raw = re.split(r'(?<=[.!?])\s+', text.strip())
    merged = []
    buf = ""
    for s in raw:
        buf = (buf + " " + s).strip() if buf else s
        if len(buf) >= 25 or s == raw[-1]:
            merged.append(buf)
            buf = ""
    if buf:
        merged.append(buf)
    return merged


def _extract_cues(text: str) -> tuple[str, list[dict]]:
    """Extract {CUE_NAME} markers. Returns (clean_text, [{"name", "char_pos"}, ...])."""
    cues = []
    clean = ""
    i = 0
    while i < len(text):
        if text[i] == '{':
            end = text.index('}', i)
            cues.append({"name": text[i+1:end], "char_pos": len(clean)})
            i = end + 1
            while i < len(text) and text[i] == ' ':
                i += 1
        else:
            clean += text[i]
            i += 1
    return clean.strip(), cues


def _split_at_pauses(clean_text: str, cues: list[dict]) -> tuple[list[str], list[int | None], int | None]:
    """Sentences of clean_text with every {PAUSE} at a sentence end (sentence merging never
    swallows one). Returns (sentences, the pause position after each sentence or None,
    the position of a pause before the first sentence or None)."""
    n = len(clean_text)
    cuts = sorted({min(c["char_pos"], n) for c in cues if c["name"] == PAUSE_CUE})
    if not cuts:
        sentences = _split_sentences(clean_text)
        return sentences, [None] * len(sentences), None
    sentences, pause_after, lead, lo = [], [], None, 0
    for cut in cuts:
        chunk = clean_text[lo:cut].strip()
        if chunk:
            part = _split_sentences(chunk)
            sentences += part
            pause_after += [None] * len(part)
        if sentences:
            pause_after[-1] = cut
        else:
            lead = cut
        lo = cut
    rest = clean_text[lo:].strip()
    if rest:
        part = _split_sentences(rest)
        sentences += part
        pause_after += [None] * len(part)
    return sentences, pause_after, lead


def _word_char_starts(sentence: str, words: list[dict]) -> list[int | None]:
    """Locate each timestamped word in the sentence text (None if Kokoro normalized it away)."""
    starts, cursor = [], 0
    for w in words:
        pos = sentence.find(w["text"], cursor)
        if pos == -1:
            starts.append(None)
        else:
            starts.append(pos)
            cursor = pos + len(w["text"])
    return starts


def _cue_time(offset: int, sentence: dict) -> float:
    """Time (within the segment) of the first word at or after `offset` chars into the sentence."""
    for w, pos in zip(sentence["_words"], sentence["_word_pos"]):
        if pos is not None and pos >= offset:
            return round(sentence["start"] + w["start"], 3)
    # No locatable word after the cue: fall back to character ratio
    ratio = min(offset / max(len(sentence["text"]), 1), 0.95)
    return round(sentence["start"] + ratio * sentence["duration"], 3)


def _runs(sentences: list[str], pause_after: list[int | None]) -> list[list[int]]:
    """Sentence indices spoken in one Kokoro call: consecutive sentences up to a {PAUSE} or
    RUN_CHARS, so Kokoro hears a passage (its voices are weak on short lines and best at 100-200 tokens)."""
    runs, cur, size = [], [], 0
    for i, s in enumerate(sentences):
        if cur and size + len(s) > RUN_CHARS:
            runs.append(cur)
            cur, size = [], 0
        cur.append(i)
        size += len(s) + 1
        if pause_after[i] is not None:
            runs.append(cur)
            cur, size = [], 0
    if cur:
        runs.append(cur)
    return runs


def _speak_run(texts: list[str], cache: Path, voice: str, speed: float) -> list[tuple] | None:
    """Speak sentences in one call and cut it at the word timestamps: per sentence (audio, words relative
    to it, where it starts in the run). Each cut keeps up to LEAD_MS before the first word and TAIL_MS
    after the last; the rest of the silence between sentences is Kokoro's own pause. The run is cached
    beside `cache` (reused only for the same text, voice and speed). None when a sentence has no timed
    word to cut by."""
    run_text = " ".join(texts)
    meta = cache.with_suffix(".json")
    key = {"text": run_text, "voice": voice, "speed": speed}
    if _cached(cache, key):
        audio = _read_wav(cache)
        words = json.loads(meta.read_text())["words"]
    else:
        ahead = _AHEAD.pop((run_text, voice, speed), None)
        audio, words = ahead.result() if ahead else _gen_one(run_text, voice, speed)
        audio = normalize(audio, SR)
        _to_segment(audio).export(str(cache), format="wav")
        meta.write_text(json.dumps({"key": key, "words": words}))
    pos = _word_char_starts(run_text, words)
    spans, lo = [], 0  # per sentence: its timed words
    for t in texts:
        hi = lo + len(t)
        inside = [w for w, p in zip(words, pos) if p is not None and lo <= p < hi]
        if not inside:
            return None
        spans.append(inside)
        lo = hi + 1
    end = len(audio) / SR
    cuts = []
    for j, inside in enumerate(spans):
        first, last = inside[0]["start"], inside[-1]["end"]
        a = max(0.0, first - LEAD_MS / 1000.0)
        if j:  # never before the middle of the silence after the previous sentence
            a = max(a, (spans[j - 1][-1]["end"] + first) / 2)
        b = min(end, last + TAIL_MS / 1000.0)
        if j + 1 < len(spans):
            b = min(b, (last + spans[j + 1][0]["start"]) / 2)
        cuts.append((a, max(a, b)))
    base = cuts[0][0]
    return [(audio[int(round(a * SR)):int(round(b * SR))],
             [{"text": w["text"], "start": round(w["start"] - a, 3), "end": round(w["end"] - a, 3)} for w in inside],
             round(a - base, 3), None)
            for (a, b), inside in zip(cuts, spans)]


def _cached(cache: Path, key: dict) -> bool:
    meta = cache.with_suffix(".json")
    return cache.exists() and meta.exists() and json.loads(meta.read_text()).get("key") == key


def _segment_runs(narration: str) -> list[str]:
    """The text of each run generate_segment speaks for `narration`."""
    sentences, pause_after, _ = _split_at_pauses(*_extract_cues(narration))
    return [" ".join(sentences[i] for i in run) for run in _runs(sentences, pause_after)]


@contextmanager
def _timing_only(voice: str):
    """Kokoro without its vocoder (most of its time): silence of the exact length it would speak (FRAME samples a
    predicted frame) and the same word timestamps, for measuring a segment's length."""
    import torch

    decoder = _pipeline(voice).model.decoder
    decoder.forward = lambda asr, *a: torch.zeros(1, 1, asr.shape[-1] * FRAME)
    try:
        yield
    finally:
        del decoder.forward


def _read_wav(path: Path) -> np.ndarray:
    import wave
    with wave.open(str(path), "rb") as w:
        return np.frombuffer(w.readframes(w.getnframes()), dtype="<i2").astype(np.float32) / 32767


def generate_segment(seg_key: str, narration: str, audio_dir: Path,
                     voice: str = VOICE, speed: float = SPEED, gap_ms: int = GAP_MS) -> dict:
    """Generate TTS for one segment with exact cue timing.

    Returns {"duration", "sentences": [{"text", "start", "end", "duration", "words"}],
             "cues": {name: s}, "file"}. "words" times are relative to the sentence start.
    Sentences are spoken a run at a time (see _runs): inside a run the pause between sentences is
    Kokoro's own; runs are gap_ms apart. A {PAUSE} cue ends a run and adds PAUSE_MS of silence after
    it (on top of the gap; appended at the segment's end); its time is where that silence starts.
    Every run is set to the same loudness (video_utils.loudness).
    """
    from pydub import AudioSegment
    audio_dir = Path(audio_dir)
    audio_dir.mkdir(parents=True, exist_ok=True)

    clean_text, cues = _extract_cues(narration)
    sentences, pause_after, lead_pause = _split_at_pauses(clean_text, cues)

    sentence_data = []
    seg_audio = AudioSegment.empty()
    gap = AudioSegment.silent(duration=gap_ms, frame_rate=SR)
    pause = AudioSegment.silent(duration=PAUSE_MS, frame_rate=SR)
    cumulative = 0.0
    char_cursor = 0
    pause_times = {}  # pause position in clean_text -> where its silence starts

    if lead_pause is not None:
        pause_times[lead_pause] = 0.0
        seg_audio += pause
        cumulative += PAUSE_MS / 1000.0

    for r, run in enumerate(_runs(sentences, pause_after)):
        pieces = _speak_run([sentences[i] for i in run], audio_dir / f"{seg_key}_r{r}.wav", voice, speed)
        if pieces is None:  # no timed word to cut by: speak each sentence alone
            pieces = []
            for i in run:
                audio, words = _gen_one(sentences[i], voice, speed)
                audio = normalize(audio, SR)
                pieces.append((audio, words, None, None))
        if r > 0:
            seg_audio += gap
            cumulative += gap_ms / 1000.0
        run_start = cumulative
        for (audio, words, a, _b), i in zip(pieces, run):
            sent = sentences[i]
            if a is not None:  # cut from the run: the silence before it is the run's own
                cumulative = run_start + a
            elif i != run[0]:
                seg_audio += gap
                cumulative += gap_ms / 1000.0
            seg = _to_segment(audio)
            seg.export(str(audio_dir / f"{seg_key}_s{i}.wav"), format="wav")
            if a is not None:
                # Keep the run's audio exact: pad up to where this piece starts in it.
                missing = round((cumulative - len(seg_audio) / 1000.0) * 1000)
                if missing > 0:
                    seg_audio += AudioSegment.silent(duration=missing, frame_rate=SR)
            dur = len(seg) / 1000.0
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
                "words": [{"text": w["text"], "start": w["start"], "end": w["end"]} for w in words],
                "_char_start": sent_start,
                "_words": words,
                "_word_pos": _word_char_starts(sent, words),
            })
            char_cursor = sent_start + len(sent)
            print(f"    [{start:5.1f}s-{cumulative:5.1f}s] {sent[:65]}")
            if pause_after[i] is not None:
                pause_times[pause_after[i]] = round(cumulative, 3)
                seg_audio += pause
                cumulative += PAUSE_MS / 1000.0
                print(f"    [{cumulative - PAUSE_MS / 1000.0:5.1f}s-{cumulative:5.1f}s] (pause)")

    cue_times = {}
    for cue in cues:
        if cue["name"] == PAUSE_CUE:
            cue_times[PAUSE_CUE] = pause_times.get(min(cue["char_pos"], len(clean_text)), round(cumulative, 3))
            continue
        for sd in sentence_data:
            lo, hi = sd["_char_start"], sd["_char_start"] + len(sd["text"])
            if lo <= cue["char_pos"] < hi:
                cue_times[cue["name"]] = _cue_time(cue["char_pos"] - lo, sd)
                break
        else:
            # Cue between sentences (or at the very end): start of the next sentence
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
    """Generate TTS for all segments of a scene."""
    from pydub import AudioSegment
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


def planned_silence(narration: str, gap_ms: int, per_sentence: bool = False) -> float:
    """Seconds of silence a segment gets on top of its speech: gaps between runs (between every
    sentence when per_sentence, as tts_zonos speaks them) and {PAUSE} silences."""
    clean, cues = _extract_cues(narration)
    sentences, pause_after, lead = _split_at_pauses(clean, cues)
    units = len(sentences) if per_sentence else len(_runs(sentences, pause_after))
    pauses = sum(p is not None for p in pause_after) + (lead is not None)
    return (max(0, units - 1) * gap_ms + pauses * PAUSE_MS) / 1000.0


def pace_speed(scenes: dict, audio_dir: Path, voice: str = VOICE,
               gap_ms: int = GAP_MS, segment_gap_ms: int = SCENE_GAP_MS) -> float:
    """Kokoro's `speed` that lands the whole narration near 150 words a minute without stretching:
    the first segment's length at 1.0 (timed without the vocoder) gives the voice's rate. Clamped as
    video_utils.pace clamps."""
    from video_utils.pace import pace_factor, spoken_words
    segs = [(k, t) for sc in scenes.values() for k, t in sc["segments"].items()]
    if not segs:
        return SPEED
    words = sum(spoken_words(_extract_cues(t)[0]) for _, t in segs)
    silence = sum(planned_silence(t, gap_ms) for _, t in segs)
    silence += sum(max(0, len(sc["segments"]) - 1) for sc in scenes.values()) * segment_gap_ms / 1000.0
    key, text = segs[0]
    with tempfile.TemporaryDirectory() as d, _timing_only(voice):
        first = generate_segment(key, text, Path(d), voice, 1.0, gap_ms)
    speech = first["duration"] - planned_silence(text, gap_ms)
    first_words = spoken_words(_extract_cues(text)[0])
    if speech <= 0 or first_words <= 0:
        return SPEED
    speed = pace_factor(words, words * speech / first_words, silence)
    print(f"  Pace: speed {speed:.2f} for 150 words a minute ({first_words / speech * 60:.0f} wpm of speech at 1.0)")
    return round(speed, 2)


def generate_and_save(scenes: dict, audio_dir: Path,
                      voice: str = VOICE, speed: float = SPEED,
                      gap_ms: int = GAP_MS, segment_gap_ms: int = SCENE_GAP_MS) -> dict:
    """Generate TTS for all scenes and save durations.json.

    Shorts: speed=1.15, gap_ms=200, segment_gap_ms=250.
    """
    audio_dir = Path(audio_dir)
    all_timing = {}
    flat_seg = {}

    # Every run starts now, WORKERS at a time, in the order they're joined below. Each gets its share of torch's
    # threads: more than the cores' worth, and the threads wait on one another.
    import torch
    threads = torch.get_num_threads()
    torch.set_num_threads(max(1, threads // WORKERS))
    pool = ThreadPoolExecutor(WORKERS)
    for sc in scenes.values():
        for seg_key, narration in sc["segments"].items():
            for r, text in enumerate(_segment_runs(narration)):
                key = (text, voice, speed)
                if key not in _AHEAD and not _cached(audio_dir / f"{seg_key}_r{r}.wav", {"text": text, "voice": voice, "speed": speed}):
                    _AHEAD[key] = pool.submit(_gen_one, *key)
    try:
        for scene_name, scene_data in scenes.items():
            print(f"\n=== {scene_name} ===")
            result = generate_scene(scene_name, scene_data["segments"], audio_dir, voice, speed,
                                    gap_ms, segment_gap_ms)
            all_timing[scene_name] = result
            for sk, sd in result["segments"].items():
                flat_seg[sk] = sd["duration"]
    finally:
        pool.shutdown(cancel_futures=True)
        _AHEAD.clear()
        torch.set_num_threads(threads)

    all_timing["segments"] = flat_seg
    all_timing["meta"] = {"sentence_gap": gap_ms / 1000.0, "segment_gap": segment_gap_ms / 1000.0,
                          "speed": speed, "voice": voice}
    with open(audio_dir / "durations.json", "w") as f:
        json.dump(all_timing, f, indent=2)
    return all_timing
