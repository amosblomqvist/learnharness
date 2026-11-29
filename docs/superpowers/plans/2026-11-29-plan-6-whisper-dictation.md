# Plan 6: On-device Whisper Dictation — Implementation Plan

**Goal:** Replace Deepgram with Whisper running on the Mac (design §7.7). Audio never leaves the machine. Spoken math still becomes LaTeX, ⌘D toggles dictation, and Settings → Dictation shows the model, language and shortcut.

**Architecture:**
- **Worker:** `src/server/whisper/worker.py` runs mlx-whisper with Whisper Large v3 Turbo and keeps the model loaded. It speaks JSON lines: one request (a WAV path and a language) and one reply per line.
- **Server:** `src/server/whisper.ts` starts the worker through `uv run --with mlx-whisper`, so there is no global Python install. It loads the model from the Hugging Face cache snapshot folder, writes 16 kHz WAVs to temp files, and keeps one worker per process on `globalThis`.
- **Routes:** `POST /api/dictation/transcribe` (raw PCM in, `{ text }` out); `GET` and `POST /api/dictation/status` (state, and warm-up).
- **Client:** the existing AudioWorklet already yields 16 kHz Int16 frames. `components/dictation-segmenter.ts` cuts them at pauses (700 ms after at least 3 s, or at 25 s) and drops segments with no speech. `useDictation` transcribes segments in order while recording continues; stopping sends the tail and waits for it. Finals still flush once at the end, as before, through the same targets and the spoken-math step.
- **Removed:** the Deepgram token route, streaming URL, warm-token cache, key row and setup hint.

**Tests:** whisper-server (fake worker over the same protocol: transcription, per-request errors, unsupported machine, missing uv, worker death, WAV header, language mapping); dictation-segmenter; settings-dictation-page; updated dictation-picker, zero-keys, chatgpt-connection-ui and popup-interaction-layers.

**Verified live:** `say` → 16 kHz WAV → `/api/dictation/transcribe` returns "The gradient of f points in the direction of steepest increase." in 3.2 s cold and 1.4 s warm.
