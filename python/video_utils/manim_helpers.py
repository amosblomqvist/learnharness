"""Shared Manim helpers: CText (kerning fix), sync helpers, standard boilerplate.

Usage in any video_<project>.py:
    from video_utils.manim_helpers import *
"""
import json
from pathlib import Path
from manim import *

# ── Standard config ──────────────────────────────────────
BG = "#0c0c0f"   # neutral near-black (user preference; was navy #1a1a2e)
config.background_color = BG

# Shorts: one categorical palette, same meaning all the way through (see SKILL.md, user's short format)
CAT_BLUE, CAT_ORANGE, CAT_GREEN, CAT_RED = "#58C4DD", "#F5A05A", "#83C167", "#FC6255"
CATEGORICAL = [CAT_BLUE, CAT_ORANGE, CAT_GREEN]
GRID_COLOR = "#3a3d44"   # faint frame / grid lines
POINT_COLOR = "#F2F2F2"  # unassigned data points

# 3b1b font — CMU Serif if installed, system default otherwise
# Install CMU Serif for authentic 3b1b look:
#   Linux:   sudo apt install fonts-cmu
#   macOS:   brew install --cask font-cmu-serif
#   Windows: download from https://www.ctan.org/pkg/cm-unicode
import subprocess, shutil
def _font_available(name):
    """Check if a font is available on the system."""
    if shutil.which("fc-list"):  # Linux/macOS with fontconfig
        try:
            result = subprocess.run(["fc-list", f":family={name}"], capture_output=True, text=True, timeout=5)
            return bool(result.stdout.strip())
        except Exception:
            return False
    return False  # Windows or no fontconfig — use system default

if _font_available("CMU Serif"):
    Text.set_default(font="CMU Serif")

# ── Standard colors ──────────────────────────────────────
# TEAL and GOLD are Manim's own (no override); the 3b1b palette lives in video_utils.beats.
ACCENT  = "#e94560"
ACCENT2 = "#0f3460"
SOFT_WHITE = "#eaeaea"
DIMMED  = "#555555"

# ── Profiles: landscape (default) / vertical short ──────
PROFILE = {"name": "landscape"}

def vertical():
    """Switch to a 9:16 short (Reels / Shorts / TikTok): 1080x1920, 30 fps,
    frame 9 x 16 units. Call at module top, right after the imports —
    it overrides any -q/--fps flags given on the command line."""
    config.pixel_width, config.pixel_height = 1080, 1920
    config.frame_rate = 30
    config.frame_height = 16.0
    config.frame_width = 9.0
    PROFILE["name"] = "vertical"

def safe_bounds():
    """(x_min, x_max, y_min, y_max) where content may go.
    Vertical keeps out of the top 14% (account name), bottom 25% (captions
    + platform UI) and right 10% (like/share buttons), plus a 0.4 left margin."""
    if PROFILE["name"] == "vertical":
        return (-4.1, 3.6, -4.0, 5.76)
    return (-6.5, 6.5, -3.5, 3.5)

def min_font_size():
    return 40 if PROFILE["name"] == "vertical" else 24

def fit(m, max_width=None, max_height=None):
    """Shrink m to fit, never enlarge. (Manim CE has no set_max_width: that call
    silently sets an unused attribute.)"""
    if max_width is not None and m.width > max_width:
        m.scale_to_fit_width(max_width)
    if max_height is not None and m.height > max_height:
        m.scale_to_fit_height(max_height)
    return m

def park(m, direction=UL, buff=0.2):
    """Profile-aware to_corner / to_edge: place m against the safe zone (UL, UP, DR, ...).
    Use instead of to_corner(UL) / to_edge(UP), which leave the vertical safe zone."""
    x0, x1, y0, y1 = safe_bounds()
    dx, dy = direction[0], direction[1]
    if dx < 0:
        m.shift((x0 + buff - m.get_left()[0]) * RIGHT)
    elif dx > 0:
        m.shift((x1 - buff - m.get_right()[0]) * RIGHT)
    else:
        m.shift(((x0 + x1) / 2 - m.get_center()[0]) * RIGHT)
    if dy > 0:
        m.shift((y1 - buff - m.get_top()[1]) * UP)
    elif dy < 0:
        m.shift((y0 + buff - m.get_bottom()[1]) * UP)
    return m

# ── Motion polish ────────────────────────────────────────
# Entrances AND exits ease out (start fast, settle); on-screen moves/morphs ease in-out.
# Ease-in is never used for things the viewer is watching: it starts slow, so old content
# hangs on and then snaps away at the exact moment attention is on it.

def cubic_bezier(x1, y1, x2, y2):
    """CSS-style cubic-bezier(x1, y1, x2, y2) as a Manim rate function (t in [0, 1] -> progress)."""
    def bez(u, a, b):                      # 1D cubic bezier with P0=0, P3=1
        return 3 * a * u * (1 - u) ** 2 + 3 * b * u ** 2 * (1 - u) + u ** 3

    def f(t):
        if t <= 0:
            return 0.0
        if t >= 1:
            return 1.0
        lo, hi = 0.0, 1.0                  # x(u) is monotonic for x1, x2 in [0, 1]: bisect for u
        for _ in range(40):
            mid = (lo + hi) / 2
            if bez(mid, x1, x2) < t:
                lo = mid
            else:
                hi = mid
        return bez((lo + hi) / 2, y1, y2)
    return f

EASE_OUT    = cubic_bezier(0.23, 1, 0.32, 1)      # strong ease-out: entrances and exits
EASE_IN_OUT = cubic_bezier(0.77, 0, 0.175, 1)    # strong ease-in-out: moves, morphs, header swaps
EASE_IN     = rate_functions.ease_in_cubic        # kept for old scenes only; don't use on watched content
EXIT_SPEED  = 0.6                                 # exits take 60% of the matching entrance time

# Duration tokens (seconds). Shorts stay within 0.4–1.0 s per reveal; use these, not hand-typed values.
DUR_FAST, DUR, DUR_SLOW = 0.4, 0.6, 0.9
STAGGER_GAP = 0.06                                # 60 ms between items in a staggered group

def pop_in(m, scale=0.94, run_time=DUR, **kw):
    """Fade in from 94% size (never from nothing; 90–97% reads as 'arriving', less balloons in)."""
    return FadeIn(m, scale=scale, run_time=run_time, rate_func=EASE_OUT, **kw)

def pop_out(m, scale=0.96, run_time=max(DUR_FAST, DUR * EXIT_SPEED), **kw):
    """Quicker exit that still eases out — leaves immediately instead of lingering then snapping."""
    return FadeOut(m, scale=scale, run_time=run_time, rate_func=EASE_OUT, **kw)

def stagger(*anims, gap=STAGGER_GAP, item=None, max_total=DUR_SLOW + 0.3, lag_ratio=None, **kw):
    """Sequential reveal with a constant gap in SECONDS between items, whatever the item count.

    Each item runs `item` seconds (default: its own run_time) and starts `gap` s after the previous,
    so 4 edges and 7 layers share one rhythm. The total is capped at `max_total` by shrinking the gap
    (down to 30 ms), then the items. Don't pass run_time to self.play() for a stagger — that rescales
    it; the group already carries the right length. `lag_ratio` overrides everything (legacy).
    """
    if lag_ratio is not None:
        return LaggedStart(*anims, lag_ratio=lag_ratio, **kw)
    n = len(anims)
    item = item if item is not None else max(a.run_time for a in anims) if anims else DUR
    if n > 1 and item + gap * (n - 1) > max_total:
        gap = max(0.03, (max_total - item) / (n - 1))
        if item + gap * (n - 1) > max_total:
            item = max(DUR_FAST, max_total - gap * (n - 1))
        if item + gap * (n - 1) > max_total:       # very large groups: gap below 30 ms is fine
            gap = max(0.0, (max_total - item) / (n - 1))
    for a in anims:
        a.run_time = item
    total = item + gap * (n - 1) if n else item
    return LaggedStart(*anims, lag_ratio=(gap / item) if item else 0, run_time=total, **kw)

def header_to(old, new, run_time=0.8, **kw):
    """Swap the header in place. MathTex → MathTex keeps shared terms still (TransformMatchingTex),
    so an accumulating formula visibly grows; anything else cross-fades. Manim's smooth easing."""
    if isinstance(old, MathTex) and isinstance(new, MathTex):
        return TransformMatchingTex(old, new, run_time=run_time, rate_func=smooth, **kw)
    return FadeTransform(old, new, run_time=run_time, rate_func=smooth, **kw)

# ── CText: fix Pango kerning ────────────────────────────
_SF = 8  # scale factor

def CText(*args, font_size=36, **kwargs):
    """Crisp Text with proper kerning.
    Renders at 8x font size then scales down to fix Pango's bad kerning
    at small sizes (known manim issue #2844).
    Pango's layout box is the output pixel size, so at 8x every few words would
    wrap; widen it while building (restored after). Use VGroup lines for line breaks.
    """
    pw, ph = config.pixel_width, config.pixel_height
    fw, fh = config.frame_width, config.frame_height
    text_dir = config.text_dir
    config.pixel_width, config.pixel_height = pw * _SF, ph * _SF
    # Manim's SVG cache key ignores the layout width: keep unwrapped SVGs apart
    # from any wrapped ones cached by older versions of this helper.
    config.text_dir = str(Path(config.get_dir("text_dir")) / "ctext_nowrap")
    try:
        t = Text(*args, font_size=font_size * _SF, **kwargs)
    finally:
        config.pixel_width, config.pixel_height = pw, ph
        config.frame_width, config.frame_height = fw, fh
        config.text_dir = text_dir
    t.scale(1.0 / _SF)
    return t

# ── Timing / sync helpers ───────────────────────────────

def load_timing(durations_file: str | Path) -> dict:
    """Load full timing data from durations.json."""
    try:
        with open(durations_file) as f:
            return json.load(f)
    except FileNotFoundError:
        return {}


def make_sync_helpers(durations_file: str | Path):
    """Create sync helper functions bound to a specific durations.json.

    Usage:
        seg_dur, cue_t, until, sync, fill = make_sync_helpers(DURATIONS_FILE)
    """
    timing = load_timing(durations_file)

    def seg_dur(key, default=30.0):
        return timing.get("segments", {}).get(key, default)

    def cue_t(seg_key, cue_name):
        for v in timing.values():
            if isinstance(v, dict) and "segments" in v:
                seg = v["segments"].get(seg_key)
                if seg:
                    return seg.get("cues", {}).get(cue_name)
        return None

    def until(seg_key, cue_name, elapsed, min_rt=0.5):
        """Seconds until next cue. Use as run_time to fill gap with animation."""
        t = cue_t(seg_key, cue_name)
        if t is not None:
            return max(t - elapsed, min_rt)
        return 2.0

    def sync_fn(scene, seg_key, cue_name, elapsed):
        """Wait until cue time. Use sparingly — prefer filling with animation."""
        t = cue_t(seg_key, cue_name)
        if t is not None:
            gap = t - elapsed
            if gap > 0.05:
                scene.wait(gap)
                return elapsed + gap
        return elapsed

    def fill(scene, target, elapsed):
        """Pad remaining time at segment end. Keep < 3s."""
        r = target - elapsed
        if r > 0.05:
            scene.wait(r)

    return seg_dur, cue_t, until, sync_fn, fill
