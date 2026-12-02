"""tts_kokoro: the {PAUSE} cue's silence and timing, runs of sentences spoken in one call, even loudness
and pacing by the voice's own speed, with Kokoro replaced by synthetic audio.

Run with the video env's Python (pydub, numpy):
    python python/tests/test_tts_pause.py
"""
import json
import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

PY_ROOT = Path(__file__).resolve().parents[1]
sys.dont_write_bytecode = True                 # no __pycache__ under python/ (the repo's tests forbid it)
os.environ["PYTHONDONTWRITEBYTECODE"] = "1"     # ... nor from the validator / manim subprocesses
sys.path.insert(0, str(PY_ROOT))

import numpy as np  # noqa: E402
from pydub import AudioSegment  # noqa: E402

from video_utils import tts_kokoro as K  # noqa: E402

WORD, HEAD, TAIL = 0.25, 0.06, 0.10       # synthetic speech: each word 0.25 s at speed 1
CALLS = []                                 # the texts Kokoro was asked to speak


def fake_gen_one(text, voice, speed):
    """Kokoro's (audio, words): HEAD s of lead-in, WORD / speed s per word, TAIL s after."""
    CALLS.append(text)
    w_len = WORD / speed
    words = [{"text": w, "start": round(HEAD + w_len * i, 3), "end": round(HEAD + w_len * i + 0.8 * w_len, 3)}
             for i, w in enumerate(text.split())]
    secs = HEAD + w_len * len(words) + TAIL
    return np.zeros(int(round(secs * K.SR)), dtype=np.float32), words


def spoken(n_words):
    return round(HEAD + WORD * n_words + TAIL, 3)


class _Synthetic(unittest.TestCase):
    """Kokoro replaced by synthetic audio, in a fresh folder."""

    def setUp(self):
        self.dir = Path(tempfile.mkdtemp(prefix="tts-pause-"))
        self._gen, self._export = K._gen_one, AudioSegment.export
        K._gen_one = fake_gen_one
        CALLS.clear()

        def export(seg, out_f=None, format="mp3", **kw):     # no ffmpeg needed: mp3 written as wav
            return self._export(seg, out_f, format="wav")
        AudioSegment.export = export

    def tearDown(self):
        K._gen_one, AudioSegment.export = self._gen, self._export
        shutil.rmtree(self.dir, ignore_errors=True)

    def gen(self, text, key="s1_seg1"):
        return K.generate_segment(key, text, self.dir, gap_ms=350)


class PauseTest(_Synthetic):
    def test_pause_after_a_question(self):
        # "What is two plus two?" is under 25 characters: without the pause it would merge with the next
        r = self.gen("What is two plus two? {PAUSE} {REVEAL} It is four.")
        s1, s2 = r["sentences"]
        self.assertEqual((s1["text"], s2["text"]), ("What is two plus two?", "It is four."))
        self.assertAlmostEqual(s1["end"], spoken(5))
        self.assertAlmostEqual(r["cues"]["PAUSE"], s1["end"])            # where the silence starts
        self.assertAlmostEqual(s2["start"], s1["end"] + K.PAUSE_MS / 1000 + 0.35)
        self.assertAlmostEqual(r["cues"]["REVEAL"], s2["start"] + HEAD)  # its first word, after the pause
        self.assertAlmostEqual(s2["words"][0]["start"], HEAD)            # words stay sentence-relative
        self.assertAlmostEqual(r["duration"], s2["end"], places=2)
        self.assertEqual(K.PAUSE_MS, 3000)
        self.assertEqual(CALLS, ["What is two plus two?", "It is four."], "a pause ends a run")

    def test_pause_at_segment_end_is_appended(self):
        r = self.gen("{Q} Can you guess the answer here? {PAUSE}")
        (s1,) = r["sentences"]
        self.assertAlmostEqual(r["cues"]["Q"], HEAD)
        self.assertAlmostEqual(r["cues"]["PAUSE"], s1["end"])
        self.assertAlmostEqual(r["duration"], s1["end"] + 3.0, places=2)

    def test_pause_mid_segment_shifts_later_sentences(self):
        r = self.gen("First we look at the picture carefully. What happens next? {PAUSE} "
                     "It doubles. {DOUBLE} Then it doubles again, every single time.")
        texts = [s["text"] for s in r["sentences"]]
        self.assertEqual(texts, ["First we look at the picture carefully.", "What happens next?",
                                 "It doubles. Then it doubles again, every single time."])
        zero, first, second = r["sentences"]
        # The first two are one run, spoken in one call and cut between them: no added gap
        self.assertEqual(CALLS[0], "First we look at the picture carefully. What happens next?")
        self.assertAlmostEqual(first["start"], zero["end"])
        self.assertAlmostEqual(first["words"][0]["start"], 0.025)       # cut halfway between the two words
        self.assertAlmostEqual(r["cues"]["PAUSE"], first["end"])
        self.assertAlmostEqual(second["start"], first["end"] + 3.0 + 0.35)
        # {DOUBLE} sits before "Then", the third word of the second sentence
        self.assertAlmostEqual(r["cues"]["DOUBLE"], second["start"] + HEAD + 2 * WORD)
        self.assertAlmostEqual(r["duration"], second["end"], places=2)

    def test_no_pause_one_run(self):
        text = "Short one. Another short one. {X} And a final sentence that is long enough."
        r = self.gen(text)
        clean, _ = K._extract_cues(text)
        self.assertEqual([s["text"] for s in r["sentences"]], K._split_sentences(clean))
        self.assertEqual(len(CALLS), 1, "the whole segment is spoken in one call")
        gaps = [b["start"] - a["end"] for a, b in zip(r["sentences"], r["sentences"][1:])]
        self.assertTrue(all(abs(g) < 1e-3 for g in gaps), gaps)   # the run's own timing, cut back to back
        self.assertAlmostEqual(r["cues"]["X"], r["sentences"][1]["start"] + r["sentences"][1]["words"][0]["start"])
        self.assertNotIn("PAUSE", r["cues"])

    def test_long_segments_split_into_runs(self):
        sents = [f"Sentence number {n} has a few more words in it than strictly needed." for n in range(8)]
        r = self.gen(" ".join(sents))
        self.assertGreater(len(CALLS), 1)
        self.assertTrue(all(len(c) <= K.RUN_CHARS for c in CALLS), [len(c) for c in CALLS])
        self.assertEqual(" ".join(CALLS), " ".join(sents))

    def test_cached_sentences_still_used(self):
        text = "What is two plus two? {PAUSE} It is four."
        first = self.gen(text)
        self.assertTrue((self.dir / "s1_seg1_r0.wav").exists())
        self.assertTrue((self.dir / "s1_seg1_r1.json").exists())
        self.assertTrue((self.dir / "s1_seg1_s1.wav").exists(), "each sentence's cut is kept for pace.py")

        def boom(*a, **k):
            raise AssertionError("cached sentence regenerated")
        K._gen_one = boom
        again = self.gen(text)
        self.assertEqual(json.dumps(first, sort_keys=True), json.dumps(again, sort_keys=True))
        K._gen_one = fake_gen_one
        CALLS.clear()
        K.generate_segment("s1_seg1", text, self.dir, speed=1.2, gap_ms=350)
        self.assertEqual(len(CALLS), 2, "another speed is spoken again")

    def test_written_audio_holds_the_silence(self):
        r = self.gen("Ready? {PAUSE} Go now, quickly and with care.")
        audio = AudioSegment.from_wav(r["file"])                         # written as wav here (see setUp)
        self.assertAlmostEqual(len(audio) / 1000, r["duration"], places=2)
        s1 = r["sentences"][0]
        mid = int((s1["end"] + 1.25) * 1000)
        self.assertEqual(audio[mid - 100:mid + 100].max, 0)              # silence inside the pause


@unittest.skipUnless(shutil.which("ffmpeg"), "pace.py needs ffmpeg on PATH")
class PaceKeepsPausesTest(_Synthetic):
    """pace.py rebuilds each segment from its sentences: a {PAUSE}'s silence must survive that."""

    def setUp(self):
        super().setUp()
        AudioSegment.export = self._export          # ffmpeg is here: real mp3s, as the scene audio reads them

    def test_pacing_keeps_each_gap_and_the_pause_cues(self):
        from video_utils.pace import apply_pace
        scenes = {"Scene1_X": {"segments": {
            "s1_seg1": "What is two plus two? {PAUSE} {REVEAL} It is four, as you probably guessed already.",
            "s1_seg2": "{Q} Can you guess the answer here before I say it? {PAUSE}"}}}
        before = K.generate_and_save(scenes, self.dir, gap_ms=350, segment_gap_ms=500)
        old = json.loads(json.dumps(before))
        after = apply_pace(before, self.dir)
        f = after["meta"]["pace"]
        self.assertNotEqual(f, 1.0)                     # synthetic speech is fast: it gets slowed down
        one, two = (after["Scene1_X"]["segments"][k] for k in ("s1_seg1", "s1_seg2"))
        o_one, o_two = (old["Scene1_X"]["segments"][k] for k in ("s1_seg1", "s1_seg2"))
        a, b = one["sentences"]
        oa, ob = o_one["sentences"]
        self.assertAlmostEqual(b["start"] - a["end"], ob["start"] - oa["end"], places=2)   # 0.35 + 3 kept
        # cue times come from the ideal stretch, the audio from ffmpeg's: within a frame
        self.assertAlmostEqual(one["cues"]["PAUSE"], a["end"], delta=0.03)
        self.assertAlmostEqual(one["cues"]["REVEAL"], b["start"] + HEAD / f, delta=0.03)
        self.assertAlmostEqual(one["duration"], b["end"], places=2)
        (c,) = two["sentences"]
        self.assertAlmostEqual(two["cues"]["PAUSE"], c["end"], delta=0.03)
        self.assertAlmostEqual(two["duration"], c["end"] + K.PAUSE_MS / 1000, places=2)    # the trailing pause kept
        self.assertAlmostEqual(c["duration"], o_two["sentences"][0]["duration"] / f, delta=0.02)


    def test_the_voices_own_speed_lands_near_150_wpm_without_stretching(self):
        global WORD
        from video_utils import tts
        old_word, WORD = WORD, 0.38                      # this voice speaks a little slowly: ~158 wpm of speech at 1.0
        try:
            scenes = {"Scene1_X": {"segments": {
                "s1_seg1": "Here is a ball sitting on a hill that slopes gently down toward the river below us. "
                           "Which way will it roll when we let go of it? {PAUSE} It rolls down, toward the water.",
                "s1_seg2": "Every step takes it lower, and every step is a little smaller than the last one was."}}}
            timing = tts.generate_and_save(scenes, self.dir)
        finally:
            WORD = old_word
        meta = timing["meta"]
        self.assertGreater(meta["speed"], 1.0, "a slow voice is sped up by its own speed")
        self.assertEqual(meta["pace"], 1.0, "nothing left to stretch")
        self.assertAlmostEqual(meta["wpm"], 150, delta=150 * 0.08)


class LoudnessTest(unittest.TestCase):
    """video_utils.loudness: BS.1770 loudness, every piece set to one level, peaks kept under -1 dBFS."""

    def tone(self, amp, secs=2.0, sr=24000, hz=440.0):
        t = np.arange(int(secs * sr)) / sr
        return (amp * np.sin(2 * np.pi * hz * t)).astype(np.float32)

    def test_quiet_and_loud_end_level(self):
        from video_utils.loudness import TARGET_LUFS, lufs, normalize
        quiet, loud = self.tone(0.02), self.tone(0.5)
        self.assertGreater(lufs(loud, 24000) - lufs(quiet, 24000), 25)
        for x in (quiet, loud):
            y = normalize(x, 24000)
            self.assertAlmostEqual(lufs(y, 24000), TARGET_LUFS, delta=0.3)
            self.assertLessEqual(float(np.abs(y).max()), 10 ** (-1 / 20) + 1e-6)

    def test_a_sine_reads_as_bs1770_says(self):
        from video_utils.loudness import lufs
        # A full-scale 1 kHz sine reads about -3.0 LUFS (BS.1770's calibration point).
        self.assertAlmostEqual(lufs(self.tone(1.0, hz=1000.0, sr=48000), 48000), -3.0, delta=0.1)

    def test_silence_stays_silent(self):
        from video_utils.loudness import normalize
        z = np.zeros(24000, dtype=np.float32)
        self.assertEqual(float(np.abs(normalize(z, 24000)).max()), 0.0)

    def test_a_peak_is_rounded_off_not_the_whole_take_lowered(self):
        from video_utils.loudness import CEILING, lufs, normalize
        x = self.tone(0.05)
        x[1000] = 0.9                                    # one spike far above the rest
        y = normalize(x, 24000)
        self.assertLessEqual(float(np.abs(y).max()), CEILING + 1e-6)
        self.assertAlmostEqual(lufs(y, 24000), -18.0, delta=0.3)


if __name__ == "__main__":
    unittest.main(verbosity=2)
