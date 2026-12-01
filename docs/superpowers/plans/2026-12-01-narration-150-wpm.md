# Narration at 150 WPM, no rewind — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every video's narration lands on 150 words per minute whatever the voice, scripts are sized for 150, and shorts no longer end in a rewind.

**Architecture:** A new Python step (`video_utils/pace.py`) runs inside `tts.generate_and_save` after either backend: it measures the pace, time-stretches each sentence with ffmpeg `atempo`, rebuilds segment and scene audio, and rescales every timing in `durations.json`. The TS core collapses its per-voice WPM table into one 150. The short join drops the rewind stage.

**Tech Stack:** Python 3.12 (pydub, ffmpeg on PATH), TypeScript, node:test via tsx.

**Spec:** docs/superpowers/specs/2026-12-01-narration-150-wpm-design.md

## Global Constraints

- `NARRATION_WPM = 150` for every voice (Kokoro and `clone:<id>`).
- Pace = spoken words ÷ Σ scene `scene_duration` × 60 (pauses included). Only speech stretches; pauses keep their length.
- Factor `f = S / (W × 60 / 150 − P)`, clamped to **0.80–1.25**; if |f − 1| < 0.02 nothing changes. (S = seconds of speech, P = seconds of pauses, W = words.)
- `SHORT_WORD_TARGET = 142`, `SHORT_MAX_WORDS = 147`; full videos `minutes × 150`.
- `durations.json` keeps its schema; `meta.pace` records f. Times rounded to 3 decimals.
- The per-sentence files `<seg>_s<i>.wav` / `.words.json` are not modified; stretched copies are written beside them.
- Owner: minimal tests (three: the factor, the word targets, the short join without rewind). Never commit `data/`.

## Review Focus

- A cue placed between two sentences or at the very end of a segment lands at the right new time (start of the next sentence / end of the segment), so animations don't fire early or late. Covered by the time-mapping assertion in Task 2's test.
- A script with zero words or a scene with no speech doesn't crash pacing (factor 1, nothing changes). Covered in Task 2's test.
- After pacing, the scene mp3 the short/full join reads (`<audio>/<scene>.mp3`) is the stretched one, and its length matches `scene_duration`. Checked in Task 2 Step 6 on a real narration.
- With review off, the post-narration rewrite still runs only when a short is outside 48–60 s (the clamp case); unchanged code, no test.
- A short's finished length equals its narration (no +1.2 s), so `durationSeconds` and the player agree. Covered in Task 3's test.

---

### Task 1: Word targets at 150 for every voice

**Files:**
- Modify: `src/core/videos.ts` (lines ~20–44, 195–215)
- Test: `tests/videos-core.test.ts`

**Interfaces:**
- Produces: `NARRATION_WPM = 150` (exported); `wordTarget`, `estimateSeconds`, `shortRewriteTarget` keep their signatures.

- [ ] **Step 1: Update the tests to the new numbers**
  - Line ~24–27: `wordTarget({kind:"full",minutes:12,voice:"am_puck"})` → `1800`; same for `"af_heart"` → `1800`; short → `142`; `estimateSeconds(150, "am_puck")` → `60`.
  - Line ~58–62: the shorts test caps at **147** (`/180 words.*147/`, title "at most 147 words").
  - Line ~109–118 (clone): title "150 words a minute"; `wordTarget({kind:"full",minutes:5,voice:"clone:noah-a1b2c3"})` → `750`, `estimateSeconds(150, clone)` → `60`.
  - Line ~161–162: `shortRewriteTarget(139)` → `132` (unchanged); `shortRewriteTarget(170)` → `142`.
  - Fix the comment at line ~12 (`5 min × 150 = 750 words`) and any fixture that sized itself from 158.
- [ ] **Step 2: Run, expect failures on the changed numbers**
  Run: `NODE_ENV=test LH_DATA_DIR=$(mktemp -d) npx tsx --test tests/videos-core.test.ts`
  Expected: FAIL (1896 ≠ 1800, 155 ≠ 142, …).
- [ ] **Step 3: Implement in `src/core/videos.ts`:** replace `VOICE_WPM` and `CLONE_WPM` with `export const NARRATION_WPM = 150`; `voiceWpm` goes (callers use `NARRATION_WPM`); `SHORT_WORD_TARGET = 142`; `SHORT_MAX_WORDS = 147`. `estimateSeconds(words, voice)` keeps its `voice` parameter (callers pass it) but ignores it.
- [ ] **Step 4: Run** the same command plus `npx tsc --noEmit -p .` — Expected: PASS, tsc clean.
- [ ] **Step 5: Commit** `feat(videos): size every script for 150 words a minute`

### Task 2: Pace every narration to 150 WPM

**Files:**
- Create: `python/video_utils/pace.py`
- Modify: `python/video_utils/tts.py` (call it after either backend)
- Test: `tests/video-pace.test.ts` (runs `python3` on the pure functions)

**Interfaces:**
- Produces (Python, `video_utils.pace`):
  - `pace_factor(words: int, speech: float, pauses: float, wpm: float = 150) -> float` — pure; the Global Constraints formula with clamp and no-change band; returns `1.0` when `words == 0` or `speech <= 0` or the target time ≤ pauses.
  - `map_time(t: float, sentences: list[dict], f: float) -> float` — pure; maps an old time inside a segment to the new one. Gaps keep their length, so `new_start_0 = start_0` and `new_start_k = new_end_{k−1} + (start_k − end_{k−1})`, `new_end_k = new_start_k + (end_k − start_k) / f`. Inside sentence k → `new_start_k + (t − start_k) / f`; in the gap before sentence k → `new_start_k − (start_k − t)`; past the last sentence → `new_end_last + (t − end_last)`. `sentences` are the segment's old `{start, end}`.
  - `apply_pace(timing: dict, audio_dir: Path, wpm: float = 150) -> dict` — measures, and if f ≠ 1 stretches and rebuilds; returns the updated timing (and rewrites `durations.json`).
- Consumes: the `durations.json` schema both backends write today — per scene `{scene_duration, scene_file, segments: {seg_key: {duration, file, cues, sentences: [{text, start, end, duration, words:[{text,start,end}]}]}}}`, top-level `segments` (flat durations) and `meta` (`sentence_gap`, `segment_gap`).

- [ ] **Step 1: Write the failing test** `tests/video-pace.test.ts`: spawn `python3 -c` with `sys.path.insert(0, "python")` importing `pace_factor`, `map_time`; print JSON; assert:
  - `pace_factor(145, 50, 10)` → `1.042` (50 / (145×60/150 − 10) = 50/48, to 3 places)
  - `pace_factor(150, 50, 10)` → `1.0` (exactly 150 WPM)
  - `pace_factor(100, 60, 0)` → `1.25` (raw 1.5, clamped)
  - `pace_factor(300, 60, 0)` → `0.8` (raw 0.5, clamped)
  - `pace_factor(0, 0, 5)` → `1.0`
  - `map_time` with sentences `[{start:0,end:4},{start:4.25,end:8}]`, f=2: `t=2 → 1`, `t=4.25 → 2.25` (next sentence start), `t=8 → 4.125`, `t=8.4 → 4.525`.
- [ ] **Step 2: Run** `NODE_ENV=test npx tsx --test tests/video-pace.test.ts` — Expected: FAIL (ModuleNotFoundError: video_utils.pace).
- [ ] **Step 3: Implement `pace.py`.** Module imports only stdlib at top (pydub/subprocess inside `apply_pace`). `apply_pace`: W = words in every sentence's `text` (whitespace split); S = Σ sentence `duration`; P = Σ `scene_duration` − S; f = `pace_factor`. If f == 1: set `meta.pace = 1.0`, return. Else for each sentence file `<audio_dir>/<seg>_s<i>.wav`: `ffmpeg -nostdin -v error -y -i in -filter:a atempo=f out` with out `<seg>_s<i>.paced.wav`; rebuild each segment mp3 (`file`) from the paced wavs with `meta.sentence_gap` silences, each scene mp3 (`scene_file`) from segment mp3s with `meta.segment_gap`; recompute sentence `start/end/duration` (durations from the paced files), word times ÷ f, cues via `map_time`, segment `duration`, flat `segments`, `scene_duration`; `meta.pace = round(f, 3)`; rewrite `durations.json`.
- [ ] **Step 4: Hook it:** in `tts.generate_and_save`, both branches return `pace.apply_pace(result, audio_dir)`.
- [ ] **Step 5: Run** the test — Expected: PASS.
- [ ] **Step 6: Real check (one narration).** Re-narrate the owner's last short's script with the cloned voice via the app (Try again from narration, or a new short with review on, then Render), and confirm: `meta.pace` ≈ 1.03; words ÷ Σ scene_duration × 60 within 150 ± 2; `ffprobe` of `<scene>.mp3` ≈ its `scene_duration` (±0.05 s); captions in the finished short line up by eye.
- [ ] **Step 7: Commit** `feat(videos): pace every narration to 150 words a minute`

### Task 3: Remove the rewind from shorts

**Files:**
- Delete: `python/video_utils/rewind.py`
- Modify: `src/server/video-media.ts` (`REWIND_PROGRAM`, the short join ~285–300, header comment ~18), `src/server/videos.ts:453`
- Test: `tests/video-media.test.ts` (~286–336), `tests/runtime-python-files.test.ts:32`

- [ ] **Step 1: Rewrite the join test** (title: `join: shorts mux the held picture with the narration, no rewind`): no call body contains `add_rewind`; no ffmpeg call has `apad`; the narration mux's video input is the held picture (`_padded.mp4` when a hold is needed, else `_scenes.mp4`); `rewind.py` removed from the list in `runtime-python-files.test.ts`.
- [ ] **Step 2: Run** `NODE_ENV=test LH_DATA_DIR=$(mktemp -d) npx tsx --test tests/video-media.test.ts tests/runtime-python-files.test.ts` — Expected: FAIL (rewind still called).
- [ ] **Step 3: Implement:** delete `REWIND_PROGRAM` and its step; mux `picture` + `narration` → `<slug>_short_raw.mp4` with `-c:v copy -c:a aac -b:a 192k -shortest` (no `apad`); fix the two comments; `durationSeconds` = `audioSeconds` for every kind; delete `rewind.py`.
- [ ] **Step 4: Run** the same command + `npx tsc --noEmit -p .` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(videos): shorts end on the last word (rewind removed, owner approved)`

### Task 4: Prompts say 150 and no rewind

**Files:**
- Modify: `src/agent/video/prompts/writer-short.md`, `coder-short.md`, `writer.md`

- [ ] **Step 1: Edit, using the spec's exact wording:**
  - `writer-short.md` length line → "At the narrator's pace (150 WPM for every voice; the app adjusts the speech to it) that is **~140–147 words**. Count words before TTS; after TTS, if the total is ≥ 60 s, trim words and regenerate."
  - `writer.md` Step 2a: the backend table → "Narration runs at **150 WPM** for every voice (the app adjusts the speech to it): target words = minutes × 150."; "25 min on Kokoro ≈ 4000 words; on Chatterbox ≈ 6750." → "25 min ≈ 3750 words."
  - `coder-short.md` pacing line (~52) and TTS row (~69): say the app sets narration to 150 WPM after TTS; drop "never sped up" and the per-voice speeds.
  - Both short prompts: remove "It ends by **rewinding to the first frame**, so the short loops.", "A short silent rewind (below) carries the picture back to frame 0.", and section "**5. Rewind loop ending**" (renumber later sections). `coder-short.md`: build order drops `add_rewind` and `apad`; "Ending" row → "ends a beat after the last word".
- [ ] **Step 2: Verify** `grep -niE "rewind|never sped up|1\.05|165 WPM" src/agent/video/prompts/*.md` — Expected: no matches. Run `NODE_ENV=test LH_DATA_DIR=$(mktemp -d) npx tsx --test tests/video*.test.ts` — Expected: PASS (prompt-content tests, if any, updated to match).
- [ ] **Step 3: Commit** `docs(videos): prompts describe 150 WPM narration and shorts without a rewind`
