#!/usr/bin/env python3
"""
Pre-render all fixed LearnHarness companion teacher lines into static MP3 files
under `public/companion/teacher/voices/` using Microsoft Edge Neural voice
`zh-CN-XiaoyiNeural` (natural young female voice).

Usage:
  uv run --python 3.12 --with edge-tts scripts/render-companion-voices.py
"""

from __future__ import annotations

import asyncio
import json
import subprocess
from pathlib import Path

import edge_tts

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "public" / "companion" / "teacher" / "voices"
DEFAULT_VOICE = "zh-CN-XiaoyiNeural"
DEFAULT_RATE = "+4%"


def load_lines_from_ts() -> list[dict[str, str]]:
    """Read the canonical COMPANION_FIXED_VOICE_LINES list directly from src/core/companion.ts."""
    cmd = [
        "npx",
        "tsx",
        "-e",
        'import { COMPANION_FIXED_VOICE_LINES } from "./src/core/companion.ts"; '
        "console.log(JSON.stringify(COMPANION_FIXED_VOICE_LINES));",
    ]
    out = subprocess.check_output(cmd, cwd=str(ROOT), text=True)
    return json.loads(out.strip())


async def render_one(sem: asyncio.Semaphore, item: dict[str, str], voice: str, rate: str) -> tuple[str, int]:
    async with sem:
        dest = OUT_DIR / f"{item['id']}.mp3"
        tmp = OUT_DIR / f"{item['id']}.mp3.part"
        comm = edge_tts.Communicate(item["text"], voice=voice, rate=rate)
        await comm.save(str(tmp))
        tmp.replace(dest)
        return item["id"], dest.stat().st_size


async def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    lines = load_lines_from_ts()
    sem = asyncio.Semaphore(4)
    tasks = [render_one(sem, item, DEFAULT_VOICE, DEFAULT_RATE) for item in lines]
    results = await asyncio.gather(*tasks)
    total_bytes = sum(size for _, size in results)
    print(f"Rendered {len(results)} voice files into {OUT_DIR} ({total_bytes / 1024:.1f} KiB total)")


if __name__ == "__main__":
    asyncio.run(main())
