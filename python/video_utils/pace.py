"""Pace a finished narration to 150 words a minute, whatever the voice.

    from video_utils.pace import apply_pace
    timing = apply_pace(timing, audio_dir)   # after tts_kokoro / tts_zonos wrote durations.json

Pace = spoken words / (all scene audio, pauses included) x 60, the way the app measures it. The voices
already speak at the rate that aims there (tts.py), because stretching flattens speech; what's left is
stretched only past STRETCH_BAND (8 %). Only speech is stretched (ffmpeg atempo, pitch kept); pauses keep
their length. One factor for the whole narration, clamped to 0.80-1.25. The per-sentence files <seg>_s<i>.wav are left as
they are: stretched copies <seg>_s<i>.paced.wav are what the segment and scene audio are rebuilt from.
Imports only the standard library at module level (the pure functions are tested without the TTS envs).
"""

import json
import re
import subprocess
import wave
from pathlib import Path

WPM = 150
MIN_FACTOR, MAX_FACTOR = 0.80, 1.25
BAND = 0.02
# The voice's own rate already aims at WPM (tts.py); stretching flattens speech, so only a bigger miss is stretched.
STRETCH_BAND = 0.08
# Kokoro's pronunciation markup: [Word](/sound/) is one spoken word.
_MARK = re.compile(r"\[([^\]]+)\]\(/[^)]*/\)")


def spoken_words(text: str) -> int:
    """Words a narration speaks (a pronunciation mark is its one word)."""
    return len(_MARK.sub(r"\1", text).split())


def pace_factor(words: int, speech: float, pauses: float, wpm: float = WPM) -> float:
    """The tempo factor f (>1 = faster) so that `words` take words x 60 / wpm seconds with the pauses unchanged."""
    target = words * 60.0 / wpm - pauses
    if words <= 0 or speech <= 0 or target <= 0:
        return 1.0
    f = min(MAX_FACTOR, max(MIN_FACTOR, speech / target))
    return 1.0 if abs(f - 1.0) < BAND else f


def _new_spans(sentences: list[dict], f: float) -> list[tuple[float, float]]:
    """Each sentence's new (start, end): speech / f, the gaps between sentences unchanged."""
    spans, prev_old_end, prev_new_end = [], None, None
    for s in sentences:
        start = s["start"] if prev_old_end is None else prev_new_end + (s["start"] - prev_old_end)
        end = start + (s["end"] - s["start"]) / f
        spans.append((start, end))
        prev_old_end, prev_new_end = s["end"], end
    return spans


def map_time(t: float, sentences: list[dict], f: float) -> float:
    """An old time inside a segment, on the paced timeline. `sentences` are the segment's old {start, end}."""
    if not sentences:
        return t
    spans = _new_spans(sentences, f)
    for s, (ns, _ne) in zip(sentences, spans):
        if t < s["start"]:
            return ns - (s["start"] - t)  # in the gap before this sentence
        if t <= s["end"]:
            return ns + (t - s["start"]) / f
    return spans[-1][1] + (t - sentences[-1]["end"])


# ─── Audio ────────────────────────────────────────────────────────────────

def _read(path: Path) -> tuple[bytes, int]:
    with wave.open(str(path), "rb") as w:
        return w.readframes(w.getnframes()), w.getframerate()


def _stretch(src: Path, dst: Path, f: float, rate: int) -> None:
    subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-y", "-i", str(src), "-filter:a", f"atempo={f:.6f}",
                    "-ac", "1", "-ar", str(rate), "-c:a", "pcm_s16le", str(dst)], check=True, capture_output=True)


def _write_mp3(pcm: bytes, rate: int, path: str) -> None:
    subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-y", "-f", "s16le", "-ar", str(rate), "-ac", "1", "-i", "pipe:0", path],
                   input=pcm, check=True, capture_output=True)


def _silence(seconds: float, rate: int) -> bytes:
    return b"\x00\x00" * int(round(seconds * rate))


def _scenes(timing: dict) -> list[tuple[str, dict]]:
    return [(k, v) for k, v in timing.items() if k not in ("segments", "meta") and isinstance(v, dict) and "segments" in v]


# ─── The step ─────────────────────────────────────────────────────────────

def apply_pace(timing: dict, audio_dir, wpm: float = WPM) -> dict:
    """Measure the narration, stretch it to `wpm` and rewrite every timing (and durations.json). Returns the timing."""
    audio_dir = Path(audio_dir)
    meta = timing.setdefault("meta", {})
    scenes = _scenes(timing)
    sentences = [s for _, sc in scenes for seg in sc["segments"].values() for s in seg["sentences"]]
    words = sum(spoken_words(s["text"]) for s in sentences)
    speech = sum(s["duration"] for s in sentences)
    total = sum(sc["scene_duration"] for _, sc in scenes)
    f = pace_factor(words, speech, total - speech, wpm)
    if abs(f - 1.0) < STRETCH_BAND:
        f = 1.0
    meta["pace"] = round(f, 3)
    meta["wpm"] = round(words * 60 / (total + (speech / f - speech)), 1) if total > 0 else 0.0
    if f != 1.0:
        segment_gap = meta.get("segment_gap", 0.0)
        for _, sc in scenes:
            scene_pcm, rate = b"", None
            for i, (seg_key, seg) in enumerate(sc["segments"].items()):
                old = [{"start": s["start"], "end": s["end"]} for s in seg["sentences"]]
                old_duration = seg["duration"]
                seg_pcm, cursor = b"", 0.0
                for j, s in enumerate(seg["sentences"]):
                    src = audio_dir / f"{seg_key}_s{j}.wav"
                    rate = rate or _read(src)[1]
                    dst = audio_dir / f"{seg_key}_s{j}.paced.wav"
                    _stretch(src, dst, f, rate)
                    pcm, _ = _read(dst)
                    # Each gap keeps its length: the sentence gap, plus any {PAUSE} silence (one can
                    # also come before the first sentence or after the last).
                    gap = old[j]["start"] - (old[j - 1]["end"] if j else 0.0)
                    if gap > 0:
                        seg_pcm += _silence(gap, rate)
                        cursor += gap
                    dur = len(pcm) / 2 / rate
                    s["start"], s["end"], s["duration"] = round(cursor, 3), round(cursor + dur, 3), round(dur, 3)
                    s["words"] = [{**w, "start": round(w["start"] / f, 3), "end": round(w["end"] / f, 3)} for w in s["words"]]
                    seg_pcm += pcm
                    cursor += dur
                tail = old_duration - old[-1]["end"] if old else 0.0
                if rate and tail > 0.01:
                    seg_pcm += _silence(tail, rate)
                seg["cues"] = {name: round(map_time(t, old, f), 3) for name, t in seg["cues"].items()}
                seg["duration"] = round(len(seg_pcm) / 2 / rate, 3)
                timing.setdefault("segments", {})[seg_key] = seg["duration"]
                _write_mp3(seg_pcm, rate, seg["file"])
                if i > 0:
                    scene_pcm += _silence(segment_gap, rate)
                scene_pcm += seg_pcm
            if rate:
                sc["scene_duration"] = round(len(scene_pcm) / 2 / rate, 3)
                _write_mp3(scene_pcm, rate, sc["scene_file"])
    with open(audio_dir / "durations.json", "w") as fh:
        json.dump(timing, fh, indent=2)
    return timing
