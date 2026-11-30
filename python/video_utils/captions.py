"""Caption generation from durations.json.

Usage:
    from video_utils.captions import generate_srt, generate_ass_words
    generate_srt("audio/video1/durations.json", "output/video1.srt")          # soft subs
    generate_ass_words("audio/short/durations.json", "output/short.ass")      # shorts, burn in:
    #   ffmpeg -i video.mp4 -vf "ass=short.ass" -c:a copy short.mp4
"""
import json
import shutil
import subprocess
from pathlib import Path

DEFAULT_SEGMENT_GAP = 0.5  # durations.json files written before "meta" existed


def _has_ass_filter(exe: str) -> bool:
    try:
        out = subprocess.run([exe, "-hide_banner", "-filters"], capture_output=True, text=True, timeout=30).stdout
    except (OSError, subprocess.TimeoutExpired):
        return False
    return " ass " in out


def ffmpeg_with_libass() -> str:
    """Path to an ffmpeg that can burn subtitles. Many builds (e.g. Homebrew's) lack libass;
    then fall back to the static build shipped by `pip install imageio-ffmpeg`."""
    system = shutil.which("ffmpeg")
    if system and _has_ass_filter(system):
        return system
    try:
        import imageio_ffmpeg
        exe = imageio_ffmpeg.get_ffmpeg_exe()
        if _has_ass_filter(exe):
            return exe
    except ImportError:
        pass
    raise RuntimeError("No ffmpeg with libass found. Run: pip install imageio-ffmpeg")


# Full-video burned-in look: small, bottom-hugging, semi-transparent box
SRT_STYLE = ("FontName=Arial,FontSize=11,PrimaryColour=&H00FFFFFF,OutlineColour=&H80000000,"
             "Outline=1,BorderStyle=4,BackColour=&H80000000,MarginV=8,MarginL=60,MarginR=60")


def burn_captions(video, captions, output, force_style: str | None = SRT_STYLE) -> None:
    """Burn an .ass or .srt file into `video`, copying the audio stream.
    .srt files get `force_style` (the full-video look by default); .ass files carry their own style."""
    captions = Path(captions).resolve()
    # filter args need ':' and '\' escaped, then the whole value single-quoted
    arg = str(captions).replace("\\", "\\\\").replace(":", "\\:").replace("'", "\\'")
    if captions.suffix == ".ass":
        vf = f"ass='{arg}'"
    else:
        vf = f"subtitles='{arg}'" + (f":force_style='{force_style}'" if force_style else "")
    subprocess.run([ffmpeg_with_libass(), "-y", "-v", "error", "-i", str(video),
                    "-vf", vf, "-c:v", "libx264", "-pix_fmt", "yuv420p",
                    "-c:a", "copy", str(output)], check=True)


def _srt_time(seconds: float) -> str:
    ms_total = int(round(seconds * 1000))
    h, rem = divmod(ms_total, 3_600_000)
    m, rem = divmod(rem, 60_000)
    s, ms = divmod(rem, 1000)
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"


def _ass_time(seconds: float) -> str:
    cs_total = int(round(seconds * 100))
    h, rem = divmod(cs_total, 360_000)
    m, rem = divmod(rem, 6000)
    s, cs = divmod(rem, 100)
    return f"{h}:{m:02d}:{s:02d}.{cs:02d}"


def _sentences(timing: dict, segment_gap: float | None):
    """Yield (absolute_sentence_start, sentence) in playback order."""
    if segment_gap is None:
        segment_gap = timing.get("meta", {}).get("segment_gap", DEFAULT_SEGMENT_GAP)
    cumulative = 0.0
    for scene_data in timing.values():
        if not isinstance(scene_data, dict) or "segments" not in scene_data:
            continue
        seg_offset = 0.0
        for seg in scene_data["segments"].values():
            for sent in seg.get("sentences", []):
                yield cumulative + seg_offset + sent["start"], sent
            seg_offset += seg["duration"] + segment_gap
        cumulative += scene_data.get("scene_duration", seg_offset)


def generate_srt(durations_json, output_srt, segment_gap: float | None = None) -> None:
    """Write an SRT file using the exact sentence timing already in durations.json.

    The segment gap is read from durations.json "meta" (0.5 s if absent).
    """
    with open(durations_json) as f:
        timing = json.load(f)
    with open(output_srt, "w") as out:
        for idx, (t0, sent) in enumerate(_sentences(timing, segment_gap), start=1):
            t1 = t0 + (sent["end"] - sent["start"])
            out.write(f"{idx}\n{_srt_time(t0)} --> {_srt_time(t1)}\n{sent['text']}\n\n")


def _ass_escape(text: str) -> str:
    # "{...}" would start an override block; "\n", "\h" etc. are libass escapes.
    return text.replace("{", "(").replace("}", ")").replace("\\", "\\⁠")


def _sentence_words(sent: dict) -> list[dict]:
    """Sentence-relative word timings; even split of the text when the backend gave none."""
    words = sent.get("words") or []
    if words:
        return words
    dur = sent["end"] - sent["start"]
    toks = sent["text"].split()
    step = dur / max(len(toks), 1)
    return [{"text": t, "start": i * step, "end": (i + 1) * step} for i, t in enumerate(toks)]


_BREAK_AFTER = set(".,?!;:")


def _chunks(words: list[dict], text: str, size: int) -> list[list[int]]:
    """Group word indices into chunks of <= size, ending a chunk at punctuation.
    Word tokens carry no punctuation, so each word is located in the sentence text."""
    chunks, cur, cursor = [], [], 0
    for i, w in enumerate(words):
        cur.append(i)
        brk = w["text"].rstrip("\"'”’)")[-1:] in _BREAK_AFTER  # token kept its punctuation
        pos = text.find(w["text"], cursor)
        if pos != -1:
            cursor = pos + len(w["text"])
            nxt = text[cursor:cursor + 2].lstrip("\"'”’)")
            brk = brk or (bool(nxt) and nxt[0] in _BREAK_AFTER)
        if brk or len(cur) == size:
            chunks.append(cur)
            cur = []
    if cur:
        chunks.append(cur)
    return chunks


_ASS_HEADER = """[Script Info]
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,{font},{size},&H00FFFFFF,&H00FFFFFF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,6,0,2,80,140,{margin_v},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""


def generate_ass_words(durations_json, output_ass, words_per_chunk: int = 3,
                       font: str = "Arial", font_size: int = 84, margin_v: int = 380,
                       highlight: str = "&H0000E5FF&", segment_gap: float | None = None) -> int:
    """Short-form captions for a 1080x1920 video: 1-3 words on screen, current word highlighted.

    One event per word; the event shows the word's chunk with that word colored.
    Placed bottom-center, `margin_v` px up so it sits just above the platform UI.
    Returns the number of events written.
    """
    with open(durations_json) as f:
        timing = json.load(f)

    events = []
    for sent_start, sent in _sentences(timing, segment_gap):
        words = _sentence_words(sent)
        sent_len = sent["end"] - sent["start"]
        for idxs in _chunks(words, sent["text"], words_per_chunk):
            chunk = [words[k] for k in idxs]
            for j, (k, w) in enumerate(zip(idxs, chunk)):
                end = words[k + 1]["start"] if k + 1 < len(words) else sent_len
                parts = [_ass_escape(x["text"]) for x in chunk]
                parts[j] = f"{{\\c{highlight}}}{parts[j]}{{\\c&H00FFFFFF&}}"
                events.append(f"Dialogue: 0,{_ass_time(sent_start + w['start'])},"
                              f"{_ass_time(sent_start + end)},Default,,0,0,0,,{' '.join(parts)}")

    with open(output_ass, "w") as out:
        out.write(_ASS_HEADER.format(font=font, size=font_size, margin_v=margin_v))
        out.write("\n".join(events) + "\n")
    return len(events)
