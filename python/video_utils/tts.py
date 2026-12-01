"""One entry point for narration: picks the TTS backend from tts_settings.json (next to this file).

    from video_utils.tts import generate_and_save
    timing = generate_and_save(SCENES, AUDIO_DIR)                          # full video
    timing = generate_and_save(SCENES, AUDIO_DIR, short=True)              # vertical short pacing

Backends:
    "kokoro" (default): Kokoro-82M, free, local CPU, fast, word-timed cues. Voice from "kokoro_voice".
    "fish": Fish S2-Pro voice clone ("fish_voice" = <name> in voices/). Local MLX on Apple Silicon,
            or a Fish Speech API server when FISH_TTS_URL is set. Needs its own venv (see SKILL.md).

Override per run with the environment variable NOTES_TO_VIDEO_TTS=kokoro|fish.

A cloned voice (ZONOS3-Mini, tts_zonos) runs only when the caller passes it, never from these settings:
    timing = generate_and_save(SCENES, AUDIO_DIR, zonos={"model_dir": ..., "embedding": [...], "whisper_model": ...})
"""
import json
import os
from pathlib import Path

SETTINGS = Path(__file__).with_name("tts_settings.json")
DEFAULTS = {"tts": "kokoro", "kokoro_voice": "am_puck", "fish_voice": "myvoice"}


def settings() -> dict:
    s = dict(DEFAULTS)
    if SETTINGS.exists():
        s.update(json.loads(SETTINGS.read_text()))
    if os.environ.get("NOTES_TO_VIDEO_TTS"):
        s["tts"] = os.environ["NOTES_TO_VIDEO_TTS"]
    return s


def backend() -> str:
    return settings()["tts"]


def generate_and_save(scenes: dict, audio_dir, short: bool = False, **kw) -> dict:
    if "zonos" in kw:
        from video_utils import tts_zonos
        return tts_zonos.generate_and_save(scenes, audio_dir, short, **kw["zonos"])
    s = settings()
    if s["tts"] == "fish":
        from video_utils import tts_fish
        pace = dict(speed=1.0, gap_ms=250, segment_gap_ms=400) if short else {}
        return tts_fish.generate_and_save(scenes, audio_dir, voice=kw.pop("voice", s["fish_voice"]), **{**pace, **kw})
    if s["tts"] == "kokoro":
        from video_utils import tts_kokoro
        pace = dict(speed=1.05, gap_ms=250, segment_gap_ms=400) if short else {}
        return tts_kokoro.generate_and_save(scenes, audio_dir, voice=kw.pop("voice", s["kokoro_voice"]), **{**pace, **kw})
    raise ValueError(f"unknown tts backend {s['tts']!r} (expected 'kokoro' or 'fish')")
