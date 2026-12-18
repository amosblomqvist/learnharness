#!/usr/bin/env python3
"""
Build the v5 Girl Cafe Gun (双生视界) SSR-grade Live2D layered asset pipeline (v5.1 seamless fix):
- Zero-halo normalized foreground-color estimation chroma-keying at native 2048x2048
- Hole-free white-fabric & skin segmentation (zero missing hair wisps or dark outline speckles!)
- True Live2D Cubism overlap rigging:
  * Hair_Back_L/R extends solidly behind Hair_Side_L/R & shoulders (zero hair-break seam on 2.5D head turns!)
  * Arm_R/L sits cleanly behind Shirt_Torso with 22px solid inward shoulder tuck-in (zero dark seam line!)
  * Gesture arms extracted as continuous white-sleeve + hand-skin masks (zero brown shoulder smudge or wrist cut!)
- Writes aligned 2048x2048 PNGs, Cubism 5.x PSD, tight-cropped WebP sprites, manifest v2, and QA grids.
"""

from __future__ import annotations

import json
import shutil
import struct
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw

PROJECT_ROOT = Path("/Users/jzj/codes/learnharness/live2d/teacher-companion")
PUBLIC_OUT = Path("/Users/jzj/codes/learnharness/public/companion/teacher")
DOWNLOADS = Path("/Users/jzj/.gemini/antigravity/brain/0bceba2d-0e78-46cb-9264-d1cec0b91b21/browser_sandbox/downloads")

RAW_FILES = {
    "master": DOWNLOADS / "Anime_girl_standing_portrait_ill__e7170208.jpg",
    "s1_noglasses": DOWNLOADS / "Remove_glasses_from_anime_illust__0d978766.jpg",
    "s2_blank": DOWNLOADS / "Editing_anime_illustration_facia__ae5a8399.jpg",
    "e1_happy": DOWNLOADS / "Editing_Live2D_anime_illustratio__44eeb1c1.jpg",
    "e2_point": DOWNLOADS / "Editing_Live2D_anime_illustratio__eb516138.jpg",
    "e3_chin": DOWNLOADS / "Editing_anime_character_pose_9d0306da.jpg",
    "e4_cheek": DOWNLOADS / "Editing_anime_Live2D_illustration_bb5a7282.jpg",
}

CANVAS = 2048
VIRTUAL = 1024
S = 2


def load_rgb(path: Path) -> np.ndarray:
    im = Image.open(path).convert("RGB")
    arr = np.array(im)
    if arr.shape[0] != CANVAS or arr.shape[1] != CANVAS:
        arr = cv2.resize(arr, (CANVAS, CANVAS), interpolation=cv2.INTER_LANCZOS4)
    return arr


def chroma_key_clean(rgb: np.ndarray) -> np.ndarray:
    """Zero-halo chroma-key matting using normalized opaque-neighbor foreground estimation."""
    f = rgb.astype(np.float32)
    r, g, b = f[:, :, 0], f[:, :, 1], f[:, :, 2]
    g_ex = g - np.maximum(r, b)
    alpha = np.clip((118.0 - g_ex) / (118.0 - 26.0), 0.0, 1.0)
    alpha[g_ex > 118.0] = 0.0
    alpha[g_ex < 26.0] = 1.0

    fg_bin = np.ascontiguousarray((alpha > 0.08).astype(np.uint8))
    num, labels, stats, _ = cv2.connectedComponentsWithStats(fg_bin, connectivity=8)
    for i in range(1, num):
        if stats[i, cv2.CC_STAT_AREA] < 48:
            alpha[labels == i] = 0.0

    opaque = (alpha > 0.96).astype(np.float32)
    fg_rgb = f * opaque[:, :, None]
    num_blur = cv2.GaussianBlur(fg_rgb, (15, 15), 4.0)
    den_blur = cv2.GaussianBlur(opaque, (15, 15), 4.0)
    est_fg = num_blur / np.maximum(den_blur[:, :, None], 1e-4)

    semi = (alpha > 0.01) & (alpha < 0.96) & (den_blur > 0.02)
    out = f.copy()
    blend = np.clip((0.96 - alpha) / 0.95, 0.0, 1.0)[:, :, None]
    out = np.where(semi[:, :, None], out * (1.0 - blend) + est_fg * blend, out)

    near = cv2.dilate((alpha < 0.99).astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
    cap = np.maximum(out[:, :, 0], out[:, :, 2]) + 4.0
    out[:, :, 1] = np.where(near & (out[:, :, 1] > cap), cap, out[:, :, 1])
    out[alpha <= 0.005] = 0.0

    return np.concatenate([out, (alpha * 255.0)[:, :, None]], axis=2).clip(0, 255).astype(np.uint8)


def poly_mask(pts_1024: list[tuple[float, float]], feather: int = 0) -> np.ndarray:
    m = np.zeros((CANVAS, CANVAS), dtype=np.uint8)
    pts = np.array([[int(round(x * S)), int(round(y * S))] for x, y in pts_1024], dtype=np.int32)
    cv2.fillPoly(m, [pts], 255)
    mf = m.astype(np.float32) / 255.0
    if feather > 0:
        k = feather * 2 + 1
        mf = cv2.GaussianBlur(mf, (k, k), feather * 0.45)
    return mf


def ellipse_mask(cx: float, cy: float, rx: float, ry: float, feather: int = 0) -> np.ndarray:
    m = np.zeros((CANVAS, CANVAS), dtype=np.uint8)
    cv2.ellipse(m, (int(round(cx * S)), int(round(cy * S))), (int(round(rx * S)), int(round(ry * S))), 0, 0, 360, 255, -1)
    mf = m.astype(np.float32) / 255.0
    if feather > 0:
        k = feather * 2 + 1
        mf = cv2.GaussianBlur(mf, (k, k), feather * 0.45)
    return mf


def rect_mask(x0: float, y0: float, x1: float, y1: float, feather: int = 0) -> np.ndarray:
    return poly_mask([(x0, y0), (x1, y0), (x1, y1), (x0, y1)], feather=feather)


def apply_mask(rgba: np.ndarray, mask: np.ndarray) -> np.ndarray:
    out = rgba.copy()
    a = out[:, :, 3].astype(np.float32) * np.clip(mask, 0.0, 1.0)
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


def diff_layer(src_rgba: np.ndarray, ref_rgb: np.ndarray, roi: np.ndarray, low: float = 14.0, high: float = 42.0) -> np.ndarray:
    d = np.linalg.norm(src_rgba[:, :, :3].astype(np.float32) - ref_rgb.astype(np.float32), axis=2)
    m = np.clip((d - low) / max(high - low, 1e-3), 0.0, 1.0) * roi
    return apply_mask(src_rgba, m)


def inpaint_rgba(rgba: np.ndarray, hole_mask_bool: np.ndarray, radius: int = 11) -> np.ndarray:
    mask_u8 = hole_mask_bool.astype(np.uint8) * 255
    if mask_u8.max() == 0:
        return rgba.copy()
    bgr = cv2.cvtColor(rgba[:, :, :3], cv2.COLOR_RGB2BGR)
    inpainted = cv2.inpaint(bgr, mask_u8, radius, cv2.INPAINT_TELEA)
    out = rgba.copy()
    out[:, :, :3] = cv2.cvtColor(inpainted, cv2.COLOR_BGR2RGB)
    return out


def fill_from_valid(
    rgba: np.ndarray,
    hole: np.ndarray,
    valid: np.ndarray,
    sigmas: tuple[float, ...] = (5.0, 10.0, 20.0, 40.0, 80.0),
) -> np.ndarray:
    """
    Fill `hole` pixels (RGB only) from the nearest `valid` pixels using multi-scale normalized convolution.
    Unlike cv2.inpaint this NEVER drags dark hair / line-art / brown pixels into the hole, so refilled white
    blouse stays clean white (no smudges, no dark specks, no brown bleed).
    """
    rgb = rgba[:, :, :3].astype(np.float32)
    v = valid.astype(np.float32)
    out = rgb.copy()
    todo = hole.copy()
    for sg in sigmas:
        den = cv2.GaussianBlur(v, (0, 0), sg)
        num = cv2.GaussianBlur(rgb * v[:, :, None], (0, 0), sg)
        est = num / np.maximum(den[:, :, None], 1e-5)
        ok = todo & (den > 0.03)
        out[ok] = est[ok]
        todo &= ~ok
        if not todo.any():
            break
    res = rgba.copy()
    res[:, :, :3] = np.clip(out, 0, 255).astype(np.uint8)
    return res


def white_blouse_mask(rgba: np.ndarray, y1024: np.ndarray) -> np.ndarray:
    """
    100% hole-free mask of the crisp white/cool-shaded blouse & sleeves (including cool lavender
    under-bust shadows, fold lines, and cuffs). Strictly rejects warm brown hair (R > B + 12).
    """
    rgb = rgba[:, :, :3].astype(np.float32)
    a = rgba[:, :, 3].astype(np.float32) / 255.0
    r, g, b = rgb[:, :, 0], rgb[:, :, 1], rgb[:, :, 2]
    lum = 0.299 * r + 0.587 * g + 0.114 * b
    sat = np.max(rgb, axis=2) - np.min(rgb, axis=2)

    # White/ivory/cool-lavender blouse fabric: bright & cool/neutral (blue >= red - 10, never warm brown!)
    is_white_core = (a > 0.12) & (y1024 >= 318) & (y1024 <= 810) & (lum > 132.0) & (sat < 76.0) & ((r - b) < 11.0)
    m = is_white_core.astype(np.uint8) * 255
    m = cv2.morphologyEx(m, cv2.MORPH_CLOSE, np.ones((15, 15), np.uint8))

    # Fill ALL enclosed interior holes (under-bust shadow pockets, buttons, folds) via external contours
    contours, _ = cv2.findContours(m, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    m_filled = np.zeros_like(m)
    for cnt in contours:
        if cv2.contourArea(cnt) >= 1200:
            cv2.drawContours(m_filled, [cnt], -1, 255, cv2.FILLED)

    # Keep crisp sleeve/blouse dark outer lineart cleanly attached (3px border, excluding warm brown hair!)
    m_line = cv2.dilate(m_filled, np.ones((5, 5), np.uint8))
    is_dark_outline = (a > 0.12) & (lum < 145.0) & ((r - b) < 14.0)
    m_final = np.where((m_filled > 0) | ((m_line > 0) & is_dark_outline), 255, 0).astype(np.uint8)
    return cv2.GaussianBlur(m_final.astype(np.float32) / 255.0, (3, 3), 0.7)


def warm_skin_mask(rgba: np.ndarray) -> np.ndarray:
    """Detect clean peach anime skin pixels (hands, face, neck) cleanly excluding brown hair."""
    rgb = rgba[:, :, :3].astype(np.float32)
    a = rgba[:, :, 3].astype(np.float32) / 255.0
    r, g, b = rgb[:, :, 0], rgb[:, :, 1], rgb[:, :, 2]
    lum = 0.299 * r + 0.587 * g + 0.114 * b
    is_skin = (a > 0.12) & (r > 195.0) & (g > 148.0) & (b > 120.0) & (r > b + 14.0) & (lum > 175.0)
    m = is_skin.astype(np.uint8) * 255
    m = cv2.morphologyEx(m, cv2.MORPH_CLOSE, np.ones((9, 9), np.uint8))
    # Include crisp skin outline (3px)
    m_dil = cv2.dilate(m, np.ones((5, 5), np.uint8))
    is_outline = (a > 0.12) & (lum < 175.0)
    m_out = np.where((m > 0) | ((m_dil > 0) & is_outline), 255, 0).astype(np.uint8)
    return cv2.GaussianBlur(m_out.astype(np.float32) / 255.0, (3, 3), 0.6)


# ---------------------------------------------------------------------------
# Standard Adobe Photoshop PSD Writer (RGB 8-bit, nested lsct groups, RLE)
# ---------------------------------------------------------------------------
def packbits_rle(row: bytes) -> bytes:
    n = len(row)
    out = bytearray()
    i = 0
    while i < n:
        run_len = 1
        while i + run_len < n and row[i + run_len] == row[i] and run_len < 128:
            run_len += 1
        if run_len >= 3:
            out.append((257 - run_len) & 0xFF)
            out.append(row[i])
            i += run_len
        else:
            lit_start = i
            lit_len = 0
            while i < n and lit_len < 128:
                if i + 2 < n and row[i] == row[i + 1] == row[i + 2]:
                    break
                i += 1
                lit_len += 1
            out.append(lit_len - 1)
            out.extend(row[lit_start : lit_start + lit_len])
    return bytes(out)


def encode_channel_rle(ch: np.ndarray) -> bytes:
    h = ch.shape[0]
    rows = [packbits_rle(ch[y].tobytes()) for y in range(h)]
    counts = b"".join(struct.pack(">H", len(r)) for r in rows)
    return struct.pack(">H", 1) + counts + b"".join(rows)


def pascal_name(name: str) -> bytes:
    raw = name.encode("ascii", errors="replace")[:255]
    b = bytes([len(raw)]) + raw
    while len(b) % 4 != 0:
        b += b"\x00"
    return b


def make_unicode_luni(name: str) -> bytes:
    u16 = name.encode("utf-16-be")
    body = struct.pack(">I", len(name)) + u16
    if len(body) % 4 != 0:
        body += b"\x00" * (4 - (len(body) % 4))
    return b"8BIMluni" + struct.pack(">I", len(body)) + body


def write_psd(path: Path, groups_top_to_bottom: list[tuple[str, list[tuple[str, np.ndarray, bool]]]]) -> None:
    records: list[dict] = []
    for gname, layers_top_to_bottom in reversed(groups_top_to_bottom):
        records.append({"kind": "folder_end", "name": "</Layer group>", "visible": True})
        for lname, rgba, vis in reversed(layers_top_to_bottom):
            records.append({"kind": "layer", "name": lname, "rgba": rgba, "visible": vis})
        records.append({"kind": "folder_start", "name": gname, "visible": True})

    layer_records_bytes = bytearray()
    channel_image_bytes = bytearray()

    for rec in records:
        if rec["kind"] in ("folder_start", "folder_end"):
            top = left = bottom = right = 0
            empty_ch = struct.pack(">H", 0)
            ch_info = b"".join(struct.pack(">hI", cid, len(empty_ch)) for cid in (-1, 0, 1, 2))
            for _ in range(4):
                channel_image_bytes.extend(empty_ch)
            lsct_type = 1 if rec["kind"] == "folder_start" else 3
            lsct_body = struct.pack(">I", lsct_type)
            extra = (
                struct.pack(">I", 0)
                + struct.pack(">I", 0)
                + pascal_name(rec["name"])
                + b"8BIMlsct"
                + struct.pack(">I", len(lsct_body))
                + lsct_body
                + make_unicode_luni(rec["name"])
            )
            flags = 0x00 if rec["visible"] else 0x02
            layer_records_bytes.extend(
                struct.pack(">iiiiH", top, left, bottom, right, 4)
                + ch_info
                + b"8BIMnorm"
                + struct.pack(">BBBB", 255, 0, flags, 0)
                + struct.pack(">I", len(extra))
                + extra
            )
        else:
            rgba: np.ndarray = rec["rgba"]
            ys, xs = np.where(rgba[:, :, 3] > 0)
            if len(ys) == 0:
                top = left = bottom = right = 0
                ch_datas = [struct.pack(">H", 0)] * 4
            else:
                top, bottom = int(ys.min()), int(ys.max()) + 1
                left, right = int(xs.min()), int(xs.max()) + 1
                sub = rgba[top:bottom, left:right]
                ch_datas = [
                    encode_channel_rle(sub[:, :, 3]),
                    encode_channel_rle(sub[:, :, 0]),
                    encode_channel_rle(sub[:, :, 1]),
                    encode_channel_rle(sub[:, :, 2]),
                ]
            ch_info = b"".join(struct.pack(">hI", cid, len(d)) for cid, d in zip((-1, 0, 1, 2), ch_datas))
            for d in ch_datas:
                channel_image_bytes.extend(d)
            extra = (
                struct.pack(">I", 0)
                + struct.pack(">I", 0)
                + pascal_name(rec["name"])
                + make_unicode_luni(rec["name"])
            )
            flags = 0x00 if rec["visible"] else 0x02
            layer_records_bytes.extend(
                struct.pack(">iiiiH", top, left, bottom, right, 4)
                + ch_info
                + b"8BIMnorm"
                + struct.pack(">BBBB", 255, 0, flags, 0)
                + struct.pack(">I", len(extra))
                + extra
            )

    layer_info = struct.pack(">h", len(records)) + bytes(layer_records_bytes) + bytes(channel_image_bytes)
    if len(layer_info) % 2 != 0:
        layer_info += b"\x00"
    layer_and_mask = struct.pack(">I", len(layer_info)) + layer_info + struct.pack(">I", 0)

    comp = np.zeros((CANVAS, CANVAS, 4), dtype=np.uint8)
    for _, layers_t2b in reversed(groups_top_to_bottom):
        for _, rgba, vis in reversed(layers_t2b):
            if vis:
                comp = alpha_over(comp, rgba)
    merged_img = struct.pack(">H", 0) + comp[:, :, 0].tobytes() + comp[:, :, 1].tobytes() + comp[:, :, 2].tobytes()

    with path.open("wb") as f:
        f.write(b"8BPS")
        f.write(struct.pack(">H", 1))
        f.write(b"\x00" * 6)
        f.write(struct.pack(">HIIHH", 3, CANVAS, CANVAS, 8, 3))
        f.write(struct.pack(">I", 0))
        f.write(struct.pack(">I", 0))
        f.write(struct.pack(">I", len(layer_and_mask)) + layer_and_mask)
        f.write(merged_img)


def main() -> None:
    print("Loading 7 pixel-locked 2K sources...")
    master_rgb = load_rgb(RAW_FILES["master"])
    s1_rgb = load_rgb(RAW_FILES["s1_noglasses"])
    s2_rgb = load_rgb(RAW_FILES["s2_blank"])
    e1_rgb = load_rgb(RAW_FILES["e1_happy"])
    e2_rgb = load_rgb(RAW_FILES["e2_point"])
    e3_rgb = load_rgb(RAW_FILES["e3_chin"])
    e4_rgb = load_rgb(RAW_FILES["e4_cheek"])

    print("Running zero-halo chroma-key matting...")
    master = chroma_key_clean(master_rgb)
    s1 = chroma_key_clean(s1_rgb)
    s2 = chroma_key_clean(s2_rgb)
    e1 = chroma_key_clean(e1_rgb)
    e2 = chroma_key_clean(e2_rgb)
    e3 = chroma_key_clean(e3_rgb)
    e4 = chroma_key_clean(e4_rgb)

    alpha_s2 = s2[:, :, 3].astype(np.float32) / 255.0
    ys_g, xs_g = np.mgrid[0:CANVAS, 0:CANVAS]
    x1024 = xs_g.astype(np.float32) / S
    y1024 = ys_g.astype(np.float32) / S

    # ── 1. GLASSES (exact diff master vs s1_noglasses) ──────────────────
    glass_roi = rect_mask(416, 198, 608, 266, feather=4)
    glass_diff = np.linalg.norm(master[:, :, :3].astype(np.float32) - s1[:, :, :3].astype(np.float32), axis=2)
    glass_frame_m = np.clip((glass_diff - 18.0) / 30.0, 0.0, 1.0) * glass_roi
    glasses_frame = apply_mask(master, glass_frame_m)

    lens_r = ellipse_mask(463, 232, 34, 21, feather=3)
    lens_l = ellipse_mask(561, 232, 34, 21, feather=3)
    lens_m = np.clip(lens_r + lens_l, 0.0, 1.0) * (1.0 - np.clip(glass_frame_m * 1.4, 0.0, 1.0))
    glasses_lens = np.zeros((CANVAS, CANVAS, 4), dtype=np.uint8)
    glasses_lens[:, :, :3] = np.array([246, 248, 255], dtype=np.uint8)
    glasses_lens[:, :, 3] = np.clip(lens_m * 38.0, 0, 255).astype(np.uint8)

    # ── 2. EYES, HIGHLIGHTS, BROWS, MOUTHS, BLUSH ───────────────────────
    eye_r_roi = rect_mask(426, 200, 498, 256, feather=3)
    eye_l_roi = rect_mask(526, 200, 598, 256, feather=3)
    brow_r_roi = rect_mask(428, 178, 498, 206, feather=3)
    brow_l_roi = rect_mask(526, 178, 596, 206, feather=3)
    mouth_roi = rect_mask(472, 266, 552, 314, feather=4)

    brow_r = diff_layer(s1, s2_rgb, brow_r_roi, 14, 34)
    brow_l = diff_layer(s1, s2_rgb, brow_l_roi, 14, 34)

    def split_eye(roi: np.ndarray, cx: float, cy: float):
        full = diff_layer(s1, s2_rgb, roi, 14, 36)
        fa = full[:, :, 3].astype(np.float32) / 255.0
        rgb = full[:, :, :3].astype(np.float32)
        lum = 0.299 * rgb[:, :, 0] + 0.587 * rgb[:, :, 1] + 0.114 * rgb[:, :, 2]
        sat = np.max(rgb, axis=2) - np.min(rgb, axis=2)

        eye_open_bin = ((fa > 0.15) & ((lum > 155) | (sat > 25))).astype(np.uint8) * 255
        eye_open_bin = cv2.morphologyEx(eye_open_bin, cv2.MORPH_CLOSE, np.ones((9, 9), np.uint8))
        sclera_ell = ellipse_mask(cx, cy + 2.0, 26.5, 17.5, feather=3)
        white_m = np.clip(np.maximum(eye_open_bin.astype(np.float32) / 255.0, sclera_ell * 0.92), 0.0, 1.0)
        lash_cut = np.clip((y1024 - (cy - 17.0)) / 5.0, 0.0, 1.0) * np.clip(((cy + 18.0) - y1024) / 4.0, 0.0, 1.0)
        white_m *= lash_cut * roi
        eye_white = np.zeros((CANVAS, CANVAS, 4), dtype=np.uint8)
        top_shade = np.clip(((cy - 4.0) - y1024) / 14.0, 0.0, 1.0)
        eye_white[:, :, 0] = np.clip(252 - top_shade * 38, 0, 255).astype(np.uint8)
        eye_white[:, :, 1] = np.clip(248 - top_shade * 44, 0, 255).astype(np.uint8)
        eye_white[:, :, 2] = np.clip(246 - top_shade * 34, 0, 255).astype(np.uint8)
        eye_white[:, :, 3] = np.clip(white_m * 255.0, 0, 255).astype(np.uint8)

        iris_ell = ellipse_mask(cx, cy + 2.5, 18.5, 17.0, feather=2)
        hl_m = ((fa > 0.25) & (iris_ell > 0.25) & (lum > 218.0)).astype(np.float32)
        hl_m = cv2.GaussianBlur(hl_m, (3, 3), 0.7)
        eye_hl = apply_mask(s1, np.clip(hl_m * 1.4, 0.0, 1.0) * iris_ell)

        iris_m = np.clip(iris_ell * fa * (1.0 - np.clip(hl_m * 0.9, 0.0, 1.0)), 0.0, 1.0)
        is_sclera_corner = (lum > 210.0) & (sat < 26.0) & (np.abs(x1024 - cx) > 13.0)
        iris_m = np.where(is_sclera_corner, 0.0, iris_m)
        eye_iris = apply_mask(s1, iris_m)

        is_lash = (fa > 0.12) & ((lum < 128.0) | (y1024 < cy - 8.5)) & (~(iris_ell > 0.72) | (y1024 < cy - 7.0))
        lash_m = cv2.GaussianBlur(is_lash.astype(np.float32), (3, 3), 0.6) * fa
        eye_lash = apply_mask(s1, np.clip(lash_m * 1.35, 0.0, 1.0) * roi)

        return eye_white, eye_iris, eye_hl, eye_lash

    eye_white_r, eye_iris_r, eye_hl_r, eye_lash_r = split_eye(eye_r_roi, 463.0, 229.0)
    eye_white_l, eye_iris_l, eye_hl_l, eye_lash_l = split_eye(eye_l_roi, 560.0, 229.0)

    no_glass_inv = 1.0 - np.clip(glass_frame_m * 1.25, 0.0, 1.0)
    eye_smile_r = apply_mask(diff_layer(e1, s2_rgb, eye_r_roi, 18, 42), no_glass_inv)
    eye_smile_l = apply_mask(diff_layer(e1, s2_rgb, eye_l_roi, 18, 42), no_glass_inv)
    eye_bliss_r = apply_mask(diff_layer(e4, s2_rgb, eye_r_roi, 18, 42), no_glass_inv)
    eye_bliss_l = apply_mask(diff_layer(e4, s2_rgb, eye_l_roi, 18, 42), no_glass_inv)

    mouth_smile = diff_layer(s1, s2_rgb, mouth_roi, 12, 30)
    mouth_open_happy = diff_layer(e1, s2_rgb, mouth_roi, 16, 36)
    mouth_open_o = diff_layer(e2, s2_rgb, mouth_roi, 16, 36)
    mouth_flat_think = diff_layer(e3, s2_rgb, mouth_roi, 12, 30)
    mouth_pout = mouth_flat_think.copy()

    nose_roi = ellipse_mask(512, 261, 8, 9, feather=3)
    nose = apply_mask(s2, nose_roi)

    blush_m = np.clip(ellipse_mask(452, 263, 30, 16, feather=18) + ellipse_mask(572, 263, 30, 16, feather=18), 0.0, 1.0)
    blush = np.zeros((CANVAS, CANVAS, 4), dtype=np.uint8)
    blush[:, :, :3] = np.array([250, 148, 152], dtype=np.uint8)
    blush[:, :, 3] = np.clip(blush_m * 118.0, 0, 255).astype(np.uint8)

    blush_deep = np.zeros((CANVAS, CANVAS, 4), dtype=np.uint8)
    blush_deep[:, :, :3] = np.array([248, 112, 128], dtype=np.uint8)
    blush_deep[:, :, 3] = np.clip(blush_m * 145.0, 0, 255).astype(np.uint8)
    b_im = Image.fromarray(blush_deep, "RGBA")
    b_draw = ImageDraw.Draw(b_im)
    for cx in (450, 574):
        for off in (-12, 0, 12):
            x0, y0 = int((cx + off) * S), int(268 * S)
            b_draw.line([(x0 - 5, y0 + 9), (x0 + 6, y0 - 8)], fill=(238, 96, 118, 120), width=3)
    blush_deep = np.array(b_im)

    # ── 3. HOLE-FREE FABRIC, SKIN, BOW & HAIR SEGMENTATION ──────────────
    # Segment white blouse + sleeves cleanly FIRST (100% hole-free, zero hair leakage!)
    blouse_all = white_blouse_mask(s2, y1024)
    skin_all = warm_skin_mask(s2)

    # Bow tie mask (navy + gold trim in chest center; polygon excludes top-outer hair corners!)
    bow_roi = poly_mask([
        (468, 368), (556, 368), (576, 404), (576, 486), (448, 486), (448, 404),
    ], feather=3)
    s2f = s2[:, :, :3].astype(np.float32)
    is_bow = (
        (bow_roi > 0.25)
        & (alpha_s2 > 0.15)
        & (
            (s2f[:, :, 2] > s2f[:, :, 0] + 8.0)
            | ((s2f[:, :, 0] < 165) & (s2f[:, :, 1] < 160) & (s2f[:, :, 2] < 140))
            | ((s2f[:, :, 0] > 140) & (s2f[:, :, 1] > 115) & (s2f[:, :, 2] < 95))
        )
    )
    bow_bin = cv2.morphologyEx(is_bow.astype(np.uint8) * 255, cv2.MORPH_CLOSE, np.ones((7, 7), np.uint8))
    # Keep ONLY the single largest connected component (the bow tie itself) -> ZERO brown hair wisps attached!
    n_bow, bow_lbl, bow_st, _ = cv2.connectedComponentsWithStats(np.ascontiguousarray((bow_bin > 0).astype(np.uint8)), connectivity=8)
    bow_main = np.zeros_like(bow_bin)
    if n_bow > 1:
        best_bow = 1 + int(np.argmax(bow_st[1:, cv2.CC_STAT_AREA]))
        bow_main[bow_lbl == best_bow] = 255
    bow_m = cv2.GaussianBlur(bow_main.astype(np.float32) / 255.0, (3, 3), 0.7) * bow_roi

    # Face oval & ears
    face_oval = poly_mask([
        (430, 165), (512, 148), (594, 165),
        (600, 232), (586, 275), (552, 308), (512, 326),
        (472, 308), (438, 275), (424, 232),
    ], feather=4)
    ear_r_roi = ellipse_mask(425, 240, 15, 23, feather=3)
    ear_l_roi = ellipse_mask(599, 240, 15, 23, feather=3)
    neck_zone = poly_mask([
        (466, 290), (558, 290), (566, 372), (512, 392), (458, 372),
    ], feather=4)

    # COMPLETE HAIR MASK = ALL foreground pixels above y=615 that are NOT blouse, NOT bow, NOT face/neck skin!
    # This preserves 100% of bright hair highlights, dark outlines, and thin floating wisps with ZERO holes!
    non_hair = np.clip(
        blouse_all + bow_m + (skin_all * np.clip(face_oval + neck_zone + ear_r_roi + ear_l_roi, 0.0, 1.0)),
        0.0,
        1.0,
    )
    hair_complete = np.clip((alpha_s2 > 0.04).astype(np.float32) * (1.0 - non_hair) * rect_mask(250, 62, 774, 615, feather=6), 0.0, 1.0)
    # Clean any isolated tiny non-hair specks on skirt/waist
    hair_complete *= (1.0 - rect_mask(350, 585, 674, 650, feather=4))

    # Hairpin (crossed gold hairpin on viewer right)
    hp_roi = rect_mask(562, 160, 608, 198, feather=2)
    hsv_s2 = cv2.cvtColor(s2[:, :, :3], cv2.COLOR_RGB2HSV).astype(np.float32)
    is_gold = (hp_roi > 0.2) & (hsv_s2[:, :, 1] > 75) & (hsv_s2[:, :, 2] > 165) & (hsv_s2[:, :, 0] >= 12) & (hsv_s2[:, :, 0] <= 32)
    hairpin = apply_mask(s2, cv2.GaussianBlur(is_gold.astype(np.float32), (3, 3), 0.5) * hp_roi)

    # Front bangs (top crown + airy forehead bangs)
    bangs_zone = poly_mask([
        (398, 64), (626, 64), (624, 174), (596, 208),
        (560, 218), (512, 228), (464, 218), (428, 208), (400, 174),
    ], feather=7)
    hair_bangs_m = hair_complete * bangs_zone * (1.0 - np.clip(is_gold.astype(np.float32) * 0.9, 0.0, 1.0))
    hair_bangs = apply_mask(s2, hair_bangs_m)

    # Front Side Locks (the curls draping IN FRONT of cheeks, collarbones & upper chest!)
    side_r_zone = poly_mask([
        (376, 138), (446, 176), (462, 285), (460, 466),
        (416, 480), (382, 450), (374, 305),
    ], feather=8)
    side_l_zone = poly_mask([
        (578, 176), (648, 138), (650, 305), (642, 450),
        (608, 480), (564, 466), (562, 285),
    ], feather=8)
    hair_side_r_m = hair_complete * side_r_zone * (1.0 - hair_bangs_m * 0.8)
    hair_side_l_m = hair_complete * side_l_zone * (1.0 - hair_bangs_m * 0.8)
    hair_side_r = apply_mask(s2, hair_side_r_m)
    hair_side_l = apply_mask(s2, hair_side_l_m)

    # BACK HAIR WAVES (TRUE LIVE2D OVERLAP!):
    # Instead of cutting away Hair_Side with (1 - hair_side), Hair_Back_R & Hair_Back_L KEEP full overlap
    # behind Hair_Side and behind the shoulders so 2.5D head rotation NEVER tears a vertical crack!
    back_r_zone = poly_mask([
        (252, 95), (458, 95), (462, 460), (412, 610), (252, 610),
    ], feather=10)
    back_l_zone = poly_mask([
        (566, 95), (772, 95), (772, 610), (612, 610), (562, 460),
    ], feather=10)
    # Keep ONLY substantial connected hair wave components (area >= 4000 px) -> ZERO stray waist triangles!
    def clean_hair_cc(rgba_layer: np.ndarray, min_area: int = 4000) -> np.ndarray:
        bin_m = np.ascontiguousarray((rgba_layer[:, :, 3] > 18).astype(np.uint8))
        n_c, lbls, st, _ = cv2.connectedComponentsWithStats(bin_m, connectivity=8)
        keep = np.zeros_like(bin_m)
        for ic in range(1, n_c):
            if st[ic, cv2.CC_STAT_AREA] >= min_area:
                keep[lbls == ic] = 1
        keep_f = cv2.dilate(keep, np.ones((5, 5), np.uint8)).astype(np.float32)
        return apply_mask(rgba_layer, keep_f)

    # Strictly exclude torso/waist interior from back hair so no waist-flank triangle ever peeks out!
    waist_exclude = poly_mask([
        (382, 430), (642, 430), (630, 620), (394, 620),
    ], feather=4)
    outer_and_overlap_r = hair_complete * back_r_zone * (1.0 - rect_mask(425, 64, 599, 215, feather=6)) * (1.0 - waist_exclude)
    outer_and_overlap_l = hair_complete * back_l_zone * (1.0 - rect_mask(425, 64, 599, 215, feather=6)) * (1.0 - waist_exclude)
    hair_back_r = clean_hair_cc(apply_mask(s2, outer_and_overlap_r), min_area=4000)
    hair_back_l = clean_hair_cc(apply_mask(s2, outer_and_overlap_l), min_area=4000)

    # Hair_Back_Center: strictly inside character silhouette behind neck/collar so head turns never expose a gap
    fg_eroded = cv2.erode((alpha_s2 > 0.5).astype(np.uint8) * 255, np.ones((19, 19), np.uint8))
    fg_eroded_f = cv2.GaussianBlur(fg_eroded.astype(np.float32) / 255.0, (9, 9), 2.5)
    back_c_poly = poly_mask([
        (415, 175), (609, 175), (632, 345), (608, 430), (416, 430), (392, 345),
    ], feather=10) * fg_eroded_f
    hair_back_center = np.zeros((CANVAS, CANVAS, 4), dtype=np.uint8)
    hair_back_center[:, :, :3] = np.array([104, 74, 56], dtype=np.uint8)
    hair_back_center[:, :, 3] = np.clip(back_c_poly * 255.0, 0, 255).astype(np.uint8)

    # ── 4. FACE BASE & EARS ─────────────────────────────────────────────
    forehead_hole = (face_oval > 0.35) & (hair_bangs_m > 0.25) & (y1024 < 228)
    s2_clean_forehead = inpaint_rgba(s2, forehead_hole, radius=15)
    face_base = apply_mask(s2_clean_forehead, face_oval)

    ear_r = apply_mask(s2, ear_r_roi * (1.0 - face_oval * 0.7) * (1.0 - hair_side_r_m * 0.8))
    ear_l = apply_mask(s2, ear_l_roi * (1.0 - face_oval * 0.7) * (1.0 - hair_side_l_m * 0.8))

    # ── 5. SEAMLESS BODY & ARMS (TRUE OVERLAP RIGGING, ZERO DARK SEAM LINES!) ──
    # Clean white blouse base: erase front side-hair curls, hair lying on the shoulders AND leftover dark hair-tip
    # crescents, then refill them from WHITE-BLOUSE-ONLY neighbours (normalized convolution, no smudge / no brown bleed).
    # Exact anatomical shoulder silhouette (pixel-verified on s2): keeps shoulders 100% smooth & curved
    # with ZERO white spikes sticking outside/above the shoulder caps and ZERO white bleed onto the neck!
    shoulder_envelope_poly = poly_mask([
        (366, 424), (373, 398), (382, 384), (394, 376), (416, 370), (448, 358),
        (468, 344), (488, 368), (512, 378), (536, 368), (556, 344),
        (576, 358), (608, 370), (630, 376), (642, 384), (651, 398), (658, 424),
        (658, 646), (366, 646),
    ], feather=2)

    hair_over_blouse_raw = (y1024 >= 352) & (y1024 <= 495) & (shoulder_envelope_poly > 0.5) & ((hair_side_r_m > 0.03) | (hair_side_l_m > 0.03) | (hair_complete > 0.03))
    s2_lum_tmp = 0.299 * s2[:, :, 0].astype(np.float32) + 0.587 * s2[:, :, 1].astype(np.float32) + 0.114 * s2[:, :, 2].astype(np.float32)
    s2_sat_tmp = np.max(s2f, axis=2) - np.min(s2f, axis=2)
    # Exact left & right front-hair drape zones on the upper blouse (excludes collar, bow, and outer sleeve seam!).
    # Any dark outline or warm brown pixel inside these zones is a leftover hair-curl line -> erase & fill pure white!
    hair_ghost_zone_r = poly_mask([
        (392, 412), (404, 376), (446, 358), (464, 388), (456, 482), (400, 482), (390, 446),
    ], feather=0) > 0.5
    hair_ghost_zone_l = poly_mask([
        (632, 412), (620, 376), (578, 358), (560, 388), (568, 482), (624, 482), (634, 446),
    ], feather=0) > 0.5
    hair_ghost_zone = (hair_ghost_zone_r | hair_ghost_zone_l) & (bow_m < 0.08)
    hair_ghost_lines = hair_ghost_zone & ((s2_lum_tmp < 204.0) | ((s2f[:, :, 0] - s2f[:, :, 2]) > 8.0) | (s2_sat_tmp > 30.0))
    hair_ghost_lines = (cv2.dilate(hair_ghost_lines.astype(np.uint8), np.ones((11, 11), np.uint8)) > 0) & hair_ghost_zone
    hair_over_blouse = cv2.dilate((hair_over_blouse_raw | hair_ghost_lines).astype(np.uint8), np.ones((11, 11), np.uint8)) > 0
    hair_over_blouse = (hair_over_blouse & (shoulder_envelope_poly > 0.5) & (bow_m < 0.15) & (skin_all < 0.18) & (neck_zone < 0.35) & (y1024 >= 352)) | hair_ghost_lines
    white_valid = (
        (alpha_s2 > 0.95) & (s2_lum_tmp > 175.0) & (s2_sat_tmp < 42.0)
        & ((s2f[:, :, 0] - s2f[:, :, 2]) < 10.0)
        & (y1024 >= 326) & (y1024 <= 612) & (~hair_over_blouse) & (bow_m < 0.05)
    )
    white_valid = cv2.erode(white_valid.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
    body_inpainted = fill_from_valid(s2, hair_over_blouse, white_valid)

    # Neck (extended gently behind chin)
    neck_hole = (neck_zone > 0.4) & (y1024 < 318)
    neck_shadow = apply_mask(inpaint_rgba(s2, neck_hole, radius=10), neck_zone)

    # Bow Ribbon (drawn on top of Shirt_Torso)
    bow_ribbon = apply_mask(body_inpainted, bow_m)

    # Recompute clean blouse mask on inpainted body, clipped cleanly to the exact shoulder silhouette!
    blouse_clean = np.clip(
        white_blouse_mask(body_inpainted, y1024)
        + (hair_over_blouse.astype(np.float32) * shoulder_envelope_poly),
        0.0,
        1.0,
    )
    # Remove the bow from the torso base (clean white refill, NOT a lavender smear) and redraw the hidden placket line
    bow_hole = cv2.dilate((bow_m > 0.18).astype(np.uint8), np.ones((9, 9), np.uint8)) > 0
    valid_wo_bow = (white_valid | hair_over_blouse) & (~bow_hole)
    torso_no_bow = fill_from_valid(body_inpainted, bow_hole, valid_wo_bow)
    row_ref_l = s2_lum_tmp[int(520 * S), int(500 * S): int(524 * S)]
    placket_x = int(500 * S) + int(np.argmin(row_ref_l))
    placket_col = s2[int(520 * S), placket_x, :3]
    hole_rows = np.where(bow_hole[:, placket_x - 8: placket_x + 9].any(axis=1) & (y1024[:, 0] > 360) & (y1024[:, 0] < 500))[0]
    for yy in hole_rows:
        torso_no_bow[yy, placket_x - 1: placket_x + 2, :3] = placket_col

    # ANATOMICAL TORSO MASK: follows the EXACT pixel-traced bust-to-waist crease (zero bite out of lower bust!)
    # Extends solidly down to y=646 (20px tucked BEHIND Skirt_Top waistband) -> ZERO 2px waist gap!
    torso_poly = poly_mask([
        (456, 326), (568, 326),
        (610, 358), (638, 370), (648, 384), (637, 465), (632, 510), (628, 528), (623, 542),
        (615, 558), (612, 575), (609, 595), (608, 646),
        (416, 646), (415, 595), (412, 575), (409, 558), (401, 542), (396, 528),
        (392, 510), (387, 465), (376, 384), (386, 370), (414, 358),
    ], feather=2)
    # Extend bottom of Shirt_Torso solidly from crisp white blouse row y=614 down to y=648 (behind Skirt_Top)
    torso_tucked = torso_no_bow.copy()
    row_ref = torso_no_bow[int(614 * S), :, :].copy()
    for yy in range(int(615 * S), int(648 * S)):
        torso_tucked[yy, :, :3] = row_ref[:, :3]
        torso_tucked[yy, :, 3] = np.maximum(torso_tucked[yy, :, 3], row_ref[:, 3])
    waist_tuck_zone = (torso_poly > 0.3) & (y1024 >= 610) & (y1024 <= 646)
    shirt_valid = np.clip(blouse_clean + bow_m + waist_tuck_zone.astype(np.float32), 0.0, 1.0)
    shirt_torso = apply_mask(torso_tucked, torso_poly * shirt_valid)

    # ARMS & HANDS (drawn BEHIND Shirt_Torso!):
    # Upper & mid arm (y=356..592): extend SOLIDLY 24px INWARD BEHIND Shirt_Torso all the way down to y=592
    # so swinging arms outward NEVER opens a dark triangular gap beneath either breast!
    # Lower forearm + cuff + wrist + hand (y >= 596): 100% RAW chroma-keyed foreground pixels (zero finger/wrist holes!)
    lower_limb_raw = (alpha_s2 > 0.04).astype(np.float32) * rect_mask(230, 596, 794, 935, feather=3)
    lower_limb_clean = lower_limb_raw * (1.0 - poly_mask([(392, 592), (632, 592), (674, 935), (350, 935)], feather=3))
    arm_valid_pixels = np.clip(blouse_clean + lower_limb_clean, 0.0, 1.0)
    arm_r_poly = poly_mask([
        (235, 368), (382, 368), (432, 358), (432, 555), (424, 590), (402, 600),
        (376, 680), (366, 760), (358, 930), (235, 930),
    ], feather=2)
    arm_l_poly = poly_mask([
        (592, 358), (642, 368), (789, 368), (789, 930), (666, 930), (658, 760),
        (648, 680), (622, 600), (600, 590), (592, 555),
    ], feather=2)
    arm_r = apply_mask(body_inpainted, arm_r_poly * arm_valid_pixels)
    arm_l = apply_mask(body_inpainted, arm_l_poly * arm_valid_pixels)

    # SHOULDER SEAL: close ALL pinholes / notches on both shoulder caps (where dark hair previously lay)
    # and seal BOTH arm_r/arm_l AND shirt_torso so neither idle nor gesture poses EVER show a shoulder notch!
    union_a = np.maximum(np.maximum(shirt_torso[:, :, 3], arm_r[:, :, 3]), arm_l[:, :, 3]).astype(np.float32) / 255.0
    closed_u = cv2.morphologyEx(
        (union_a > 0.5).astype(np.uint8) * 255, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (55, 55))
    ) > 0
    sh_zone = (
        (((x1024 >= 364) & (x1024 <= 452)) | ((x1024 >= 572) & (x1024 <= 660)))
        & (y1024 >= 352)
        & (y1024 <= 432)
        & (shoulder_envelope_poly > 0.45)
    )
    shoulder_holes = cv2.dilate((closed_u & (union_a < 0.75) & sh_zone).astype(np.uint8), np.ones((7, 7), np.uint8)) > 0
    shoulder_holes = shoulder_holes & (shoulder_envelope_poly > 0.45)
    bi_lum_seal = 0.299 * body_inpainted[:, :, 0].astype(np.float32) + 0.587 * body_inpainted[:, :, 1].astype(np.float32) + 0.114 * body_inpainted[:, :, 2].astype(np.float32)
    seal_valid = (blouse_clean > 0.9) & (bi_lum_seal > 165.0) & (~shoulder_holes)
    seal_src = fill_from_valid(body_inpainted, shoulder_holes, seal_valid)
    for layer_img, side_mask in ((arm_r, x1024 < 512), (arm_l, x1024 >= 512)):
        sel = shoulder_holes & side_mask
        layer_img[sel, :3] = seal_src[sel, :3]
        layer_img[sel, 3] = 255
    # Also seal into Shirt_Torso wherever torso_poly covers the shoulder so hiding Arm_R during gestures stays 100% solid
    torso_seal = shoulder_holes & (torso_poly > 0.25)
    shirt_torso[torso_seal, :3] = seal_src[torso_seal, :3]
    shirt_torso[torso_seal, 3] = 255
    print(f"Shoulder seal filled {int(shoulder_holes.sum() / 4)} px (1024-space).")

    # SKIRT + SHEER BLACK TIGHTS (drawn ON TOP OF Shirt_Torso -> clean tucked high-waistband overlap!)
    # Strictly require navy blue (b > r + 4) along top waistband y in [594..632] so ZERO grey shirt whiskers poke up!
    skirt_zone = poly_mask([
        (356, 598), (668, 598), (696, 1024), (328, 1024),
    ], feather=2)
    bi_r = body_inpainted[:, :, 0].astype(np.float32)
    bi_g = body_inpainted[:, :, 1].astype(np.float32)
    bi_b = body_inpainted[:, :, 2].astype(np.float32)
    bi_lum = 0.299 * bi_r + 0.587 * bi_g + 0.114 * bi_b
    is_navy_waist = (y1024 >= 598) & (y1024 < 632) & (bi_b > bi_r + 5.0) & (bi_lum < 125.0)
    is_skirt_body = (y1024 >= 632) & (bi_lum < 142.0)
    is_dark_skirt_or_tights = (alpha_s2 > 0.06) & (is_navy_waist | is_skirt_body) & (skirt_zone > 0.25)
    skirt_bin = cv2.morphologyEx(is_dark_skirt_or_tights.astype(np.uint8) * 255, cv2.MORPH_CLOSE, np.ones((7, 7), np.uint8))
    n_sk, sk_labels, sk_stats, _ = cv2.connectedComponentsWithStats(np.ascontiguousarray((skirt_bin > 0).astype(np.uint8)), connectivity=8)
    skirt_main = np.zeros_like(skirt_bin)
    if n_sk > 1:
        for idx_sk in range(1, n_sk):
            if sk_stats[idx_sk, cv2.CC_STAT_AREA] >= 40000:
                skirt_main[sk_labels == idx_sk] = 255
    skirt_top = apply_mask(body_inpainted, skirt_zone * (skirt_main.astype(np.float32) / 255.0))

    # ── 6. RAISED RIGHT-ARM GESTURE OVERLAYS (continuous wrist+cuff, crisp inner sleeve outline, soft contact shadow!) ──
    eye_protect = np.clip(eye_r_roi + brow_r_roi + glass_roi, 0.0, 1.0)

    def extract_gesture_clean(
        pass_rgba: np.ndarray,
        arm_roi_poly: list[tuple[float, float]],
        hand_roi_poly: list[tuple[float, float]],
        exclude_eyes: bool = False,
        add_contact_shadow: bool = False,
    ) -> np.ndarray:
        p_a = pass_rgba[:, :, 3].astype(np.float32) / 255.0
        pr = pass_rgba[:, :, 0].astype(np.float32)
        pg = pass_rgba[:, :, 1].astype(np.float32)
        pb = pass_rgba[:, :, 2].astype(np.float32)
        plum = 0.299 * pr + 0.587 * pg + 0.114 * pb
        psat = np.max(pass_rgba[:, :, :3].astype(np.float32), axis=2) - np.min(pass_rgba[:, :, :3].astype(np.float32), axis=2)
        hsv_p = cv2.cvtColor(pass_rgba[:, :, :3], cv2.COLOR_RGB2HSV).astype(np.float32)

        # Strictly exclude navy/gold bow pixels so the bow tie is NEVER grabbed onto the raised cuff!
        is_bow_p = (
            (bow_roi > 0.2)
            & (
                ((pb > pr + 10.0) & (plum < 130.0))
                | ((pr > 135.0) & (pg > 105.0) & (pb < 92.0) & (psat > 55.0))
            )
        )
        # Strictly identify warm chestnut hair so hair curls NEVER bake brown spots onto the raised white sleeve!
        is_brown_hair = (
            (hsv_p[:, :, 0] >= 4) & (hsv_p[:, :, 0] <= 28)
            & (hsv_p[:, :, 1] >= 65) & (hsv_p[:, :, 2] < 222)
        )

        p_blouse = white_blouse_mask(pass_rgba, y1024) * (1.0 - cv2.GaussianBlur(is_bow_p.astype(np.float32), (5, 5), 1.0))

        # Complete hand + shadowed wrist skin mask (luminance down to 122, zero wrist cutout!)
        is_hand_skin = (
            (p_a > 0.12)
            & (pr > 152.0) & (pg > 106.0) & (pb > 84.0)
            & (pr > pb + 10.0) & (plum > 122.0)
            & (~is_brown_hair)
        )
        p_skin_bin = is_hand_skin.astype(np.uint8) * 255
        p_skin_bin = cv2.morphologyEx(p_skin_bin, cv2.MORPH_CLOSE, np.ones((11, 11), np.uint8))
        # Fill enclosed finger/palm/wrist holes & preserve crisp dark hand/wrist outline
        contours_sk, _ = cv2.findContours(p_skin_bin, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        p_skin_filled = np.zeros_like(p_skin_bin)
        for cnt in contours_sk:
            if cv2.contourArea(cnt) >= 250:
                cv2.drawContours(p_skin_filled, [cnt], -1, 255, cv2.FILLED)
        p_skin_dil = cv2.dilate(p_skin_filled, np.ones((5, 5), np.uint8))
        p_skin_full = np.where(
            (p_skin_filled > 0) | ((p_skin_dil > 0) & (p_a > 0.15) & (plum < 165.0) & (~is_brown_hair)),
            255,
            0,
        ).astype(np.uint8)
        p_skin = cv2.GaussianBlur(p_skin_full.astype(np.float32) / 255.0, (3, 3), 0.6)

        arm_roi = poly_mask(arm_roi_poly, feather=3)
        hand_roi = poly_mask(hand_roi_poly, feather=3)

        # Keep FULL cuff & crisp dark inner forearm outline up to the exact traced arm_roi boundary!
        sleeve_m = p_blouse * arm_roi
        # Seal any tiny hair-curl notch inside the sleeve/shoulder cap (e.g. e3_chin at x~382, y~415)
        sleeve_bin = (sleeve_m > 0.35).astype(np.uint8) * 255
        sleeve_closed = cv2.morphologyEx(sleeve_bin, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (33, 33))) > 0
        sleeve_notch = sleeve_closed & (sleeve_m < 0.5) & (arm_roi > 0.5) & (~is_bow_p) & (y1024 >= 362) & (y1024 <= 560)
        work_rgba = pass_rgba.copy()
        if sleeve_notch.any():
            sl_valid = (sleeve_m > 0.85) & (plum > 165.0) & (~is_brown_hair) & (~sleeve_notch)
            work_rgba = fill_from_valid(work_rgba, sleeve_notch, sl_valid)
            sleeve_m = np.maximum(sleeve_m, cv2.GaussianBlur(sleeve_notch.astype(np.float32), (5, 5), 1.0) * arm_roi)

        d = np.linalg.norm(pass_rgba[:, :, :3].astype(np.float32) - master_rgb.astype(np.float32), axis=2)
        diff_hand = np.clip((d - 12.0) / 24.0, 0.0, 1.0)
        in_face_or_neck = np.clip(face_oval + neck_zone, 0.0, 1.0)
        hand_m = p_skin * hand_roi * np.clip((1.0 - in_face_or_neck) + diff_hand * in_face_or_neck, 0.0, 1.0)

        # Merge sleeve + hand and keep ONLY the SINGLE LARGEST CONNECTED LIMB (eliminates 100% of floating specks!)
        merged_bin = ((sleeve_m > 0.2) | (hand_m > 0.2)).astype(np.uint8) * 255
        merged_bin = cv2.morphologyEx(merged_bin, cv2.MORPH_CLOSE, np.ones((15, 15), np.uint8))
        n_cc, cc_labels, cc_stats, _ = cv2.connectedComponentsWithStats(np.ascontiguousarray((merged_bin > 0).astype(np.uint8)), connectivity=8)
        largest_limb = np.zeros_like(merged_bin)
        if n_cc > 1:
            best_id = 1 + int(np.argmax(cc_stats[1:, cv2.CC_STAT_AREA]))
            largest_limb[cc_labels == best_id] = 255
        limb_gate = cv2.GaussianBlur(cv2.dilate(largest_limb, np.ones((5, 5), np.uint8)).astype(np.float32) / 255.0, (5, 5), 1.0)

        combined = np.clip(np.maximum(sleeve_m, hand_m), 0.0, 1.0) * limb_gate
        if exclude_eyes:
            combined *= 1.0 - eye_protect

        out_rgba = apply_mask(work_rgba, combined)

        # Subtle cel-shaded ambient contact shadow strictly along the right/inner edge of the raised forearm
        # so the raised white cuff/sleeve sits cleanly IN FRONT OF the white bust with clear 2.5D separation!
        if add_contact_shadow:
            sl_solid = (combined > 0.65).astype(np.float32)
            # Shift shadow 7px right (+X) and 3px down (+Y) onto the bust behind the arm
            M_sh = np.float32([[1, 0, 7 * S], [0, 1, 3 * S]])
            shifted = cv2.warpAffine(sl_solid, M_sh, (CANVAS, CANVAS), flags=cv2.INTER_LINEAR)
            blurred = cv2.GaussianBlur(shifted, (0, 0), 5.5 * S)
            # Keep contact shadow strictly on the white torso right of the forearm (never outside body or over bow/face!)
            sh_mask = np.clip(blurred * (1.0 - sl_solid), 0.0, 1.0)
            sh_mask *= torso_poly * (1.0 - bow_m) * rect_mask(395, 385, 468, 590, feather=8)
            shadow_rgba = np.zeros((CANVAS, CANVAS, 4), dtype=np.uint8)
            shadow_rgba[:, :, :3] = np.array([128, 126, 158], dtype=np.uint8)
            shadow_rgba[:, :, 3] = np.clip(sh_mask * 58.0, 0, 255).astype(np.uint8)
            # Composite arm ON TOP OF contact shadow
            out_rgba = alpha_over(shadow_rgba, out_rgba)

        return out_rgba

    hand_point = extract_gesture_clean(
        e2,
        arm_roi_poly=[(246, 355), (414, 355), (408, 490), (416, 565), (402, 646), (246, 646)],
        hand_roi_poly=[(202, 306), (350, 306), (350, 498), (202, 498)],
    )
    hand_chin = extract_gesture_clean(
        e3,
        arm_roi_poly=[
            (288, 358), (392, 366), (424, 410), (444, 430), (442, 466),
            (436, 502), (425, 535), (406, 566), (394, 636), (288, 636),
        ],
        hand_roi_poly=[(368, 276), (496, 276), (496, 446), (368, 446)],
        exclude_eyes=True,
        add_contact_shadow=True,
    )
    hand_cheek = extract_gesture_clean(
        e4,
        arm_roi_poly=[
            (288, 358), (392, 364), (443, 390), (443, 430), (439, 468),
            (431, 506), (419, 538), (402, 568), (394, 634), (288, 634),
        ],
        hand_roi_poly=[(362, 224), (452, 224), (452, 426), (362, 426)],
        exclude_eyes=True,
        add_contact_shadow=True,
    )
    M_shift = np.float32([[1, 0, -5 * S], [0, 1, -4 * S]])
    hand_glasses = cv2.warpAffine(hand_cheek, M_shift, (CANVAS, CANVAS), flags=cv2.INTER_LANCZOS4)

    # ── 7. ASSEMBLE LAYER REGISTRY ──────────────────────────────────────
    groups_top_to_bottom: list[tuple[str, list[tuple[str, np.ndarray, bool]]]] = [
        (
            "01_Gesture_Overlays",
            [
                ("Hand_Point", hand_point, False),
                ("Hand_Glasses", hand_glasses, False),
                ("Hand_Chin", hand_chin, False),
                ("Hand_Cheek", hand_cheek, False),
            ],
        ),
        (
            "02_Hair_Front",
            [
                ("Hairpin", hairpin, True),
                ("Hair_Bangs", hair_bangs, True),
                ("Hair_Side_L", hair_side_l, True),
                ("Hair_Side_R", hair_side_r, True),
            ],
        ),
        (
            "03_Glasses",
            [
                ("Glasses_Frame", glasses_frame, True),
                ("Glasses_Lens", glasses_lens, True),
            ],
        ),
        (
            "04_Face_Expressions",
            [
                ("Brow_L", brow_l, True),
                ("Brow_R", brow_r, True),
                ("Eye_Bliss_L", eye_bliss_l, False),
                ("Eye_Bliss_R", eye_bliss_r, False),
                ("Eye_Smile_L", eye_smile_l, False),
                ("Eye_Smile_R", eye_smile_r, False),
                ("Eye_Lash_L", eye_lash_l, True),
                ("Eye_Highlight_L", eye_hl_l, True),
                ("Eye_Iris_L", eye_iris_l, True),
                ("Eye_White_L", eye_white_l, True),
                ("Eye_Lash_R", eye_lash_r, True),
                ("Eye_Highlight_R", eye_hl_r, True),
                ("Eye_Iris_R", eye_iris_r, True),
                ("Eye_White_R", eye_white_r, True),
                ("Nose", nose, True),
                ("Blush_Deep", blush_deep, False),
                ("Blush", blush, True),
                ("Mouth_Smile", mouth_smile, True),
                ("Mouth_Open_Happy", mouth_open_happy, False),
                ("Mouth_Open_O", mouth_open_o, False),
                ("Mouth_Flat_Think", mouth_flat_think, False),
                ("Mouth_Pout", mouth_pout, False),
            ],
        ),
        (
            "05_Head_Base",
            [
                ("Face_Base", face_base, True),
                ("Ear_L", ear_l, True),
                ("Ear_R", ear_r, True),
            ],
        ),
        (
            "06_Body",
            [
                ("Skirt_Top", skirt_top, True),
                ("Bow_Ribbon", bow_ribbon, True),
                ("Shirt_Torso", shirt_torso, True),
                ("Arm_L", arm_l, True),
                ("Arm_R", arm_r, True),
                ("Neck_Shadow", neck_shadow, True),
            ],
        ),
        (
            "07_Hair_Back",
            [
                ("Hair_Back_L", hair_back_l, True),
                ("Hair_Back_R", hair_back_r, True),
                ("Hair_Back_Center", hair_back_center, True),
            ],
        ),
    ]

    layers_dir = PROJECT_ROOT / "layers"
    if layers_dir.exists():
        shutil.rmtree(layers_dir)
    layers_dir.mkdir(parents=True, exist_ok=True)

    for gname, llist in groups_top_to_bottom:
        gdir = layers_dir / gname
        gdir.mkdir(parents=True, exist_ok=True)
        for lname, rgba, _ in llist:
            Image.fromarray(rgba, "RGBA").save(gdir / f"{lname}.png")

    (PROJECT_ROOT / "master").mkdir(parents=True, exist_ok=True)
    Image.fromarray(master, "RGBA").save(PROJECT_ROOT / "master" / "master_bust.png")

    draw_order: list[tuple[str, str, np.ndarray, bool]] = []
    for gname, llist in reversed(groups_top_to_bottom):
        for lname, rgba, vis in reversed(llist):
            draw_order.append((gname, lname, rgba, vis))

    def render_composite(overrides: dict[str, float] | None = None) -> np.ndarray:
        ov = overrides or {}
        comp = np.zeros((CANVAS, CANVAS, 4), dtype=np.uint8)
        for _, lname, rgba, vis in draw_order:
            op = ov[lname] if lname in ov else (1.0 if vis else 0.0)
            if op > 0.01:
                comp = alpha_over(comp, rgba, op)
        return comp

    Image.fromarray(render_composite(), "RGBA").save(PROJECT_ROOT / "master" / "preview_composite.png")

    # Render 8-card QA grid
    (PROJECT_ROOT / "expressions").mkdir(parents=True, exist_ok=True)
    qa_cases = [
        ("Neutral (Glasses On)", {}),
        ("Neutral (Glasses Off)", {"Glasses_Frame": 0, "Glasses_Lens": 0}),
        (
            "Happy (Correct / Streak)",
            {
                "Eye_White_L": 0, "Eye_Iris_L": 0, "Eye_Highlight_L": 0, "Eye_Lash_L": 0,
                "Eye_White_R": 0, "Eye_Iris_R": 0, "Eye_Highlight_R": 0, "Eye_Lash_R": 0,
                "Eye_Smile_L": 1, "Eye_Smile_R": 1,
                "Mouth_Smile": 0, "Mouth_Open_Happy": 1, "Blush": 0.95,
            },
        ),
        (
            "Bliss (Head Pat)",
            {
                "Eye_White_L": 0, "Eye_Iris_L": 0, "Eye_Highlight_L": 0, "Eye_Lash_L": 0,
                "Eye_White_R": 0, "Eye_Iris_R": 0, "Eye_Highlight_R": 0, "Eye_Lash_R": 0,
                "Eye_Bliss_L": 1, "Eye_Bliss_R": 1,
                "Blush": 1.0, "Blush_Deep": 0.9,
            },
        ),
        ("Explain (Pointing)", {"Arm_R": 0, "Hand_Point": 1, "Mouth_Smile": 0, "Mouth_Open_O": 1}),
        ("Thinking / Pout", {"Arm_R": 0, "Hand_Chin": 1, "Mouth_Smile": 0, "Mouth_Pout": 1, "Blush": 0.8}),
        ("Shy (Cheek Touch)", {"Arm_R": 0, "Hand_Cheek": 1, "Blush": 1.0, "Blush_Deep": 0.75}),
        ("Confident (Glasses)", {"Arm_R": 0, "Hand_Glasses": 1}),
    ]

    cell = 560
    grid = Image.new("RGB", (cell * 4, (cell + 34) * 2), (24, 27, 38))
    gdraw = ImageDraw.Draw(grid)
    for idx, (label, ov) in enumerate(qa_cases):
        r, c = divmod(idx, 4)
        gx, gy = c * cell, r * (cell + 34)
        gdraw.rectangle([gx + 6, gy + 34, gx + cell - 6, gy + cell + 28], fill=(38, 42, 58))
        comp_im = Image.fromarray(render_composite(ov), "RGBA").resize((cell - 12, cell - 12), Image.LANCZOS)
        tile = Image.new("RGBA", (cell - 12, cell - 12), (38, 42, 58, 255))
        tile.alpha_composite(comp_im)
        grid.paste(tile.convert("RGB"), (gx + 6, gy + 34))
        gdraw.text((gx + 14, gy + 10), label, fill=(238, 244, 255))
    grid.save(PROJECT_ROOT / "expressions" / "preview_grid.png")

    psd_path = PROJECT_ROOT / "teacher_companion.psd"
    print(f"Writing Cubism 5.x PSD -> {psd_path} ...")
    write_psd(psd_path, groups_top_to_bottom)

    sprites_dir = PUBLIC_OUT / "sprites"
    if sprites_dir.exists():
        shutil.rmtree(sprites_dir)
    sprites_dir.mkdir(parents=True, exist_ok=True)

    manifest_layers = []
    total_bytes = 0
    outfit_groups = {"06_Body", "01_Gesture_Overlays"}

    for gname, lname, rgba, vis in draw_order:
        im = Image.fromarray(rgba, "RGBA").resize((VIRTUAL, VIRTUAL), Image.LANCZOS)
        arr = np.array(im)
        ys, xs = np.where(arr[:, :, 3] > 2)
        if len(ys) == 0:
            x0, y0, x1, y1 = 0, 0, 1, 1
        else:
            x0 = max(0, int(xs.min()) - 2)
            y0 = max(0, int(ys.min()) - 2)
            x1 = min(VIRTUAL, int(xs.max()) + 3)
            y1 = min(VIRTUAL, int(ys.max()) + 3)

        crop = im.crop((x0, y0, x1, y1))
        out_webp = sprites_dir / f"{lname}.webp"
        crop.save(out_webp, format="WEBP", quality=92, method=6)
        total_bytes += out_webp.stat().st_size

        entry = {
            "id": lname,
            "group": gname,
            "src": f"/companion/teacher/sprites/{lname}.webp",
            "x": x0,
            "y": y0,
            "w": x1 - x0,
            "h": y1 - y0,
            "defaultVisible": vis,
            "outfitPart": gname in outfit_groups,
        }
        if lname in ("Eye_Iris_L", "Eye_Highlight_L"):
            entry["clipTo"] = "Eye_White_L"
        elif lname in ("Eye_Iris_R", "Eye_Highlight_R"):
            entry["clipTo"] = "Eye_White_R"
        elif lname in ("Blush", "Blush_Deep"):
            entry["clipTo"] = "Face_Base"
        manifest_layers.append(entry)

    manifest = {
        "version": 2,
        "character": "teacher-companion-v5-sweet",
        "outfit": {
            "id": "academy-bow-tights",
            "label": "学院蝴蝶结衬衫 + 黑丝",
            "swappable": True,
        },
        "canvas": {"width": VIRTUAL, "height": VIRTUAL},
        "viewport": {"x": 158, "y": 36, "w": 708, "h": 988},
        "pivots": {
            "body": {"x": 512, "y": 740},
            "neck": {"x": 512, "y": 354},
            "head": {"x": 512, "y": 324},
            "chest": {"x": 512, "y": 484},
            "ribbon": {"x": 512, "y": 386},
            "armR": {"x": 388, "y": 378},
            "armL": {"x": 636, "y": 378},
            "eyeR": {"x": 463, "y": 229},
            "eyeL": {"x": 560, "y": 229},
            "mouth": {"x": 512, "y": 286},
        },
        "layers": manifest_layers,
    }
    (PUBLIC_OUT / "manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"Done! Exported {len(manifest_layers)} seamless WebP sprites ({total_bytes / 1024:.1f} KiB) + manifest v2 + PSD.")


if __name__ == "__main__":
    main()
