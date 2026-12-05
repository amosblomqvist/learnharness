"""An even background under cloned-voice speech.

    from video_utils.background import even_background
    pcm = even_background(pcm, sr)    # one take in (float mono, already normalized), the same speech out

ZONOS3 gives every take its own room sound: a low rumble, a haze between words, louder in some takes than
in others. Joined sentence by sentence, the narration's background changes at every sentence and drops to
silence in the gaps between them. This brings each take's background down to one quiet level (TARGET_DB),
measured from the take's own quietest moments, cuts the rumble under the voice, and fades the take's edges so
it starts and ends cleanly. The speech itself is left as it is.
"""
from __future__ import annotations

import numpy as np

TARGET_DB = -75.0         # where every take's background ends up (dBFS, after loudness.normalize)
MAX_CUT_DB = 30.0         # never take the background down by more
QUIET_PCT = 20            # a take's quietest fifth (of 20 ms frames, or of STFT frames) is its background
MARGIN_DB, SOFT_DB = 6.0, 6.0   # a sound 6 dB over the background starts to pass, 12 dB over passes whole
RUMBLE_HZ = (50.0, 90.0)  # cut below the first, ramp up to the second: under a voice's lowest notes
FADE_IN_S, FADE_OUT_S = 0.01, 0.02
N_FFT, HOP = 2048, 512


def _level_db(pcm: np.ndarray, sr: int) -> np.ndarray:
    n = int(sr * 0.02)
    frames = pcm[: len(pcm) // n * n].reshape(-1, n)
    return 20 * np.log10(np.sqrt((frames ** 2).mean(1)) + 1e-9)


def even_background(pcm: np.ndarray, sr: int) -> np.ndarray:
    from scipy.ndimage import uniform_filter
    from scipy.signal import istft, stft

    x = np.array(pcm, dtype=np.float32).reshape(-1)  # a copy: the fades work in place
    if len(x) >= 2 * N_FFT:
        f, _, spec = stft(x, fs=sr, window="hann", nperseg=N_FFT, noverlap=N_FFT - HOP)
        mag = np.abs(spec)  # [freq, time]
        energy = (mag[(f > 100) & (f < 8000)] ** 2).sum(0)
        noise = mag[:, energy <= np.percentile(energy, QUIET_PCT)].mean(1) + 1e-9
        over = 20 * np.log10(mag + 1e-12) - 20 * np.log10(noise)[:, None]
        passing = uniform_filter(np.clip((over - MARGIN_DB) / SOFT_DB, 0.0, 1.0), size=(7, 5), mode="nearest")
        level = _level_db(x, sr)
        background = float(level[level <= np.percentile(level, QUIET_PCT)].mean())
        floor = 10 ** (-np.clip(background - TARGET_DB, 0.0, MAX_CUT_DB) / 20)
        gain = floor + (1 - floor) * passing
        gain *= (np.clip((f - RUMBLE_HZ[0]) / (RUMBLE_HZ[1] - RUMBLE_HZ[0]), 0.0, 1.0) ** 2)[:, None]
        _, y = istft(spec * gain, fs=sr, window="hann", nperseg=N_FFT, noverlap=N_FFT - HOP)
        x = np.pad(y[: len(x)], (0, max(0, len(x) - len(y)))).astype(np.float32)
    n_in, n_out = min(int(sr * FADE_IN_S), len(x)), min(int(sr * FADE_OUT_S), len(x))
    x[:n_in] *= np.linspace(0.0, 1.0, n_in, dtype=np.float32)
    x[len(x) - n_out:] *= np.linspace(1.0, 0.0, n_out, dtype=np.float32)
    return x
