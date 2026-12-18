#!/usr/bin/env python3
"""
Persistent local Edge Neural TTS HTTP worker for LearnHarness.

- Uses aiohttp.web (already installed with edge-tts) for true async concurrency
- Binds strictly to 127.0.0.1 on an ephemeral port and prints "READY <port>"
- Streams audio/mpeg directly from memory (zero disk temp files)
- Auto-exits after --idle-seconds of inactivity or when parent PID disappears
"""

from __future__ import annotations

import argparse
import asyncio
import os
import sys
import time

import edge_tts
from aiohttp import web

ALLOWED_VOICES = {
    "zh-CN-XiaoyiNeural",
    "zh-CN-XiaoxiaoNeural",
    "zh-TW-HsiaoChenNeural",
    "zh-HK-HiuGaaiNeural",
    "en-US-JennyNeural",
    "en-US-AnaNeural",
    "en-US-AriaNeural",
}


def _parent_alive(pid: int) -> bool:
    if pid <= 1:
        return True
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


def rate_to_edge_str(rate: float) -> str:
    clamped = max(0.7, min(1.6, float(rate)))
    pct = round((clamped - 1.0) * 100)
    return f"+{pct}%" if pct >= 0 else f"{pct}%"


async def run_server(port: int, idle_seconds: int, parent_pid: int) -> None:
    last_used = time.monotonic()

    async def handle_health(_request: web.Request) -> web.Response:
        nonlocal last_used
        last_used = time.monotonic()
        return web.json_response({"ok": True, "engine": "edge-neural"})

    async def handle_synthesize(request: web.Request) -> web.Response:
        nonlocal last_used
        last_used = time.monotonic()
        try:
            data = await request.json()
        except Exception:
            return web.json_response({"error": "invalid_json"}, status=400)

        text = str(data.get("text", "")).strip()
        if not text or len(text) > 600:
            return web.json_response({"error": "text must be 1..600 chars"}, status=400)

        voice = str(data.get("voice", "zh-CN-XiaoyiNeural") or "zh-CN-XiaoyiNeural")
        if voice not in ALLOWED_VOICES:
            voice = "zh-CN-XiaoyiNeural"

        rate_str = rate_to_edge_str(float(data.get("rate", 1.04)))

        try:
            comm = edge_tts.Communicate(text, voice=voice, rate=rate_str)
            buf = bytearray()
            async for chunk in comm.stream():
                if chunk.get("type") == "audio":
                    buf.extend(chunk["data"])
            if not buf:
                return web.json_response({"error": "empty_audio"}, status=502)
            return web.Response(
                body=bytes(buf),
                status=200,
                content_type="audio/mpeg",
                headers={"Cache-Control": "no-store"},
            )
        except Exception as exc:
            return web.json_response({"error": str(exc)}, status=502)

    app = web.Application()
    app.router.add_get("/health", handle_health)
    app.router.add_post("/synthesize", handle_synthesize)

    runner = web.AppRunner(app, access_log=None)
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", port)
    await site.start()

    # Read actual bound ephemeral port
    sockets = site._server.sockets  # type: ignore[union-attr]
    bound_port = sockets[0].getsockname()[1]
    sys.stdout.write(f"READY {bound_port}\n")
    sys.stdout.flush()

    try:
        while True:
            await asyncio.sleep(5)
            if parent_pid > 1 and not _parent_alive(parent_pid):
                break
            if idle_seconds > 0 and (time.monotonic() - last_used) > idle_seconds:
                break
    finally:
        await runner.cleanup()


def main() -> None:
    parser = argparse.ArgumentParser(description="LearnHarness Edge Neural TTS worker")
    parser.add_argument("--port", type=int, default=0)
    parser.add_argument("--idle-seconds", type=int, default=900)
    parser.add_argument("--parent-pid", type=int, default=0)
    args = parser.parse_args()
    try:
        asyncio.run(run_server(args.port, args.idle_seconds, args.parent_pid))
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
