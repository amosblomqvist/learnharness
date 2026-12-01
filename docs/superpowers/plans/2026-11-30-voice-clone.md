# Voice Cloning (ZONOS3-Mini) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Narrate a video in a cloned voice: upload a ≤60 s clip on Settings → Voice, name it, confirm consent, then pick it on the video form; narration runs ZONOS3-Mini locally with Whisper word timings.

**Architecture:** A new runtime feature `voice` (pieces `zonos-env`, `zonos-model`, plus shared `uv`, `python`, `ffmpeg`, `whisper-model`) installed on request. A voice store in the data folder keeps only fingerprints. A new `python/video_utils/tts_zonos.py` backend writes the same `durations.json` as Kokoro, so everything after narration is unchanged.

**Tech Stack:** Next.js server + React (TypeScript, node:test via tsx), Python 3.12 (zonos3-mlx, mlx-whisper), the existing runtime engine.

**Spec:** `docs/superpowers/specs/2026-11-30-voice-clone-design.md`

## Global Constraints

- **Owner: minimal tests.** One small focused test per behavior; no matrix cases; no live probe sweeps; `npm test` once per commit.
- **Owner: no personal voices ship.** Never add the owner's recordings (e.g. `~/tools/voices/*`) or any fingerprint made from them to the repo, the app, tests or fixtures. Tests use synthetic audio (e.g. an ffmpeg sine/noise clip) or ZONOS3's bundled sample voices.
- Apple Silicon only (`runtimeSupported()`); nothing downloads until `POST /api/runtime/request {feature:"voice"}`.
- Clips: mp3, wav or m4a, **10–60 seconds**. Up to **4** voices. Names 1–30 chars, trimmed, duplicates case-insensitive.
- Exact copy:
  - `This is my voice, or I have this person's permission to clone it.` (required checkbox; **Save voice** disabled until ticked)
  - `Cloned voices need about {n} GB of tools.` / `[ Download voice tools ]` / `(plus the 1.6 GB dictation model, used to time the words)`
  - `Use a clip between 10 and 60 seconds.` · `That file isn't audio we can read.` · `You already have a voice called {name}.` · `You can keep up to 4 voices. Delete one first.`
  - `The voice "{name}" was deleted. Pick another voice.` · `Voice tools aren't set up yet.` · `Cloned voices need a Mac with Apple silicon.`
- Only the fingerprint is stored: `<data>/voices/<id>.json` = `{ id, name, embedding: number[192], createdAt, consentedAt }`; uploads and converted WAVs are deleted (also on failure).
- Narration: per sentence, match = difflib ratio over normalized words (lowercase, punctuation stripped, digits ≡ number words); retry below 0.8 with a new seed, up to 3 tries, then keep the closest take.
- No Fish: don't touch or wire `tts_fish.py`.

## Review Focus

1. **Owner's own voice files leaking into commits** → `git ls-files` must show no audio, `.npy` or voice JSON. (Task 5 step: `git ls-files | grep -iE "\.(wav|mp3|m4a|npy)$|voices/"` prints only `python/video_utils` code.)
2. **Upload of a clip over 60 s / under 10 s / not audio** → readable refusal, no file left behind. (Task 2 test `refuses bad clips and leaves no temp files`.)
3. **Deleting a voice a video uses** → re-narration fails with the deleted-voice copy, not a crash. (Task 3 test `deleted voice fails narration readably`.)
4. **A sentence the clone garbles** → retried, then closest take kept; durations.json still complete. (Task 3 python test with a fake generator.)
5. **Fifth voice** → refused with the limit copy. (Task 2 test `fifth voice is refused`.)

---

### Task 1: Voice tools as runtime pieces

**Files:** Create `python/zonos-requirements.in`, `python/zonos-requirements.lock`, `src/server/runtime/pieces/zonos.ts`; modify `src/server/runtime/manifest.ts` (add pieces after `whisper-model`), `src/server/runtime/setup.ts` (Feature `"voice"`; FEATURES.voice = [uv, python, ffmpeg, zonos-env, zonos-model, whisper-model]; IMPLIED_BY.voice = [zonos-env, zonos-model]), `src/server/own-tools.ts` (new items `clonePython` → zonos-env, label `Voice clone Python`, check imports `zonos3_mlx` and `mlx_whisper`; `cloneModel` → zonos-model, label `Voice clone model`, check a folder containing `backbone-ptq.gguf`, `spk-encoder.gguf`, `zac-keep2.gguf`; both map to feature `voice`; the existing `voiceModel` item stays Kokoro), `next.config.ts` tracing (the new lock). Tests: `tests/runtime-pieces.test.ts`, `tests/own-tools.test.ts`.

**Interfaces (produces):** `PieceId` gains `"zonos-env" | "zonos-model"`; `Feature` gains `"voice"`; `RuntimeStatus` gains `needBytes: Record<Feature, number>` (bytes of that feature's missing, non-own pieces — drives `Cloned voices need about {n} GB of tools.` and whether to show the dictation-model note); `runtimePaths()` gains `zonosEnv`, `zonosPython`, `zonosModel` (folder with the three GGUFs); `toolPaths()` gains `zonosPython`, `zonosModel`.

- [ ] **Step 1: Failing tests:** manifest order ends `…, whisper-model, zonos-env, zonos-model` and both new pieces have https URLs/64-hex SHA-256 (model) or a lock digest (env); with nothing requested, first open never installs them; `requestFeature("voice")` installs only missing pieces of FEATURES.voice; own-copy checks give `can't import zonos3_mlx` / `missing zac-keep2.gguf`.
- [ ] **Step 2: Run** `NODE_ENV=test LH_DATA_DIR=$(mktemp -d) npx tsx --test tests/runtime-pieces.test.ts tests/own-tools.test.ts` → FAIL.
- [ ] **Step 3: Implement.** Lock: `zonos3-mlx` from `git+https://github.com/Zyphra/ZONOS3-Mini@<commit>#subdirectory=servers/mlx` plus its workspace deps as the repo's `uv.lock` resolves them, and `mlx-whisper==0.4.3`; generate with `uv pip compile --generate-hashes --python-version 3.12 --python-platform aarch64-apple-darwin` (MACOSX_DEPLOYMENT_TARGET=14.0); if a git dependency can't be hash-locked, vendor the needed packages as wheels under `python/wheels/` built by `scripts/build-python-wheels.sh` and say so. Model: download the three GGUFs from `Zyphra/ZONOS3-Mini` at a pinned revision with SHA-256s into stage, move to `runtime/zonos/`. Verify: env imports `zonos3_mlx, mlx_whisper` with `-I`; model folder has the three files.
- [ ] **Step 4: Run** → PASS; `npx tsc --noEmit -p .`; `npm test`.
- [ ] **Step 5: Live (one pass):** `requestFeature("voice")` on this Mac installs both pieces into `<repo>/runtime` (check `df -h /` ≥ 5 GB first).
- [ ] **Step 6: Commit** `feat(voice): ZONOS3-Mini voice tools as on-demand runtime pieces`.

### Task 2: Voice store and API

**Files:** Create `src/server/voices.ts`, `app/api/voices/route.ts` (GET, POST multipart), `app/api/voices/[id]/route.ts` (DELETE), `python/video_utils/zonos_embed.py` (CLI: `<spk-encoder.gguf> <wav> → prints JSON array of 192 floats`); export from `src/server/index.ts`. Test: `tests/voices.test.ts`.

**Interfaces (produces):**
- `type SavedVoice = { id: string; name: string; embedding: number[]; createdAt: string; consentedAt: string }`
- `listVoices(): Omit<SavedVoice, "embedding">[]`, `getVoice(id: string): SavedVoice | null`, `deleteVoice(id: string): boolean`
- `addVoice(o: { name: string; bytes: Uint8Array; filename: string; consent: boolean }): Promise<Omit<SavedVoice,"embedding">>` — throws `VoiceInputError` with the exact copy; flow: refuse unless consent; check count < 4 and name rules; write temp file under the data folder's tmp; convert with the runtime ffmpeg to 44.1 kHz mono WAV; probe duration (10–60 s); run `zonos_embed.py` with `toolPaths().zonosPython` (env scrubbed, `HF_HUB_OFFLINE=1`); save JSON (atomic); delete temps in `finally`. Refuses with `Voice tools aren't set up yet.` when the voice stage isn't ready, and `Cloned voices need a Mac with Apple silicon.` when unsupported.
- API: `GET /api/voices` → `{ voices }`; `POST /api/voices` (form fields `name`, `file`, `consent=true`) → 201 `{ voice }` | 400 `{ error }`; `DELETE /api/voices/:id` → 204 | 404.
- `voiceDeps` test seam for ffmpeg/probe/embed so unit tests don't need the real model.

- [ ] **Step 1: Failing tests** (seamed): `refuses bad clips and leaves no temp files` (5 s and 75 s probes → `Use a clip between 10 and 60 seconds.`; unreadable → `That file isn't audio we can read.`; temp dir empty after each); `fifth voice is refused`; duplicate name (case-insensitive) refused; consent false refused; a good add stores exactly the five fields and no audio file exists under the data folder.
- [ ] **Step 2–4:** FAIL → implement → PASS; tsc; `npm test`.
- [ ] **Step 5: Live (one pass):** with Task 1's runtime, add a voice from a **synthetic** 20 s ffmpeg clip (`-f lavfi -i "sine=f=220:d=20"` mixed with noise) through the API and confirm a 192-number embedding is stored; delete it.
- [ ] **Step 6: Commit** `feat(voice): voice store with consent, limits and fingerprints only`.

### Task 3: ZONOS3 narration backend

**Files:** Create `python/video_utils/tts_zonos.py`; modify `python/video_utils/tts.py` (backend `"zonos"` routed when the caller passes `zonos=` config — never via tts_settings.json defaults), `src/core/videos.ts` (`VideoVoice` = `"am_puck" | "af_heart" | \`clone:${string}\``; `VOICE_WPM` lookup falls back to 160 for clone voices; parse/validate keeps `clone:<id>` values), `src/server/video-media.ts` (narration: when `settings.voice` starts with `clone:`, load the voice via `getVoice`, fail with the deleted-voice copy if missing or `Voice tools aren't set up yet.` if the voice stage isn't ready; run the TTS program with `toolPaths().zonosPython`, passing `{zonos: {model_dir, embedding}}` instead of the Kokoro voice). Tests: `python/video_utils` gets no test runner — add `tests/video-media.test.ts` cases with a fake python, plus one Python self-check runnable as `python -I tts_zonos.py --self-test` that exercises the retry logic with a fake generator.

**Interfaces (produces):** `tts_zonos.generate_and_save(scenes, audio_dir, short=False, *, model_dir, embedding, whisper_model) -> dict` — same return/`durations.json` schema as `tts_kokoro.generate_and_save`; loads `Engine`/`Scheduler` once; `Speaker("embedding", embedding=torch.tensor(embedding))`; per sentence seed = hash(sentence) + attempt; Whisper word timestamps (`mlx_whisper.transcribe(..., word_timestamps=True)`) mapped onto the script's words with the Kokoro cue helpers; normalization + retry per Global Constraints; gaps/lead/tail as Kokoro for the same `short` flag.

- [ ] **Step 1: Failing tests:** `deleted voice fails narration readably`; `clone voice runs the zonos program with the voice's embedding, not Kokoro` (fake python records its stdin JSON); self-test: a fake generator that garbles a sentence twice then matches → 3 attempts, matched take used; one that always garbles → 3 attempts, closest kept, durations.json complete.
- [ ] **Step 2–4:** FAIL → implement → PASS; tsc; `npm test`.
- [ ] **Step 5: Live (one pass):** narrate a 3-sentence script with ZONOS3's bundled sample voice embedding (not the owner's) via the TTS program; check `durations.json` has every word with times and cues.
- [ ] **Step 6: Commit** `feat(voice): narrate in a cloned voice with ZONOS3-Mini`.

### Task 4: UI — Settings → Voice and the video form

**Files:** Create `components/settings/voice-page.tsx` (+ register in `components/settings/settings-dialog.tsx` as section `voice`, label `Voice`, after Tools); modify `components/videos/create-form.tsx` (Voice row: Kokoro buttons, then one button per saved voice by name; with none, a muted `Your voice` button opening Settings → Voice; saved voices disabled with `Set up…` when `stage.voice` isn't ready; hidden when unsupported), `components/videos/video-api.ts` (voices list), `components/settings/tools-page.tsx` (two new rows come from `/api/tools` automatically — verify they render). Test: `tests/voice-ui.test.tsx`.

- [ ] **Step 1: Failing rendered tests (minimal):** Voice page lists saved voices with Delete; Add form: Save disabled until the consent box is ticked; a server error shows its copy; before tools are ready it shows `Cloned voices need about {n} GB of tools.` + `Download voice tools` (POSTs the voice request once); unsupported shows the Apple-silicon copy. Create form shows saved voices by name and `Your voice` when none.
- [ ] **Step 2–4:** FAIL → implement (existing components/type scale only) → PASS; tsc; `npm test`.
- [ ] **Step 5: Commit** `feat(voice): Settings → Voice and cloned voices on the video form`.

### Task 5: End to end (owner's machine only, nothing personal committed)

- [ ] **Step 1:** Restart the dev server; on Settings → Voice, add a voice from a ≤60 s clip of the owner's own voice made at runtime from `~/tools/voices/myvoice.wav` (stored only in `data/voices/`, which is gitignored); make one short in that voice to `ready`.
- [ ] **Step 2:** `git ls-files | grep -iE "\.(wav|mp3|m4a|npy)$|(^|/)voices/"` prints nothing new; `git status` shows no data files.
- [ ] **Step 3:** Report the video path and the voice's similarity check (fingerprint of the narration vs the stored fingerprint).
