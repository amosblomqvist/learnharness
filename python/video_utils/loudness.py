"""Even narration loudness: every piece of speech is set to one level before the pieces are joined.

    from video_utils.loudness import normalize
    pcm = normalize(pcm, sr)          # float mono PCM in, the same speech at TARGET_LUFS out

Loudness is ITU-R BS.1770 integrated loudness (K-weighted, 400 ms blocks, -70 LUFS and -10 LU gates), the
measure behind LUFS meters. Speech generated sentence by sentence can differ by 10+ dB between takes; the
final mix (video-media.ts) then brings the whole narration to -16 LUFS. A peak the gain would push past
CEILING is rounded off by a soft knee instead of lowering the whole piece, so loud and quiet takes end level.
"""
from __future__ import annotations

import math

import numpy as np

TARGET_LUFS = -18.0       # each piece; the final mix lifts the whole narration to -16
CEILING = 10 ** (-1.0 / 20)  # -1 dBFS
MAX_GAIN_DB = 24.0        # never lift (or cut) a piece by more: a near-silent take stays near-silent
_BLOCK, _STEP = 0.4, 0.1  # BS.1770 gating blocks: 400 ms, 75 % overlap


def _biquad(kind: str, sr: int, fc: float, q: float, gain_db: float = 0.0):
    """BS.1770's two K-weighting stages for any sample rate (the RBJ forms pyloudnorm uses)."""
    a = 10 ** (gain_db / 40)
    w0 = 2 * math.pi * fc / sr
    alpha = math.sin(w0) / (2 * q)
    c = math.cos(w0)
    if kind == "high_shelf":
        sa = 2 * math.sqrt(a) * alpha
        b = [a * ((a + 1) + (a - 1) * c + sa), -2 * a * ((a - 1) + (a + 1) * c), a * ((a + 1) + (a - 1) * c - sa)]
        den = [(a + 1) - (a - 1) * c + sa, 2 * ((a - 1) - (a + 1) * c), (a + 1) - (a - 1) * c - sa]
    else:  # high_pass
        b = [(1 + c) / 2, -(1 + c), (1 + c) / 2]
        den = [1 + alpha, -2 * c, 1 - alpha]
    return np.array(b) / den[0], np.array(den) / den[0]


def lufs(pcm: np.ndarray, sr: int) -> float:
    """Integrated loudness of mono float PCM; -inf for silence. A piece under 400 ms is one block."""
    from scipy.signal import lfilter

    x = np.asarray(pcm, dtype=np.float64).reshape(-1)
    if x.size == 0:
        return float("-inf")
    for kind, fc, q, g in (("high_shelf", 1500.0, 1 / math.sqrt(2), 4.0), ("high_pass", 38.0, 0.5, 0.0)):
        b, a = _biquad(kind, sr, fc, q, g)
        x = lfilter(b, a, x)
    block, step = int(_BLOCK * sr), int(_STEP * sr)
    if x.size <= block:
        z = np.array([np.mean(x ** 2)])
    else:
        starts = range(0, x.size - block + 1, step)
        z = np.array([np.mean(x[s:s + block] ** 2) for s in starts])
    with np.errstate(divide="ignore"):
        loud = -0.691 + 10 * np.log10(z)
    z = z[loud > -70.0]
    if z.size == 0:
        return float("-inf")
    rel = -0.691 + 10 * math.log10(float(np.mean(z))) - 10.0
    with np.errstate(divide="ignore"):
        z = z[-0.691 + 10 * np.log10(z) > rel]
    return -0.691 + 10 * math.log10(float(np.mean(z)))


def _soft_limit(x: np.ndarray, ceiling: float = CEILING) -> np.ndarray:
    """Leave samples under 80 % of the ceiling alone; round the rest off smoothly below it."""
    knee = 0.8 * ceiling
    mag = np.abs(x)
    over = mag > knee
    if not over.any():
        return x
    out = x.copy()
    out[over] = np.sign(x[over]) * (knee + (ceiling - knee) * np.tanh((mag[over] - knee) / (ceiling - knee)))
    return out


def normalize(pcm: np.ndarray, sr: int, target: float = TARGET_LUFS) -> np.ndarray:
    """The same speech at `target` LUFS (gain within ±MAX_GAIN_DB), peaks kept under -1 dBFS."""
    x = np.asarray(pcm, dtype=np.float32).reshape(-1)
    level = lufs(x, sr)
    if not math.isfinite(level):
        return x
    gain_db = max(-MAX_GAIN_DB, min(MAX_GAIN_DB, target - level))
    return _soft_limit(x * np.float32(10 ** (gain_db / 20))).astype(np.float32)
