"""One entry point for narration: Kokoro by default, or a cloned voice (ZONOS3-Mini) when the caller passes one.

    from video_utils.tts import generate_and_save
    timing = generate_and_save(SCENES, AUDIO_DIR)                          # full video
    timing = generate_and_save(SCENES, AUDIO_DIR, short=True)              # vertical short pacing

Every narration is then paced to 150 words a minute (video_utils.pace).

Kokoro-82M is free, local CPU, fast, with word-timed cues. Pass voice="<kokoro voice>" to pick one (default am_puck).

A cloned voice (ZONOS3-Mini, tts_zonos) runs only when the caller passes it:
    timing = generate_and_save(SCENES, AUDIO_DIR, zonos={"model_dir": ..., "embedding": [...], "whisper_model": ...})
"""

KOKORO_VOICE = "am_puck"


def generate_and_save(scenes: dict, audio_dir, short: bool = False, **kw) -> dict:
    """Narrate with the chosen backend, then pace the whole narration to 150 words a minute (video_utils.pace)."""
    from video_utils.pace import apply_pace
    if "zonos" in kw:
        from video_utils import tts_zonos
        return apply_pace(tts_zonos.generate_and_save(scenes, audio_dir, short, **kw["zonos"]), audio_dir)
    from video_utils import tts_kokoro
    pace = dict(speed=1.05, gap_ms=250, segment_gap_ms=400) if short else {}
    return apply_pace(tts_kokoro.generate_and_save(scenes, audio_dir, voice=kw.pop("voice", KOKORO_VOICE), **{**pace, **kw}), audio_dir)
