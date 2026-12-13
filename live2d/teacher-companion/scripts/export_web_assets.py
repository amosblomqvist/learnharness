#!/usr/bin/env python3
"""Export tight-cropped 1024-virtual-space WebP sprites + manifest.json from the
36 aligned 2048x2048 Live2D layers into public/companion/teacher/ for fast web loading."""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
from PIL import Image

SRC_LAYERS = Path("/Users/jzj/codes/learnharness/live2d/teacher-companion/layers")
OUT_DIR = Path("/Users/jzj/codes/learnharness/public/companion/teacher")
VIRTUAL_CANVAS = 1024  # 0.5x of 2048x2048 -> sharp @2x retina inside 240-480px panels

# Bottom-to-top painting order!
DRAW_ORDER = [
    ("07_Hair_Back", "Hair_Back", True),
    ("06_Body", "Neck_Shadow", True),
    ("06_Body", "Arm_R", True),
    ("06_Body", "Arm_L", True),
    ("06_Body", "Skirt_Top", True),
    ("06_Body", "Shirt_Torso", True),
    ("06_Body", "Cardigan_Front", True),
    ("05_Head_Base", "Ear_R", True),
    ("05_Head_Base", "Ear_L", True),
    ("05_Head_Base", "Face_Base", True),
    ("04_Face_Expressions", "Mouth_Flat_Think", False),
    ("04_Face_Expressions", "Mouth_Open_O", False),
    ("04_Face_Expressions", "Mouth_Open_Happy", False),
    ("04_Face_Expressions", "Mouth_Smile", True),
    ("04_Face_Expressions", "Blush", False),
    ("04_Face_Expressions", "Nose", True),
    ("04_Face_Expressions", "Eye_White_R", True),
    ("04_Face_Expressions", "Eye_Iris_R", True),
    ("04_Face_Expressions", "Eye_Lash_R", True),
    ("04_Face_Expressions", "Eye_White_L", True),
    ("04_Face_Expressions", "Eye_Iris_L", True),
    ("04_Face_Expressions", "Eye_Lash_L", True),
    ("04_Face_Expressions", "Eye_Smile_R", False),
    ("04_Face_Expressions", "Eye_Smile_L", False),
    ("04_Face_Expressions", "Brow_R", True),
    ("04_Face_Expressions", "Brow_L", True),
    ("03_Glasses", "Glasses_Lens", True),
    ("03_Glasses", "Glasses_Frame", True),
    ("02_Hair_Front", "Hair_Side_R", True),
    ("02_Hair_Front", "Hair_Side_L", True),
    ("02_Hair_Front", "Hair_Bangs", True),
    ("02_Hair_Front", "Hairpin", True),
    ("01_Gesture_Overlays", "Hand_Cheek", False),
    ("01_Gesture_Overlays", "Hand_Chin", False),
    ("01_Gesture_Overlays", "Hand_Glasses", False),
    ("01_Gesture_Overlays", "Hand_Point", False),
]


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    sprites_dir = OUT_DIR / "sprites"
    sprites_dir.mkdir(parents=True, exist_ok=True)

    manifest_layers = []
    total_bytes = 0

    for group, name, default_visible in DRAW_ORDER:
        src = SRC_LAYERS / group / f"{name}.png"
        im = Image.open(src).convert("RGBA")
        if im.size != (VIRTUAL_CANVAS, VIRTUAL_CANVAS):
            im = im.resize((VIRTUAL_CANVAS, VIRTUAL_CANVAS), Image.LANCZOS)

        arr = np.array(im)
        ys, xs = np.where(arr[:, :, 3] > 2)
        if len(ys) == 0:
            x0, y0, x1, y1 = 0, 0, 1, 1
        else:
            # 2px safety pad inside virtual canvas
            x0 = max(0, int(xs.min()) - 2)
            y0 = max(0, int(ys.min()) - 2)
            x1 = min(VIRTUAL_CANVAS, int(xs.max()) + 3)
            y1 = min(VIRTUAL_CANVAS, int(ys.max()) + 3)

        crop = im.crop((x0, y0, x1, y1))
        out_file = sprites_dir / f"{name}.webp"
        crop.save(out_file, format="WEBP", quality=92, method=6)
        size = out_file.stat().st_size
        total_bytes += size

        manifest_layers.append({
            "id": name,
            "group": group,
            "src": f"/companion/teacher/sprites/{name}.webp",
            "x": x0,
            "y": y0,
            "w": x1 - x0,
            "h": y1 - y0,
            "defaultVisible": default_visible,
        })

    manifest = {
        "version": 1,
        "character": "teacher-companion",
        "canvas": {"width": VIRTUAL_CANVAS, "height": VIRTUAL_CANVAS},
        "pivots": {
            "body": {"x": 512, "y": 820},
            "neck": {"x": 512, "y": 365},
            "head": {"x": 512, "y": 320},
            "armR": {"x": 360, "y": 400},
            "armL": {"x": 664, "y": 400},
            "eyeR": {"x": 463, "y": 230},
            "eyeL": {"x": 561, "y": 230},
        },
        "layers": manifest_layers,
    }
    (OUT_DIR / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print(f"Exported {len(manifest_layers)} WebP sprites ({total_bytes / 1024:.1f} KiB total) to {OUT_DIR}")


if __name__ == "__main__":
    main()
