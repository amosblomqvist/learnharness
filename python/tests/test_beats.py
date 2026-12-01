"""video_utils.beats: timing, zones, colours, idioms and screenshot capture.

Run with the video env's Python (manim 0.22.1), from anywhere:
    python python/tests/test_beats.py
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

PY_ROOT = Path(__file__).resolve().parents[1]
sys.dont_write_bytecode = True                 # no __pycache__ under python/ (the repo's tests forbid it)
os.environ["PYTHONDONTWRITEBYTECODE"] = "1"     # ... nor from the validator / manim subprocesses
sys.path.insert(0, str(PY_ROOT))

import numpy as np  # noqa: E402
from manim import *  # noqa: E402,F401
from manim import config  # noqa: E402

import video_utils.manim_helpers as mh  # noqa: E402
from video_utils.manim_helpers import *  # noqa: E402,F401
from video_utils.beats import *  # noqa: E402,F401
import video_utils.beats as B  # noqa: E402

GAP = 0.5
DURATIONS = {
    "Scene1_A": {"scene_duration": 7.5, "scene_file": "x", "segments": {
        "s1_seg1": {"duration": 4.0, "file": "x", "cues": {"A": 0.5, "B": 2.5}, "sentences": [
            {"text": "One two three. Two again two.", "start": 0.0, "end": 3.0, "duration": 3.0, "words": [
                {"text": "One", "start": 0.06, "end": 0.3}, {"text": "two", "start": 0.4, "end": 0.7},
                {"text": "three", "start": 0.8, "end": 1.2}, {"text": "Two", "start": 1.5, "end": 1.8},
                {"text": "again", "start": 1.9, "end": 2.2}, {"text": "two.", "start": 2.3, "end": 2.6}]}]},
        "s1_seg2": {"duration": 3.0, "file": "x", "cues": {"C": 0.5, "PAUSE": 2.5}, "sentences": []}}},
    "Scene2_B": {"scene_duration": 2.0, "scene_file": "x", "segments": {
        "s2_seg1": {"duration": 2.0, "file": "x", "cues": {"D": 0.1}, "sentences": []}}},
    "segments": {"s1_seg1": 4.0, "s1_seg2": 3.0, "s2_seg1": 2.0},
    "meta": {"sentence_gap": 0.35, "segment_gap": GAP},
}

_TMP = None


def setUpModule():
    global _TMP
    _TMP = tempfile.mkdtemp(prefix="beats-test-")
    os.chdir(_TMP)                    # Manim's media folder lands here, not in the repo
    config.write_to_movie = False
    config.quality = "low_quality"
    p = Path(_TMP) / "durations.json"
    p.write_text(json.dumps(DURATIONS))
    use_durations(p)


def tearDownModule():
    os.chdir(str(PY_ROOT))
    shutil.rmtree(_TMP, ignore_errors=True)


def run(cls):
    scene = cls(skip_animations=True)
    scene.render()
    return scene


def entries(scene, kind=None):
    return [e for e in scene._sync if kind is None or e["kind"] == kind]


class ColourTest(unittest.TestCase):
    def test_palette_values(self):
        want = {"BLUE": "#58C4DD", "TEAL": "#5CD0B3", "GREEN": "#83C167", "YELLOW": "#FFFF00",
                "RED": "#FC6255", "PINK": "#D147BD", "ORANGE": "#FF862F", "PURPLE": "#9A72AC"}
        for name, hexv in want.items():
            c = getattr(B, name)
            self.assertIsInstance(c, ManimColor)
            self.assertEqual(c.to_hex().upper(), hexv)
            self.assertEqual(PALETTE[name], c)
        self.assertEqual(HIGHLIGHT, B.YELLOW)
        self.assertEqual(LEGEND_COLORS, ("BLUE", "TEAL", "GREEN", "RED", "PINK", "ORANGE", "PURPLE"))
        self.assertNotIn("YELLOW", LEGEND_COLORS)

    def test_beats_names_win_over_manim_helpers(self):
        ns = {}
        exec("from video_utils.manim_helpers import *\nfrom video_utils.beats import *", ns)
        self.assertEqual(ns["TEAL"].to_hex().upper(), "#5CD0B3")
        self.assertEqual(ns["YELLOW"].to_hex().upper(), "#FFFF00")
        for old in ("ACCENT", "ACCENT2", "SOFT_WHITE", "DIMMED", "CAT_BLUE", "GOLD", "make_sync_helpers", "CText"):
            self.assertIn(old, ns)

    def test_load_legend(self):
        d = Path(_TMP)
        (d / "legend.json").write_text(json.dumps([
            {"name": "t", "color": "BLUE", "meaning": "time"},
            {"name": "x", "color": "orange", "meaning": "distance"},
            {"name": "hl", "color": "YELLOW", "meaning": "not a legend colour"},
            {"name": "odd", "color": "MAUVE", "meaning": "unknown"}]))
        leg = load_legend(d / "legend.json")
        self.assertEqual(leg["t"], B.BLUE)
        self.assertEqual(leg["x"], B.ORANGE)
        self.assertEqual(leg["hl"].to_hex().upper(), "#FFFFFF")
        self.assertEqual(leg["odd"].to_hex().upper(), "#FFFFFF")
        with self.assertRaises(KeyError) as cm:
            leg["nope"]
        self.assertIn("'t'", str(cm.exception))
        self.assertEqual(load_legend(d / "missing.json"), {})
        (d / "bad.json").write_text("{not json")
        self.assertEqual(load_legend(d / "bad.json"), {})


class TimingTest(unittest.TestCase):
    def test_on_time_beats_and_segment_gap(self):
        class Scene1_A(BeatScene):
            def construct(self):
                sq = Square()
                self.beat("s1_seg1", "A", Create(sq))
                self.beat("s1_seg1", "B", sq.animate.shift(RIGHT))
                self.end_segment("s1_seg1")
                self.t_after_end = self.renderer.time
                self.beat("s1_seg2", "C", sq.animate.shift(LEFT))
                self.beat("s1_seg2", "PAUSE")                    # hold marker
                self.t_after_pause = self.renderer.time
                self.end_segment("s1_seg2")

        s = run(Scene1_A)
        beats = entries(s, "beat")
        self.assertEqual([(e["seg"], e["cue"]) for e in beats],
                         [("s1_seg1", "A"), ("s1_seg1", "B"), ("s1_seg2", "C"), ("s1_seg2", "PAUSE")])
        self.assertAlmostEqual(beats[0]["start"], 0.5 - LEAD)
        self.assertAlmostEqual(beats[1]["start"], 2.5 - LEAD)
        self.assertAlmostEqual(s.t_after_end, 4.0 + GAP)           # held to where s1_seg2 starts
        self.assertAlmostEqual(beats[2]["start"], 4.0 + GAP + 0.5 - LEAD)
        self.assertAlmostEqual(beats[3]["start"], 4.0 + GAP + 2.5 - LEAD)
        self.assertAlmostEqual(beats[3]["end"], beats[3]["start"])  # nothing played
        self.assertAlmostEqual(s.t_after_pause, beats[3]["start"])
        self.assertAlmostEqual(s.renderer.time, 7.5)               # the scene's end
        self.assertFalse(any(e.get("late") or e.get("overrun") for e in s._sync))
        self.assertEqual(s.beat_scene(), "Scene1_A")

    def test_default_run_time_is_pace_and_explicit_kept(self):
        class Scene1_A(BeatScene):
            def construct(self):
                a, b = Square(), Circle()
                self.beat("s1_seg1", "A", FadeIn(a))                  # Manim's 1 s default -> pace()
                self.e1 = self.renderer.time
                self.beat("s1_seg1", "B", FadeIn(b, run_time=0.6))   # its own length is kept
                self.e2 = self.renderer.time
                self.beat("s1_seg2", "C", FadeOut(a), run_time=2.0)  # run_time= sets every animation
                self.e3 = self.renderer.time

        s = run(Scene1_A)
        self.assertAlmostEqual(s.e1, 0.3 + 1.5)
        self.assertAlmostEqual(s.e2, 2.3 + 0.6)
        self.assertAlmostEqual(s.e3, 4.8 + 2.0)

    def test_late_beat_and_overrun_are_logged(self):
        class Scene1_A(BeatScene):
            def construct(self):
                sq = Square()
                self.beat("s1_seg1", "A", Create(sq), run_time=3.0)   # runs to 3.3: B (2.3) is late
                self.beat("s1_seg1", "B", sq.animate.shift(UP))       # 3.3 -> 4.8
                self.end_segment("s1_seg1")                           # 0.8 s past 4.0

        s = run(Scene1_A)
        b = entries(s, "beat")[1]
        self.assertTrue(b["late"])
        self.assertAlmostEqual(b["start"], 3.3)
        self.assertAlmostEqual(b["delay"], 1.0)
        end = entries(s, "end")[0]
        self.assertTrue(end["overrun"])
        self.assertAlmostEqual(end["over"], 0.8)
        self.assertAlmostEqual(s.renderer.time, 4.8)                 # never holds backwards

    def test_small_delay_within_tolerance(self):
        class Scene1_A(BeatScene):
            def construct(self):
                sq = Square()
                self.beat("s1_seg1", "A", Create(sq), run_time=2.25)  # ends 2.55; B planned 2.3
                self.beat("s1_seg1", "B", sq.animate.shift(UP), run_time=1.0)
                self.end_segment("s1_seg1")                           # 3.55: before 4.0

        s = run(Scene1_A)
        b = entries(s, "beat")[1]
        self.assertAlmostEqual(b["delay"], 0.25)
        self.assertFalse(b["late"])

    def test_flow_ends_where_the_beat_starts(self):
        class Scene1_A(BeatScene):
            def construct(self):
                t = ValueTracker(0)
                dot = always_redraw(lambda: Dot(RIGHT * t.get_value()))
                self.add(dot)
                self.beat("s1_seg1", "A", FadeIn(Square()))           # 0.3 -> 1.8
                self.flow("s1_seg1", "B", sweep(t, 3))                # 1.8 -> 2.3 (B - LEAD)
                self.t_val = t.get_value()
                self.beat("s1_seg1", "B", Create(Circle()))           # exactly on time
                self.flow("s1_seg2", "C", t.animate.set_value(0))     # long: until 4.8
                self.flow("s1_seg2", "PAUSE", t.animate.set_value(1)) # 4.8 -> 6.8

        s = run(Scene1_A)
        flows = entries(s, "flow")
        self.assertAlmostEqual(flows[0]["start"], 1.8)
        self.assertAlmostEqual(flows[0]["end"], 2.5 - LEAD)
        self.assertAlmostEqual(s.t_val, 3)
        self.assertEqual(entries(s, "beat")[1]["delay"], 0.0)
        self.assertAlmostEqual(flows[1]["end"], 4.0 + GAP + 0.5 - LEAD)
        self.assertAlmostEqual(flows[2]["end"], 4.0 + GAP + 2.5 - LEAD)
        self.assertFalse(any(f["late"] for f in flows))

    def test_flow_clamps_and_logs_late(self):
        class Scene1_A(BeatScene):
            def construct(self):
                t = ValueTracker(0)
                self.add(t)
                self.wait(2.5)                                         # past B - LEAD already
                self.flow("s1_seg1", "B", sweep(t, 1))                # clamped to 0.3 s: ends 2.8

        s = run(Scene1_A)
        f = entries(s, "flow")[0]
        self.assertAlmostEqual(f["end"] - f["start"], B.FLOW_MIN)
        self.assertAlmostEqual(f["delay"], 0.5)
        self.assertTrue(f["late"])

    def test_sweep_is_linear(self):
        t = ValueTracker(0)
        a = sweep(t, 5)
        self.assertIs(a.rate_func, linear)
        self.assertEqual(sweep(t, 5, run_time=2).run_time, 2)

    def test_hold_until(self):
        class Scene1_A(BeatScene):
            def construct(self):
                self.hold_until(1.25)
                self.a = self.renderer.time
                self.hold_until(0.5)                                   # past: nothing
                self.b = self.renderer.time
                self.hold_until(self.word_time("s1_seg1", "three"))
                self.c = self.renderer.time

        s = run(Scene1_A)
        self.assertAlmostEqual(s.a, 1.25)
        self.assertAlmostEqual(s.b, 1.25)
        self.assertAlmostEqual(s.c, 1.25)                              # "three" (0.8) is past

    def test_cue_and_word_times(self):
        class Scene1_A(BeatScene):
            def construct(self):
                pass

        s = Scene1_A(skip_animations=True)
        self.assertAlmostEqual(s.cue_time("s1_seg2", "C"), 4.0 + GAP + 0.5)
        self.assertAlmostEqual(s.word_time("s1_seg1", "two"), 0.4)
        self.assertAlmostEqual(s.word_time("s1_seg1", "two", nth=2), 1.5)
        self.assertAlmostEqual(s.word_time("s1_seg1", "Two again"), 1.5)
        self.assertAlmostEqual(s.word_time("s1_seg1", "two", nth=3), 2.3)  # punctuation ignored
        with self.assertRaises(BeatError) as cm:
            s.word_time("s1_seg1", "two", nth=4)
        self.assertIn("3 time(s)", str(cm.exception))
        with self.assertRaises(BeatError) as cm:
            s.word_time("s1_seg1", "four")
        self.assertIn("One two three", str(cm.exception))

    def test_unknown_names_raise_with_the_valid_ones(self):
        class Scene1_A(BeatScene):
            def construct(self):
                self.beat("s1_seg1", "NOPE", Create(Square()))

        with self.assertRaises(BeatError) as cm:
            run(Scene1_A)
        self.assertIn("unknown cue 'NOPE' in s1_seg1; its cues: A, B", str(cm.exception))

        class Scene1_A(BeatScene):  # noqa: F811
            def construct(self):
                self.beat("s9_seg1", "A", Create(Square()))

        with self.assertRaises(BeatError) as cm:
            run(Scene1_A)
        self.assertIn("unknown segment 's9_seg1'; Scene1_A's segments: s1_seg1, s1_seg2", str(cm.exception))

    def test_foreign_segment_is_logged_not_timed(self):
        class Scene1_A(BeatScene):
            def construct(self):
                self.beat("s1_seg1", "A", Create(Square()))
                self.beat("s2_seg1", "D", Create(Circle()))

        s = run(Scene1_A)
        e = entries(s, "beat")[1]
        self.assertTrue(e["foreign"])
        self.assertEqual(e["scene"], "Scene2_B")
        self.assertFalse(e["late"])

    def test_scene_from_first_segment_when_name_differs(self):
        class SomethingElse(BeatScene):
            def construct(self):
                self.beat("s2_seg1", "D", Create(Circle()))
                self.beat("s1_seg1", "A", Create(Square()))

        s = run(SomethingElse)
        self.assertEqual(s.beat_scene(), "Scene2_B")
        self.assertFalse(entries(s, "beat")[0]["foreign"])
        self.assertTrue(entries(s, "beat")[1]["foreign"])

    def test_pace_follows_the_profile(self):
        class Scene1_A(BeatScene):
            def construct(self):
                pass

        s = Scene1_A(skip_animations=True)
        self.assertEqual(s.pace(), 1.5)
        old = mh.PROFILE["name"]
        try:
            mh.PROFILE["name"] = "vertical"
            self.assertEqual(s.pace(), 0.8)
        finally:
            mh.PROFILE["name"] = old

    def test_moving_and_3d_variants(self):
        class Scene1_A(BeatMovingScene):
            def construct(self):
                self.beat("s1_seg1", "A", self.camera.frame.animate.set(width=config.frame_width * 2))
                self.end_segment("s1_seg1")

        s = run(Scene1_A)
        self.assertAlmostEqual(s.camera.frame.width, config.frame_width * 2)
        self.assertAlmostEqual(s.renderer.time, 4.5)

        class Scene2_B(BeatThreeDScene):
            def construct(self):
                self.beat("s2_seg1", "D", Create(Cube()))
                self.end_segment("s2_seg1")

        s = run(Scene2_B)
        self.assertAlmostEqual(s.renderer.time, 2.0)
        self.assertTrue(issubclass(BeatThreeDScene, ThreeDScene))
        # the validator subclasses the first Scene-subclass base: it must be the Beat* class
        bases = [b for b in Scene2_B.__mro__ if issubclass(b, Scene) and b is not Scene2_B]
        self.assertIs(bases[0], BeatThreeDScene)


class ZoneTest(unittest.TestCase):
    def test_zone_table(self):
        self.assertEqual(tuple(zone("stage")), (-6.5, 6.5, -2.8, 2.0))
        self.assertEqual(tuple(zone("left")), (-6.5, -0.25, -2.8, 2.0))
        self.assertEqual(tuple(zone("ur")), (4.4, 6.5, 1.4, 3.5))
        with self.assertRaises(BeatError):
            zone("upper")                                            # shorts only
        old = mh.PROFILE["name"]
        try:
            mh.PROFILE["name"] = "vertical"
            self.assertEqual(tuple(zone("upper")), (-4.1, 3.6, 0.0, 3.7))
            self.assertEqual(tuple(zone("top")), (-4.1, 3.6, 3.9, 5.76))
            self.assertEqual(zone_of((0, -1, 0)), "lower")
        finally:
            mh.PROFILE["name"] = old

    def test_zone_of(self):
        self.assertEqual(zone_of((0, 0, 0)), "stage")
        self.assertEqual(zone_of((-3, 0, 0)), "left")
        self.assertEqual(zone_of((-3, -2.2, 0)), "bottom")
        self.assertEqual(zone_of((-5.5, 2.5, 0)), "ul")
        self.assertEqual(zone_of((0, 3, 0)), "top")
        self.assertIsNone(zone_of((0, -3.4, 0)))                    # the caption band
        self.assertEqual(zone_of(Square(0.2).move_to(RIGHT * 3)), "right")

    def test_place_shrinks_never_enlarges(self):
        big = Rectangle(width=10, height=1)
        place(big, "ul")
        b = zone("ul")
        self.assertAlmostEqual(big.width, b.width - 0.3)
        self.assertTrue(np.allclose(big.get_center(), b.center))
        small = Square(0.5)
        place(small, "stage")
        self.assertAlmostEqual(small.width, 0.5)

    def test_place_align(self):
        m = Square(0.5)
        place(m, "stage", align=UL)
        self.assertAlmostEqual(m.get_left()[0], -6.5 + 0.15)
        self.assertAlmostEqual(m.get_top()[1], 2.0 - 0.15)
        place(m, "right", align=DOWN, buff=0.2)
        self.assertAlmostEqual(m.get_bottom()[1], -2.8 + 0.2)
        self.assertAlmostEqual(m.get_center()[0], (0.25 + 6.5) / 2)


class IdiomTest(unittest.TestCase):
    def test_highlight(self):
        r = highlight(Square())
        self.assertIsInstance(r, SurroundingRectangle)
        self.assertEqual(r.get_stroke_color().to_hex().upper(), "#FFFF00")
        self.assertEqual(r.get_stroke_width(), 2)

    def test_link_and_rearrange(self):
        a, b = CText("a + b", font_size=36), CText("b + a", font_size=36)
        ln = link(a, b)
        self.assertIsInstance(ln, TransformFromCopy)
        self.assertAlmostEqual(ln.path_arc, -45 * DEGREES)
        ra = rearrange(a, b)
        self.assertIsInstance(ra, TransformMatchingShapes)          # MathTex would get TransformMatchingTex
        self.assertAlmostEqual(ra.animations[0].path_arc, 45 * DEGREES)

    @unittest.skipUnless(shutil.which("latex", path=os.pathsep.join([
        str(PY_ROOT.parent / "runtime" / "tex" / "bin" / "universal-darwin"), os.environ.get("PATH", "")])),
        "no LaTeX (the app's runtime/tex or PATH)")
    def test_rearrange_mathtex(self):
        tex_bin = str(PY_ROOT.parent / "runtime" / "tex" / "bin" / "universal-darwin")
        old_path = os.environ.get("PATH", "")
        os.environ["PATH"] = tex_bin + os.pathsep + old_path
        try:
            a, b = MathTex("a", "+", "b"), MathTex("b", "+", "a")
            ra = rearrange(a, b)
            self.assertIsInstance(ra, TransformMatchingTex)
            self.assertAlmostEqual(ra.animations[0].path_arc, 45 * DEGREES)
            hd = header_to(MathTex("x"), MathTex("x", "^2"))
            self.assertIsInstance(hd, TransformMatchingTex)
            self.assertIs(hd.animations[0].rate_func, smooth)
        finally:
            os.environ["PATH"] = old_path

    def test_label_and_backstroke(self):
        sq = Square()
        lb = label(sq, "side", direction=UP)
        self.assertGreater(lb.get_bottom()[1], sq.get_top()[1])
        glyph = lb.family_members_with_points()[0]
        self.assertEqual(glyph.get_stroke_width(background=True), 5)
        self.assertEqual(glyph.get_stroke_color(background=True).to_hex().upper(), "#000000")

    def test_park_result(self):
        m = Rectangle(width=1.2, height=0.6)

        class Scene1_A(BeatScene):
            def construct(self):
                self.add(m)
                self.beat("s1_seg1", "A", park_result(m))

        run(Scene1_A)
        b = zone("ul")
        self.assertAlmostEqual(m.width, 1.2 * 0.7)
        self.assertAlmostEqual(m.get_left()[0], b.x0 + 0.15)
        self.assertAlmostEqual(m.get_top()[1], b.y1 + -0.15)

    def test_focus_and_unfocus(self):
        a = Square(fill_opacity=1)
        b = Circle(fill_opacity=0.5)
        g = VGroup(Triangle(fill_opacity=1), Dot())
        kept_in_group = g[1]

        class Scene1_A(BeatScene):
            def construct(self):
                self.add(a, b, g)
                self.beat("s1_seg1", "A", focus(self, a, kept_in_group))
                self.during = (a.get_fill_opacity(), b.get_fill_opacity(), g[0].get_fill_opacity(),
                               kept_in_group.get_fill_opacity())
                self.beat("s1_seg1", "B", unfocus(self))

        s = run(Scene1_A)
        self.assertAlmostEqual(s.during[0], 1.0)
        self.assertAlmostEqual(s.during[1], 0.1)                   # 0.5 * 0.2
        self.assertAlmostEqual(s.during[2], 0.2)
        self.assertAlmostEqual(s.during[3], 1.0)                   # kept inside a dimmed group
        self.assertAlmostEqual(b.get_fill_opacity(), 0.5)
        self.assertAlmostEqual(g[0].get_fill_opacity(), 1.0)


class ScreenshotTest(unittest.TestCase):
    def test_pixel_array_is_stale_after_add_but_grab_is_not(self):
        """Why _grab redraws: under skip_animations camera.pixel_array holds the last picture a
        play()/wait() drew, so it misses self.add/remove; update_frame with the static image
        cleared draws what is on screen now."""
        def red(a):
            return float(((a[..., 0] > 200) & (a[..., 1] < 120)).mean())

        res = {}

        class Scene1_A(BeatScene):
            def construct(self):
                sq = Square(side_length=3, fill_color=PURE_RED, fill_opacity=1, stroke_width=0)
                self.play(FadeIn(sq))
                res["play_pixel_array"] = red(self.camera.pixel_array)
                self.wait(0.5)                                       # a static wait keeps static_image set
                self.remove(sq)
                res["removed_pixel_array"] = red(self.camera.pixel_array)
                r = self.renderer
                r.update_frame(self, ignore_skipping=True)          # without clearing static_image
                res["removed_update_frame_static"] = red(r.get_frame())
                res["removed_grab"] = red(self._grab())
                self.add(sq)
                res["added_pixel_array"] = red(self.camera.pixel_array)
                res["added_grab"] = red(self._grab())

        run(Scene1_A)
        self.assertGreater(res["play_pixel_array"], 0.05)          # right after a play()
        self.assertGreater(res["removed_pixel_array"], 0.05)       # stale: the square is gone
        self.assertGreater(res["removed_update_frame_static"], 0.05)  # ghost from the static image
        self.assertEqual(res["removed_grab"], 0.0)
        self.assertEqual(res["added_pixel_array"], 0.0)            # stale: misses the re-added square
        self.assertGreater(res["added_grab"], 0.05)

    def test_frames_cover_each_beat(self):
        shots_dir = Path(_TMP) / "shots"
        B._STATE["shots"] = {"dir": shots_dir, "frames": []}
        try:
            class Scene1_A(BeatScene):
                def construct(self):
                    sq = Square(fill_color=PURE_BLUE, fill_opacity=1)
                    self.beat("s1_seg1", "A", FadeIn(sq))
                    self.beat("s1_seg1", "B", sq.animate.shift(RIGHT * 3))
                    self.end_segment("s1_seg1")
                    self.beat("s1_seg2", "C", sq.animate.shift(LEFT * 3))
                    self.beat("s1_seg2", "PAUSE")
                    self.wait(0.5)
                    # no end_segment: tear_down takes the last frame

            run(Scene1_A)
            frames = B._STATE["shots"]["frames"]
        finally:
            B._STATE["shots"] = None
        self.assertEqual([f["file"] for f in frames], [
            "Scene1_A_s1_seg1_001.png", "Scene1_A_s1_seg1_002.png",
            "Scene1_A_s1_seg2_003.png", "Scene1_A_s1_seg2_004.png"])
        self.assertEqual([(f["seg"], f["cue"]) for f in frames],
                         [("s1_seg1", "A"), ("s1_seg1", "B"), ("s1_seg2", "C"), ("s1_seg2", "PAUSE")])
        spans = [(f["from"], f["to"]) for f in frames]
        self.assertEqual(spans, [(0.3, 2.3), (2.3, 4.5), (4.8, 6.8), (6.8, 7.3)])
        from PIL import Image
        a1 = np.asarray(Image.open(shots_dir / frames[0]["file"]))
        a2 = np.asarray(Image.open(shots_dir / frames[1]["file"]))
        h, w = a1.shape[:2]
        blue = lambda px: px[2] > 200 and px[0] < 80  # noqa: E731
        self.assertTrue(blue(a1[h // 2, w // 2]))                   # resting frame of A: centred
        self.assertFalse(blue(a2[h // 2, w // 2]))                  # B moved it right
        self.assertTrue(blue(a2[h // 2, int(w * (0.5 + 3 / config.frame_width))]))


class HelpersTest(unittest.TestCase):
    def test_header_to_smooth(self):
        a, b = CText("one"), CText("two")
        anim = header_to(a, b)
        self.assertIs(anim.rate_func, smooth)
        self.assertEqual(anim.run_time, 0.8)

    def test_teal_gold_are_manims(self):
        import manim
        self.assertEqual(mh.TEAL, manim.TEAL)
        self.assertEqual(mh.GOLD, manim.GOLD)
        for name in ("ACCENT", "ACCENT2", "SOFT_WHITE", "DIMMED", "CAT_BLUE", "CAT_ORANGE", "CAT_GREEN",
                     "CAT_RED", "pop_in", "pop_out", "stagger", "EASE_OUT", "DUR"):
            self.assertTrue(hasattr(mh, name), name)


class RealRenderTest(unittest.TestCase):
    """A real low-quality render (frame-rounded renderer.time): beats stay within tolerance."""

    def test_render_ql(self):
        work = Path(_TMP) / "render"
        (work / "src").mkdir(parents=True, exist_ok=True)
        (work / "durations.json").write_text(json.dumps(DURATIONS))
        log = work / "sync.json"
        scene_file = work / "src" / "video_render.py"
        scene_file.write_text("\n".join([
            "import sys, os",
            f"sys.path.insert(0, {json.dumps(str(PY_ROOT))})",
            "from pathlib import Path",
            "from video_utils.manim_helpers import *",
            "from video_utils.manim_helpers import make_sync_helpers",
            "from video_utils.beats import *",
            "",
            f"DURATIONS_FILE = Path({json.dumps(str(work / 'durations.json'))})",
            "seg_dur, cue_t, until, sync, fill = make_sync_helpers(DURATIONS_FILE)",
            "use_durations(DURATIONS_FILE)",
            'LEGEND = load_legend(DURATIONS_FILE.with_name("legend.json"))',
            "",
            "",
            "class Scene1_A(BeatScene):",
            "    def construct(self):",
            "        t = ValueTracker(0)",
            "        sq = Square(color=BLUE)",
            "        self.beat('s1_seg1', 'A', Create(sq), run_time=1.37)",
            "        self.flow('s1_seg1', 'B', sweep(t, 2))",
            "        self.beat('s1_seg1', 'B', sq.animate.shift(RIGHT), run_time=0.93)",
            "        self.end_segment('s1_seg1')",
            "        self.beat('s1_seg2', 'C', Write(CText('ok', font_size=40)))",
            "        self.beat('s1_seg2', 'PAUSE')",
            "        self.end_segment('s1_seg2')",
            f"        Path({json.dumps(str(log))}).write_text(__import__('json').dumps(self._sync))",
            "",
        ]))
        # -ql is 15 fps; the app's render check for a full video adds --fps 30
        for fps in (15, 30):
            with self.subTest(fps=fps):
                media = work / f"media{fps}"
                r = subprocess.run([sys.executable, "-m", "manim", "render", "-ql", "--fps", str(fps),
                                    "--disable_caching", "--media_dir", str(media), str(scene_file), "Scene1_A"],
                                   cwd=str(work), capture_output=True, text=True, timeout=600)
                self.assertEqual(r.returncode, 0, r.stderr[-2000:])
                sync = json.loads(log.read_text())
                frame = 1 / fps
                for e in sync:
                    self.assertFalse(e.get("late") or e.get("overrun"), e)
                    if e["kind"] == "beat":
                        self.assertLessEqual(abs(e["delay"]), frame / 2 + 1e-3, e)   # the nearest frame
                mp4 = next(media.rglob("Scene1_A.mp4"))
                if shutil.which("ffprobe"):
                    out = subprocess.run(["ffprobe", "-v", "quiet", "-show_entries", "format=duration", "-of",
                                          "csv=p=0", str(mp4)], capture_output=True, text=True).stdout.strip()
                    self.assertAlmostEqual(float(out), 7.5, delta=2 * frame)


if __name__ == "__main__":
    unittest.main(verbosity=2)
