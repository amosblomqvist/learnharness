#!/usr/bin/env python3
"""Validate Manim CE scenes: overlapping text, out-of-bounds elements, and (beat scenes) sync.

Modes:
  Fast (default)  — skip_animations: text-vs-text overlaps, overflow, line-cross, OOB; for scenes
                    built on video_utils.beats also sync (late beats, overruns, missing cues) and
                    mid-scene clears. Seconds.
  --screenshots   — beat scenes: one frame per beat plus frames.json; other scenes: the frame
                    before each full-screen FadeOut.
  Render (--render) — renders 480p15, extracts 8 frames per scene into contact sheets.
"""

import argparse
import importlib
import importlib.util
import json
import subprocess
import sys
from itertools import combinations
from pathlib import Path

import numpy as np
from manim import *
from manim.mobject.types.image_mobject import AbstractImageMobject

# The scene file sets the profile (landscape / vertical) on this shared module.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
try:
    from video_utils.manim_helpers import safe_bounds, PROFILE
except ImportError:  # helpers unavailable: fixed landscape bounds
    PROFILE = {"name": "landscape"}
    def safe_bounds():
        return (-6.5, 6.5, -3.5, 3.5)

FRAME_W = config.frame_width
FRAME_H = config.frame_height
HALF_W = FRAME_W / 2
HALF_H = FRAME_H / 2
OOB_TOL = 0.1
OVERLAP_AREA_THRESHOLD = 0.10  # >10% area overlap of smaller element

STRUCTURAL_TYPES = (
    NumberPlane, Axes, NumberLine, Arrow, Line, DashedLine, DashedVMobject,
    Dot, Circle, Rectangle, RoundedRectangle, Square, Triangle, Polygon,
    Ellipse, Annulus, Sector, SurroundingRectangle, Cross,
)
READABLE_TYPES = (Text, MathTex, Tex, Paragraph)
LINE_TYPES = (Arrow, Line, DashedLine, FunctionGraph)


def bbox(mob):
    """x_min, y_min, x_max, y_max: get_critical_point(UL) and (DR) from one pass over the boundary."""
    pts = mob.get_points_defining_boundary()
    if len(pts) == 0:
        return 0.0, 0.0, 0.0, 0.0
    lo, hi = pts.min(axis=0), pts.max(axis=0)
    return lo[0], lo[1], hi[0], hi[1]


def overlap_area(a, b):
    """Return overlap area between two bboxes, or 0 if no overlap."""
    dx = min(a[2], b[2]) - max(a[0], b[0])
    dy = min(a[3], b[3]) - max(a[1], b[1])
    if dx <= 0 or dy <= 0:
        return 0.0
    return dx * dy


def box_area(bb):
    return max(0, bb[2] - bb[0]) * max(0, bb[3] - bb[1])


def _frame_box(scene):
    """(centre x, centre y, width, height) of a moving camera's frame, frozen; None for a fixed camera."""
    frame = getattr(getattr(scene, "camera", None), "frame", None)
    if frame is None:
        return None
    c = frame.get_center()
    return (float(c[0]), float(c[1]), float(frame.width), float(frame.height))


def _scale(fb):
    """How much bigger the camera frame is than the default frame (1, 1 for a fixed camera)."""
    if fb is None:
        return 1.0, 1.0
    return fb[2] / config.frame_width, fb[3] / config.frame_height


def safe_box(fb=None):
    """The safe bounds (x0, x1, y0, y1), mapped onto the camera frame when it has moved or zoomed."""
    x0, x1, y0, y1 = safe_bounds()
    if fb is None:
        return x0, x1, y0, y1
    sx, sy = _scale(fb)
    return fb[0] + x0 * sx, fb[0] + x1 * sx, fb[1] + y0 * sy, fb[1] + y1 * sy


def to_screen(point, fb=None):
    """A scene point in default-frame coordinates as the camera shows it (for zone names)."""
    if fb is None:
        return np.asarray(point, dtype=float)
    sx, sy = _scale(fb)
    return np.array([(point[0] - fb[0]) / sx, (point[1] - fb[1]) / sy, 0.0])


def is_oob(bb, fb=None):
    x0, x1, y0, y1 = safe_box(fb)
    tx, ty = (OOB_TOL * k for k in _scale(fb))
    return (bb[0] < x0 - tx or bb[2] > x1 + tx or
            bb[1] < y0 - ty or bb[3] > y1 + ty)


def is_readable(mob):
    """Check if mob or any ancestor is a readable type."""
    return isinstance(mob, READABLE_TYPES)


def mob_label(mob):
    if isinstance(mob, Text):
        return f'Text("{getattr(mob, "original_text", mob.text)[:40]}")'
    if isinstance(mob, MathTex):
        s = mob.tex_string[:40] if hasattr(mob, "tex_string") else str(mob.tex_strings[:1])
        return f'MathTex("{s}")'
    if isinstance(mob, Tex):
        return f'Tex({str(mob.tex_strings[:1])[:40]})'
    cls = type(mob).__name__
    return f"{cls}@({mob.get_center()[0]:.1f},{mob.get_center()[1]:.1f})"


def _content(scene):
    """Scene mobjects minus the camera frame: MovingCameraScene needs `self.add(self.camera.frame)`
    for camera drift/zoom updaters, and that frame is not on-screen content."""
    frame = getattr(getattr(scene, "camera", None), "frame", None)
    return [m for m in scene.mobjects if m is not frame]


def _mobs(scene_or_list):
    """Top-level content of a scene, or a list of mobjects."""
    return scene_or_list if isinstance(scene_or_list, list) else _content(scene_or_list)


def get_all_readable(scene, bb=bbox):
    """Collect all readable mobjects (Text, MathTex, Tex) from the scene."""
    results = []
    for mob in _mobs(scene):
        _collect_readable(mob, results, bb)
    return results


def _collect_readable(mob, out, bb=bbox):
    if is_readable(mob) and (mob.has_points() or len(mob.submobjects) > 0):
        b = bb(mob)
        if b[2] - b[0] > 0.01 and b[3] - b[1] > 0.01:
            out.append(mob)
            return  # don't recurse into sub-glyphs
    for sub in mob.submobjects:
        _collect_readable(sub, out, bb)


def get_all_mobjects(scene, bb=bbox):
    """Collect all top-level mobjects for OOB checking."""
    results = []
    for mob in _mobs(scene):
        if mob.has_points() or len(mob.submobjects) > 0:
            b = bb(mob)
            if b[2] - b[0] > 0.01 and b[3] - b[1] > 0.01:
                results.append(mob)
    return results


_SAMPLES = {}


def _proportion_samples(sub, alphas):
    """[sub.point_from_proportion(t) for t in alphas] (alphas ascending), the curve lengths
    computed once instead of once per point, and kept for a path that hasn't changed."""
    if type(sub).point_from_proportion is not VMobject.point_from_proportion:
        return [sub.point_from_proportion(t) for t in alphas]
    key = (type(sub), sub.points.tobytes())
    hit = _SAMPLES.get(key)
    if hit is None:
        curves = tuple(sub.get_curve_functions_with_lengths())
        total = sum(length for _, length in curves)
        out, i, current = [], 0, 0
        for t in alphas:
            if t == 1:
                out.append(sub.points[-1])
                continue
            target = t * total
            while i < len(curves):
                curve, length = curves[i]
                if current + length >= target:
                    out.append(curve((target - current) / length if length != 0 else 0))
                    break
                current += length
                i += 1
            else:
                raise Exception(f"Couldn't find a point at proportion {t} of {sub!r}")
        hit = _SAMPLES[key] = np.array(out)
    return list(hit)


def _path_samples(mob, n=120):
    """Points along a VMobject's path (all subpaths), for exact line-vs-text checks."""
    pts = []
    for sub in mob.family_members_with_points():
        if hasattr(sub, "point_from_proportion") and sub.get_num_curves() > 0:
            pts += _proportion_samples(sub, np.linspace(0, 1, n))
    return np.array(pts) if pts else np.zeros((0, 3))


def _path_fraction_inside(samples, tbb, shrink=0.1):
    """Fraction of path samples inside the text box (shrunk by 10% so grazing an edge doesn't count)."""
    if len(samples) == 0:
        return 0.0
    x0, y0, x1, y1 = tbb
    dx, dy = (x1 - x0) * shrink / 2, (y1 - y0) * shrink / 2
    inside = ((samples[:, 0] > x0 + dx) & (samples[:, 0] < x1 - dx) &
              (samples[:, 1] > y0 + dy) & (samples[:, 1] < y1 - dy))
    return float(inside.mean())


def get_all_lines(scene, bb=bbox):
    """Collect all line-like mobjects (Arrow, Line, FunctionGraph) from the scene."""
    results = []
    for mob in _mobs(scene):
        _collect_lines(mob, results, bb)
    return results


def _collect_lines(mob, out, bb=bbox):
    if isinstance(mob, LINE_TYPES) and (mob.has_points() or len(mob.submobjects) > 0):
        b = bb(mob)
        if b[2] - b[0] > 0.01 or b[3] - b[1] > 0.01:  # lines can be thin in one dim
            out.append(mob)
    for sub in mob.submobjects:
        _collect_lines(sub, out, bb)


def _visible(mob):
    """Whether any part of mob would show on screen."""
    for sub in mob.family_members_with_points():
        if isinstance(sub, VMobject):
            if sub.get_fill_opacity() > 0.01 or (sub.get_stroke_opacity() > 0.01 and sub.get_stroke_width() > 0):
                return True
        elif isinstance(sub, (AbstractImageMobject, PMobject)):
            return True
    return False


CONTAINER_TYPES = (Circle, Rectangle, RoundedRectangle, Square, Ellipse)


def check_snapshot(snap_label, mobs, fb, add):
    """The layout checks on one moment: [OOB], [TEXT-OVERFLOW], [OVERLAP], [FILLED-CURVE] and [LINE-CROSS].
    They run while the moment is on screen, on the live mobjects (nothing moves meanwhile), so
    nothing is copied; each bounding box is computed once."""
    boxes = {}

    def bb(m):
        b = boxes.get(id(m))
        if b is None:
            b = boxes[id(m)] = bbox(m)
        return b

    readables = get_all_readable(mobs, bb)
    all_mobs = get_all_mobjects(mobs, bb)
    lines = get_all_lines(mobs, bb)

    # Against the camera frame, which may have moved or zoomed.
    for mob in all_mobs:
        b = bb(mob)
        if is_oob(b, fb):
            body = f"{mob_label(mob)}  bbox=({b[0]:.2f},{b[1]:.2f})->({b[2]:.2f},{b[3]:.2f})"
            add(f"[OOB] {snap_label}: {body}", ("OOB", body))

    # Checked globally: text and its container may not be grouped.
    containers = []

    def _collect_containers(mob):
        if isinstance(mob, CONTAINER_TYPES):
            cbb = bb(mob)
            if (cbb[2] - cbb[0]) > 0.5 and (cbb[3] - cbb[1]) > 0.5:
                containers.append(mob)
        for sub in mob.submobjects:
            _collect_containers(sub)
    for mob in all_mobs:
        _collect_containers(mob)

    for container in containers:
        cbb = bb(container)
        c_w = cbb[2] - cbb[0]
        c_h = cbb[3] - cbb[1]
        for txt in readables:
            tbb = bb(txt)
            tc = ((tbb[0] + tbb[2]) / 2, (tbb[1] + tbb[3]) / 2)     # txt.get_center()
            oa = overlap_area(tbb, cbb)
            ta = box_area(tbb)
            center_inside = (cbb[0] <= tc[0] <= cbb[2] and cbb[1] <= tc[1] <= cbb[3])
            significant_overlap = ta > 0 and (oa / ta) > 0.3
            if not (center_inside or significant_overlap):
                continue
            exceed_left = max(0, cbb[0] - tbb[0])
            exceed_right = max(0, tbb[2] - cbb[2])
            exceed_x = exceed_left + exceed_right
            exceed_top = max(0, tbb[3] - cbb[3])
            exceed_bottom = max(0, cbb[1] - tbb[1])
            exceed_y = exceed_top + exceed_bottom
            if exceed_x > c_w * 0.05 or exceed_y > c_h * 0.05:
                direction = "horizontally" if exceed_x > exceed_y else "vertically"
                exceed = max(exceed_x, exceed_y)
                body = (f"{mob_label(txt)} ({_zone(txt, fb)}) overflows container "
                        f"{mob_label(container)} ({_zone(container, fb)}) {direction} by {exceed:.2f} units; "
                        f"{_overflow_fix(tbb, cbb)}")
                add(f"[TEXT-OVERFLOW] {snap_label}: {body}", ("OVERFLOW", body))

    for m1, m2 in combinations(readables, 2):
        bb1, bb2 = bb(m1), bb(m2)
        oa = overlap_area(bb1, bb2)
        if oa <= 0:
            continue
        smaller_area = min(box_area(bb1), box_area(bb2))
        if smaller_area <= 0:
            continue
        pct = oa / smaller_area
        if pct >= OVERLAP_AREA_THRESHOLD:
            # Move the smaller one: a label moves more easily than the formula it labels.
            mover, other, mbb, obb = (m2, m1, bb2, bb1) if box_area(bb2) <= box_area(bb1) else (m1, m2, bb1, bb2)
            dist, way = _separating_move(mbb, obb, fb)
            body = (f"{mob_label(m1)} ({_zone(m1, fb)}) <-> {mob_label(m2)} ({_zone(m2, fb)}); "
                    f"move {mob_label(mover)} {way} {dist:.2f}")
            add(f"[OVERLAP {pct:.0%}] {snap_label}: {body}", ("OVERLAP", body))

    # set_opacity() sets the fill too: an open curve then shows as a solid shape closed back to its start.
    for mob in mobs:
        for sub in mob.get_family():
            if isinstance(sub, ParametricFunction) and sub.get_fill_opacity() > 0.01 and len(sub.points) > 1 \
                    and not np.allclose(sub.points[0], sub.points[-1], atol=1e-3):
                body = (f"{mob_label(sub)} ({_zone(sub, fb)}) is filled, so it shows as a solid shape; "
                        f"fade a curve with set_stroke(opacity=...), not set_opacity()")
                add(f"[FILLED-CURVE] {snap_label}: {body}", ("FILLED", body))

    # Samples points along the path: a diagonal line's bounding box would flag
    # every nearby label.
    for line_mob in lines:
        if line_mob.get_stroke_opacity() < 0.2:      # dimmed / faded-out lines are intentional
            continue
        lbb = bb(line_mob)
        samples = None
        for txt in readables:
            tbb = bb(txt)
            if overlap_area(lbb, tbb) <= 0 or box_area(tbb) <= 0:
                continue
            if samples is None:
                samples = _path_samples(line_mob)
            pct = _path_fraction_inside(samples, tbb)
            if pct > 0:
                line_type = type(line_mob).__name__
                body = f"{line_type} crosses through {mob_label(txt)}"
                add(f"[LINE-CROSS {pct:.0%}] {snap_label}: {body}", ("LINE", body))
    return readables, all_mobs, lines, fb


class _Validator:
    """Snapshot checks, mixed in front of the scene class being checked: the scene keeps its own
    helper methods, class constants and super() calls."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self._issues = []
        self._seen = set()
        self._last = None
        self._anim_count = 0
        self._empties = []        # times the screen went from showing something to empty
        self._was_empty = True
        # Checks read geometry, never pixels: skip drawing (and copying) frames.
        r = self.renderer
        r.save_static_frame_data = lambda *a, **k: None
        r.update_frame = lambda *a, **k: None
        r.freeze_current_frame = lambda *a, **k: None

    def _add(self, msg, key):
        if key not in self._seen:
            self._seen.add(key)
            self._issues.append(msg)

    def play(self, *args, **kwargs):
        super().play(*args, **kwargs)
        self._anim_count += 1
        if len(args) == 1 and isinstance(args[0], Wait):
            return                # a hold: the wait() before it took this picture
        self._capture(f"after_play_{self._anim_count}")

    def wait(self, *args, **kwargs):
        self._capture(f"at_wait_{self._anim_count}")
        super().wait(*args, **kwargs)

    def _capture(self, label):
        mobs = _content(self)
        self._last = check_snapshot(label, mobs, _frame_box(self), self._add)
        empty = not any(_visible(m) for m in mobs)
        if empty and not self._was_empty:
            self._empties.append(float(self.renderer.time))
        self._was_empty = empty


def _make_validating_cls(scene_cls):
    """The scene class with snapshot capture in front (its name kept for beat timing)."""
    return type(f"V_{scene_cls.__name__}", (_Validator, scene_cls), {"_beat_scene_name": scene_cls.__name__})


_LOADED = {"module": None}


def _beats():
    """video_utils.beats as the scene file imported it. Only call after load_scenes(): the scene
    header put the tools folder on sys.path, and a bare `import beats` would be a second copy."""
    try:
        return importlib.import_module("video_utils.beats")
    except ImportError:
        return None


def _is_beat(bm, obj):
    if bm is None:
        return False
    return isinstance(obj, bm.BeatMixin) if not isinstance(obj, type) else issubclass(obj, bm.BeatMixin)


def _timing(bm):
    """durations.json: the one use_durations() loaded, else the scene file's DURATIONS_FILE."""
    if bm is not None and bm._STATE.get("T"):
        return bm._STATE["T"]
    f = getattr(_LOADED["module"], "DURATIONS_FILE", None)
    if f:
        try:
            return json.loads(Path(f).read_text())
        except (OSError, ValueError):
            return {}
    return {}


def _late_msg(e):
    tag = f"[SYNC-LATE] {e['seg']} {{{e['cue']}}}"
    if e["kind"] == "flow":
        return f"{tag}: the flow ends {e['delay']:.2f} s after its beat should start"
    after = e["start"] - e["cue_t"]
    if after > 0:
        return f"{tag}: starts {after:.2f} s after its cue"
    return f"{tag}: starts {e['delay']:.2f} s after its planned start ({e['lead']:.2f} s before its cue)"


def sync_issues(name, scene, bm, timing):
    """[SYNC-*] and [CLEAR] issues for one rendered scene."""
    out = []
    if not _is_beat(bm, scene):
        segs = (timing.get(name) or {}).get("segments") if isinstance(timing.get(name), dict) else None
        if isinstance(segs, dict) and any(isinstance(v, dict) and v.get("cues") for v in segs.values()):
            out.append(f"[SYNC-NONE] {name}: not a BeatScene; fire every cue with self.beat()")
        return out

    log = list(getattr(scene, "_sync", []))
    own = scene.beat_scene()
    foreign = set()
    for e in log:
        if e.get("foreign"):
            if e["seg"] not in foreign:
                foreign.add(e["seg"])
                out.append(f"[SYNC-SCENE] {name} fires {e['seg']}, which belongs to {e['scene']}")
        elif e["kind"] in ("beat", "flow") and e.get("late"):
            out.append(_late_msg(e))
        elif e["kind"] == "end" and e.get("overrun"):
            out.append(f"[SYNC-OVERRUN] {e['seg']}: runs {e['over']:.2f} s past its narration")
    if not own:
        return out

    plan = bm.scene_plan(own)
    fired = {(e["seg"], e["cue"]) for e in log if e["kind"] == "beat" and not e.get("foreign")}
    for s in plan:
        for cue in (s.data.get("cues") or {}):
            if (s.key, cue) not in fired:
                out.append(f"[SYNC-MISSING] {s.key} {{{cue}}}: no beat")
    if plan:
        # The picture must not outlast the scene's audio (the join cuts it): a last segment
        # without end_segment(), or anything played after it.
        last, end = plan[-1], plan[-1].hold_to
        over = float(scene.renderer.time) - end
        reported = any(e["kind"] == "end" and e["seg"] == last.key and e.get("overrun") for e in log)
        if over > bm.OVERRUN_TOL + 1e-6 and not reported:
            out.append(f"[SYNC-OVERRUN] {last.key}: runs {over:.2f} s past its narration")
        for t in getattr(scene, "_empties", []):
            if 0.5 < t < end - 1.0:
                out.append(f"[CLEAR] {name} at {t:.1f} s: the screen was emptied mid-scene; keep the scene's visual")
    return out


def _zone(mob, fb):
    bm = _beats()
    z = bm.zone_of(to_screen(mob.get_center(), fb)) if bm is not None else None
    return z or "no zone"


def _separating_move(mover, other, fb, buff=0.1):
    """The smallest one-axis move of `mover` that clears `other` (preferring moves that keep it
    inside the safe bounds): (distance, direction)."""
    opts = [(other[2] - mover[0] + buff, "right", (1, 0)), (mover[2] - other[0] + buff, "left", (-1, 0)),
            (other[3] - mover[1] + buff, "up", (0, 1)), (mover[3] - other[1] + buff, "down", (0, -1))]
    x0, x1, y0, y1 = safe_box(fb)

    def stays(o):
        d, _, (ux, uy) = o
        return (x0 <= mover[0] + ux * d and mover[2] + ux * d <= x1 and
                y0 <= mover[1] + uy * d and mover[3] + uy * d <= y1)

    best = min([o for o in opts if stays(o)] or opts, key=lambda o: o[0])
    return best[0], best[1]


def _overflow_fix(tbb, cbb):
    tw, th = tbb[2] - tbb[0], tbb[3] - tbb[1]
    cw, ch = cbb[2] - cbb[0], cbb[3] - cbb[1]
    if tw <= cw and th <= ch:
        dx = max(cbb[0] - tbb[0], 0) - max(tbb[2] - cbb[2], 0)
        dy = max(cbb[1] - tbb[1], 0) - max(tbb[3] - cbb[3], 0)
        parts = []
        if abs(dx) > 1e-3:
            parts.append(f"{'right' if dx > 0 else 'left'} {abs(dx):.2f}")
        if abs(dy) > 1e-3:
            parts.append(f"{'up' if dy > 0 else 'down'} {abs(dy):.2f}")
        if parts:
            return "move it " + " and ".join(parts)
    k = min(cw / tw if tw else 1, ch / th if th else 1) * 0.95
    return f"shrink it to {k:.0%} or grow the container"


def _scene_frames(e):
    """The traceback's lines in the scene file: where the scene code failed."""
    import traceback
    f = getattr(_LOADED["module"], "__file__", None)
    return [f"    line {fr.lineno} in {fr.name}: {(fr.line or '').strip()}"
            for fr in traceback.extract_tb(e.__traceback__) if f and fr.filename == f]


def validate_scene_class(scene_cls, verbose=False):
    name = scene_cls.__name__
    validating_cls = _make_validating_cls(scene_cls)
    try:
        scene = validating_cls(skip_animations=True)
        scene.render()
    except Exception as e:
        print(f"\n{name}: CRASH: {e}")
        for line in _scene_frames(e):
            print(line)
        import traceback; traceback.print_exc()
        return [f"CRASH: {e}"]

    issues, add = scene._issues, scene._add
    bm = _beats()
    for msg in sync_issues(scene_cls.__name__, scene, bm, _timing(bm)):
        add(msg, msg)

    if verbose and scene._last:
        readables, all_mobs, lines, fb = scene._last
        print(f"\n  Final frame — {len(readables)} readable, {len(all_mobs)} total, {len(lines)} lines:")
        for mob in readables:
            bb = bbox(mob)
            flag = " OOB!" if is_oob(bb, fb) else ""
            print(f"    {mob_label(mob):50s} ({bb[0]:+.2f},{bb[1]:+.2f})->({bb[2]:+.2f},{bb[3]:+.2f}){flag}")

    crashes = sum(1 for i in issues if "CRASH" in i)
    oob_n = sum(1 for i in issues if "[OOB]" in i)
    ovl_n = sum(1 for i in issues if "[OVERLAP" in i)
    overflow_n = sum(1 for i in issues if "[TEXT-OVERFLOW" in i)
    linecross_n = sum(1 for i in issues if "[LINE-CROSS" in i)
    filled_n = sum(1 for i in issues if "[FILLED-CURVE]" in i)
    sync_n = sum(1 for i in issues if "[SYNC-" in i)
    clear_n = sum(1 for i in issues if "[CLEAR]" in i)
    if issues:
        print(f"\n{name}: {oob_n} OOB, {ovl_n} overlaps, {overflow_n} overflows, {linecross_n} line-crosses, "
              f"{filled_n} filled curves, {sync_n} sync, {clear_n} clears, {crashes} crashes:")
        for i in issues:
            print(f"    {i}")
    else:
        print(f"{name}: no issues")
    return issues


def _grab(scene):
    """The scene's current picture, redrawn from its mobjects (right under skip_animations,
    and after self.add/remove too, unlike the last frame a play() left in camera.pixel_array)."""
    r = scene.renderer
    saved = getattr(r, "static_image", None)
    try:
        if hasattr(r, "static_image"):
            r.static_image = None
        r.update_frame(scene, ignore_skipping=True)
        return r.get_frame()
    finally:
        if hasattr(r, "static_image"):
            r.static_image = saved


def capture_segment_screenshots(filepath, scene_name=None):
    """Screenshots for the reviewer, fast (skip_animations, no video rendering).

    Beat scenes: the resting frame of every beat, as <Scene>_<seg>_<NNN>.png, plus frames.json
    ({"frames": [{file, scene, seg, cue, from, to}]}, from/to: the scene-relative seconds of
    narration the frame is up for). Other scenes: the frame right before each FadeOut(Group(*)),
    as <Scene>_seg_NN.png. Saved to review/<video_stem>/. Returns the saved PNG paths.
    """
    from PIL import Image

    path = Path(filepath).resolve()
    scenes = load_scenes(str(path))
    if scene_name:
        scenes = {scene_name: scenes[scene_name]}

    review_dir = path.resolve().parents[1] / "review" / path.stem
    review_dir.mkdir(parents=True, exist_ok=True)

    bm = _beats()
    all_pngs = []
    frames = []
    any_beat = False

    for name, cls in scenes.items():
        beat_scene = _is_beat(bm, cls)

        class ScreenshotScene:
            def __init__(self, *args, **kwargs):
                super().__init__(*args, **kwargs)
                self._shot_count = 0
                self._saved = []

            def play(self, *args, **kwargs):
                # Capture before FadeOut(Group(*)) clears the scene.
                is_fadeout_all = (
                    not beat_scene
                    and len(args) == 1
                    and isinstance(args[0], FadeOut)
                    and isinstance(args[0].mobject, Group)
                )
                if is_fadeout_all and self.mobjects:
                    self._shot_count += 1
                    img = Image.fromarray(_grab(self))
                    fname = f"{name}_seg_{self._shot_count:02d}.png"
                    out = review_dir / fname
                    img.save(str(out))
                    self._saved.append(out)
                super().play(*args, **kwargs)

        screenshot_cls = type(f"SS_{name}", (ScreenshotScene, cls), {"_beat_scene_name": name})

        config.quality = "low_quality"
        if PROFILE["name"] == "vertical":  # low_quality would reset to 854x480 landscape
            config.pixel_width, config.pixel_height = 540, 960
        config.save_last_frame = False
        config.write_to_movie = False

        shots = {"dir": review_dir, "frames": [], "paths": []}
        if beat_scene:
            any_beat = True
            bm._STATE["shots"] = shots
        scene = None
        try:
            scene = screenshot_cls(skip_animations=True)
            scene.render()
        except Exception as e:
            print(f"    CRASH: {e}")
        finally:
            if beat_scene:
                bm._STATE["shots"] = None
                frames += shots["frames"]
        saved = shots["paths"] if beat_scene else (scene._saved if scene is not None else [])
        for p in saved:
            print(f"    ✓ {p.name}")
            all_pngs.append(p)

    if any_beat:
        order = {n: i for i, n in enumerate(_timing(bm))}
        frames.sort(key=lambda f: (order.get(f["scene"], len(order)), f["from"]))
        (review_dir / "frames.json").write_text(json.dumps({"frames": frames}, indent=1))
        print(f"  frames.json: {len(frames)} frames")

    print(f"\n  {len(all_pngs)} screenshots saved to: {review_dir}")
    return all_pngs


def render_contact_sheets(filepath, scene_name=None):
    """Render scenes at 480p15 and extract 8-frame contact sheets."""
    path = Path(filepath).resolve()
    scenes = load_scenes(str(path))
    if scene_name:
        scenes = {scene_name: scenes[scene_name]}

    vid_num = path.stem.replace("video", "")
    review_dir = path.resolve().parents[1] / "review" / f"video{vid_num}"
    review_dir.mkdir(parents=True, exist_ok=True)

    proj_root = path.resolve().parents[1]

    for name in scenes:
        print(f"  Rendering {name} at 480p15...")
        cmd = [
            sys.executable, "-m", "manim", "render",
            "-ql", "--fps", "15", "--disable_caching",
            str(path), name,
        ]
        result = subprocess.run(cmd, capture_output=True, text=True, cwd=str(proj_root))
        if result.returncode != 0:
            print(f"    RENDER FAILED:\n{result.stderr[-500:]}")
            continue

        media_dir = proj_root.parent / "media" / "videos" / path.stem / "480p15"
        vid_file = media_dir / f"{name}.mp4"
        if not vid_file.exists():
            for p in media_dir.parent.rglob(f"{name}.mp4"):
                vid_file = p
                break

        if not vid_file.exists():
            print(f"    Could not find rendered video for {name}")
            continue

        sheet = review_dir / f"{name}.png"
        probe = subprocess.run(
            ["ffprobe", "-v", "quiet", "-show_entries", "format=duration",
             "-of", "csv=p=0", str(vid_file)],
            capture_output=True, text=True
        )
        duration = float(probe.stdout.strip())
        interval = duration / 8
        filter_str = f"select='lt(mod(t\\,{interval:.2f})\\,0.1)',scale=640:360,tile=4x2"
        subprocess.run(
            ["ffmpeg", "-y", "-i", str(vid_file),
             "-vf", filter_str, "-frames:v", "1", str(sheet)],
            capture_output=True
        )
        if sheet.exists():
            print(f"    ✓ Contact sheet: {sheet}")
        else:
            print(f"    ✗ Failed to create contact sheet")


def load_scenes(filepath):
    path = Path(filepath).resolve()
    spec = importlib.util.spec_from_file_location(path.stem, path)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[path.stem] = mod
    spec.loader.exec_module(mod)
    _LOADED["module"] = mod
    return {n: getattr(mod, n) for n in dir(mod)
            if isinstance(getattr(mod, n), type)
            and issubclass(getattr(mod, n), Scene)
            and getattr(mod, n) is not Scene
            and "construct" in getattr(mod, n).__dict__}


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("file")
    ap.add_argument("scene", nargs="?")
    ap.add_argument("-v", "--verbose", action="store_true")
    ap.add_argument("--render", action="store_true",
                    help="Render at 480p15 and generate contact sheet PNGs")
    ap.add_argument("--screenshots", action="store_true",
                    help="Capture segment-end screenshots (<1s/scene, no video render)")
    ap.add_argument("--media-dir", help="Manim's folder for this run: scenes checked at once each need their own "
                    "(Manim's LaTeX cache isn't safe for two at once)")
    args = ap.parse_args()
    # Manim's INFO logging and progress bars would bury what the scene coder reads (the report, or the error).
    config.verbosity = "WARNING"
    config.progress_bar = "none"
    if args.media_dir:
        config.media_dir = args.media_dir

    if args.screenshots:
        print("=== Screenshot Mode: capturing segment-end frames ===")
        capture_segment_screenshots(args.file, args.scene)
    elif args.render:
        print("=== Render Mode: generating contact sheets ===")
        render_contact_sheets(args.file, args.scene)
    else:
        scenes = load_scenes(args.file)
        if args.scene:
            scenes = {args.scene: scenes[args.scene]}
        total = 0
        for name, cls in scenes.items():
            total += len(validate_scene_class(cls, args.verbose))
        print(f"\nTOTAL: {total} issues across {len(scenes)} scenes")
        sys.exit(1 if total else 0)
