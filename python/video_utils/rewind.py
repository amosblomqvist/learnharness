"""Rewind-loop ending for shorts: the rendered video plays backward at high speed, with ghosted
motion trails,
landing exactly on frame 0 so the short loops seamlessly into a rewatch.

Manim can't play a scene in reverse, so this is done in post with ffmpeg. Frames are dropped
*before* `reverse`, so only ~duration × fps frames are buffered (a 3 s rewind of a 1080×1920 short
holds ~90 frames, not the whole video).

Usage (in build_<project>.py, after rendering; the scene stops where the loop line begins):
    from video_utils.rewind import add_rewind
    add_rewind(rendered_mp4, rewound_mp4, duration=loop_seconds)     # video only; mux audio after
"""
import re
import subprocess
import tempfile
from pathlib import Path

from video_utils.captions import ffmpeg_with_libass

ICON_Y = 0.68          # icon centre, as a fraction of frame height (above the caption band)


def _duration(ff: str, video) -> float:
    """Container duration in seconds, parsed from `ffmpeg -i` (imageio's ffmpeg ships no ffprobe)."""
    err = subprocess.run([ff, "-hide_banner", "-i", str(video)], capture_output=True, text=True).stderr
    m = re.search(r"Duration: (\d+):(\d+):([\d.]+)", err)
    if not m:
        raise RuntimeError(f"Can't read duration of {video}")
    h, mnt, s = m.groups()
    return int(h) * 3600 + int(mnt) * 60 + float(s)


def _video_size(ff: str, video) -> tuple[int, int, float]:
    err = subprocess.run([ff, "-hide_banner", "-i", str(video)], capture_output=True, text=True).stderr
    m = re.search(r"Video:.*?(\d{2,5})x(\d{2,5})", err)
    f = re.search(r"([\d.]+) fps", err)
    return int(m.group(1)), int(m.group(2)), float(f.group(1)) if f else 30.0


def rewind_icon(path, height: int = 90, color=(255, 255, 255, 230)) -> Path:
    """A ◀◀ icon drawn as two triangles (no font needed), transparent background."""
    from PIL import Image, ImageDraw
    w = int(height * 1.7)
    img = Image.new("RGBA", (w, height), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    half = w // 2
    for x0 in (0, half):
        d.polygon([(x0, height // 2), (x0 + half, 0), (x0 + half, height)], fill=color)
    img.save(path)
    return Path(path)


def add_rewind(video, output, duration: float, icon: bool = False, trails: bool = True) -> Path:
    """Write `video` followed by a `duration`-second reversed fast replay of it (video only).

    The replay covers the whole video, so it ends on frame 0: the short loops cleanly.
    Mux the narration onto `output` afterwards; the rewind plays under the last (loop) line.
    trails: ghosted motion echoes during the replay (ffmpeg `lagfun`; reads well on the dark background).
    icon:   optional ◀◀ that fades in and out. Off by default: platforms auto-loop, so the icon is redundant (user preference).
    """
    ff = ffmpeg_with_libass()
    src = _duration(ff, video)
    w, h, fps = _video_size(ff, video)
    k = src / duration                                     # speed-up factor
    with tempfile.TemporaryDirectory() as tmp:
        inputs = ["-i", str(video), "-i", str(video)]
        rev = f"[1:v]setpts=PTS/{k:.6f},fps={fps:g},reverse,trim=duration={duration:.3f},setpts=PTS-STARTPTS"
        if trails:
            rev += ",lagfun=decay=0.82"
        if icon:
            ico = rewind_icon(Path(tmp) / "rewind.png", height=max(40, h // 21))
            fade = min(0.25, duration / 4)
            inputs += ["-loop", "1", "-t", f"{duration:.3f}", "-i", str(ico)]
            rev += (f"[r];[2:v]format=rgba,fade=in:st=0:d={fade:.3f}:alpha=1,"
                    f"fade=out:st={duration - fade:.3f}:d={fade:.3f}:alpha=1[ico];"
                    f"[r][ico]overlay=(W-w)/2:H*{ICON_Y}-h/2:shortest=1")
        graph = f"{rev}[rv];[0:v][rv]concat=n=2:v=1:a=0[v]"
        subprocess.run([ff, "-y", "-v", "error", *inputs, "-filter_complex", graph, "-map", "[v]",
                        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-r", f"{fps:g}", str(output)],
                       check=True)
    return Path(output)
