"""One entry point for narration: Kokoro by default, or a cloned voice (ZONOS3-Mini) when the caller passes one.

    from video_utils.tts import generate_and_save
    timing = generate_and_save(SCENES, AUDIO_DIR)                          # full video
    timing = generate_and_save(SCENES, AUDIO_DIR, short=True)              # vertical short pacing

Every narration lands near 150 words a minute through the voice's own rate (Kokoro's `speed`, ZONOS3's
speaking_rate), which keeps its intonation; video_utils.pace stretches only what still misses by over 8 %.

Kokoro-82M is free, local CPU, fast, with word-timed cues. Pass voice="<kokoro voice>" to pick one (default af_heart).

A cloned voice (ZONOS3-Mini, tts_zonos) runs only when the caller passes it:
    timing = generate_and_save(SCENES, AUDIO_DIR, zonos={"model_dir": ..., "embedding": [...], "whisper_model": ...})
"""

KOKORO_VOICE = "af_heart"
SHORT_GAPS = {"gap_ms": 250, "segment_gap_ms": 400}


def generate_and_save(scenes: dict, audio_dir, short: bool = False, **kw) -> dict:
    """Narrate with the chosen backend at the rate that lands near 150 words a minute, then pace what's left
    (video_utils.pace)."""
    from video_utils.pace import apply_pace
    if "zonos" in kw:
        from video_utils import tts_zonos
        return apply_pace(tts_zonos.generate_and_save(scenes, audio_dir, short, **kw["zonos"]), audio_dir)
    from video_utils import tts_kokoro
    voice = kw.pop("voice", KOKORO_VOICE)
    gaps = {**(SHORT_GAPS if short else {}), **{k: kw.pop(k) for k in ("gap_ms", "segment_gap_ms") if k in kw}}
    speed = kw.pop("speed", None) or tts_kokoro.pace_speed(scenes, audio_dir, voice, **gaps)
    return apply_pace(tts_kokoro.generate_and_save(scenes, audio_dir, voice=voice, speed=speed, **gaps, **kw), audio_dir)
