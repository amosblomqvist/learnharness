"""Beat-timed scenes, the 3b1b palette, layout zones and 3b1b idioms for narrated explainers.

The scene header imports this after manim_helpers, so these names win:

    from video_utils.manim_helpers import *
    from video_utils.beats import *
    use_durations(DURATIONS_FILE)
    LEGEND = load_legend(DURATIONS_FILE.with_name("legend.json"))

    class Scene2_Area(BeatScene):
        def construct(self):
            sq = Square(color=LEGEND["side"])
            self.beat("s2_seg1", "SQUARE", Create(sq))      # starts LEAD s before {SQUARE}, then holds
            self.beat("s2_seg1", "PAUSE")                   # a hold marker: nothing new on screen
            self.end_segment("s2_seg1")                     # hold to where s2_seg2 starts

Time is the renderer's clock (self.renderer.time), scene-relative: a segment starts after the
segments before it plus the pause between segments (meta.segment_gap), as in the scene's audio.
Every beat, flow and segment end is logged in self._sync for the validator.

Zones are in the unzoomed camera's coordinates (a MovingCameraScene that zooms or pans
moves the picture, not the zones).
"""
import json
import re
from pathlib import Path
from types import GeneratorType
from typing import NamedTuple

import numpy as np
from manim import *
from manim.animation.animation import DEFAULT_ANIMATION_RUN_TIME, prepare_animation
from video_utils.manim_helpers import PROFILE, CText, fit, load_timing

__all__ = [
    # colour
    "BLUE", "TEAL", "GREEN", "YELLOW", "RED", "PINK", "ORANGE", "PURPLE",
    "HIGHLIGHT", "PALETTE", "LEGEND_COLORS", "load_legend",
    # timing
    "use_durations", "LEAD", "LATE_TOL", "OVERRUN_TOL",
    "BeatMixin", "BeatScene", "BeatMovingScene", "BeatThreeDScene", "BeatError",
    # zones
    "zone", "place", "zone_of",
    # idioms
    "highlight", "focus", "unfocus", "link", "rearrange", "label", "park_result", "backstroke", "sweep",
]

# ── Colour: the 3b1b palette ─────────────────────────────────────────────────
BLUE = ManimColor("#58C4DD")
TEAL = ManimColor("#5CD0B3")
GREEN = ManimColor("#83C167")
YELLOW = ManimColor("#FFFF00")
RED = ManimColor("#FC6255")
PINK = ManimColor("#D147BD")
ORANGE = ManimColor("#FF862F")
PURPLE = ManimColor("#9A72AC")
HIGHLIGHT = YELLOW            # "look here" only: never a legend colour

PALETTE = {
    "BLUE": BLUE, "TEAL": TEAL, "GREEN": GREEN, "YELLOW": YELLOW,
    "RED": RED, "PINK": PINK, "ORANGE": ORANGE, "PURPLE": PURPLE,
    # whites and greys, for everything the legend doesn't name
    "WHITE": ManimColor("#FFFFFF"), "GREY_A": ManimColor("#DDDDDD"),
    "GREY_B": ManimColor("#BBBBBB"), "GREY_C": ManimColor("#888888"),
}
LEGEND_COLORS = ("BLUE", "TEAL", "GREEN", "RED", "PINK", "ORANGE", "PURPLE")


class _Legend(dict):
    def __missing__(self, key):
        names = ", ".join(map(repr, self)) or "none (no legend.json)"
        raise KeyError(f"{key!r} is not in the legend; its names: {names}")


def load_legend(path) -> dict:
    """legend.json ([{"name", "color", "meaning"}]) as {name: ManimColor}.
    Empty when the file is missing or unreadable; a colour outside LEGEND_COLORS becomes WHITE."""
    out = _Legend()
    try:
        entries = json.loads(Path(path).read_text())
    except (OSError, ValueError):
        return out
    if not isinstance(entries, list):
        return out
    for e in entries:
        if not isinstance(e, dict) or not isinstance(e.get("name"), str):
            continue
        c = str(e.get("color", "")).strip().upper()
        out[e["name"]] = PALETTE[c] if c in LEGEND_COLORS else PALETTE["WHITE"]
    return out


# ── Timing ───────────────────────────────────────────────────────────────────
LEAD = 0.2           # a beat starts this long before its cue word
LATE_TOL = 0.3       # a beat starting more than this after its planned start is late
OVERRUN_TOL = 0.5    # a segment ending more than this after its narration overruns
FLOW_MIN = 0.3       # a flow's shortest run time
PACE_FULL, PACE_SHORT = 1.5, 0.8

# T: durations.json; shots: screenshot mode, switched on by the validator ({"dir": Path, "frames": []})
_STATE = {"T": None, "path": None, "shots": None, "_index": None}


class BeatError(ValueError):
    """An unknown segment, cue or word: the message names the valid ones."""


def use_durations(path):
    """Point every beat scene at this project's durations.json."""
    _STATE["path"] = Path(path)
    _STATE["T"] = load_timing(path)
    _STATE["_index"] = None
    return _STATE["T"]


class _Seg(NamedTuple):
    key: str
    scene: str
    index: int
    start: float      # scene-relative, the pauses before it counted
    end: float        # where its narration ends
    hold_to: float    # where the next segment starts, or the scene's end
    data: dict


def _timing() -> dict:
    return _STATE["T"] or {}


def _scenes() -> dict:
    """{scene name: its durations entry}, in file (script) order."""
    return {k: v for k, v in _timing().items()
            if isinstance(v, dict) and isinstance(v.get("segments"), dict)
            and all(isinstance(s, dict) for s in v["segments"].values())}


def scene_plan(scene: str) -> list:
    """The scene's segments in order, as _Seg tuples (empty for an unknown scene)."""
    sc = _scenes().get(scene)
    if not sc:
        return []
    gap = float(_timing().get("meta", {}).get("segment_gap", 0.5))
    items = list(sc["segments"].items())
    out, t = [], 0.0
    for i, (k, v) in enumerate(items):
        dur = float(v.get("duration", 0.0))
        out.append([k, i, t, t + dur, v])
        t += dur + (gap if i < len(items) - 1 else 0.0)
    scene_end = max(t, float(sc.get("scene_duration", t) or t))
    segs = []
    for j, (k, i, s, e, v) in enumerate(out):
        nxt = out[j + 1][2] if j + 1 < len(out) else scene_end
        segs.append(_Seg(k, scene, i, s, e, nxt, v))
    return segs


def scene_end(scene: str):
    """Where the scene's audio ends (None for an unknown scene)."""
    plan = scene_plan(scene)
    return plan[-1].hold_to if plan else None


def _index() -> dict:
    if _STATE["_index"] is None:
        idx = {}
        for name in _scenes():
            for s in scene_plan(name):
                idx.setdefault(s.key, s)
        _STATE["_index"] = idx
    return _STATE["_index"]


def _norm(word: str) -> str:
    return re.sub(r"[^a-z0-9]", "", word.lower())


def _flatten(anims):
    out = []
    for a in anims:
        if isinstance(a, (list, tuple, GeneratorType)):
            out.extend(_flatten(a))
        elif a is not None:
            out.append(a)
    return out


class BeatMixin:
    """Cue-timed beats on the renderer's clock. Mixed into BeatScene, BeatMovingScene and
    BeatThreeDScene; subclass one of those (single inheritance), not this."""

    LEAD = LEAD
    LATE_TOL = LATE_TOL
    OVERRUN_TOL = OVERRUN_TOL

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self._beats_state()

    # ── state ──
    def _beats_state(self) -> dict:
        st = self.__dict__.get("_beat_state")
        if st is None:
            st = self._beat_state = {"scene": None, "pending": None, "n": 0, "ended": set()}
            self._sync = []
        return st

    def _now(self) -> float:
        return float(self.renderer.time)

    def _frame_dt(self) -> float:
        return 1.0 / float(config.frame_rate)

    def beat_scene(self):
        """The durations.json scene this class narrates: its own name (or the name the validator
        gives it) when durations.json has it, else the scene of the first segment it times."""
        st = self._beats_state()
        if st["scene"] is None:
            names = _scenes()
            for cand in (getattr(self, "_beat_scene_name", None), type(self).__name__):
                if cand in names:
                    st["scene"] = cand
                    break
        return st["scene"]

    def _seg(self, seg) -> _Seg:
        info = _index().get(seg)
        if info is None:
            own = self.beat_scene()
            pool = [s.key for s in scene_plan(own)] if own else list(_index())
            where = f"{own}'s segments" if own else "segments in durations.json"
            if not _STATE["T"]:
                raise BeatError(f"unknown segment {seg!r}: no durations.json loaded (call use_durations first)")
            raise BeatError(f"unknown segment {seg!r}; {where}: {', '.join(pool) or 'none'}")
        return info

    def _cue(self, info: _Seg, cue) -> float:
        cues = info.data.get("cues", {}) or {}
        if cue not in cues:
            names = ", ".join(cues) or "none"
            raise BeatError(f"unknown cue {cue!r} in {info.key}; its cues: {names}")
        return info.start + float(cues[cue])

    def _claim(self, info: _Seg) -> bool:
        """Ties this scene to the segment's scene on first use. True when the segment
        belongs to a different scene (a `scene` error the validator reports)."""
        st = self._beats_state()
        own = self.beat_scene()
        if own is None:
            st["scene"] = own = info.scene
        return info.scene != own

    # ── public timing API ──
    def pace(self) -> float:
        """The default beat run time: 1.5 s in a full video, 0.8 s in a short."""
        return PACE_SHORT if PROFILE.get("name") == "vertical" else PACE_FULL

    def cue_time(self, seg, cue) -> float:
        """Absolute scene time of {cue} in seg."""
        info = self._seg(seg)
        return self._cue(info, cue)

    def word_time(self, seg, word, nth=1) -> float:
        """Absolute scene time of the nth time `word` (or a phrase of words) is spoken in seg."""
        info = self._seg(seg)
        want = [w for w in (_norm(x) for x in str(word).split()) if w]
        if not want or nth < 1:
            raise BeatError(f"word_time needs a word and nth >= 1 (got {word!r}, nth={nth})")
        spoken = []
        for s in info.data.get("sentences", []) or []:
            for w in s.get("words", []) or []:
                spoken.append((_norm(w.get("text", "")), info.start + float(s.get("start", 0)) + float(w.get("start", 0)),
                               w.get("text", "")))
        found = 0
        for i in range(len(spoken) - len(want) + 1):
            if all(spoken[i + j][0] == want[j] for j in range(len(want))):
                found += 1
                if found == nth:
                    return spoken[i][1]
        if found:
            raise BeatError(f"{word!r} is spoken {found} time(s) in {info.key}, not {nth}")
        words = " ".join(raw for _, _, raw in spoken[:60])
        raise BeatError(f"{word!r} is not spoken in {info.key}; its words: {words or 'none (no word timings)'}")

    def hold_until(self, t) -> None:
        """Hold still until absolute scene time t (nothing when t is past or under a frame away).
        Rendering, the hold ends on the frame nearest t: Manim's static wait truncates to whole
        frames (and float error can drop one) while an updating wait rounds up."""
        f = self._frame_dt()
        dt = float(t) - self._now()
        if self.skip_animations:              # the validator: exact time, no frames
            if dt >= f:
                self.wait(dt)
            return
        k = int(round(dt / f))
        if k < 1:
            return
        moving = (self.always_update_mobjects or self.updaters
                  or any(m.has_time_based_updater() for m in self.get_mobject_family_members()))
        self.wait((k - 0.5) * f if moving and k > 1 else k * f if moving else (k + 0.5) * f)

    def _prepared(self, anims, run_time):
        out = [prepare_animation(a) for a in _flatten(anims)]
        for a in out:
            if run_time is not None:
                a.run_time = run_time
            elif abs(a.run_time - DEFAULT_ANIMATION_RUN_TIME) < 1e-9:
                a.run_time = self.pace()     # Manim's 1 s default becomes the video's pace
        return out

    def beat(self, seg, cue, *anims, run_time=None, lead=None, **kw):
        """Hold until `lead` s (default LEAD) before {cue}, then play anims; they then rest.
        run_time: every animation's length; by default an animation at Manim's 1 s default
        runs pace() and one given its own run_time keeps it. With no anims this is a hold
        marker (e.g. the {PAUSE} beat). **kw go to play() (rate_func, lag_ratio, ...)."""
        info = self._seg(seg)
        cue_t = self._cue(info, cue)
        lead = LEAD if lead is None else float(lead)
        foreign = self._claim(info)
        planned = cue_t - lead
        if not foreign:
            self.hold_until(max(info.start, planned))
        start = self._now()
        self._shoot(self._beats_state()["pending"], to=start)
        delay = start - planned
        entry = {"kind": "beat", "seg": seg, "cue": cue, "scene": info.scene, "foreign": foreign,
                 "cue_t": round(cue_t, 4), "lead": lead, "planned": round(planned, 4),
                 "start": round(start, 4), "delay": round(delay, 4),
                 "late": (not foreign) and delay > LATE_TOL + 1e-6}
        self._sync.append(entry)
        prepared = self._prepared(anims, run_time)
        if prepared:
            self.play(*prepared, **kw)
        entry["end"] = round(self._now(), 4)
        self._beats_state()["pending"] = entry
        return entry

    def flow(self, seg, cue, *anims, lead=None, **kw):
        """Continuous motion that ends where {cue}'s beat starts (lead s before the cue):
        run_time = the time left (at least 0.3 s), rate_func=linear unless given."""
        info = self._seg(seg)
        cue_t = self._cue(info, cue)
        lead = LEAD if lead is None else float(lead)
        foreign = self._claim(info)
        target = cue_t - lead
        start = self._now()
        rt = self.pace() if foreign else max(target - start, FLOW_MIN)
        kw.setdefault("rate_func", linear)
        prepared = self._prepared(anims, rt)
        if prepared:
            self.play(*prepared, **kw)
        end = self._now()
        entry = {"kind": "flow", "seg": seg, "cue": cue, "scene": info.scene, "foreign": foreign,
                 "cue_t": round(cue_t, 4), "lead": lead, "planned": round(target, 4),
                 "start": round(start, 4), "end": round(end, 4), "delay": round(end - target, 4),
                 "late": (not foreign) and end - target > LATE_TOL + 1e-6}
        self._sync.append(entry)
        return entry

    def end_segment(self, seg):
        """Log an overrun if seg's picture runs > OVERRUN_TOL past its narration, then hold to
        where the next segment starts (the scene's end for its last segment)."""
        info = self._seg(seg)
        foreign = self._claim(info)
        now = self._now()
        over = now - info.end
        entry = {"kind": "end", "seg": seg, "cue": None, "scene": info.scene, "foreign": foreign,
                 "at": round(now, 4), "seg_end": round(info.end, 4), "over": round(over, 4),
                 "overrun": (not foreign) and over > OVERRUN_TOL + 1e-6}
        self._sync.append(entry)
        if not foreign:
            self.hold_until(info.hold_to)
        st = self._beats_state()
        self._shoot(st["pending"], to=self._now())
        st["ended"].add(seg)
        return entry

    def tear_down(self):
        self._shoot(self._beats_state()["pending"], to=self._now())
        super().tear_down()

    # ── screenshot mode (the validator's --screenshots) ──
    def _grab(self):
        """The current picture: redraws every mobject (renderer.update_frame ignores skipping),
        so it is right after self.add/remove too, not just after a play()."""
        r = self.renderer
        saved = getattr(r, "static_image", None)
        try:
            if hasattr(r, "static_image"):
                r.static_image = None
            r.update_frame(self, ignore_skipping=True)
            return r.get_frame()
        finally:
            if hasattr(r, "static_image"):
                r.static_image = saved

    def _shoot(self, entry, to):
        shots = _STATE.get("shots")
        if not shots or entry is None or entry.get("shot"):
            return
        from PIL import Image
        st = self._beats_state()
        st["n"] += 1
        scene = self.beat_scene() or getattr(self, "_beat_scene_name", None) or type(self).__name__
        name = f"{scene}_{entry['seg']}_{st['n']:03d}.png"
        out = Path(shots["dir"]) / name
        out.parent.mkdir(parents=True, exist_ok=True)
        Image.fromarray(self._grab()).save(str(out))
        entry["shot"] = name
        shots["frames"].append({"file": name, "scene": scene, "seg": entry["seg"], "cue": entry["cue"],
                                "from": round(entry["start"], 3), "to": round(max(to, entry["start"]), 3)})
        shots.setdefault("paths", []).append(out)


class BeatScene(BeatMixin, Scene):
    pass


class BeatMovingScene(BeatMixin, MovingCameraScene):
    pass


class BeatThreeDScene(BeatMixin, ThreeDScene):
    pass


# ── Zones (unzoomed camera coordinates) ──────────────────────────────────────
class Box(NamedTuple):
    x0: float
    x1: float
    y0: float
    y1: float

    @property
    def width(self):
        return self.x1 - self.x0

    @property
    def height(self):
        return self.y1 - self.y0

    @property
    def center(self):
        return np.array([(self.x0 + self.x1) / 2, (self.y0 + self.y1) / 2, 0.0])

    def contains(self, p) -> bool:
        return self.x0 <= p[0] <= self.x1 and self.y0 <= p[1] <= self.y1


_ZONES = {
    "landscape": {
        "top": Box(-4.2, 4.2, 2.2, 3.5),
        "ul": Box(-6.5, -4.4, 1.4, 3.5),
        "ur": Box(4.4, 6.5, 1.4, 3.5),
        "stage": Box(-6.5, 6.5, -2.8, 2.0),
        "left": Box(-6.5, -0.25, -2.8, 2.0),
        "right": Box(0.25, 6.5, -2.8, 2.0),
        "bottom": Box(-6.5, 6.5, -2.8, -1.8),
    },
    "vertical": {
        "top": Box(-4.1, 3.6, 3.9, 5.76),
        "ul": Box(-4.1, -1.5, 2.2, 3.7),
        "ur": Box(1.0, 3.6, 2.2, 3.7),
        "stage": Box(-4.1, 3.6, -3.9, 3.7),
        "upper": Box(-4.1, 3.6, 0.0, 3.7),
        "lower": Box(-4.1, 3.6, -3.9, 0.0),
    },
}


def _zones() -> dict:
    return _ZONES["vertical" if PROFILE.get("name") == "vertical" else "landscape"]


def _box(name) -> Box:
    if isinstance(name, Box):
        return name
    zs = _zones()
    if name not in zs:
        raise BeatError(f"unknown zone {name!r}; zones: {', '.join(zs)}")
    return zs[name]


def zone(name) -> Box:
    """The named zone's box (x0, x1, y0, y1; .width, .height, .center) for this video's format."""
    return _box(name)


def place(m, zone, align=None, buff=0.15):
    """Shrink m to fit the zone (never enlarges) and move it in: centred, or against the
    edge/corner `align` names (UP, LEFT, UL, ...). Returns m. Zones are in the unzoomed
    camera's coordinates: after a camera move or zoom they no longer match the screen."""
    b = _box(zone)
    fit(m, max_width=max(b.width - 2 * buff, 0.05), max_height=max(b.height - 2 * buff, 0.05))
    x, y, _ = b.center
    if align is not None:
        a = np.asarray(align, dtype=float)
        if a[0] < 0:
            x = b.x0 + buff + m.width / 2
        elif a[0] > 0:
            x = b.x1 - buff - m.width / 2
        if a[1] > 0:
            y = b.y1 - buff - m.height / 2
        elif a[1] < 0:
            y = b.y0 + buff + m.height / 2
    m.move_to(np.array([x, y, 0.0]))
    return m


def zone_of(point):
    """The smallest zone holding the point (or a mobject's centre); None when it is in none."""
    p = point.get_center() if isinstance(point, Mobject) else np.asarray(point, dtype=float)
    best = None
    for name, b in _zones().items():
        if b.contains(p) and (best is None or b.width * b.height < best[1]):
            best = (name, b.width * b.height)
    return best[0] if best else None


# ── 3b1b idioms ──────────────────────────────────────────────────────────────
def highlight(m, color=HIGHLIGHT, buff=SMALL_BUFF, **kw):
    """A yellow box around m (stroke 2): draw it with Create, remove it when it's done its job."""
    kw.setdefault("stroke_width", 2)
    return SurroundingRectangle(m, color=color, buff=buff, **kw)


def _content(scene):
    frame = getattr(getattr(scene, "camera", None), "frame", None)
    return [m for m in scene.mobjects if m is not frame]


def focus(scene, *keep, opacity=0.2):
    """Dims everything on screen except `keep` (to `opacity` of its brightness). A group holding a
    kept mobject is dimmed around it. Returns the animation; unfocus(scene) restores."""
    keep_ids = {id(k) for k in keep}
    dimmed = scene.__dict__.setdefault("_focus_dimmed", {})
    anims, targets = [], []

    def visit(m):
        if id(m) in keep_ids:
            return
        if any(id(f) in keep_ids for f in m.get_family()):
            for sub in m.submobjects:
                visit(sub)
            return
        targets.append(m)

    for m in _content(scene):
        visit(m)
    target_ids = {id(m) for m in targets}
    for m in targets:
        if id(m) in dimmed:
            continue
        m.save_state()
        dimmed[id(m)] = m
        anims.append(m.animate.fade(1 - opacity))
    for key, m in list(dimmed.items()):          # newly kept: bring back
        if key not in target_ids and any(id(f) in keep_ids for f in m.get_family()):
            anims.append(Restore(m))
            del dimmed[key]
    return AnimationGroup(*anims) if anims else Wait()


def unfocus(scene):
    """Restores everything focus() dimmed (that is still on screen)."""
    dimmed = scene.__dict__.get("_focus_dimmed", {})
    on_screen = {id(m) for m in scene.get_mobject_family_members()}
    anims = [Restore(m) for key, m in dimmed.items() if key in on_screen]
    dimmed.clear()
    return AnimationGroup(*anims) if anims else Wait()


def link(src, dst, arc=-45 * DEGREES, **kw):
    """Carry a copy of src into dst along an arc (TransformFromCopy): the picture feeding the formula."""
    return TransformFromCopy(src, dst, path_arc=arc, **kw)


def rearrange(a, b, **kw):
    """Morph a into b keeping shared parts (TransformMatchingTex for MathTex/Tex, shapes otherwise),
    along a 45° arc."""
    kw.setdefault("path_arc", 45 * DEGREES)
    if isinstance(a, (MathTex, Tex)) and isinstance(b, (MathTex, Tex)):
        return TransformMatchingTex(a, b, **kw)
    return TransformMatchingShapes(a, b, **kw)


def backstroke(m, color=BLACK, width=5):
    """A black stroke behind m (its fill drawn over it), so it reads over lines and grids."""
    for sub in m.get_family():
        if isinstance(sub, VMobject):
            sub.set_stroke(color, width=width, opacity=1, background=True, family=False)
    return m


def label(m, text, direction=DOWN, buff=0.15, font_size=None, color=WHITE, **kw):
    """A backstroked label next to m: text becomes a CText (font_size 30, 44 in a short); a
    mobject (e.g. MathTex) is used as given. Returns the label, not an animation."""
    if isinstance(text, Mobject):
        t = text
    else:
        if font_size is None:
            font_size = 44 if PROFILE.get("name") == "vertical" else 30
        t = CText(str(text), font_size=font_size, color=color, **kw)
    backstroke(t)
    return t.next_to(m, direction, buff=buff)


_CORNER = {"ul": UL, "ur": UR}


def park_result(m, zone="ul", scale=0.7, align=None, buff=0.15, **kw):
    """Moves a finished result, scaled, into a zone (by default into the corner of "ul"/"ur").
    Returns the MoveToTarget animation."""
    m.generate_target()
    m.target.scale(scale)
    place(m.target, zone, align=align if align is not None else _CORNER.get(zone), buff=buff)
    return MoveToTarget(m, **kw)


def sweep(tracker, value, run_time=None, **kw):
    """Animate a ValueTracker to value at constant speed (rate_func=linear). Leave run_time out
    inside flow() (it sets the length) and beat() (its pace)."""
    kw.setdefault("rate_func", linear)
    if run_time is not None:
        kw["run_time"] = run_time
    return prepare_animation(tracker.animate(**kw).set_value(value))
