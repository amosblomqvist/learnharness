"""validate_scenes.py on fixture scene files, run the way the app runs it:
    python <repo>/python/video_utils/validate_scenes.py <scene file> [--screenshots]
with cwd = the project's intermediate folder.

Run with the video env's Python (manim 0.22.1):
    python python/tests/test_validate_scenes.py
"""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

PY_ROOT = Path(__file__).resolve().parents[1]
sys.dont_write_bytecode = True                 # no __pycache__ under python/ (the repo's tests forbid it)
os.environ["PYTHONDONTWRITEBYTECODE"] = "1"     # ... nor from the validator / manim subprocesses
VALIDATOR = PY_ROOT / "video_utils" / "validate_scenes.py"

GAP = 0.5


def seg(dur, cues):
    return {"duration": dur, "file": "x", "cues": cues, "sentences": []}


def scene(segs):
    total = sum(s["duration"] for s in segs.values()) + GAP * (len(segs) - 1)
    return {"scene_duration": total, "scene_file": "x", "segments": segs}


DURATIONS = {
    "Scene1_Good": scene({"s1_seg1": seg(4.0, {"A": 0.5, "B": 2.5}), "s1_seg2": seg(3.0, {"C": 0.5, "PAUSE": 2.5})}),
    "Scene2_Late": scene({"s2_seg1": seg(4.0, {"A": 0.5, "B": 2.5})}),
    "Scene3_Overrun": scene({"s3_seg1": seg(3.0, {"A": 0.5})}),
    "Scene4_Missing": scene({"s4_seg1": seg(4.0, {"A": 0.5, "B": 2.5})}),
    "Scene5_Clear": scene({"s5_seg1": seg(6.0, {"A": 0.5, "B": 3.0})}),
    "Scene6_Legacy": scene({"s6_seg1": seg(3.0, {"A": 0.5})}),
    "Scene7_Foreign": scene({"s7_seg1": seg(3.0, {"A": 0.5})}),
    "Scene8_Layout": scene({"s8_seg1": seg(4.0, {"A": 0.5, "B": 2.5})}),
    "Scene9_Crash": scene({"s9_seg1": seg(3.0, {"A": 0.5})}),
    "Short1_Hook": scene({"sh_seg1": seg(2.0, {"A": 0.3, "B": 1.2})}),
}
DURATIONS["segments"] = {k: v["duration"] for sc in list(DURATIONS.values()) for k, v in sc["segments"].items()}
DURATIONS["meta"] = {"sentence_gap": 0.35, "segment_gap": GAP}
LEGEND = [{"name": "t", "color": "BLUE", "meaning": "time"}, {"name": "x", "color": "ORANGE", "meaning": "distance"}]


def header(durations, short=False):
    """coder.ts sceneHeader(), new form."""
    return "\n".join([
        "import sys, os",
        f"sys.path.insert(0, {json.dumps(str(PY_ROOT))})",
        "from pathlib import Path",
        "from video_utils.manim_helpers import *",
        "from video_utils.manim_helpers import make_sync_helpers",
        "from video_utils.beats import *",
        *(["vertical()"] if short else []),
        "",
        f"DURATIONS_FILE = Path({json.dumps(str(durations))})",
        "seg_dur, cue_t, until, sync, fill = make_sync_helpers(DURATIONS_FILE)",
        "use_durations(DURATIONS_FILE)",
        'LEGEND = load_legend(DURATIONS_FILE.with_name("legend.json"))',
        "",
        "",
    ])


GOOD = '''
class Scene1_Good(BeatScene):
    def construct(self):
        sq = Square(fill_color=BLUE, fill_opacity=1, stroke_width=0)
        lab = label(sq, "side")
        self.beat("s1_seg1", "A", Create(sq), FadeIn(lab))
        self.beat("s1_seg1", "B", VGroup(sq, lab).animate.shift(RIGHT * 3))
        self.end_segment("s1_seg1")
        f = place(CText("area", font_size=36, color=LEGEND["t"]), "ul")
        self.beat("s1_seg2", "C", Write(f))
        self.beat("s1_seg2", "PAUSE")
        self.end_segment("s1_seg2")


class Helpers_Plain(Scene):
    """Helper methods, class constants and super() calls survive the checking subclass."""
    SIZE = 1.5

    def setup(self):
        super().setup()
        self.made = 0

    def make(self):
        self.made += 1
        return Square(self.SIZE)

    def construct(self):
        self.play(FadeIn(self.make()))


class Legacy_Plain(Scene):
    def construct(self):
        t = Text("legacy", font_size=36)
        self.play(FadeIn(t))
        self.wait(0.5)
        self.play(FadeOut(Group(*self.mobjects)))
'''

BAD = '''
class Scene2_Late(BeatScene):
    def construct(self):
        sq = Square()
        self.beat("s2_seg1", "A", Create(sq), run_time=3.0)        # 0.3 -> 3.3
        self.beat("s2_seg1", "B", sq.animate.shift(UP), run_time=0.5)  # planned 2.3, starts 3.3
        self.end_segment("s2_seg1")


class Scene3_Overrun(BeatScene):
    def construct(self):
        sq = Square()
        self.beat("s3_seg1", "A", Create(sq))                       # 0.3 -> 1.8
        self.play(sq.animate.shift(UP), run_time=3.0)              # -> 4.8
        self.end_segment("s3_seg1")                                 # 1.8 s past 3.0


class Scene4_Missing(BeatScene):
    def construct(self):
        self.beat("s4_seg1", "A", Create(Square()))
        self.end_segment("s4_seg1")


class Scene5_Clear(BeatScene):
    def construct(self):
        self.beat("s5_seg1", "A", Create(Square()))                 # 0.3 -> 1.8
        self.play(FadeOut(Group(*self.mobjects)))                  # empty at 2.8
        c = Circle()
        self.beat("s5_seg1", "B", Create(c))                        # 2.8 -> 4.3
        self.hold_until(5.2)
        self.play(FadeOut(c), run_time=0.5)                        # empty at 5.7: the scene's last second


class Scene6_Legacy(Scene):
    def construct(self):
        e = 0
        t = Text("old style", font_size=36)
        self.play(FadeIn(t)); e += 1
        e = sync(self, "s6_seg1", "A", e)
        fill(self, seg_dur("s6_seg1"), e)


class Scene7_Foreign(BeatScene):
    def construct(self):
        self.beat("s7_seg1", "A", Create(Square()))
        self.beat("s1_seg1", "A", Create(Circle()))
        self.end_segment("s7_seg1")


class Scene8_Layout(BeatScene):
    def construct(self):
        a = Text("Hello world", font_size=36)
        b = Text("Hello", font_size=36).shift(DOWN * 0.15)
        self.beat("s8_seg1", "A", FadeIn(a), FadeIn(b))
        box = Rectangle(width=1.0, height=0.8).move_to(LEFT * 4)
        words = Text("a long label", font_size=36).move_to(box)
        self.beat("s8_seg1", "B", Create(box), FadeIn(words))
        self.end_segment("s8_seg1")


class Scene9_Crash(BeatScene):
    def construct(self):
        self.beat("s9_seg1", "NOPE", Create(Square()))


class ZoomOK(BeatMovingScene):
    def construct(self):
        self.play(self.camera.frame.animate.set(width=config.frame_width * 2))
        self.play(FadeIn(Square(1).move_to(RIGHT * 9)), FadeIn(Text("far", font_size=60).move_to(LEFT * 9 + UP * 4)))
        self.wait(0.5)


class ZoomOOB(BeatMovingScene):
    def construct(self):
        self.play(FadeIn(Square(1).move_to(RIGHT * 9)))             # default frame: out of bounds
        self.play(FadeOut(self.mobjects[-1]))
        self.play(self.camera.frame.animate.set(width=config.frame_width * 2).move_to(UP))
        self.play(FadeIn(Circle(0.5).move_to(RIGHT * 20)))          # outside the zoomed frame too
'''

SHORT = '''
class Short1_Hook(BeatScene):
    def construct(self):
        q = place(CText("how far?", font_size=48), "upper")
        self.beat("sh_seg1", "A", Write(q))
        self.beat("sh_seg1", "B", q.animate.set_color(YELLOW))
        self.end_segment("sh_seg1")
        self.pace_seen = self.pace()
'''


def blocks(stdout):
    """{scene: [issue lines]} from the validator's report."""
    out, cur = {}, None
    for line in stdout.splitlines():
        m = re.match(r"\s+Checking: (\S+)", line)
        if m:
            cur = m.group(1)
            out[cur] = []
        elif cur and (re.match(r"    \[", line) or line.strip().startswith("CRASH:")):
            out[cur].append(line.strip())
    return out


class ValidatorTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = Path(tempfile.mkdtemp(prefix="validate-test-"))
        cls.inter = cls.tmp / "intermediate"
        audio = cls.inter / "audio" / "video_fix"
        audio.mkdir(parents=True)
        (cls.inter / "src").mkdir()
        cls.durations = audio / "durations.json"
        cls.durations.write_text(json.dumps(DURATIONS, indent=1))
        (audio / "legend.json").write_text(json.dumps(LEGEND))
        cls.files = {}
        for stem, body, short in (("video_good", GOOD, False), ("video_bad", BAD, False), ("video_short", SHORT, True)):
            f = cls.inter / "src" / f"{stem}.py"
            f.write_text(header(cls.durations, short) + body)
            cls.files[stem] = f
        cls.runs = {}

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def validate(self, stem, *extra):
        key = (stem, extra)
        if key not in self.runs:
            r = subprocess.run([sys.executable, str(VALIDATOR), str(self.files[stem]), *extra],
                               cwd=str(self.inter), capture_output=True, text=True, timeout=900)
            self.runs[key] = r
        return self.runs[key]

    def total(self, r):
        m = re.search(r"TOTAL:\s*(\d+)\s+issues across (\d+) scenes", r.stdout)
        self.assertIsNotNone(m, r.stdout[-3000:] + r.stderr[-3000:])
        return int(m.group(1)), int(m.group(2))

    def test_good_file_is_clean(self):
        r = self.validate("video_good")
        self.assertEqual(self.total(r), (0, 3), r.stdout[-4000:])
        self.assertEqual(r.returncode, 0)

    def test_short_file_is_clean(self):
        r = self.validate("video_short")
        self.assertEqual(self.total(r), (0, 1), r.stdout[-4000:])

    def test_bad_file_tags(self):
        r = self.validate("video_bad")
        b = blocks(r.stdout)
        self.assertEqual(r.returncode, 1)
        self.assertEqual(b["Scene2_Late"], ["[SYNC-LATE] s2_seg1 {B}: starts 0.80 s after its cue"])
        self.assertEqual(b["Scene3_Overrun"], ["[SYNC-OVERRUN] s3_seg1: runs 1.80 s past its narration"])
        self.assertEqual(b["Scene4_Missing"], ["[SYNC-MISSING] s4_seg1 {B}: no beat"])
        self.assertEqual(b["Scene5_Clear"],
                         ["[CLEAR] Scene5_Clear at 2.8 s: the screen was emptied mid-scene; keep the scene's visual"])
        self.assertEqual(b["Scene6_Legacy"],
                         ["[SYNC-NONE] Scene6_Legacy: not a BeatScene; fire every cue with self.beat()"])
        self.assertEqual(b["Scene7_Foreign"],
                         ["[SYNC-SCENE] Scene7_Foreign fires s1_seg1, which belongs to Scene1_Good"])
        self.assertEqual(b["Scene9_Crash"], ["CRASH: unknown cue 'NOPE' in s9_seg1; its cues: A"])
        self.assertEqual(b["ZoomOK"], [])
        oob = b["ZoomOOB"]
        self.assertEqual(len(oob), 2, oob)
        self.assertTrue(all(line.startswith("[OOB]") for line in oob), oob)
        self.assertIn("Square@(9.0,0.0)", oob[0])
        self.assertIn("Circle@(20.0,0.0)", oob[1])
        n = sum(len(v) for v in b.values())
        self.assertEqual(self.total(r), (n, len(b)))

    def test_layout_lines_name_zones_and_moves(self):
        lines = blocks(self.validate("video_bad").stdout)["Scene8_Layout"]
        overlap = [l for l in lines if l.startswith("[OVERLAP")]
        self.assertEqual(len(overlap), 1, lines)            # once, not once per snapshot
        m = re.fullmatch(r'\[OVERLAP \d+%\] after_play_\d+: Text\("Hello world"\) \(stage\) <-> '
                         r'Text\("Hello"\) \(stage\); move Text\("Hello"\) (down|up|left|right) (\d+\.\d\d)', overlap[0])
        self.assertIsNotNone(m, overlap[0])
        self.assertEqual(m.group(1), "down")
        overflow = [l for l in lines if l.startswith("[TEXT-OVERFLOW")]
        self.assertEqual(len(overflow), 1, lines)
        self.assertRegex(overflow[0], r'\[TEXT-OVERFLOW\] after_play_\d+: Text\("a long label"\) \(left\) overflows '
                                      r'container Rectangle@\(-4\.0,0\.0\) \(left\) horizontally by \d+\.\d\d units; '
                                      r'shrink it to \d+% or grow the container')
        self.assertEqual(len(lines), 2, lines)

    def test_screenshots_and_frames_json(self):
        r = self.validate("video_good", "--screenshots")
        self.assertEqual(r.returncode, 0, r.stderr[-3000:])
        review = self.inter / "review" / "video_good"
        pngs = sorted(p.name for p in review.glob("*.png"))
        self.assertEqual(pngs, ["Legacy_Plain_seg_01.png", "Scene1_Good_s1_seg1_001.png",
                                "Scene1_Good_s1_seg1_002.png", "Scene1_Good_s1_seg2_003.png",
                                "Scene1_Good_s1_seg2_004.png"])
        frames = json.loads((review / "frames.json").read_text())
        self.assertEqual(frames, {"frames": [
            {"file": "Scene1_Good_s1_seg1_001.png", "scene": "Scene1_Good", "seg": "s1_seg1", "cue": "A", "from": 0.3, "to": 2.3},
            {"file": "Scene1_Good_s1_seg1_002.png", "scene": "Scene1_Good", "seg": "s1_seg1", "cue": "B", "from": 2.3, "to": 4.5},
            {"file": "Scene1_Good_s1_seg2_003.png", "scene": "Scene1_Good", "seg": "s1_seg2", "cue": "C", "from": 4.8, "to": 6.8},
            {"file": "Scene1_Good_s1_seg2_004.png", "scene": "Scene1_Good", "seg": "s1_seg2", "cue": "PAUSE", "from": 6.8, "to": 7.5},
        ]})
        from PIL import Image
        import numpy as np
        a = np.asarray(Image.open(review / "Scene1_Good_s1_seg1_001.png").convert("RGB")).astype(int)
        h, w = a.shape[:2]
        self.assertLess(abs(a[h // 2, w // 2] - np.array([0x58, 0xC4, 0xDD])).max(), 10)   # the BLUE square
        b2 = np.asarray(Image.open(review / "Scene1_Good_s1_seg1_002.png").convert("RGB")).astype(int)
        self.assertGreater(abs(b2[h // 2, w // 2] - np.array([0x58, 0xC4, 0xDD])).max(), 50)  # moved right
        legacy = np.asarray(Image.open(review / "Legacy_Plain_seg_01.png").convert("RGB"))
        self.assertGreater(int(legacy.max()), 200)          # the text, not a blank frame


class InProcessTest(unittest.TestCase):
    """Helpers of the validator itself."""

    @classmethod
    def setUpClass(cls):
        sys.path.insert(0, str(PY_ROOT / "video_utils"))
        sys.path.insert(0, str(PY_ROOT))
        import validate_scenes
        cls.v = validate_scenes

    def test_separating_move(self):
        v = self.v
        a = (-1.0, -0.5, 1.0, 0.5)              # x0, y0, x1, y1
        b = (0.5, -0.3, 1.5, 0.3)
        dist, way = v._separating_move(b, a, None)
        self.assertEqual(way, "right")
        self.assertAlmostEqual(dist, 1.0 - 0.5 + 0.1)
        # at the right edge, moving right would leave the safe bounds: the next-smallest move wins
        a = (5.0, -0.5, 6.4, 0.5)
        b = (6.0, -0.2, 6.4, 0.2)
        dist, way = v._separating_move(b, a, None)
        self.assertNotEqual(way, "right")

    def test_safe_box_follows_the_camera(self):
        v = self.v
        from manim import config
        fb = (1.0, 2.0, config.frame_width * 2, config.frame_height * 2)
        x0, x1, y0, y1 = v.safe_box(fb)
        self.assertAlmostEqual(x1, 1.0 + 6.5 * 2)
        self.assertAlmostEqual(y0, 2.0 - 3.5 * 2)
        self.assertFalse(v.is_oob((8.0, 0.0, 10.0, 1.0), fb))
        self.assertTrue(v.is_oob((8.0, 0.0, 10.0, 1.0), None))


if __name__ == "__main__":
    unittest.main(verbosity=2)
