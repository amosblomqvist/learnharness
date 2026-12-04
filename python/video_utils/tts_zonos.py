"""Narration in a cloned voice: ZONOS3-Mini (MLX, Apple silicon) speaking with a voice's fingerprint.

Same interface and durations.json schema as tts_kokoro; the app runs it with the Voice clone Python:
    from video_utils.tts_zonos import generate_and_save
    timing = generate_and_save(SCENES, AUDIO_DIR, short=False, model_dir=..., embedding=[...], whisper_model=...,
                               respell={"Euler": "Oiler"})

Each sentence (split as Kokoro splits) is generated with a fixed seed per sentence, then read back with
Whisper. Its word timestamps time the script's words (Kokoro's cue helpers turn them into cue times).
A take whose words match the script below 0.8 is generated again with the next seed, up to 3 tries;
then the closest take is kept. Each take keeps Kokoro's lead before its first word and tail after its
speech, and the gaps (GAP_MS) make pauses near Kokoro's own. Each take is set to one loudness and its
background (ZONOS3 gives every take its own room sound) is brought down to one quiet level (background.py).

Self-check, no model needed:  python -I tts_zonos.py --self-test
"""
from __future__ import annotations

import difflib
import json
import re
import subprocess
import sys
import wave
import zlib
from pathlib import Path

import numpy as np

if not __package__:  # run as a file (the self-test): import video_utils from the folder above
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from video_utils.background import even_background
from video_utils.loudness import normalize
from video_utils.tts_kokoro import LEAD_MS, PAUSE_CUE, PAUSE_MS, SCENE_GAP_MS, TAIL_MS, _cue_time, _extract_cues, _split_at_pauses, _word_char_starts, planned_silence

SR = 44100            # zonos3.generation.SAMPLE_RATE
MATCH = 0.8           # a take this close to the script (difflib ratio over normalized words) is kept
TRIES = 3
# Silence between sentences, on top of the TAIL_MS each take keeps after its speech and the LEAD_MS before it:
# a pause of about 0.3 s in a short and 0.4 s in a full video, near Kokoro's own pauses inside a run. ZONOS3
# pauses 0.3-1.2 s between sentences when it speaks several at once, so it speaks one at a time.
GAP_MS, SHORT_GAP_MS = 200, 100
BREATH_GAP_S = 0.25  # quiet this long after the last word ends its speech
SHORT_SCENE_GAP_MS = 400   # between segments, as Kokoro's short pacing (tts.py)
LOUDNESS = -18.0      # ZONOS3's loudness condition (LUFS): takes come out far closer in level (12 LU -> ~3 apart)
# speaking_rate -> words a minute of speech (each take from its lead to the end of its speech), measured on a
# cloned voice: 8 -> 127, 10 -> 154, 12 -> 172, 14 -> 200. A straight line; pace.py stretches what a voice
# still misses by over 8 %.
RATE_SLOPE, RATE_AT_0 = 11.85, 32.9
RATE_RANGE = (6.0, 16.0)


def _encode_once(whisper) -> None:
    """Whisper encodes a take twice, to read it and again to time its words; the second time gets the first's
    result (the same input, so the same output), which saves almost half of each reading."""
    import mlx.core as mx

    encode, last = whisper.encoder, []

    def encoder(mel):
        if last and last[0].shape == mel.shape and last[0].dtype == mel.dtype and mx.array_equal(last[0], mel).item():
            return last[1]
        last[:] = [mel, encode(mel)]
        return last[1]

    object.__setattr__(whisper, "encoder", encoder)  # an attribute, so the weights mlx.nn.Module keeps stay as they are


def _load(model_dir, embedding, whisper_model, conditions: dict | None = None):
    """ZONOS3's engine, loaded once per run, speaking with `embedding` (and `conditions`, e.g. loudness and
    speaking_rate), and Whisper to read takes back.
    Returns (synth(text, seed) -> float pcm at SR, hear(wav_path) -> [{"word", "start", "end"}], close())."""
    import mlx.core as mx
    import mlx_whisper
    import torch
    from mlx_whisper.transcribe import ModelHolder
    from zonos3.generation import SAMPLE_RATE
    from zonos3.tts.plan import Speaker
    from zonos3_mlx.engine import Engine
    from zonos3_mlx.scheduler import Scheduler

    assert SAMPLE_RATE == SR, SAMPLE_RATE
    print("  Loading ZONOS3-Mini...")
    engine = Engine.load(str(Path(model_dir) / "backbone-ptq.gguf"), zac=None)  # zac-keep2.gguf beside it
    scheduler = Scheduler(engine, batch=2)
    scheduler.start(warmup=False)
    # Not `python -m zonos3_mlx.tools generate`: it ignores the speaker fields.
    speaker = Speaker("embedding", embedding=torch.tensor(embedding, dtype=torch.float32))
    _encode_once(ModelHolder.get_model(str(whisper_model), mx.float16))  # transcribe's own model (fp16, its default)

    def synth(text: str, seed: int) -> np.ndarray:
        req = {"text": text, "stream": False, "seed": seed, "speaker_mode": "embedding"}
        if conditions:
            req["condition_values"] = dict(conditions)
        r = scheduler.synthesize(req, speaker=speaker)
        return np.asarray(r.pcm, dtype=np.float32).reshape(-1)

    def hear(wav_path) -> list[dict]:
        out = mlx_whisper.transcribe(str(wav_path), path_or_hf_repo=str(whisper_model), language="en",
                                     word_timestamps=True, condition_on_previous_text=False, verbose=None)
        return [{"word": w["word"].strip(), "start": float(w["start"]), "end": float(w["end"])}
                for seg in out.get("segments", []) for w in seg.get("words", [])]

    return synth, hear, scheduler.stop


_ONES = ("zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen "
         "sixteen seventeen eighteen nineteen").split()
_TENS = "_ _ twenty thirty forty fifty sixty seventy eighty ninety".split()
_SCALES = ((10**9, "billion"), (10**6, "million"), (1000, "thousand"), (100, "hundred"))


def _number_words(n: int) -> list[str]:
    if n < 20:
        return [_ONES[n]]
    if n < 100:
        return [_TENS[n // 10]] + ([_ONES[n % 10]] if n % 10 else [])
    for size, name in _SCALES:
        if n >= size:
            q, r = divmod(n, size)
            return _number_words(q) + [name] + (_number_words(r) if r else [])
    return []


def _normalize(text: str) -> list[str]:
    """Lowercase words without punctuation; digits as number words ("21" and "twenty-one" match)."""
    out = []
    for t in re.findall(r"[^\W\d_]+|\d+", re.sub(r"(?<=\d),(?=\d{3})", "", text.lower())):
        if not t.isdigit():
            out.append(t)
        elif len(t) <= 12:
            out += _number_words(int(t))
        else:
            out += [_ONES[int(c)] for c in t]
    return out


def _script_words(sentence: str) -> list[str]:
    """The sentence's words as captions show them: split on spaces, outer punctuation stripped."""
    words = (t.strip(".,;:!?\"'()[]“”‘’…—–-") for t in sentence.split())
    return [w for w in words if re.search(r"\w", w)]


def _respell(text: str, respell: dict) -> str:
    """`text` with each respelled word swapped for its respelling ("Euler" -> "oy ler"), as the voice should say it.
    In lowercase: ZONOS3 reads a capitalized syllable ("HEL sin kee") as letters or garbles it."""
    for w in sorted(respell, key=len, reverse=True):
        text = re.sub(r"(?<!\w)" + re.escape(w) + r"(?!\w)", lambda m, w=w: respell[w].lower(), text)
    return text


def _align(words: list[str], heard: list[dict], duration: float, said: list[str] | None = None) -> tuple[float, list[dict]]:
    """How closely `heard` matches the script's `words` (0–1), and each script word timed from what was heard.
    `said`: each word as it was spoken (its respelling), compared in its place. Words Whisper missed share the
    time between their timed neighbours."""
    a, a_word, b, b_word = [], [], [], []
    for i, w in enumerate(said or words):
        for t in _normalize(w):
            a.append(t)
            a_word.append(i)
    for j, h in enumerate(heard):
        for t in _normalize(h["word"]):
            b.append(t)
            b_word.append(j)
    matcher = difflib.SequenceMatcher(None, a, b, autojunk=False)
    spans: list[tuple[float, float] | None] = [None] * len(words)

    def link(ai: int, bj: int) -> None:
        h, i = heard[b_word[bj]], a_word[ai]
        s, e = spans[i] or (h["start"], h["end"])
        spans[i] = (min(s, h["start"]), max(e, h["end"]))

    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag == "equal":
            for k in range(i2 - i1):
                link(i1 + k, j1 + k)
        elif tag == "replace":
            for k in range(i1, i2):
                link(k, j1 + (k - i1) * (j2 - j1) // (i2 - i1))

    i = 0
    while i < len(spans):
        if spans[i] is not None:
            i += 1
            continue
        j = i
        while j < len(spans) and spans[j] is None:
            j += 1
        lo = spans[i - 1][1] if i else 0.0
        hi = max(lo, spans[j][0] if j < len(spans) else duration)
        step = (hi - lo) / (j - i)
        for k in range(i, j):
            spans[k] = (lo + step * (k - i), lo + step * (k - i + 1))
        i = j
    timed = [{"text": w, "start": float(s), "end": float(e)} for w, (s, e) in zip(words, spans)]
    return matcher.ratio(), timed


def _write_wav(pcm: np.ndarray, path) -> None:
    with wave.open(str(path), "wb") as f:
        f.setnchannels(1)
        f.setsampwidth(2)
        f.setframerate(SR)
        f.writeframes((np.clip(pcm, -1.0, 1.0) * 32767).astype("<i2").tobytes())


def _write_mp3(pcm: np.ndarray, path) -> None:
    subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-y", "-f", "f32le", "-ar", str(SR), "-ac", "1", "-i", "pipe:0", str(path)],
                   input=pcm.astype("<f4").tobytes(), check=True, capture_output=True)


def _onset(pcm: np.ndarray) -> float:
    """Seconds before the take first reaches 1 % of its peak."""
    loud = np.abs(pcm)
    peak = float(loud.max()) if loud.size else 0.0
    return float(np.argmax(loud >= peak * 0.01)) / SR if peak > 0 else 0.0


def _loud_frames(pcm: np.ndarray) -> np.ndarray:
    """The take's 10 ms frames within 40 dB of its loudest."""
    n = int(SR * 0.01)
    frames = pcm[: len(pcm) // n * n].reshape(-1, n)
    if not len(frames):
        return np.zeros(0, dtype=int)
    level = 20 * np.log10(np.sqrt((frames ** 2).mean(1)) + 1e-9)
    return np.nonzero(level >= level.max() - 40)[0]


def _run_around(loud: np.ndarray, at: float) -> tuple[int, int]:
    """The loud frames around the one at or before `at` seconds that no BREATH_GAP_S of quiet interrupts.
    Whisper's word times can be early or late, so the run is found from the audio."""
    i = j = max(0, int(np.searchsorted(loud, int(at * 100), side="right")) - 1)
    while i > 0 and loud[i] - loud[i - 1] <= BREATH_GAP_S * 100:
        i -= 1
    while j + 1 < len(loud) and loud[j + 1] - loud[j] <= BREATH_GAP_S * 100:
        j += 1
    return int(loud[i]), int(loud[j])


def _speech_start(pcm: np.ndarray, first_word_end: float | None = None) -> float:
    """Seconds to where the speech starts: _onset, unless a gap of quiet parts that sound (a breath, a click)
    from the speech the first word is in."""
    onset = _onset(pcm)
    loud = _loud_frames(pcm)
    if first_word_end is None or not len(loud):
        return onset
    start = _run_around(loud, first_word_end)[0] / 100
    return start if start > onset + BREATH_GAP_S else onset


def _speech_end(pcm: np.ndarray, last_word_end: float | None = None) -> float:
    """Seconds to the end of the speech the last word is in: a sound after a gap of quiet (a breath, a click)
    is not speech."""
    loud = _loud_frames(pcm)
    if not len(loud):
        return len(pcm) / SR
    if last_word_end is None:
        return (int(loud[-1]) + 1) / 100
    return (_run_around(loud, last_word_end)[1] + 1) / 100


def _silence(ms: int) -> np.ndarray:
    return np.zeros(int(SR * ms / 1000), dtype=np.float32)


def _seed(text: str) -> int:
    return zlib.crc32(text.encode()) & 0x7FFFFFFF


def _ahead(synth, takes: list[tuple[str, int]]):
    """`synth` with every sentence's first take (text, seed) started in order on another thread, so ZONOS3 speaks the
    next sentence while Whisper reads this one. A take comes out the same alone or beside another (its own seed and
    state). Returns (synth, stop())."""
    from concurrent.futures import ThreadPoolExecutor

    pool, started = ThreadPoolExecutor(1), {}
    for take in takes:
        if take not in started:
            started[take] = pool.submit(synth, *take)

    def get(text: str, seed: int) -> np.ndarray:
        f = started.pop((text, seed), None)
        return f.result() if f else synth(text, seed)

    return get, lambda: pool.shutdown(cancel_futures=True)


def _sentence(text: str, tmp_wav: Path, synth, hear, respell: dict) -> tuple[np.ndarray, list[dict]]:
    """The first take that matches the script, else the closest of TRIES; lead and tail trimmed as Kokoro's.
    Respelled words are generated and matched respelled, and timed under the script's spelling."""
    words = _script_words(text)
    said = [_respell(w, respell) for w in words]
    seed = _seed(text)
    best = None
    for attempt in range(TRIES):
        pcm = synth(_respell(text, respell), seed + attempt)
        _write_wav(pcm, tmp_wav)
        ratio, timed = _align(words, hear(tmp_wav), len(pcm) / SR, said)
        if best is None or ratio > best[0]:
            best = (ratio, pcm, timed, attempt)
        if ratio >= MATCH:
            break
    tmp_wav.unlink(missing_ok=True)
    ratio, pcm, timed, attempt = best
    if ratio < MATCH:
        print(f"    kept the closest of {TRIES} takes (match {ratio:.2f}): {text[:65]}")
    # ZONOS3 starts a take with about half a second of silence, which Whisper often gives to the first
    # word (it says 0.0), so the cut goes by the audio itself.
    cut = max(0.0, _speech_start(pcm, timed[0]["end"] if timed else None) - LEAD_MS / 1000.0)
    pcm = even_background(normalize(pcm[int(cut * SR):], SR), SR)  # every take at one level, over one quiet background
    # A take runs on for up to a second after its speech; keep TAIL_MS of it, so the pauses are ours.
    last = timed[-1]["end"] - cut if timed else None
    end = min(len(pcm), int((_speech_end(pcm, last) + TAIL_MS / 1000.0) * SR))
    fade = min(end, int(SR * 0.02))
    pcm = pcm[:end].copy()
    pcm[end - fade:] *= np.linspace(1.0, 0.0, fade, dtype=np.float32)
    for w in timed:
        w["start"] = round(min(end / SR, max(0.0, w["start"] - cut)), 3)
        w["end"] = round(min(end / SR, max(0.0, w["end"] - cut)), 3)
    return pcm, timed


def _segment(seg_key: str, narration: str, audio_dir: Path, gap_ms: int, synth, hear, respell: dict) -> tuple[dict, np.ndarray]:
    """One segment, as tts_kokoro.generate_segment returns it, plus its audio (a {PAUSE} adds
    PAUSE_MS of silence after the sentence it follows, as there)."""
    clean_text, cues = _extract_cues(narration)
    sentences, pause_after, lead_pause = _split_at_pauses(clean_text, cues)
    sentence_data, parts = [], []
    cumulative = 0.0
    char_cursor = 0
    pause_times = {}  # pause position in clean_text -> where its silence starts
    if lead_pause is not None:
        pause_times[lead_pause] = 0.0
        parts.append(_silence(PAUSE_MS))
        cumulative += PAUSE_MS / 1000.0
    for i, sent in enumerate(sentences):
        pcm, words = _sentence(sent, audio_dir / f"{seg_key}_s{i}.take.wav", synth, hear, respell)
        _write_wav(pcm, audio_dir / f"{seg_key}_s{i}.wav")
        if i > 0:
            parts.append(_silence(gap_ms))
            cumulative += gap_ms / 1000.0
        start = cumulative
        parts.append(pcm)
        cumulative += len(pcm) / SR
        sent_start = clean_text.find(sent, char_cursor)
        if sent_start == -1:
            sent_start = char_cursor
        sentence_data.append({
            "text": sent,
            "start": round(start, 3),
            "end": round(cumulative, 3),
            "duration": round(len(pcm) / SR, 3),
            "words": words,
            "_char_start": sent_start,
            "_words": words,
            "_word_pos": _word_char_starts(sent, words),
        })
        char_cursor = sent_start + len(sent)
        print(f"    [{start:5.1f}s-{cumulative:5.1f}s] {sent[:65]}")
        if pause_after[i] is not None:
            pause_times[pause_after[i]] = round(cumulative, 3)
            parts.append(_silence(PAUSE_MS))
            cumulative += PAUSE_MS / 1000.0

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

    audio = np.concatenate(parts) if parts else _silence(0)
    seg_file = audio_dir / f"{seg_key}.mp3"
    _write_mp3(audio, seg_file)
    for sd in sentence_data:
        for k in ("_char_start", "_words", "_word_pos"):
            del sd[k]
    return {"duration": round(len(audio) / SR, 3), "sentences": sentence_data, "cues": cue_times, "file": str(seg_file)}, audio


def speaking_rate(scenes: dict, gap_ms: int, segment_gap_ms: int) -> float:
    """ZONOS3's speaking_rate that lands the narration near 150 words a minute with the planned silences,
    instead of stretching the speech afterwards (RATE_SLOPE: the measured rate -> words-a-minute line)."""
    from video_utils.pace import WPM, spoken_words
    segs = [t for sc in scenes.values() for t in sc["segments"].values()]
    words = sum(spoken_words(_extract_cues(t)[0]) for t in segs)
    silence = sum(planned_silence(t, gap_ms, per_sentence=True) for t in segs)
    silence += sum(len(_split_at_pauses(*_extract_cues(t))[0]) for t in segs) * TAIL_MS / 1000.0
    silence += sum(max(0, len(sc["segments"]) - 1) for sc in scenes.values()) * segment_gap_ms / 1000.0
    speech = words * 60.0 / WPM - silence
    if words <= 0 or speech <= 0:
        return round(sum(RATE_RANGE) / 2, 1)
    wpm_of_speech = words / speech * 60.0
    return round(min(RATE_RANGE[1], max(RATE_RANGE[0], (wpm_of_speech - RATE_AT_0) / RATE_SLOPE)), 1)


def generate_and_save(scenes: dict, audio_dir, short: bool = False, *, model_dir, embedding, whisper_model,
                      respell: dict | None = None) -> dict:
    """Generate every scene in the cloned voice and save durations.json (tts_kokoro's schema).
    `respell`: {word: how to say it}, the pronunciation list's respellings (Kokoro's sound codes don't apply)."""
    respell = respell or {}
    audio_dir = Path(audio_dir)
    audio_dir.mkdir(parents=True, exist_ok=True)
    gap_ms, segment_gap_ms = (SHORT_GAP_MS, SHORT_SCENE_GAP_MS) if short else (GAP_MS, SCENE_GAP_MS)
    rate = speaking_rate(scenes, gap_ms, segment_gap_ms)
    print(f"  Speaking rate: {rate} for 150 words a minute")
    synth, hear, close = _load(model_dir, embedding, whisper_model, {"loudness": LOUDNESS, "speaking_rate": rate})
    sentences = [s for sc in scenes.values() for t in sc["segments"].values() for s in _split_at_pauses(*_extract_cues(t))[0]]
    synth, stop = _ahead(synth, [(_respell(s, respell), _seed(s)) for s in sentences])
    all_timing, flat_seg = {}, {}
    try:
        for scene_name, scene_data in scenes.items():
            print(f"\n=== {scene_name} ===")
            parts, seg_results = [], {}
            for i, (seg_key, narration) in enumerate(scene_data["segments"].items()):
                print(f"  {seg_key}:")
                result, audio = _segment(seg_key, narration, audio_dir, gap_ms, synth, hear, respell)
                if i > 0:
                    parts.append(_silence(segment_gap_ms))
                parts.append(audio)
                seg_results[seg_key] = result
                flat_seg[seg_key] = result["duration"]
            scene_audio = np.concatenate(parts) if parts else _silence(0)
            scene_file = audio_dir / f"{scene_name}.mp3"
            _write_mp3(scene_audio, scene_file)
            all_timing[scene_name] = {"scene_duration": round(len(scene_audio) / SR, 3), "scene_file": str(scene_file), "segments": seg_results}
    finally:
        stop()
        close()
    all_timing["segments"] = flat_seg
    all_timing["meta"] = {"sentence_gap": gap_ms / 1000.0, "segment_gap": segment_gap_ms / 1000.0, "speed": 1.0, "voice": "zonos3",
                          "speaking_rate": rate}
    with open(audio_dir / "durations.json", "w") as f:
        json.dump(all_timing, f, indent=2)
    return all_timing


def _tone(seconds: float) -> np.ndarray:
    """A stand-in take for the self-test: a steady tone, which loudness and the background cleaning keep."""
    return (0.3 * np.sin(2 * np.pi * 220 * np.arange(int(SR * seconds)) / SR)).astype(np.float32)


def _self_test() -> None:
    import tempfile

    # The first sentence uses a respelled word: generated respelled, matched and timed as the script's word.
    scenes = {"Scene1_A": {"segments": {"s1_seg1": "{START} Euler, Euler and Euler again. The second {MID} one comes out garbled."}}}
    first, second = "oiler, oiler and oiler again.", "The second one comes out garbled."

    def run(garble):
        """garble(attempt) -> how many of the second sentence's words Whisper mishears on that take."""
        global _load, _write_mp3
        takes = []

        def fake_load(model_dir, embedding, whisper_model, conditions=None):
            def synth(text, seed):
                attempt = sum(1 for t, _ in takes if t == text)
                takes.append((text, seed))
                return _tone(1.0 + 0.1 * attempt)  # each take's length tells it apart

            def hear(wav_path):
                text = (first, second)[int(re.search(r"_s(\d+)\.take", str(wav_path))[1])]  # takes run ahead
                words = text.rstrip(".").split()
                bad = garble(len([t for t, _ in takes if t == text]) - 1) if text == second else 0
                words = ["banana"] * bad + words[bad:]
                return [{"word": w, "start": 0.2 * i, "end": 0.2 * i + 0.15} for i, w in enumerate(words)]

            return synth, hear, lambda: None

        _load, _write_mp3 = fake_load, lambda pcm, path: Path(path).write_bytes(b"mp3")
        with tempfile.TemporaryDirectory() as d:
            timing = generate_and_save(scenes, d, model_dir="m", embedding=[0.0] * 192, whisper_model="w", respell={"Euler": "Oiler"})
            saved = json.loads((Path(d) / "durations.json").read_text())
        assert saved == json.loads(json.dumps(timing)), "durations.json holds what was returned"
        seg = saved["Scene1_A"]["segments"]["s1_seg1"]
        tries = [seed for t, seed in takes if t == second]
        assert len(tries) == 3 and len(set(tries)) == 3, tries
        assert [t for t, _ in takes if t != second] == [first], "respelled, and it matched on the first take"
        assert seg["sentences"][0]["text"] == "Euler, Euler and Euler again."
        assert [w["text"] for w in seg["sentences"][0]["words"]] == ["Euler", "Euler", "and", "Euler", "again"]
        for s in seg["sentences"]:
            assert [w["text"] for w in s["words"]] == _script_words(s["text"]), s
            assert all(isinstance(w["start"], float) and w["end"] >= w["start"] for w in s["words"]), s
        assert set(seg["cues"]) == {"START", "MID"}, seg["cues"]
        assert saved["segments"] == {"s1_seg1": seg["duration"]}
        return seg["sentences"][1]["duration"]

    # Garbled twice, then right: 3 tries, the third (matching) take is used.
    assert run(lambda attempt: 5 if attempt < 2 else 0) == 1.2
    # Always garbled: 3 tries, the closest (the second, 2 words misheard) is kept.
    assert run(lambda attempt: [5, 2, 4][attempt]) == 1.1

    # A {PAUSE} after a question: PAUSE_MS of silence there (as in Kokoro), its cue where the silence starts.
    said = []

    def synth(text, seed):
        said.append(text)
        return _tone(1.0)

    def hear(wav_path):
        return [{"word": w, "start": 0.2 * i, "end": 0.2 * i + 0.15} for i, w in enumerate(said[-1].rstrip(".?").split())]

    with tempfile.TemporaryDirectory() as d:
        seg, audio = _segment("s1_seg1", "Which way? {PAUSE} {NEXT} Down the slope.", Path(d), GAP_MS, synth, hear, {})
    a, b = seg["sentences"]
    assert seg["cues"]["PAUSE"] == a["end"], seg
    assert abs(b["start"] - (a["end"] + PAUSE_MS / 1000 + GAP_MS / 1000)) < 1e-3, seg
    assert seg["cues"]["NEXT"] >= b["start"], seg
    assert abs(seg["duration"] - len(audio) / SR) < 1e-3, seg

    # The speaking rate asked of the model: 30 words in two sentences (one 0.2 s gap, two 0.15 s tails) should
    # take 12 s, so 11.5 s of speech, 156.5 words a minute of speech -> (156.5 - 32.9) / 11.85 on the measured line.
    words = " ".join(["word"] * 14) + ". " + " ".join(["word"] * 16) + "."
    rate = speaking_rate({"S": {"segments": {"s1_seg1": words}}}, GAP_MS, SCENE_GAP_MS)
    assert rate == round((30 / 11.5 * 60 - RATE_AT_0) / RATE_SLOPE, 1), rate

    # A take that runs on after its speech keeps only TAIL_MS of it.
    take = np.concatenate([_tone(1.0), np.zeros(SR, dtype=np.float32)])
    with tempfile.TemporaryDirectory() as d:
        pcm, _ = _sentence("One two three.", Path(d) / "t.wav", lambda text, seed: take,
                           lambda p: [{"word": w, "start": 0.3 * i, "end": 0.3 * i + 0.2} for i, w in enumerate(["One", "two", "three"])], {})
    assert abs(len(pcm) / SR - (1.0 + TAIL_MS / 1000)) < 0.02, len(pcm) / SR
    # ...and a breath before or after the speech, past a gap of quiet, is cut with the rest.
    gap = np.zeros(SR // 2, dtype=np.float32)
    take = np.concatenate([_tone(0.2), gap, _tone(1.0), gap, _tone(0.2), gap])
    with tempfile.TemporaryDirectory() as d:
        pcm, timed = _sentence("One two three.", Path(d) / "t.wav", lambda text, seed: take,
                               lambda p: [{"word": w, "start": 0.0 if i == 0 else 0.7 + 0.3 * i, "end": 1.0 + 0.3 * i} for i, w in enumerate(["One", "two", "three"])], {})
    assert abs(len(pcm) / SR - (LEAD_MS / 1000 + 1.0 + TAIL_MS / 1000)) < 0.02, len(pcm) / SR
    assert abs(timed[0]["end"] - (LEAD_MS / 1000 + 0.3)) < 0.02, timed
    print("tts_zonos self-test: ok")


if __name__ == "__main__":
    if sys.argv[1:] == ["--self-test"]:
        _self_test()
    else:
        print("usage: python -I tts_zonos.py --self-test", file=sys.stderr)
        sys.exit(2)
