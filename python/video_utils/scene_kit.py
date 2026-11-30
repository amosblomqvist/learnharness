"""Reusable building blocks for full (landscape) videos: a cue-timed Scene base class and a small
visual vocabulary (chips, people, crowds, headers, spectrums, balances). Extracted from the ethics
explainer so every video shares the same tested timing logic and look.

Usage in video_<project>.py:
    from video_utils.manim_helpers import *
    from video_utils.scene_kit import *
    use_durations(Path(__file__).resolve().parents[1] / "audio" / "video_<project>" / "durations.json")

    class S1_Hook(Base):
        SC = "S1_Hook"                          # scene key in durations.json
        def construct(self):
            self.title("…")                     # header (cross-fades on change; never blank)
            self.at(self.c("s1_1", "CUE"))      # wait until the narrator reaches {CUE}
            self.at(self.w("s1_1", "word"))     # …or until a specific spoken word
            self.swap(old_group, pop_in(new))   # old leaves in the same play() the new enters
            self.finish()                       # hold to the end of the scene's audio
"""
import re
from manim import *
from video_utils.manim_helpers import *
from video_utils.manim_helpers import load_timing

_STATE = {"T": None}


def use_durations(path):
    """Point every Base scene at this project's durations.json."""
    _STATE["T"] = load_timing(path)
    return _STATE["T"]


GOOD, BAD, NEUTRAL, WARM = CAT_GREEN, CAT_RED, CAT_BLUE, CAT_ORANGE


# ── small visual vocabulary ──────────────────────────────────────────────────
def chip(text, color=SOFT_WHITE, size=30, fill=0.12):
    t = CText(text, font_size=size, color=color)
    box = RoundedRectangle(width=t.width + 0.5, height=t.height + 0.35, corner_radius=0.15,
                           stroke_color=color, stroke_width=2, fill_color=color, fill_opacity=fill)
    return VGroup(box, t.move_to(box))


def person(color=POINT_COLOR, r=0.16):
    head = Circle(radius=r * 0.6, color=color, fill_opacity=1, stroke_width=0)
    body = Arc(radius=r, start_angle=0, angle=PI, color=color, stroke_width=4).next_to(head, DOWN, buff=0.04)
    return VGroup(head, body)


def crowd(n_cols, n_rows, color=POINT_COLOR, gap=0.55, r=0.13):
    g = VGroup(*[person(color, r) for _ in range(n_cols * n_rows)])
    return g.arrange_in_grid(n_rows, n_cols, buff=gap - 2 * r)


def header(text, color=GOLD):
    return park(fit(CText(text, font_size=48, color=color), max_width=12), UP)


def spectrum(left, mid, right, width=8.0):
    line = Line(LEFT * width / 2, RIGHT * width / 2, color=GRID_COLOR, stroke_width=3)
    ticks = VGroup(*[Line(UP * 0.12, DOWN * 0.12, color=GRID_COLOR, stroke_width=3).move_to(line.point_from_proportion(p))
                     for p in (0, 0.5, 1)])
    labs = VGroup(CText(left, font_size=28, color=BAD).next_to(line.get_left(), DOWN, buff=0.25),
                  CText(mid, font_size=32, color=GOOD).next_to(line.get_center(), DOWN, buff=0.25),
                  CText(right, font_size=28, color=BAD).next_to(line.get_right(), DOWN, buff=0.25))
    return VGroup(line, ticks, labs)


def balance(left_label, right_label, color_l=NEUTRAL, color_r=WARM):
    post = Line(DOWN * 1.2, UP * 0.6, color=SOFT_WHITE, stroke_width=4)
    base = Line(LEFT * 0.6, RIGHT * 0.6, color=SOFT_WHITE, stroke_width=4).move_to(post.get_bottom())
    beam = Line(LEFT * 2, RIGHT * 2, color=SOFT_WHITE, stroke_width=4).move_to(post.get_top())
    pl = Square(0.5, color=color_l, fill_opacity=0.5).next_to(beam.get_left(), DOWN, buff=0.1)
    pr = Square(0.5, color=color_r, fill_opacity=0.5).next_to(beam.get_right(), DOWN, buff=0.1)
    ll = CText(left_label, font_size=26, color=color_l).next_to(pl, DOWN, buff=0.15)
    rl = CText(right_label, font_size=26, color=color_r).next_to(pr, DOWN, buff=0.15)
    return VGroup(VGroup(post, base), VGroup(beam, pl, pr, ll, rl))


class Base(Scene):
    SC = ""

    def setup(self):
        self.camera.background_color = BG
        T = _STATE["T"] or {}
        gap = T.get("meta", {}).get("segment_gap", 0.5)
        segs = T.get(self.SC, {}).get("segments", {})
        self.seg = {}
        t = 0.0
        for k, v in segs.items():
            self.seg[k] = (t, v)
            t += v["duration"] + gap
        self.total = (_STATE['T'] or {}).get(self.SC, {}).get("scene_duration", 60.0)
        self.hdr = None

    def now(self):
        return self.renderer.time

    def at(self, T):
        if T - self.now() > 1 / config.frame_rate:
            self.wait(T - self.now())

    def c(self, seg, name, default=None):
        if seg not in self.seg:
            return default if default is not None else self.now() + 1.0
        start, v = self.seg[seg]
        t = v.get("cues", {}).get(name)
        return start + t if t is not None else (default if default is not None else start)

    def w(self, seg, text, default=None):
        key = re.sub(r"[^a-z0-9]", "", text.lower())
        if seg in self.seg:
            start, v = self.seg[seg]
            for s in v.get("sentences", []):
                for wd in s.get("words", []):
                    if re.sub(r"[^a-z0-9]", "", wd["text"].lower()) == key:
                        return start + s["start"] + wd["start"]
        return default if default is not None else self.now() + 0.5

    def title(self, text, color=GOLD):
        new = header(text, color)
        if self.hdr is None:
            self.play(pop_in(new))
        else:
            self.play(header_to(self.hdr, new, run_time=DUR))
        self.hdr = new

    def swap(self, old, *new_anims, rt=None):
        """Old content leaves in the same play() the new content enters."""
        anims = [pop_out(old)] if old is not None and len(old) else []
        self.play(*anims, *new_anims, **({"run_time": rt} if rt else {}))

    def finish(self):
        self.at(self.total)


