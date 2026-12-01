"""tts_kokoro: the {PAUSE} cue's silence and timing, with Kokoro replaced by synthetic audio.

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

WORD, HEAD, TAIL = 0.25, 0.06, 0.10       # synthetic speech: each word 0.25 s


def fake_gen_one(text, voice, speed):
    """Kokoro's (audio, words): HEAD s of lead-in, WORD s per word, TAIL s after."""
    words = [{"text": w, "start": round(HEAD + WORD * i, 3), "end": round(HEAD + WORD * i + 0.2, 3)}
             for i, w in enumerate(text.split())]
    secs = HEAD + WORD * len(words) + TAIL
    return np.zeros(int(round(secs * K.SR)), dtype=np.float32), words


def spoken(n_words):
    return round(HEAD + WORD * n_words + TAIL, 3)


class _Synthetic(unittest.TestCase):
    """Kokoro replaced by synthetic audio, in a fresh folder."""

    def setUp(self):
        self.dir = Path(tempfile.mkdtemp(prefix="tts-pause-"))
        self._gen, self._export = K._gen_one, AudioSegment.export
        K._gen_one = fake_gen_one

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
        self.assertEqual(K.PAUSE_MS, 2500)

    def test_pause_at_segment_end_is_appended(self):
        r = self.gen("{Q} Can you guess the answer here? {PAUSE}")
        (s1,) = r["sentences"]
        self.assertAlmostEqual(r["cues"]["Q"], HEAD)
        self.assertAlmostEqual(r["cues"]["PAUSE"], s1["end"])
        self.assertAlmostEqual(r["duration"], s1["end"] + 2.5, places=2)

    def test_pause_mid_segment_shifts_later_sentences(self):
        r = self.gen("First we look at the picture carefully. What happens next? {PAUSE} "
                     "It doubles. {DOUBLE} Then it doubles again, every single time.")
        texts = [s["text"] for s in r["sentences"]]
        self.assertEqual(texts, ["First we look at the picture carefully.", "What happens next?",
                                 "It doubles. Then it doubles again, every single time."])
        zero, first, second = r["sentences"]
        self.assertAlmostEqual(first["start"], zero["end"] + 0.35)     # before the pause: the normal gap
        self.assertAlmostEqual(r["cues"]["PAUSE"], first["end"])
        self.assertAlmostEqual(second["start"], first["end"] + 2.5 + 0.35)
        # {DOUBLE} sits before "Then", the third word of the second sentence
        self.assertAlmostEqual(r["cues"]["DOUBLE"], second["start"] + HEAD + 2 * WORD)
        self.assertAlmostEqual(r["duration"], second["end"], places=2)

    def test_no_pause_unchanged(self):
        text = "Short one. Another short one. {X} And a final sentence that is long enough."
        r = self.gen(text)
        clean, _ = K._extract_cues(text)
        self.assertEqual([s["text"] for s in r["sentences"]], K._split_sentences(clean))
        gaps = [b["start"] - a["end"] for a, b in zip(r["sentences"], r["sentences"][1:])]
        self.assertTrue(all(abs(g - 0.35) < 1e-3 for g in gaps), gaps)
        self.assertNotIn("PAUSE", r["cues"])

    def test_cached_sentences_still_used(self):
        text = "What is two plus two? {PAUSE} It is four."
        first = self.gen(text)
        self.assertTrue((self.dir / "s1_seg1_s0.wav").exists())
        self.assertTrue((self.dir / "s1_seg1_s1.words.json").exists())

        def boom(*a, **k):
            raise AssertionError("cached sentence regenerated")
        K._gen_one = boom
        again = self.gen(text)
        self.assertEqual(json.dumps(first, sort_keys=True), json.dumps(again, sort_keys=True))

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
        self.assertAlmostEqual(b["start"] - a["end"], ob["start"] - oa["end"], places=2)   # 0.35 + 2.5 kept
        # cue times come from the ideal stretch, the audio from ffmpeg's: within a frame
        self.assertAlmostEqual(one["cues"]["PAUSE"], a["end"], delta=0.03)
        self.assertAlmostEqual(one["cues"]["REVEAL"], b["start"] + HEAD / f, delta=0.03)
        self.assertAlmostEqual(one["duration"], b["end"], places=2)
        (c,) = two["sentences"]
        self.assertAlmostEqual(two["cues"]["PAUSE"], c["end"], delta=0.03)
        self.assertAlmostEqual(two["duration"], c["end"] + K.PAUSE_MS / 1000, places=2)    # the trailing pause kept
        self.assertAlmostEqual(c["duration"], o_two["sentences"][0]["duration"] / f, delta=0.02)


if __name__ == "__main__":
    unittest.main(verbosity=2)
