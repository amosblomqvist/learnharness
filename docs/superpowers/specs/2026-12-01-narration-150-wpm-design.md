# Narration at 150 words per minute

Status: approved by the owner (2026-12-01).

## Intent

Cloned-voice videos run long: the owner's voice speaks ~145 WPM (measured, pauses included) while the app sizes
scripts for 160 (cloned) or 155 words (every short), so a short came out at 68 s. Kokoro shorts run the other way
(172–188 WPM). The owner wants narration "relatively fast": first 160, then (2026-12-01) **"target 150 for all": 150 WPM for every video and every voice**.

## Decided by the owner

- **150 WPM** for all videos, all voices (owner: "target 150 for all", replacing an earlier 160). Kokoro gets slower (it ran 172–188), the owner's voice ~3% faster (it runs ~145).
- Approach 1, **measure then adjust**: narrate as today, measure the whole narration's pace, then speed up or slow
  down every sentence by one factor that lands it on 150, pitch kept; word timings and cues scaled to match. Same path
  for Kokoro and cloned voices. Capped at about ±25%.
- Scripts are sized for 150 for every voice: ~142 words for a short, `minutes × 150` for a full video.
- **Shorts lose the rewind** (owner: "remove the rewind"; removal list approved, below). A short ends a beat after
  its last word, so "under a minute" is the narration itself.

## Removing the rewind (approved list)

- Delete `python/video_utils/rewind.py`.
- `src/server/video-media.ts`: the short join drops `REWIND_PROGRAM` and its step; the held picture and the
  narration are muxed directly (no `apad`); the two rewind comments go.
- `src/server/videos.ts`: a short's `durationSeconds` no longer adds 1.2 s.
- `writer-short.md` and `coder-short.md`: remove "It ends by **rewinding to the first frame**, so the short loops.",
  "A short silent rewind (below) carries the picture back to frame 0.", and section "**5. Rewind loop ending**"
  (renumber what follows). `coder-short.md` also: build order drops `add_rewind` and `apad`; the "Ending" row
  "rewind loop to frame 0" → "ends a beat after the last word".
- Tests: the short-join test asserts no rewind; `rewind.py` leaves the shipped-Python-files list.
- Left alone: old specs/plans/decisions that mention the rewind (history); "Platforms auto-loop, so spend the words
  on the explanation…" stays.

## Approaches considered

1. **Measure then adjust (chosen).** Exact 150 per video, one path for every voice; a few seconds of audio work.
2. Fixed speed per voice (Kokoro's own speed setting, a fixed stretch per cloned voice). Simpler but lands only near
   the target (Kokoro shorts varied 172–188 at one setting). Rejected: doesn't deliver an exact pace.
3. Fewer words for slow voices (lower the cloned voice's assumed pace to 145). Rejected by the owner: it should be fast.

## How it works (my calls, for the owner to check)

- **Where:** one Python step in `python/video_utils/tts.py`'s `generate_and_save`, after either backend
  (`tts_kokoro`, `tts_zonos`) returns, in a new `python/video_utils/pace.py`. The server code that calls narration
  doesn't change.
- **Pace is measured the way the app already measures it:** spoken script words (cue tags not counted) ÷ the sum of
  every scene's `scene_duration` (pauses included) × 60 — the same numbers `audioSeconds` and `scriptWords` use.
- **Only speech is stretched; pauses keep their length.** With S = seconds of speech, P = seconds of pauses and
  W = words, the factor is `f = S / (W × 60 / 150 − P)`, clamped to **0.80–1.25**. If |f − 1| < 0.02, nothing changes.
  If the clamp bites, the video lands off 150; with review off, the existing post-narration rewrite still catches a
  short outside 48–60 s.
- **Stretching:** each sentence's audio goes through ffmpeg's `atempo=f` (pitch kept), from the runtime's ffmpeg.
  The per-sentence files (`<seg>_s<i>.wav`, `.words.json`) stay untouched; stretched copies are what the segment
  audio is rebuilt from. (The server clears the audio folder before every narration, so each one measures the raw
  pace afresh.)
- **Timings:** word times and sentence durations ÷ f; sentence starts/ends recomputed with the same gaps; cue times
  recomputed the same way they are today; segment and scene durations recomputed. `durations.json` keeps its schema;
  `meta.pace` records f.
- Kokoro keeps its own speed settings (shorts 1.05); the stretch corrects whatever they produce.
- **Word targets (`src/core/videos.ts`):** one `NARRATION_WPM = 150` replaces `VOICE_WPM` and `CLONE_WPM`;
  `wordTarget` full = `minutes × 150`; `estimateSeconds` uses 150 for every voice; `SHORT_WORD_TARGET` 155 → **142**
  (57 s); `SHORT_MAX_WORDS` 160 → **147** (58.8 s; with no rewind that is the whole short). `shortRewriteTarget` stays (now normally 142).
- **Prompts** (`src/agent/video/prompts/`), so the models aren't told the opposite:
  - `writer-short.md` length line: "At the narrator's pace (150 WPM for every voice; the app adjusts the speech to it)
    that is **~140–147 words**. Count words before TTS; after TTS, if the total is ≥ 60 s, trim words and regenerate."
  - `writer.md` Step 2a: the backend table is replaced by "Narration runs at **150 WPM** for every voice (the app
    adjusts the speech to it): target words = minutes × 150." and "25 min on Kokoro ≈ 4000 words; on Chatterbox ≈ 6750." →
    "25 min ≈ 3750 words."
  - `coder-short.md`: the pacing and TTS rows say the app sets narration to 150 WPM after TTS (drop "never sped up"
    and the per-voice speeds).

## Non-goals

- Per-voice speed settings, a speed control in the UI, changing pause lengths, changing Kokoro's own speeds.
- Re-pacing videos already made.

## Constraints

- Everything after narration (cues, captions, rewind, layout checks) must stay in sync: they read only the timings,
  which are scaled together.
- Owner: minimal tests — one test of the factor (including the clamp and the no-change band), one that the word
  targets are 150-based for a Kokoro and a cloned voice, and the rewritten short-join test (no rewind).

## Left to the builder

- How the stretched copies are named and where they live (beside the cache, not replacing it).
- Rounding of times (3 decimals, as today).
