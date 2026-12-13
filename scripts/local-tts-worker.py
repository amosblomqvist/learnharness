#!/usr/bin/env python3
"""
Persistent local Kokoro-82M (v1.1-zh) TTS HTTP worker for LearnHarness.

- Binds strictly to 127.0.0.1 (never exposed externally)
- Keeps Kokoro ONNX session & misaki Chinese G2P resident in memory (~80-180ms/sentence)
- Auto-exits after --idle-seconds of inactivity or if parent PID exits (no orphan processes)
- Prints "READY <port>" to stdout once the listening socket is bound and model is loaded
"""

from __future__ import annotations

import argparse
import io
import json
import os
import re
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import numpy as np
import soundfile as sf
from kokoro_onnx import Kokoro
from misaki import zh

RE_HAS_CJK = re.compile(r"[\u3400-\u9FFF\uF900-\uFAFF]")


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


class KokoroRuntime:
    def __init__(self, model_dir: Path) -> None:
        self.model_dir = model_dir
        self.model_path = model_dir / "kokoro-v1.1-zh.onnx"
        self.voices_path = model_dir / "voices-v1.1-zh.bin"
        self.config_path = model_dir / "config.json"

        for p in (self.model_path, self.voices_path, self.config_path):
            if not p.is_file():
                raise FileNotFoundError(f"Missing Kokoro model file: {p}")

        self.lock = threading.Lock()
        self.last_used = time.monotonic()

        # Load ONNX model and Chinese+English G2P once at startup
        self.kokoro = Kokoro(
            str(self.model_path),
            str(self.voices_path),
            vocab_config=str(self.config_path),
        )
        self.zh_g2p = zh.ZHG2P(
            version="1.1",
            en_callable=lambda s: self.kokoro.tokenizer.phonemize(s, lang="en-us"),
        )
        try:
            self.voices = sorted(list(self.kokoro.get_voices()))
        except Exception:
            self.voices = ["zf_001", "zf_002", "zf_003", "zf_004", "zm_009", "af_maple", "af_sol"]

    def synthesize_wav(self, text: str, voice: str, rate: float) -> bytes:
        clean_text = text.strip()
        if not clean_text:
            raise ValueError("Empty text")

        speed = max(0.7, min(1.6, float(rate)))
        selected_voice = voice if voice in self.voices else (
            "zf_001" if "zf_001" in self.voices else self.voices[0]
        )

        with self.lock:
            self.last_used = time.monotonic()
            # Use misaki zh G2P (supports Chinese and mixed Chinese/English for v1.1-zh vocab)
            # If text is purely ASCII English and an English voice is chosen, try direct en-us first,
            # falling back to zh_g2p cleanly if espeak is absent.
            samples = None
            sample_rate = 24000
            has_cjk = bool(RE_HAS_CJK.search(clean_text))

            if not has_cjk and selected_voice.startswith(("af_", "am_", "bf_", "bm_")):
                try:
                    samples, sample_rate = self.kokoro.create(
                        clean_text,
                        voice=selected_voice,
                        speed=speed,
                        lang="en-us",
                    )
                except Exception:
                    samples = None

            if samples is None:
                phonemes, _ = self.zh_g2p(clean_text)
                if not phonemes or not str(phonemes).strip():
                    raise ValueError("G2P produced empty phonemes")
                samples, sample_rate = self.kokoro.create(
                    phonemes,
                    voice=selected_voice,
                    speed=speed,
                    is_phonemes=True,
                )

            arr = np.asarray(samples, dtype=np.float32)
            # Peak-normalize gently only if clipping would occur
            peak = float(np.max(np.abs(arr))) if arr.size > 0 else 0.0
            if peak > 0.98:
                arr = arr * (0.98 / peak)

            buf = io.BytesIO()
            sf.write(buf, arr, int(sample_rate), format="WAV", subtype="PCM_16")
            return buf.getvalue()


def make_handler(runtime: KokoroRuntime):
    class TtsHandler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            # Silence default per-request stderr spam
            return

        def _send_json(self, code: int, payload: dict[str, Any]) -> None:
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self) -> None:  # noqa: N802
            runtime.last_used = time.monotonic()
            if self.path == "/health":
                self._send_json(200, {"ok": True, "loaded": True, "voices": runtime.voices})
                return
            if self.path == "/voices":
                self._send_json(200, {"voices": runtime.voices})
                return
            self._send_json(404, {"error": "not_found"})

        def do_POST(self) -> None:  # noqa: N802
            runtime.last_used = time.monotonic()
            if self.path != "/synthesize":
                self._send_json(404, {"error": "not_found"})
                return

            try:
                length = int(self.headers.get("Content-Length", "0"))
                if length <= 0 or length > 64_000:
                    self._send_json(400, {"error": "invalid_payload_size"})
                    return
                raw = self.rfile.read(length)
                data = json.loads(raw.decode("utf-8"))
                text = str(data.get("text", "")).strip()
                if not text or len(text) > 600:
                    self._send_json(400, {"error": "text must be 1..600 chars"})
                    return
                voice = str(data.get("voice", "zf_001") or "zf_001")
                rate = float(data.get("rate", 1.0))

                wav_bytes = runtime.synthesize_wav(text, voice, rate)
                self.send_response(200)
                self.send_header("Content-Type", "audio/wav")
                self.send_header("Content-Length", str(len(wav_bytes)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(wav_bytes)
            except ValueError as exc:
                self._send_json(400, {"error": str(exc)})
            except Exception as exc:
                self._send_json(500, {"error": str(exc)})

    return TtsHandler


def main() -> None:
    parser = argparse.ArgumentParser(description="LearnHarness local Kokoro-82M TTS worker")
    parser.add_argument("--model-dir", required=True, help="Directory containing Kokoro v1.1-zh files")
    parser.add_argument("--port", type=int, default=0, help="Port on 127.0.0.1 (0 = ephemeral)")
    parser.add_argument("--idle-seconds", type=int, default=900, help="Auto-exit after N idle seconds")
    parser.add_argument("--parent-pid", type=int, default=0, help="Exit if this parent PID disappears")
    args = parser.parse_args()

    runtime = KokoroRuntime(Path(args.model_dir))
    server = ThreadingHTTPServer(("127.0.0.1", args.port), make_handler(runtime))
    bound_port = server.server_address[1]

    def watchdog() -> None:
        while True:
            time.sleep(5)
            if args.parent_pid > 1 and not _parent_alive(args.parent_pid):
                os._exit(0)
            if args.idle_seconds > 0 and (time.monotonic() - runtime.last_used) > args.idle_seconds:
                os._exit(0)

    threading.Thread(target=watchdog, daemon=True).start()

    # Signal readiness to parent Node process
    sys.stdout.write(f"READY {bound_port}\n")
    sys.stdout.flush()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
