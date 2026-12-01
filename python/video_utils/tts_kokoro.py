"""Local TTS with Kokoro-82M and exact word-timestamp cues.

Word-timed cues in durations.json:
- Runs fully offline on CPU (Apple Silicon / CUDA also fine). No API key.
- Cue times come from Kokoro's per-word timestamps, not character-ratio estimates.

Install:  pip install "kokoro>=0.9.4" soundfile   (Python 3.10-3.12, venv with pip inside, short path)
          Weights and the spaCy model download automatically on first run.
          Optional: brew/apt install espeak-ng for out-of-vocabulary words.

Usage:
    from video_utils.tts_kokoro import generate_and_save
    timing = generate_and_save(SCENES, AUDIO_DIR, voice="am_puck")
"""
from __future__ import annotations

import json
import re
from pathlib import Path

import numpy as np

# pydub is imported where audio is assembled, so tts_zonos can reuse the sentence and cue
# helpers below in the Voice clone Python, which has no pydub.

VOICE = "am_puck"    # American English, upbeat. Others: af_heart, af_bella, am_michael, am_fenrir, bm_george (see Kokoro VOICES.md)
SPEED = 1.0
SR = 24000
GAP_MS = 350        # silence between sentences
SCENE_GAP_MS = 500  # silence between segments
LEAD_MS = 60        # leading silence kept before the first word of each sentence
PAUSE_CUE = "PAUSE" # reserved cue: a thinking pause after the sentence it follows
PAUSE_MS = 2500     # its silence, on top of the normal gap

_PIPELINES = {}


def _pipeline(voice: str):
    """One KPipeline per language; the voice's first letter is Kokoro's lang code (a=US, b=UK, ...)."""
    lang = voice[0]
    if lang not in _PIPELINES:
        from kokoro import KPipeline
        print(f"  Loading Kokoro pipeline (lang={lang})...")
        _PIPELINES[lang] = KPipeline(lang_code=lang, repo_id="hexgrad/Kokoro-82M")
    return _PIPELINES[lang]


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


def generate_segment(seg_key: str, narration: str, audio_dir: Path,
                     voice: str = VOICE, speed: float = SPEED, gap_ms: int = GAP_MS) -> dict:
    """Generate TTS for one segment with exact cue timing.

    Returns {"duration", "sentences": [{"text", "start", "end", "duration", "words"}],
             "cues": {name: s}, "file"}. "words" times are relative to the sentence start.
    A {PAUSE} cue adds PAUSE_MS of silence after the sentence it follows (on top of the
    sentence gap; appended at the segment's end); its time is where that silence starts.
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

    for i, sent in enumerate(sentences):
        sent_file = audio_dir / f"{seg_key}_s{i}.wav"
        words_file = audio_dir / f"{seg_key}_s{i}.words.json"
        if sent_file.exists() and words_file.exists():
            seg = AudioSegment.from_wav(str(sent_file))
            words = json.loads(words_file.read_text())
        else:
            audio, words = _gen_one(sent, voice, speed)
            seg = _to_segment(audio)
            seg.export(str(sent_file), format="wav")
            words_file.write_text(json.dumps(words))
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


def generate_and_save(scenes: dict, audio_dir: Path,
                      voice: str = VOICE, speed: float = SPEED,
                      gap_ms: int = GAP_MS, segment_gap_ms: int = SCENE_GAP_MS) -> dict:
    """Generate TTS for all scenes and save durations.json.

    Shorts: speed=1.15, gap_ms=200, segment_gap_ms=250.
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
                          "speed": speed, "voice": voice}
    with open(audio_dir / "durations.json", "w") as f:
        json.dump(all_timing, f, indent=2)
    return all_timing
