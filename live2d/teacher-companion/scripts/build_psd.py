#!/usr/bin/env python3
"""
Build the Live2D Cubism multi-layer PSD project (2048x2048, 7 groups, 36 layers)
for the LearnHarness teacher companion character.

Pipeline:
1. Load 1024x1024 anchor-locked Nano Banana structural/expression passes + Ref2 panel.
2. Upscale 2x (Lanczos4) to 2048x2048, perform chroma-key matting with green despill.
3. Surgically extract & align all 36 Live2D layers with occlusion continuity and
   zero hair/seam bleed.
4. Write individual full-canvas 2048x2048 transparent PNGs under layers/<group>/.
5. Write a standard Adobe Photoshop RGB 8-bit multi-layer PSD with nested lsct folder
   groups, UTF-16BE Unicode layer names, PackBits RLE compression, and visibility flags.
6. Render verification composites: master/preview_composite.png, expressions/preview_grid.png,
   and a 36-layer contact sheet for visual QA.
"""

from __future__ import annotations

import json
import struct
from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw

# ---------------------------------------------------------------------------
# Paths
# ---------------------------------------------------------------------------
PROJECT_ROOT = Path("/Users/jzj/codes/learnharness/live2d/teacher-companion")
BRAIN_DIR = Path("/Users/jzj/.gemini/antigravity/brain/d54ff083-f6af-41cb-baaf-3bfc2598f1e9")
SCRATCH_DIR = BRAIN_DIR / "scratch"

RAW_FILES = {
    "master": BRAIN_DIR / "00_master_bust_raw_v3_1797137137095.jpg",
    "s1_noglasses": BRAIN_DIR / "01_no_glasses_s1_1797137216970.jpg",
    "s2_blankhead": BRAIN_DIR / "01_s2_blank_head_base_1797137212532.jpg",
    "s3_backhair": BRAIN_DIR / "s3_back_hair_layer_1797137212954.jpg",
    "s4_fronthair": BRAIN_DIR / "s4_front_hair_isolated_1797137214343.jpg",
    "s5_shirt": BRAIN_DIR / "s5_shirt_skirt_no_cardigan_no_head_1797137216766.jpg",
    "s6_body": BRAIN_DIR / "s6_headless_body_clean_shoulders_1797137217278.jpg",
    "e1_happy": BRAIN_DIR / "pass_e1_happy_laughing_no_glasses_1797137236752.jpg",
    "e2_think": BRAIN_DIR / "e2_thinking_chintap_bust_1797137238181.jpg",
    "e4_cheek": BRAIN_DIR / "e4_hand_cheek_surprised_mouth_1797137234178.jpg",
    "e5_point": BRAIN_DIR / "e5_pointing_gesture_1797137247136.jpg",
    "ref2": BRAIN_DIR / ".user_uploaded/media_1797136376014_c917b66d.jpg",
}

CANVAS = 2048  # 2x the 1024x1024 master coordinate system
S = 2          # Coordinate scale multiplier (1024 -> 2048)


# ---------------------------------------------------------------------------
# Image Helpers: Loading, Chroma-Key Matting, Despill, Polygon Masks
# ---------------------------------------------------------------------------
def load_rgb_2048(path: Path) -> np.ndarray:
    im = Image.open(path).convert("RGB")
    arr = np.array(im)
    if arr.shape[0] != CANVAS or arr.shape[1] != CANVAS:
        arr = cv2.resize(arr, (CANVAS, CANVAS), interpolation=cv2.INTER_LANCZOS4)
    return arr


def chroma_key_rgba(rgb: np.ndarray, low_th: float = 24.0, high_th: float = 115.0) -> np.ndarray:
    """Extract clean anti-aliased RGBA from flat #00FF00 green screen with despill."""
    r = rgb[:, :, 0].astype(np.float32)
    g = rgb[:, :, 1].astype(np.float32)
    b = rgb[:, :, 2].astype(np.float32)
    max_rb = np.maximum(r, b)
    g_excess = g - max_rb

    alpha = np.clip((high_th - g_excess) / (high_th - low_th), 0.0, 1.0)
    alpha[g_excess > high_th] = 0.0
    alpha[g_excess < low_th] = 1.0

    edge_band = (alpha > 0.0) & (alpha < 1.0)
    alpha_blur = cv2.GaussianBlur(alpha, (3, 3), 0.6)
    alpha = np.where(edge_band, 0.5 * alpha + 0.5 * alpha_blur, alpha)

    fg_bin = (alpha > 0.08).astype(np.uint8)
    num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(fg_bin, connectivity=8)
    for i in range(1, num_labels):
        if stats[i, cv2.CC_STAT_AREA] < 36:
            alpha[labels == i] = 0.0

    out_r = r.copy()
    out_g = g.copy()
    out_b = b.copy()

    near_edge = cv2.dilate((alpha < 0.99).astype(np.uint8), np.ones((7, 7), np.uint8)) > 0
    semi = (alpha > 0.01) & (alpha < 0.995)
    a_safe = np.maximum(alpha, 0.15)
    out_g_unmix = np.where(semi, (out_g - (1.0 - alpha) * 255.0) / a_safe, out_g)
    out_r_unmix = np.where(semi, out_r / np.maximum(alpha, 0.45), out_r)
    out_b_unmix = np.where(semi, out_b / np.maximum(alpha, 0.45), out_b)

    out_r = np.where(semi, np.clip(out_r_unmix, 0, 255), out_r)
    out_b = np.where(semi, np.clip(out_b_unmix, 0, 255), out_b)
    out_g = np.where(semi, np.clip(out_g_unmix, 0, 255), out_g)

    despill_cap = np.maximum(out_r, out_b) + 3.0
    out_g = np.where(near_edge & (out_g > despill_cap), despill_cap, out_g)

    out_r[alpha <= 0.005] = 0
    out_g[alpha <= 0.005] = 0
    out_b[alpha <= 0.005] = 0

    rgba = np.stack([
        np.clip(out_r, 0, 255).astype(np.uint8),
        np.clip(out_g, 0, 255).astype(np.uint8),
        np.clip(out_b, 0, 255).astype(np.uint8),
        np.clip(alpha * 255.0, 0, 255).astype(np.uint8),
    ], axis=2)
    return rgba


def poly_mask_1024(pts_1024: list[tuple[float, float]], feather: int = 0) -> np.ndarray:
    m = np.zeros((CANVAS, CANVAS), dtype=np.uint8)
    pts = np.array([[int(round(x * S)), int(round(y * S))] for x, y in pts_1024], dtype=np.int32)
    cv2.fillPoly(m, [pts], 255)
    mf = m.astype(np.float32) / 255.0
    if feather > 0:
        k = feather * 2 + 1
        mf = cv2.GaussianBlur(mf, (k, k), feather * 0.45)
    return mf


def rect_mask_1024(x0: float, y0: float, x1: float, y1: float, feather: int = 0) -> np.ndarray:
    return poly_mask_1024([(x0, y0), (x1, y0), (x1, y1), (x0, y1)], feather=feather)


def apply_mask(rgba: np.ndarray, mask_f: np.ndarray) -> np.ndarray:
    out = rgba.copy()
    a = out[:, :, 3].astype(np.float32) * np.clip(mask_f, 0.0, 1.0)
    out[:, :, 3] = np.clip(np.round(a), 0, 255).astype(np.uint8)
    out[out[:, :, 3] == 0, :3] = 0
    return out


def alpha_over(dst: np.ndarray, src: np.ndarray, opacity: float = 1.0) -> np.ndarray:
    sa = (src[:, :, 3].astype(np.float32) / 255.0) * opacity
    da = dst[:, :, 3].astype(np.float32) / 255.0
    out_a = sa + da * (1.0 - sa)
    safe = np.maximum(out_a, 1e-6)
    sr = src[:, :, :3].astype(np.float32)
    dr = dst[:, :, :3].astype(np.float32)
    out_rgb = (sr * sa[:, :, None] + dr * da[:, :, None] * (1.0 - sa[:, :, None])) / safe[:, :, None]
    out = np.zeros_like(dst)
    out[:, :, :3] = np.clip(np.round(out_rgb), 0, 255).astype(np.uint8)
    out[:, :, 3] = np.clip(np.round(out_a * 255.0), 0, 255).astype(np.uint8)
    return out


def extract_diff_feature(
    src_rgb: np.ndarray,
    base_rgb: np.ndarray,
    roi_mask_f: np.ndarray,
    diff_low: float = 12.0,
    diff_high: float = 42.0,
    unmix_base: bool = True,
    keep_min_area: int = 20,
    exclude_mask_f: np.ndarray | None = None,
) -> np.ndarray:
    """Extract a facial feature via diff against blank head base, with optional hair exclusion."""
    diff = np.linalg.norm(src_rgb.astype(np.float32) - base_rgb.astype(np.float32), axis=2)
    a = np.clip((diff - diff_low) / max(diff_high - diff_low, 1.0), 0.0, 1.0)
    a *= roi_mask_f
    if exclude_mask_f is not None:
        a *= (1.0 - np.clip(exclude_mask_f, 0.0, 1.0))

    if keep_min_area > 0:
        bmask = (a > 0.14).astype(np.uint8)
        n, labels, stats, _ = cv2.connectedComponentsWithStats(bmask, connectivity=8)
        for i in range(1, n):
            if stats[i, cv2.CC_STAT_AREA] < keep_min_area:
                a[labels == i] = 0.0

    a = cv2.GaussianBlur(a, (3, 3), 0.5) * (roi_mask_f > 0.01)
    if exclude_mask_f is not None:
        a *= (1.0 - np.clip(exclude_mask_f, 0.0, 1.0))

    rgb = src_rgb.astype(np.float32)
    if unmix_base:
        base_f = base_rgb.astype(np.float32)
        semi = (a > 0.05) & (a < 0.98)
        a_safe = np.maximum(a, 0.25)
        unmixed = (rgb - (1.0 - a[:, :, None]) * base_f) / a_safe[:, :, None]
        rgb = np.where(semi[:, :, None], np.clip(unmixed, 0, 255), rgb)

    out = np.zeros((CANVAS, CANVAS, 4), dtype=np.uint8)
    out[:, :, :3] = np.clip(np.round(rgb), 0, 255).astype(np.uint8)
    out[:, :, 3] = np.clip(np.round(a * 255.0), 0, 255).astype(np.uint8)
    out[out[:, :, 3] == 0, :3] = 0
    return out


# ---------------------------------------------------------------------------
# Specialized Surgical Layer Extractors
# ---------------------------------------------------------------------------
def build_eye_parts(s1_rgb: np.ndarray, s2_rgb: np.ndarray, hair_excl: np.ndarray, side: str):
    """
    Split one eye ('R' = viewer's left, 'L' = viewer's right) into 3 clean Live2D parts:
      - Eye_White_<side>: continuous full almond sclera strictly inside the lash opening
      - Eye_Iris_<side>: clean iris + pupil + specular highlights (moves inside sclera)
      - Eye_Lash_<side>: crisp upper eyelash, eyelid crease, lower lash (zero hair bleed)
    """
    if side == "R":  # viewer's left
        x0, x1 = 428 * S, 496 * S
        cx, cy = 463 * S, 229 * S
        ex_min, ex_max = 434 * S, 491 * S
    else:  # viewer's right
        x0, x1 = 528 * S, 596 * S
        cx, cy = 561 * S, 229 * S
        ex_min, ex_max = 531 * S, 589 * S
    y0, y1 = 202 * S, 254 * S

    patch = s1_rgb[y0:y1, x0:x1]
    base_p = s2_rgb[y0:y1, x0:x1]
    hexcl = hair_excl[y0:y1, x0:x1]
    ph, pw = patch.shape[:2]

    hsv = cv2.cvtColor(patch, cv2.COLOR_RGB2HSV)
    gray = cv2.cvtColor(patch, cv2.COLOR_RGB2GRAY).astype(np.float32)
    diff = np.linalg.norm(patch.astype(np.float32) - base_p.astype(np.float32), axis=2)

    r, g, b = patch[:, :, 0].astype(np.float32), patch[:, :, 1].astype(np.float32), patch[:, :, 2].astype(np.float32)
    sclera_seed = ((b > 178) & (g > 180) & (r > 188) & ((r - b) < 25) & (diff > 10) & (hexcl < 0.3)).astype(np.uint8)
    sclera_seed[: (216 * S - y0), :] = 0
    sclera_seed[(245 * S - y0) :, :] = 0

    yy, xx = np.mgrid[y0:y1, x0:x1]
    dist_c = np.sqrt(((xx - cx) / (19.0 * S)) ** 2 + ((yy - cy) / (19.0 * S)) ** 2)

    amber_iris = (hsv[:, :, 1] > 45) & (hsv[:, :, 2] < 225) & (dist_c < 1.12) & (yy > 216 * S) & (yy < 245 * S)
    iris_core = amber_iris | ((gray < 110) & (dist_c < 0.85) & (yy > 218 * S))
    ys_i, xs_i = np.where(iris_core)
    if len(xs_i) > 40:
        icx = float(np.median(xs_i)) + x0
        icy = float(np.median(ys_i)) + y0
        irx = np.clip((np.percentile(xs_i, 98) - np.percentile(xs_i, 2)) * 0.51, 14.0 * S, 19.0 * S)
        iry = np.clip((np.percentile(ys_i, 98) - np.percentile(ys_i, 2)) * 0.53, 13.5 * S, 18.0 * S)
    else:
        icx, icy, irx, iry = cx, cy + 2 * S, 16.5 * S, 16.0 * S

    iris_norm = np.sqrt(((xx - icx) / irx) ** 2 + ((yy - icy) / iry) ** 2)
    iris_alpha = np.clip((1.02 - iris_norm) / 0.08, 0.0, 1.0)

    # Full continuous almond sclera strictly inside the lid boundary
    eye_interior = ((sclera_seed > 0) | ((iris_norm <= 0.94) & (yy >= 216 * S))).astype(np.uint8)
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9))
    eye_interior = cv2.morphologyEx(eye_interior, cv2.MORPH_CLOSE, kernel)
    n, labels, stats, _ = cv2.connectedComponentsWithStats(eye_interior, connectivity=8)
    best_lbl = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA])) if n > 1 else 0
    sclera_mask = (labels == best_lbl).astype(np.float32)
    # Trim anything sticking above the upper lash curve (y < 215*S)
    sclera_mask[yy < 215 * S] = 0.0
    sclera_mask = cv2.GaussianBlur(sclera_mask, (5, 5), 0.9)

    ys_s, _ = np.where(sclera_mask > 0.5)
    top_s = ys_s.min() if len(ys_s) else (216 * S - y0)
    bot_s = ys_s.max() if len(ys_s) else (244 * S - y0)
    grad_t = np.clip((np.arange(ph)[:, None] - top_s) / max(bot_s - top_s, 1.0), 0.0, 1.0)
    shadow_w = np.clip((0.36 - grad_t) / 0.36, 0.0, 1.0) ** 1.4
    white_rgb = np.zeros((ph, pw, 3), dtype=np.float32)
    white_rgb[:, :, 0] = 252.0 * (1.0 - shadow_w) + 216.0 * shadow_w
    white_rgb[:, :, 1] = 250.0 * (1.0 - shadow_w) + 213.0 * shadow_w
    white_rgb[:, :, 2] = 250.0 * (1.0 - shadow_w) + 220.0 * shadow_w

    eye_white = np.zeros((CANVAS, CANVAS, 4), dtype=np.uint8)
    eye_white[y0:y1, x0:x1, :3] = np.clip(white_rgb, 0, 255).astype(np.uint8)
    eye_white[y0:y1, x0:x1, 3] = np.clip(sclera_mask * 255.0, 0, 255).astype(np.uint8)
    eye_white[eye_white[:, :, 3] == 0, :3] = 0

    # Eye_Iris clipped cleanly inside the eye aperture (excluding upper lash arc)
    upper_lash_cut = (gray < 75) & (yy < (icy - iry * 0.48))
    iris_a = iris_alpha * (~upper_lash_cut).astype(np.float32) * (1.0 - hexcl)
    iris_a = np.maximum(iris_a, np.clip((0.95 - iris_norm) / 0.06, 0.0, 1.0) * (yy >= (icy - iry * 0.62)))
    # Clip iris top softly to sclera_mask dilated 3px so it never pokes above upper lash
    iris_bound = cv2.dilate((sclera_mask > 0.2).astype(np.uint8), np.ones((7, 7), np.uint8)).astype(np.float32)
    iris_a = cv2.GaussianBlur((iris_a * iris_bound).astype(np.float32), (3, 3), 0.5)

    eye_iris = np.zeros((CANVAS, CANVAS, 4), dtype=np.uint8)
    eye_iris[y0:y1, x0:x1, :3] = patch
    eye_iris[y0:y1, x0:x1, 3] = np.clip(iris_a * 255.0, 0, 255).astype(np.uint8)
    eye_iris[eye_iris[:, :, 3] == 0, :3] = 0

    # Eye_Lash: upper eyelash, double eyelid crease, lower lash (strictly excluding front hair!)
    lash_roi = ((yy >= 205 * S) & (yy <= 247 * S) & (xx >= ex_min) & (xx <= ex_max)).astype(np.float32)
    inner_iris_excl = (iris_norm < 0.90) & (yy > (icy - iry * 0.52))
    is_dark_line = (gray < 148) & (diff > 22)
    is_crease = (yy >= 205 * S) & (yy <= 217 * S) & (diff > 18) & (gray < 195)
    lash_raw = ((is_dark_line | is_crease) & (~inner_iris_excl)).astype(np.float32) * lash_roi * (1.0 - hexcl)

    lash_dil = cv2.dilate((lash_raw > 0.4).astype(np.uint8), np.ones((5, 5), np.uint8))
    lash_alpha = (
        np.clip((diff - 14.0) / 36.0, 0.0, 1.0)
        * (lash_dil > 0)
        * (~inner_iris_excl)
        * lash_roi
        * (1.0 - hexcl)
        * (1.0 - np.clip((gray - 175.0) / 35.0, 0.0, 1.0))
    )
    lb = (lash_alpha > 0.14).astype(np.uint8)
    n, labels, stats, _ = cv2.connectedComponentsWithStats(lb, connectivity=8)
    for i in range(1, n):
        if stats[i, cv2.CC_STAT_AREA] < 18:
            lash_alpha[labels == i] = 0.0

    a_safe = np.maximum(lash_alpha, 0.25)
    semi = (lash_alpha > 0.04) & (lash_alpha < 0.96)
    l_rgb = patch.astype(np.float32)
    l_unmix = (l_rgb - (1.0 - lash_alpha[:, :, None]) * base_p.astype(np.float32)) / a_safe[:, :, None]
    l_rgb = np.where(semi[:, :, None], np.clip(l_unmix, 0, 255), l_rgb)

    eye_lash = np.zeros((CANVAS, CANVAS, 4), dtype=np.uint8)
    eye_lash[y0:y1, x0:x1, :3] = np.clip(l_rgb, 0, 255).astype(np.uint8)
    eye_lash[y0:y1, x0:x1, 3] = np.clip(lash_alpha * 255.0, 0, 255).astype(np.uint8)
    eye_lash[eye_lash[:, :, 3] == 0, :3] = 0

    return eye_white, eye_iris, eye_lash


def build_glasses_parts(master_rgb: np.ndarray, s1_rgb: np.ndarray):
    """Extract Glasses_Frame from master vs s1 diff and clean translucent Glasses_Lens."""
    roi = rect_mask_1024(414, 198, 610, 266, feather=2)
    diff = np.linalg.norm(master_rgb.astype(np.float32) - s1_rgb.astype(np.float32), axis=2)

    gray_m = cv2.cvtColor(master_rgb, cv2.COLOR_RGB2GRAY).astype(np.float32)
    frame_a = np.clip((diff - 18.0) / 42.0, 0.0, 1.0) * roi
    yy, xx = np.mgrid[0:CANVAS, 0:CANVAS]
    in_nosepad = (xx >= 490 * S) & (xx <= 534 * S) & (yy >= 224 * S) & (yy <= 252 * S)
    frame_color_ok = cv2.dilate(((gray_m < 145) | in_nosepad).astype(np.uint8), np.ones((7, 7), np.uint8)) > 0
    frame_a *= frame_color_ok

    fb = (frame_a > 0.2).astype(np.uint8)
    n, labels, stats, _ = cv2.connectedComponentsWithStats(fb, connectivity=8)
    keep = np.zeros_like(fb)
    for i in range(1, n):
        if stats[i, cv2.CC_STAT_AREA] >= 45:
            keep[labels == i] = 1
    frame_a *= cv2.dilate(keep, np.ones((5, 5), np.uint8))

    a_safe = np.maximum(frame_a, 0.25)
    semi = (frame_a > 0.04) & (frame_a < 0.96)
    rgb = master_rgb.astype(np.float32)
    unmix = (rgb - (1.0 - frame_a[:, :, None]) * s1_rgb.astype(np.float32)) / a_safe[:, :, None]
    rgb = np.where(semi[:, :, None], np.clip(unmix, 0, 255), rgb)

    glasses_frame = np.zeros((CANVAS, CANVAS, 4), dtype=np.uint8)
    glasses_frame[:, :, :3] = np.clip(rgb, 0, 255).astype(np.uint8)
    glasses_frame[:, :, 3] = np.clip(frame_a * 255.0, 0, 255).astype(np.uint8)
    glasses_frame[glasses_frame[:, :, 3] == 0, :3] = 0

    solid_frame = cv2.morphologyEx((glasses_frame[:, :, 3] > 90).astype(np.uint8), cv2.MORPH_CLOSE, np.ones((7, 7), np.uint8))
    ff = (1 - solid_frame).astype(np.uint8)
    mask_ff = np.zeros((CANVAS + 2, CANVAS + 2), np.uint8)
    cv2.floodFill(ff, mask_ff, (0, 0), 2)
    holes = (ff == 1).astype(np.uint8)

    n, labels, stats, _ = cv2.connectedComponentsWithStats(holes, connectivity=8)
    lens_mask = np.zeros((CANVAS, CANVAS), dtype=np.float32)
    for i in range(1, n):
        if stats[i, cv2.CC_STAT_AREA] > 2000:
            lens_mask[labels == i] = 1.0

    lens_mask = cv2.GaussianBlur(cv2.dilate(lens_mask, np.ones((5, 5), np.uint8)), (5, 5), 1.0)
    streak1 = np.exp(-(((xx - 450 * S) + 0.75 * (yy - 220 * S)) / (10.0 * S)) ** 2)
    streak2 = np.exp(-(((xx - 472 * S) + 0.75 * (yy - 234 * S)) / (4.5 * S)) ** 2) * 0.65
    streak3 = np.exp(-(((xx - 548 * S) + 0.75 * (yy - 220 * S)) / (10.0 * S)) ** 2)
    streak4 = np.exp(-(((xx - 570 * S) + 0.75 * (yy - 234 * S)) / (4.5 * S)) ** 2) * 0.65
    spec = np.clip(streak1 + streak2 + streak3 + streak4, 0.0, 1.0)

    glasses_lens = np.zeros((CANVAS, CANVAS, 4), dtype=np.uint8)
    glasses_lens[:, :, 0] = 242
    glasses_lens[:, :, 1] = 249
    glasses_lens[:, :, 2] = 255
    glasses_lens[:, :, 3] = np.clip(lens_mask * (0.11 + 0.24 * spec) * 255.0, 0, 255).astype(np.uint8)
    glasses_lens[glasses_lens[:, :, 3] == 0, :3] = 0

    return glasses_frame, glasses_lens


def build_front_hair_parts(s4_rgba: np.ndarray):
    """Split s4_fronthair into Hairpin (inpainted out of hair base), Hair_Bangs, Hair_Side_L, Hair_Side_R."""
    rgb = s4_rgba[:, :, :3].copy()
    alpha = s4_rgba[:, :, 3].astype(np.float32) / 255.0
    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
    yy, xx = np.mgrid[0:CANVAS, 0:CANVAS]

    # 1. Hairpin
    pin_roi = (xx >= 588 * S) & (xx <= 622 * S) & (yy >= 174 * S) & (yy <= 230 * S) & (alpha > 0.3)
    is_gold = pin_roi & (hsv[:, :, 0] >= 10) & (hsv[:, :, 0] <= 34) & (hsv[:, :, 1] >= 75) & (hsv[:, :, 2] >= 125)
    pin_mask = cv2.morphologyEx(is_gold.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((7, 7), np.uint8))
    pin_mask = cv2.dilate(pin_mask, np.ones((5, 5), np.uint8))
    hairpin = apply_mask(s4_rgba, cv2.GaussianBlur(pin_mask.astype(np.float32), (3, 3), 0.7))

    # Inpaint gold hairpin out of front hair RGB so Hairpin is a true independent accessory!
    inpaint_mask = cv2.dilate(pin_mask, np.ones((5, 5), np.uint8))
    # Only inpaint pixels that belong to hair
    inpaint_mask = (inpaint_mask & (s4_rgba[:, :, 3] > 60)).astype(np.uint8) * 255
    s4_clean = s4_rgba.copy()
    s4_clean[:, :, :3] = cv2.inpaint(rgb, inpaint_mask, 7, cv2.INPAINT_TELEA)

    side_r_mask = poly_mask_1024([
        (370, 175), (446, 175), (456, 230), (454, 460), (370, 460)
    ], feather=10)
    side_l_mask = poly_mask_1024([
        (566, 175), (645, 175), (645, 460), (556, 460), (558, 230)
    ], feather=10)
    bangs_mask = poly_mask_1024([
        (370, 50), (645, 50), (645, 222), (574, 240), (562, 260),
        (454, 260), (440, 240), (370, 222)
    ], feather=10)

    hair_side_r = apply_mask(s4_clean, side_r_mask)
    hair_side_l = apply_mask(s4_clean, side_l_mask)
    hair_bangs = apply_mask(s4_clean, bangs_mask)

    return hairpin, hair_bangs, hair_side_l, hair_side_r


def build_head_and_neck_parts(s2_rgba: np.ndarray):
    """Split s2_blankhead cleanly into Face_Base, Ear_L, Ear_R, and pure-skin Neck_Shadow."""
    rgb = s2_rgba[:, :, :3]
    alpha = s2_rgba[:, :, 3].astype(np.float32) / 255.0
    yy, xx = np.mgrid[0:CANVAS, 0:CANVAS]

    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    jaw_y = np.full(CANVAS, 338 * S, dtype=np.float32)
    for x in range(425 * S, 600 * S):
        xn = (x / S - 512.0) / 86.0
        y_exp = int((333.0 - 70.0 * (xn ** 2)) * S)
        y_lo = max(250 * S, y_exp - 18)
        y_hi = min(344 * S, y_exp + 18)
        col = gray[y_lo:y_hi, x]
        if len(col) > 0:
            idx = int(np.argmin(col))
            jaw_y[x] = (y_lo + idx + 2.0) if col[idx] < 150 else (y_exp + 2.0)
    jaw_y[425 * S : 600 * S] = cv2.GaussianBlur(jaw_y[425 * S : 600 * S].reshape(1, -1), (1, 15), 3.0).ravel()

    ear_r_cut = np.where((yy >= 216 * S) & (yy <= 274 * S), 426 * S + (yy - 216 * S) * 0.14, 400 * S)
    ear_l_cut = np.where((yy >= 216 * S) & (yy <= 274 * S), 598 * S - (yy - 216 * S) * 0.14, 624 * S)

    face_mask = ((yy <= jaw_y[None, :]) & (yy >= 75 * S) & (xx >= ear_r_cut) & (xx <= ear_l_cut)).astype(np.float32)
    face_base = apply_mask(s2_rgba, cv2.GaussianBlur(face_mask, (3, 3), 0.7))

    ear_r_mask = ((yy >= 214 * S) & (yy <= 276 * S) & (xx >= 398 * S) & (xx <= ear_r_cut + 10)).astype(np.float32)
    ear_l_mask = ((yy >= 214 * S) & (yy <= 276 * S) & (xx >= ear_l_cut - 10) & (xx <= 626 * S)).astype(np.float32)
    ear_r = apply_mask(s2_rgba, cv2.GaussianBlur(ear_r_mask, (5, 5), 1.0))
    ear_l = apply_mask(s2_rgba, cv2.GaussianBlur(ear_l_mask, (5, 5), 1.0))

    # Neck_Shadow: PURE skin + outer side neck lines, EXCLUDING bottom dark collar V-line so Shirt_Torso sits cleanly on top!
    neck_roi = (yy >= 306 * S) & (yy <= 436 * S) & (xx >= 464 * S) & (xx <= 560 * S)
    r, g, b = rgb[:, :, 0].astype(np.float32), rgb[:, :, 1].astype(np.float32), rgb[:, :, 2].astype(np.float32)
    is_skin = ((r - b) > 16) & (r > 180) & (g > 130) & (alpha > 0.5) & neck_roi
    # Keep dark side outline of neck (y < 368), NOT the collar V-line below y=365
    is_side_neck_line = (gray < 150) & (yy < 368 * S) & neck_roi & (cv2.dilate(is_skin.astype(np.uint8), np.ones((7, 7), np.uint8)) > 0)
    # Paint clean continuous skin extending slightly below collar V (y=370..434) behind Shirt_Torso!
    neck_core = (is_skin | is_side_neck_line).astype(np.uint8)
    neck_core = cv2.morphologyEx(neck_core, cv2.MORPH_CLOSE, np.ones((7, 7), np.uint8))

    # Build clean skin-colored neck layer (replace any accidental dark collar pixels below y=368 with clean neck skin)
    neck_rgba = s2_rgba.copy()
    bad_collar_px = (yy >= 364 * S) & (gray < 185) & (neck_core > 0)
    if np.any(bad_collar_px):
        neck_rgba[:, :, :3] = cv2.inpaint(
            neck_rgba[:, :, :3],
            cv2.dilate(bad_collar_px.astype(np.uint8), np.ones((7, 7), np.uint8)) * 255,
            9, cv2.INPAINT_TELEA,
        )
    neck_mask = cv2.GaussianBlur(neck_core.astype(np.float32), (5, 5), 0.9)
    neck_shadow = apply_mask(neck_rgba, neck_mask)

    return face_base, ear_l, ear_r, neck_shadow


def build_body_parts(s6_rgba: np.ndarray, s5_rgba: np.ndarray):
    """
    Cleanly separate body into 5 gap-free layers:
      - Skirt_Top, Shirt_Torso (trimmed inside cardigan width so sleeves never poke out!),
      - Arm_R, Arm_L (generous shoulder overlap behind Cardigan_Front),
      - Cardigan_Front (generous overlap over arm shoulder seams -> ZERO white slit!)
    """
    rgb5 = s5_rgba[:, :, :3]
    a5 = s5_rgba[:, :, 3].astype(np.float32) / 255.0
    hsv5 = cv2.cvtColor(rgb5, cv2.COLOR_RGB2HSV)

    rgb6 = s6_rgba[:, :, :3]
    a6 = s6_rgba[:, :, 3].astype(np.float32) / 255.0
    hsv6 = cv2.cvtColor(rgb6, cv2.COLOR_RGB2HSV)
    yy, xx = np.mgrid[0:CANVAS, 0:CANVAS]

    # 1. Skirt_Top (navy skirt from s5_shirt)
    is_navy = (a5 > 0.3) & (yy >= 680 * S) & (xx >= 335 * S) & (xx <= 690 * S) & (hsv5[:, :, 2] < 125)
    skirt_bin = cv2.morphologyEx(is_navy.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((15, 15), np.uint8))
    n, labels, stats, _ = cv2.connectedComponentsWithStats(skirt_bin, connectivity=8)
    best = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA])) if n > 1 else 0
    skirt_mask = cv2.GaussianBlur((labels == best).astype(np.float32), (3, 3), 0.6)
    skirt_top = apply_mask(s5_rgba, skirt_mask)

    # 2. Shirt_Torso: white collared shirt torso from s5_shirt, cleanly trimmed to torso chest width
    # (x=392..632) so white shirt sleeves NEVER poke out behind cardigan/arm shoulder seams!
    r5, b5 = rgb5[:, :, 0].astype(np.float32), rgb5[:, :, 2].astype(np.float32)
    is_neck_skin = (yy < 430 * S) & (xx > 455 * S) & (xx < 568 * S) & ((r5 - b5) > 16)
    shirt_poly = poly_mask_1024([
        (434, 322), (590, 322), (632, 372), (624, 520), (602, 696),
        (420, 696), (398, 520), (392, 372)
    ], feather=4)
    shirt_mask = shirt_poly * (1.0 - np.clip(skirt_mask, 0.0, 1.0)) * (~is_neck_skin).astype(np.float32)
    shirt_torso = apply_mask(s5_rgba, shirt_mask)

    # 3. Arm_R (viewer's left) and Arm_L (viewer's right) with generous inward shoulder cap overlap!
    is_navy6 = (a6 > 0.3) & (yy >= 680 * S) & (hsv6[:, :, 2] < 120) & (hsv6[:, :, 0] >= 90) & (hsv6[:, :, 0] <= 145)
    arm_r_poly = poly_mask_1024([
        (248, 368), (392, 368), (384, 472), (370, 578), (356, 712),
        (348, 846), (336, 985), (248, 985)
    ], feather=3)
    arm_l_poly = poly_mask_1024([
        (632, 368), (776, 368), (776, 985), (688, 985), (676, 846),
        (668, 712), (654, 578), (640, 472)
    ], feather=3)
    arm_r = apply_mask(s6_rgba, arm_r_poly * (~is_navy6).astype(np.float32))
    arm_l = apply_mask(s6_rgba, arm_l_poly * (~is_navy6).astype(np.float32))

    # 4. Cardigan_Front: beige knitted cardigan torso & shoulders cleanly overlapping Arm_R/Arm_L seam!
    r6, b6 = rgb6[:, :, 0].astype(np.float32), rgb6[:, :, 2].astype(np.float32)
    is_beige = (a6 > 0.3) & ((r6 - b6) > 16) & (yy >= 342 * S) & (yy <= 860 * S)
    in_neck = (yy < 432 * S) & (xx > 450 * S) & (xx < 574 * S)
    in_hands = yy > 858 * S

    center_open = poly_mask_1024([
        (444, 320), (576, 320), (574, 430), (558, 560), (554, 690),
        (574, 865), (432, 865), (458, 690), (460, 560), (442, 430)
    ], feather=1)

    # Overlap Arm_R/Arm_L at the upper shoulder/armpit cleanly (no gap!)
    torso_cardigan_poly = poly_mask_1024([
        (338, 354), (456, 344), (572, 344), (686, 354),
        (680, 468), (668, 576), (658, 712), (656, 856),
        (566, 858), (556, 690), (456, 690), (440, 858),
        (348, 856), (356, 712), (366, 576), (362, 468)
    ], feather=2)

    beige_clean = (is_beige & (~in_neck) & (~in_hands)).astype(np.uint8)
    beige_clean = cv2.morphologyEx(beige_clean, cv2.MORPH_CLOSE, np.ones((23, 23), np.uint8))
    beige_clean = cv2.dilate(beige_clean, np.ones((5, 5), np.uint8))
    card_mask = torso_cardigan_poly * beige_clean.astype(np.float32) * (1.0 - center_open * 0.98) * (~is_navy6).astype(np.float32)
    is_white_shirt_px = ((r6 - b6) < 12) & (b6 > 200) & (xx > 432 * S) & (xx < 584 * S) & (yy < 700 * S)
    card_mask *= (~is_white_shirt_px).astype(np.float32)
    cardigan_front = apply_mask(s6_rgba, cv2.GaussianBlur(card_mask, (3, 3), 0.6))

    return cardigan_front, shirt_torso, skirt_top, arm_l, arm_r


def extract_raised_arm_gesture(
    expr_rgba: np.ndarray,
    master_rgb: np.ndarray,
    arm_poly_1024: list[tuple[float, float]],
    strip_dark_hair_above_y1024: float | None = None,
) -> np.ndarray:
    """
    Extract a complete raised right arm + sleeve + hand gesture cleanly, stripping any
    stray dark-brown background hair slivers caught behind the raised fingers!
    """
    mask = poly_mask_1024(arm_poly_1024, feather=2)
    out = apply_mask(expr_rgba, mask)

    if strip_dark_hair_above_y1024 is not None:
        yy, _ = np.mgrid[0:CANVAS, 0:CANVAS]
        rgb = out[:, :, :3]
        hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
        r, g, b = rgb[:, :, 0].astype(np.float32), rgb[:, :, 1].astype(np.float32), rgb[:, :, 2].astype(np.float32)

        # Skin & beige cardigan are bright (V > 140); dark brown hair is dark (V < 125) and warm brown
        # Keep bright skin/cuff + thin 3px dark outline immediately adjacent to bright skin/cuff!
        in_hand_zone = (yy < strip_dark_hair_above_y1024 * S) & (out[:, :, 3] > 20)
        is_bright_hand = in_hand_zone & (hsv[:, :, 2] > 142) & ((r - b) > 10)
        # Close tiny finger crease lines inside bright hand
        bright_closed = cv2.morphologyEx(is_bright_hand.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((11, 11), np.uint8))
        # Allow 4px dark lineart border around bright hand/cuff
        hand_keep = cv2.dilate(bright_closed, np.ones((9, 9), np.uint8)) > 0

        # Also keep pixels that clearly differ from master_rgb's hair (skin over hair)
        kill_hair = in_hand_zone & (~hand_keep)
        keep_f = (~kill_hair).astype(np.float32)
        keep_f = cv2.GaussianBlur(keep_f, (3, 3), 0.5)
        out = apply_mask(out, keep_f)

    return out


def build_hand_glasses_from_ref2(ref2_path: Path, e4_rgba: np.ndarray) -> np.ndarray:
    """
    Build pixel-accurate Hand_Glasses (E3) from the user's original Ref2 bottom-right panel
    using exact eye-center landmark registration (scale = 3.58), cleanly masking ONLY the
    hand + ribbed cuff + forearm in Ref2 space (ZERO hair bleed!) and joining seamlessly
    to the raised beige elbow/shoulder sleeve from e4_cheek.
    """
    ref2 = np.array(Image.open(ref2_path).convert("RGB"))
    panel = ref2[288:576, 505:800]  # (288, 295, 3)

    # Exact measured landmarks from ref2_br_grid.png vs face_grid_s1.png:
    # Ref2 eye midpoint = (133.5, 113.0), glasses outer-left corner = (87.0, 108.0)
    # Master (2048) eye midpoint = (512.0 * 2, 231.0 * 2) = (1024.0, 462.0),
    # Master (2048) glasses outer-left corner = (420.0 * 2, 224.0 * 2) = (840.0, 448.0)
    scale = 3.62
    tx = 840.0 - 87.0 * scale + 6.0   # Nudge fingers right onto exact outer rim corner!
    ty = 448.0 - 108.0 * scale

    # Build razor-clean hand + ribbed cuff polygon in Ref2 panel coordinates FIRST!
    # Cut cleanly right below the ribbed cuff so it joins smoothly onto e4's full beige sleeve
    # without flaring outside the outer sleeve silhouette!
    ph, pw = panel.shape[:2]
    p_mask = np.zeros((ph, pw), dtype=np.uint8)
    pts_panel = np.array([
        [89, 98], [91, 114], [87, 134], [84, 152], [77, 174],
        [81, 194], [78, 218], [41, 212], [43, 180], [49, 172],
        [47, 134], [61, 112], [75, 99],
    ], dtype=np.int32)
    cv2.fillPoly(p_mask, [pts_panel], 255)

    # Remove pure white background outside hand/sleeve in panel
    p_gray = cv2.cvtColor(panel, cv2.COLOR_RGB2GRAY)
    p_sat = cv2.cvtColor(panel, cv2.COLOR_RGB2HSV)[:, :, 1]
    is_white = ((p_gray > 246) & (p_sat < 10)).astype(np.uint8)
    ff = is_white.copy()
    m_ff = np.zeros((ph + 2, pw + 2), np.uint8)
    cv2.floodFill(ff, m_ff, (0, 0), 2)
    fg_panel = (ff != 2).astype(np.float32) * (p_mask.astype(np.float32) / 255.0)
    fg_panel = cv2.GaussianBlur(fg_panel, (3, 3), 0.6)

    # Warp RGB + Alpha to 2048x2048
    M = np.array([[scale, 0.0, tx], [0.0, scale, ty]], dtype=np.float32)
    warped_rgb = cv2.warpAffine(panel, M, (CANVAS, CANVAS), flags=cv2.INTER_LANCZOS4, borderValue=(255, 255, 255))
    warped_a = cv2.warpAffine(fg_panel, M, (CANVAS, CANVAS), flags=cv2.INTER_LINEAR, borderValue=0.0)

    # Gently fade bottom edge of cuff (y=415..445 in 1024 coords) into raised e4 sleeve
    yy, _ = np.mgrid[0:CANVAS, 0:CANVAS]
    fade_bot = np.clip((446 * S - yy) / (26.0 * S), 0.0, 1.0)
    warped_a *= fade_bot

    hand_top = np.zeros((CANVAS, CANVAS, 4), dtype=np.uint8)
    hand_top[:, :, :3] = warped_rgb
    hand_top[:, :, 3] = np.clip(warped_a * 255.0, 0, 255).astype(np.uint8)
    hand_top[hand_top[:, :, 3] == 0, :3] = 0

    # Raised beige upper-arm & elbow sleeve from e4_cheek underneath (cleanly clipped to sleeve contour)
    sleeve_poly = poly_mask_1024([
        (308, 382), (402, 378), (434, 480), (412, 622), (344, 636), (306, 555)
    ], feather=4)
    sleeve_base = apply_mask(e4_rgba, sleeve_poly)

    return alpha_over(sleeve_base, hand_top)


# ---------------------------------------------------------------------------
# Native Adobe Photoshop PSD Writer (RGB 8-bit, Nested lsct Groups, PackBits RLE)
# ---------------------------------------------------------------------------
@dataclass
class PsdLayerSpec:
    name: str
    rgba: np.ndarray
    visible: bool = True
    opacity: int = 255


@dataclass
class PsdGroupSpec:
    name: str
    layers: list[PsdLayerSpec]
    visible: bool = True
    opened: bool = True


def packbits_encode_row(row_bytes: bytes) -> bytes:
    n = len(row_bytes)
    out = bytearray()
    i = 0
    while i < n:
        run_len = 1
        while i + run_len < n and run_len < 128 and row_bytes[i + run_len] == row_bytes[i]:
            run_len += 1
        if run_len >= 3:
            out.append((257 - run_len) & 0xFF)
            out.append(row_bytes[i])
            i += run_len
        else:
            lit_start = i
            lit_len = 0
            while i < n and lit_len < 128:
                if i + 2 < n and row_bytes[i] == row_bytes[i + 1] == row_bytes[i + 2]:
                    break
                i += 1
                lit_len += 1
            out.append(lit_len - 1)
            out.extend(row_bytes[lit_start : lit_start + lit_len])
    return bytes(out)


def encode_channel_rle(plane: np.ndarray) -> bytes:
    h, w = plane.shape
    if h == 0 or w == 0:
        return struct.pack(">H", 0)
    rows = [packbits_encode_row(plane[y].tobytes()) for y in range(h)]
    counts = b"".join(struct.pack(">H", len(r)) for r in rows)
    return struct.pack(">H", 1) + counts + b"".join(rows)


def make_pascal_string_padded4(name: str) -> bytes:
    raw = name.encode("ascii", errors="replace")[:255]
    buf = bytes([len(raw)]) + raw
    pad = (4 - (len(buf) % 4)) % 4
    return buf + (b"\x00" * pad)


def make_tagged_block(key: bytes, data: bytes) -> bytes:
    assert len(key) == 4
    if len(data) % 2 == 1:
        data = data + b"\x00"
    return b"8BIM" + key + struct.pack(">I", len(data)) + data


def make_luni_block(name: str) -> bytes:
    utf16 = name.encode("utf-16-be")
    return make_tagged_block(b"luni", struct.pack(">I", len(name)) + utf16)


def make_lsct_block(divider_type: int, blend_sig: bytes | None = None) -> bytes:
    if blend_sig is not None:
        data = struct.pack(">I", divider_type) + b"8BIM" + blend_sig
    else:
        data = struct.pack(">I", divider_type)
    return make_tagged_block(b"lsct", data)


def tight_bbox(rgba: np.ndarray) -> tuple[int, int, int, int]:
    ys, xs = np.where(rgba[:, :, 3] > 0)
    if len(ys) == 0:
        return (0, 0, 0, 0)
    return (int(ys.min()), int(xs.min()), int(ys.max()) + 1, int(xs.max()) + 1)


def write_psd(out_path: Path, groups_top_to_bottom: list[PsdGroupSpec], composite_rgb: np.ndarray) -> None:
    h, w = CANVAS, CANVAS
    records = []

    for grp in reversed(groups_top_to_bottom):
        records.append((
            "</Layer group>", 0, 0, 0, 0, b"norm", 255, 0x02,
            make_luni_block("</Layer group>") + make_lsct_block(3),
            {-1: np.zeros((0, 0), np.uint8), 0: np.zeros((0, 0), np.uint8), 1: np.zeros((0, 0), np.uint8), 2: np.zeros((0, 0), np.uint8)},
        ))
        for lyr in reversed(grp.layers):
            top, left, bottom, right = tight_bbox(lyr.rgba)
            crop = lyr.rgba[top:bottom, left:right]
            flags = 0x00 if lyr.visible else 0x02
            records.append((
                lyr.name, top, left, bottom, right, b"norm", lyr.opacity, flags,
                make_luni_block(lyr.name),
                {-1: crop[:, :, 3], 0: crop[:, :, 0], 1: crop[:, :, 1], 2: crop[:, :, 2]},
            ))
        grp_flags = 0x00 if grp.visible else 0x02
        lsct_type = 1 if grp.opened else 2
        records.append((
            grp.name, 0, 0, 0, 0, b"pass", 255, grp_flags,
            make_luni_block(grp.name) + make_lsct_block(lsct_type, b"pass"),
            {-1: np.zeros((0, 0), np.uint8), 0: np.zeros((0, 0), np.uint8), 1: np.zeros((0, 0), np.uint8), 2: np.zeros((0, 0), np.uint8)},
        ))

    layer_records_buf = bytearray()
    channel_image_data_buf = bytearray()

    for name, top, left, bottom, right, blend, opacity, flags, extra_blocks, planes in records:
        encoded_channels = []
        for ch_id in (-1, 0, 1, 2):
            enc = encode_channel_rle(planes[ch_id])
            encoded_channels.append((ch_id, enc))
            channel_image_data_buf.extend(enc)

        layer_records_buf.extend(struct.pack(">iiii", top, left, bottom, right))
        layer_records_buf.extend(struct.pack(">H", len(encoded_channels)))
        for ch_id, enc in encoded_channels:
            layer_records_buf.extend(struct.pack(">hI", ch_id, len(enc)))
        layer_records_buf.extend(b"8BIM")
        layer_records_buf.extend(blend)
        layer_records_buf.extend(struct.pack(">BBBB", opacity, 0, flags, 0))

        extra = bytearray()
        extra.extend(struct.pack(">I", 0))
        extra.extend(struct.pack(">I", 0))
        extra.extend(make_pascal_string_padded4(name))
        extra.extend(extra_blocks)
        layer_records_buf.extend(struct.pack(">I", len(extra)))
        layer_records_buf.extend(extra)

    layer_info = struct.pack(">h", len(records)) + bytes(layer_records_buf) + bytes(channel_image_data_buf)
    if len(layer_info) % 2 == 1:
        layer_info += b"\x00"

    layer_and_mask_body = struct.pack(">I", len(layer_info)) + layer_info + struct.pack(">I", 0)

    r_rows = [packbits_encode_row(composite_rgb[y, :, 0].tobytes()) for y in range(h)]
    g_rows = [packbits_encode_row(composite_rgb[y, :, 1].tobytes()) for y in range(h)]
    b_rows = [packbits_encode_row(composite_rgb[y, :, 2].tobytes()) for y in range(h)]
    all_rows = r_rows + g_rows + b_rows
    merged_counts = b"".join(struct.pack(">H", len(r)) for r in all_rows)
    merged_image = struct.pack(">H", 1) + merged_counts + b"".join(all_rows)

    with open(out_path, "wb") as f:
        f.write(struct.pack(">4sH6sHIIHH", b"8BPS", 1, b"\x00" * 6, 3, h, w, 8, 3))
        f.write(struct.pack(">I", 0))
        f.write(struct.pack(">I", 0))
        f.write(struct.pack(">I", len(layer_and_mask_body)))
        f.write(layer_and_mask_body)
        f.write(merged_image)


# ---------------------------------------------------------------------------
# Main Build Pipeline
# ---------------------------------------------------------------------------
def main() -> None:
    print("Loading raw images at 2048x2048...")
    raw_rgb = {k: load_rgb_2048(p) for k, p in RAW_FILES.items() if k != "ref2"}

    print("Chroma-keying foreground passes...")
    master_rgba = chroma_key_rgba(raw_rgb["master"])
    s2_rgba = chroma_key_rgba(raw_rgb["s2_blankhead"])
    s3_rgba = chroma_key_rgba(raw_rgb["s3_backhair"])
    s4_rgba = chroma_key_rgba(raw_rgb["s4_fronthair"])
    s5_rgba = chroma_key_rgba(raw_rgb["s5_shirt"])
    s6_rgba = chroma_key_rgba(raw_rgb["s6_body"])
    e2_rgba = chroma_key_rgba(raw_rgb["e2_think"])
    e4_rgba = chroma_key_rgba(raw_rgb["e4_cheek"])
    e5_rgba = chroma_key_rgba(raw_rgb["e5_point"])

    # Dilated front-hair exclusion mask so ZERO stray hair strands bleed into brows/eyes/blush!
    hair_excl_u8 = cv2.dilate((s4_rgba[:, :, 3] > 28).astype(np.uint8), np.ones((7, 7), np.uint8))
    hair_excl = cv2.GaussianBlur(hair_excl_u8.astype(np.float32), (5, 5), 1.0)

    print("Extracting Group 07 (Hair_Back)...")
    hair_back = s3_rgba

    print("Extracting Group 06 (Body)...")
    cardigan_front, shirt_torso, skirt_top, arm_l, arm_r = build_body_parts(s6_rgba, s5_rgba)

    print("Extracting Group 05 (Head_Base)...")
    face_base, ear_l, ear_r, neck_shadow = build_head_and_neck_parts(s2_rgba)

    print("Extracting Group 04 (Face_Expressions)...")
    s1_rgb = raw_rgb["s1_noglasses"]
    s2_rgb = raw_rgb["s2_blankhead"]
    e1_rgb = raw_rgb["e1_happy"]
    e2_rgb = raw_rgb["e2_think"]
    e4_rgb = raw_rgb["e4_cheek"]

    # Eyebrows: extract unobstructed Brow_L cleanly (excluding front hair), mirror cleanly for Brow_R!
    brow_l = extract_diff_feature(
        s1_rgb, s2_rgb,
        poly_mask_1024([(526, 185), (582, 185), (582, 204), (526, 204)], feather=2),
        diff_low=20, diff_high=56, exclude_mask_f=hair_excl, keep_min_area=28,
    )
    brow_r = np.ascontiguousarray(brow_l[:, ::-1, :])

    # Eyes (L = viewer's right, R = viewer's left)
    eye_white_l, eye_iris_l, eye_lash_l = build_eye_parts(s1_rgb, s2_rgb, hair_excl, "L")
    eye_white_r, eye_iris_r, eye_lash_r = build_eye_parts(s1_rgb, s2_rgb, hair_excl, "R")

    # Smiling closed eyes (from e1_happy, excluding front hair completely!)
    eye_smile_r = extract_diff_feature(
        e1_rgb, s2_rgb,
        poly_mask_1024([(434, 210), (492, 210), (492, 244), (434, 244)], feather=2),
        diff_low=20, diff_high=54, exclude_mask_f=hair_excl, keep_min_area=24,
    )
    eye_smile_l = extract_diff_feature(
        e1_rgb, s2_rgb,
        poly_mask_1024([(532, 210), (590, 210), (590, 244), (532, 244)], feather=2),
        diff_low=20, diff_high=54, exclude_mask_f=hair_excl, keep_min_area=24,
    )

    # Nose
    nose = extract_diff_feature(
        s1_rgb, s2_rgb,
        poly_mask_1024([(498, 248), (522, 248), (522, 276), (498, 276)], feather=3),
        diff_low=8, diff_high=32, keep_min_area=12,
    )

    # Blush (strictly inside cheeks, excluding front hair!)
    blush_roi = np.clip(
        poly_mask_1024([(436, 242), (486, 242), (486, 274), (436, 274)], feather=10)
        + poly_mask_1024([(538, 242), (588, 242), (588, 274), (538, 274)], feather=10),
        0.0, 1.0,
    )
    blush = extract_diff_feature(
        e1_rgb, s2_rgb, blush_roi, diff_low=6, diff_high=38,
        unmix_base=False, keep_min_area=0, exclude_mask_f=hair_excl,
    )

    # 4 Mouth variations (tightly bounded above chin contour)
    mouth_smile = extract_diff_feature(
        s1_rgb, s2_rgb,
        poly_mask_1024([(484, 288), (540, 288), (540, 314), (484, 314)], feather=2),
        diff_low=12, diff_high=38, keep_min_area=12,
    )
    mouth_open_happy = extract_diff_feature(
        e1_rgb, s2_rgb,
        poly_mask_1024([(480, 280), (544, 280), (544, 316), (480, 316)], feather=2),
        diff_low=14, diff_high=40, keep_min_area=24,
    )
    mouth_open_o = extract_diff_feature(
        e4_rgb, s2_rgb,
        poly_mask_1024([(486, 282), (538, 282), (538, 316), (486, 316)], feather=2),
        diff_low=14, diff_high=40, keep_min_area=20,
    )
    mouth_flat_think = extract_diff_feature(
        e2_rgb, s2_rgb,
        poly_mask_1024([(490, 288), (534, 288), (534, 312), (490, 312)], feather=2),
        diff_low=12, diff_high=36, keep_min_area=10,
    )

    print("Extracting Group 03 (Glasses)...")
    glasses_frame, glasses_lens = build_glasses_parts(raw_rgb["master"], s1_rgb)

    print("Extracting Group 02 (Hair_Front)...")
    hairpin, hair_bangs, hair_side_l, hair_side_r = build_front_hair_parts(s4_rgba)

    print("Extracting Group 01 (Gesture_Overlays)...")
    hand_chin = extract_raised_arm_gesture(
        e2_rgba, raw_rgb["master"],
        arm_poly_1024=[
            (322, 380), (392, 376), (425, 420), (446, 326), (438, 284), (460, 284),
            (500, 318), (518, 355), (510, 448), (470, 560), (412, 650), (350, 650), (322, 540)
        ],
        strip_dark_hair_above_y1024=432.0,
    )
    hand_cheek = extract_raised_arm_gesture(
        e4_rgba, raw_rgb["master"],
        arm_poly_1024=[
            (308, 378), (394, 376), (406, 255), (434, 255), (476, 325),
            (484, 435), (455, 565), (408, 635), (336, 635), (308, 540)
        ],
        strip_dark_hair_above_y1024=425.0,
    )
    hand_point = extract_raised_arm_gesture(
        e5_rgba, raw_rgb["master"],
        arm_poly_1024=[
            (210, 300), (306, 300), (326, 390), (376, 378), (382, 470),
            (374, 595), (355, 668), (288, 668), (235, 540), (210, 420)
        ],
        strip_dark_hair_above_y1024=None,
    )
    hand_glasses = build_hand_glasses_from_ref2(RAW_FILES["ref2"], e4_rgba)

    groups: list[PsdGroupSpec] = [
        PsdGroupSpec("01_Gesture_Overlays", [
            PsdLayerSpec("Hand_Point", hand_point, visible=False),
            PsdLayerSpec("Hand_Glasses", hand_glasses, visible=False),
            PsdLayerSpec("Hand_Chin", hand_chin, visible=False),
            PsdLayerSpec("Hand_Cheek", hand_cheek, visible=False),
        ], visible=True, opened=True),
        PsdGroupSpec("02_Hair_Front", [
            PsdLayerSpec("Hairpin", hairpin, visible=True),
            PsdLayerSpec("Hair_Bangs", hair_bangs, visible=True),
            PsdLayerSpec("Hair_Side_L", hair_side_l, visible=True),
            PsdLayerSpec("Hair_Side_R", hair_side_r, visible=True),
        ], visible=True, opened=True),
        PsdGroupSpec("03_Glasses", [
            PsdLayerSpec("Glasses_Frame", glasses_frame, visible=True),
            PsdLayerSpec("Glasses_Lens", glasses_lens, visible=True),
        ], visible=True, opened=True),
        PsdGroupSpec("04_Face_Expressions", [
            PsdLayerSpec("Brow_L", brow_l, visible=True),
            PsdLayerSpec("Brow_R", brow_r, visible=True),
            PsdLayerSpec("Eye_Smile_L", eye_smile_l, visible=False),
            PsdLayerSpec("Eye_Smile_R", eye_smile_r, visible=False),
            PsdLayerSpec("Eye_Lash_L", eye_lash_l, visible=True),
            PsdLayerSpec("Eye_Iris_L", eye_iris_l, visible=True),
            PsdLayerSpec("Eye_White_L", eye_white_l, visible=True),
            PsdLayerSpec("Eye_Lash_R", eye_lash_r, visible=True),
            PsdLayerSpec("Eye_Iris_R", eye_iris_r, visible=True),
            PsdLayerSpec("Eye_White_R", eye_white_r, visible=True),
            PsdLayerSpec("Nose", nose, visible=True),
            PsdLayerSpec("Blush", blush, visible=False),
            PsdLayerSpec("Mouth_Smile", mouth_smile, visible=True),
            PsdLayerSpec("Mouth_Open_Happy", mouth_open_happy, visible=False),
            PsdLayerSpec("Mouth_Open_O", mouth_open_o, visible=False),
            PsdLayerSpec("Mouth_Flat_Think", mouth_flat_think, visible=False),
        ], visible=True, opened=True),
        PsdGroupSpec("05_Head_Base", [
            PsdLayerSpec("Face_Base", face_base, visible=True),
            PsdLayerSpec("Ear_L", ear_l, visible=True),
            PsdLayerSpec("Ear_R", ear_r, visible=True),
        ], visible=True, opened=True),
        PsdGroupSpec("06_Body", [
            PsdLayerSpec("Cardigan_Front", cardigan_front, visible=True),
            PsdLayerSpec("Shirt_Torso", shirt_torso, visible=True),
            PsdLayerSpec("Skirt_Top", skirt_top, visible=True),
            PsdLayerSpec("Arm_L", arm_l, visible=True),
            PsdLayerSpec("Arm_R", arm_r, visible=True),
            PsdLayerSpec("Neck_Shadow", neck_shadow, visible=True),
        ], visible=True, opened=True),
        PsdGroupSpec("07_Hair_Back", [
            PsdLayerSpec("Hair_Back", hair_back, visible=True),
        ], visible=True, opened=True),
    ]

    (PROJECT_ROOT / "master").mkdir(parents=True, exist_ok=True)
    (PROJECT_ROOT / "layers").mkdir(parents=True, exist_ok=True)
    (PROJECT_ROOT / "expressions").mkdir(parents=True, exist_ok=True)
    SCRATCH_DIR.mkdir(parents=True, exist_ok=True)

    Image.fromarray(master_rgba).save(PROJECT_ROOT / "master/master_bust.png")

    all_layers_map: dict[str, np.ndarray] = {}
    layer_manifest = []
    for grp in groups:
        gdir = PROJECT_ROOT / "layers" / grp.name
        gdir.mkdir(parents=True, exist_ok=True)
        for lyr in grp.layers:
            out_png = gdir / f"{lyr.name}.png"
            Image.fromarray(lyr.rgba).save(out_png)
            all_layers_map[lyr.name] = lyr.rgba
            bbox = tight_bbox(lyr.rgba)
            layer_manifest.append({
                "group": grp.name,
                "name": lyr.name,
                "path": f"layers/{grp.name}/{lyr.name}.png",
                "visible": lyr.visible,
                "bbox": {"top": bbox[0], "left": bbox[1], "bottom": bbox[2], "right": bbox[3]},
            })

    def render_stack(overrides: dict[str, float] | None = None) -> np.ndarray:
        canvas = np.zeros((CANVAS, CANVAS, 4), dtype=np.uint8)
        ov = overrides or {}
        for grp in reversed(groups):
            for lyr in reversed(grp.layers):
                op = ov.get(lyr.name, 1.0 if lyr.visible else 0.0)
                if op > 0.0:
                    canvas = alpha_over(canvas, lyr.rgba, opacity=op)
        return canvas

    default_comp = render_stack()
    Image.fromarray(default_comp).save(PROJECT_ROOT / "master/preview_composite.png")

    white_bg = np.full((CANVAS, CANVAS, 4), 255, dtype=np.uint8)
    merged_rgb = alpha_over(white_bg, default_comp)[:, :, :3]

    psd_path = PROJECT_ROOT / "teacher_companion.psd"
    write_psd(psd_path, groups, merged_rgb)
    print(f"PSD written: {psd_path.stat().st_size / (1024*1024):.2f} MiB ({len(layer_manifest)} layers)")

    expr_presets = [
        ("neutral", "Neutral (Default)", {}),
        ("happy", "Happy (Correct / Streak)", {
            "Eye_Lash_L": 0, "Eye_Iris_L": 0, "Eye_White_L": 0,
            "Eye_Lash_R": 0, "Eye_Iris_R": 0, "Eye_White_R": 0,
            "Eye_Smile_L": 1, "Eye_Smile_R": 1,
            "Mouth_Smile": 0, "Mouth_Open_Happy": 1, "Blush": 0.9,
        }),
        ("thinking", "Thinking (Chin Tap)", {
            "Arm_R": 0, "Hand_Chin": 1,
            "Mouth_Smile": 0, "Mouth_Flat_Think": 1,
        }),
        ("encourage", "Encourage (Gentle Cheek)", {
            "Arm_R": 0, "Hand_Cheek": 1,
            "Blush": 0.65,
        }),
        ("confident", "Confident (Adjust Glasses)", {
            "Arm_R": 0, "Hand_Glasses": 1,
        }),
        ("surprised", "Surprised (Discovery)", {
            "Arm_R": 0, "Hand_Cheek": 1,
            "Mouth_Smile": 0, "Mouth_Open_O": 1, "Blush": 0.55,
        }),
        ("explain", "Explain (Pointing)", {
            "Arm_R": 0, "Hand_Point": 1,
            "Mouth_Smile": 0, "Mouth_Open_O": 1,
        }),
    ]

    cell = 512
    grid = Image.new("RGB", (cell * 4, cell * 2), (245, 247, 250))
    draw = ImageDraw.Draw(grid)
    tiles = []
    for key, label, ov in expr_presets:
        comp = render_stack(ov)
        bg = np.full((CANVAS, CANVAS, 4), [245, 247, 250, 255], dtype=np.uint8)
        flat = alpha_over(bg, comp)[:, :, :3]
        tiles.append((label, Image.fromarray(flat).resize((cell, cell), Image.LANCZOS)))
    bg_m = np.full((CANVAS, CANVAS, 4), [245, 247, 250, 255], dtype=np.uint8)
    tiles.append(("Master Anchor (Ref)", Image.fromarray(alpha_over(bg_m, master_rgba)[:, :, :3]).resize((cell, cell), Image.LANCZOS)))

    for idx, (label, im) in enumerate(tiles):
        r_i, c_i = divmod(idx, 4)
        grid.paste(im, (c_i * cell, r_i * cell))
        draw.rectangle([c_i * cell, r_i * cell, c_i * cell + cell, r_i * cell + 28], fill=(30, 35, 45))
        draw.text((c_i * cell + 10, r_i * cell + 7), label, fill=(255, 255, 255))
    grid.save(PROJECT_ROOT / "expressions/preview_grid.png")

    cs_cell = 256
    cols = 6
    rows = (len(layer_manifest) + cols - 1) // cols
    sheet = Image.new("RGB", (cols * cs_cell, rows * cs_cell), (220, 220, 220))
    chk = np.zeros((cs_cell, cs_cell, 3), dtype=np.uint8)
    for y in range(cs_cell):
        for x in range(cs_cell):
            chk[y, x] = (235, 235, 235) if ((x // 16 + y // 16) % 2 == 0) else (200, 200, 200)
    chk_rgba = np.dstack([chk, np.full((cs_cell, cs_cell), 255, dtype=np.uint8)])

    sdraw = ImageDraw.Draw(sheet)
    for idx, info in enumerate(layer_manifest):
        r_i, c_i = divmod(idx, cols)
        lyr_rgba = all_layers_map[info["name"]]
        t, l, b, r = info["bbox"]["top"], info["bbox"]["left"], info["bbox"]["bottom"], info["bbox"]["right"]
        bw, bh = r - l, b - t
        if bw > 0 and bh > 0 and max(bw, bh) < 500:
            pad = 40
            crop = lyr_rgba[max(0, t - pad) : min(CANVAS, b + pad), max(0, l - pad) : min(CANVAS, r + pad)]
            side = max(crop.shape[0], crop.shape[1])
            sq = np.zeros((side, side, 4), dtype=np.uint8)
            oy, ox = (side - crop.shape[0]) // 2, (side - crop.shape[1]) // 2
            sq[oy : oy + crop.shape[0], ox : ox + crop.shape[1]] = crop
            thumb = np.array(Image.fromarray(sq).resize((cs_cell, cs_cell), Image.LANCZOS))
            tag = f"{info['name']} [zoom]"
        else:
            thumb = np.array(Image.fromarray(lyr_rgba).resize((cs_cell, cs_cell), Image.LANCZOS))
            tag = info["name"]
        comp_tile = alpha_over(chk_rgba, thumb)[:, :, :3]
        sheet.paste(Image.fromarray(comp_tile), (c_i * cs_cell, r_i * cs_cell))
        sdraw.rectangle([c_i * cs_cell, r_i * cs_cell, c_i * cs_cell + cs_cell, r_i * cs_cell + 22], fill=(25, 28, 36))
        sdraw.text((c_i * cs_cell + 6, r_i * cs_cell + 4), tag, fill=(255, 255, 255))
    sheet.save(SCRATCH_DIR / "layers_contact_sheet.png")

    with open(SCRATCH_DIR / "layer_manifest.json", "w", encoding="utf-8") as f:
        json.dump(layer_manifest, f, indent=2, ensure_ascii=False)
    print("QA rebuild complete.")


if __name__ == "__main__":
    main()
