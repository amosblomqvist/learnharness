# Voice cloning with ZONOS3-Mini

Status: approved by the owner (2026-11-30)

## Intent

Let a video be narrated in a cloned voice: someone uploads about 60 seconds of a voice as an mp3, names it, confirms
consent, and from then on that voice is a choice on the video form next to the Kokoro voices. Narration uses Zyphra's
ZONOS3-Mini (Apache-2.0) running locally on Apple Silicon. This replaces the earlier owner rule "Kokoro only, never the
voice clone" for videos where a cloned voice is picked; Kokoro stays the default.

## Goals

- Several named voices (owner). Each is a 192-number ZONOS3 speaker embedding ("voice fingerprint").
- Upload a clip, get a usable voice in seconds; narration in that voice with the same word-timed cues, captions and
  rewind as Kokoro, so everything after narration is unchanged.
- Everything local: the clip and the voice never leave the Mac.

## Non-goals

- Fish S2-Pro (owner: do not add Fish). `tts_fish.py` stays unused.
- ZONOS3's raw-reference cloning mode (needs 5.5 GB more of encoders; reviewed lower than embedding mode).
- Recording in the app; editing or blending voices; using cloned voices for anything but video narration.
- Machines other than Apple Silicon Macs (same as the runtime).

## Anti-goals

- Storing the uploaded audio (owner: only the fingerprint is kept).
- Saving a voice without the consent confirmation.
- Sending audio or fingerprints to any server.
- A silent quality drop: each sentence is checked against the script and retried; after 3 tries the closest take is kept (owner), never an untried one.

## Approaches considered

1. **A narration backend in `video_utils` (chosen, owner).** `tts_zonos.py` beside `tts_kokoro.py`: loads the engine
   once per narration run, generates sentence by sentence with the voice's fingerprint, times words with Whisper,
   regenerates mismatched sentences, writes the same `durations.json`.
2. Keep Zyphra's HTTP server running — saves ~8 s per video, costs a long-lived process and port. Rejected.
3. Fish S2-Pro — already written but 6 GB, ~4× slower than real time, needs a transcript. Rejected (owner).

## Spike results (this Mac, 2026-11-30)

- Fingerprint from a 60 s mp3 of the owner's voice: ~4 s. Similarity of cloned speech to the owner's voice 0.84 vs
  0.00 for the default voice. Engine load 7.6 s, then 1.1 s to generate 9.4 s of speech. Peak memory ~4.5 GB.
- Whisper read the sentence back with one small slip ("a key idea" for "the key idea") → the retry check is needed.
- Gotcha: `python -m zonos3_mlx.tools generate` ignores speaker fields; the backend must call
  `Scheduler.synthesize(request, speaker=Speaker("embedding", embedding=...))` directly (see
  `zonos3.tts.plan.Speaker`, `zonos3_mlx.engine.Engine`, `zonos3_mlx.scheduler.Scheduler`).
- Files needed for embedding mode (HF `Zyphra/ZONOS3-Mini`, `gguf/`): `backbone-ptq.gguf` (663 MB),
  `spk-encoder.gguf` (45 MB), `zac-keep2.gguf` (452 MB). Env: `uv sync --locked --package zonos3-mlx` from
  `github.com/Zyphra/ZONOS3-Mini` (~1.2 GB).

## Decided by the owner

- Approach 1; no Fish.
- Setup lives on a **Settings → Voice** page; the video form's Voice row gains each saved voice by name.
- Only the fingerprint is kept; the uploaded clip is deleted after processing.
- **Several named voices.**
- A sentence that still doesn't match after 3 tries: keep the closest take; the video carries on (owner).
- Consent: a required checkbox per voice — `This is my voice, or I have this person's permission to clone it.`;
  **Save voice** stays disabled until it is ticked.

- Clips are **60 seconds or less** (minimum 10 s, my call).
- **Up to 4 voices** for now.
- **No personal voices ship:** the owner's recordings or fingerprints are never added to the repo, the app, its tests or
  fixtures. The app starts with no cloned voices; tests use synthetic audio or the model's own sample voices.

## Proposed (my calls — owner approved the rest as written)

- **Settings → Voice page** (section id `voice`, after Tools):
  ```
  Voices
    Tyler      Ready      [Delete]
    Noah       Ready      [Delete]

  Add a voice
    Name: [            ]
    [ Upload a 60-second mp3… ]   (mp3, wav or m4a; 10–60 seconds)
    ☐ This is my voice, or I have this person's permission to clone it.
    [ Save voice ]
  ```
  Before the voice tools are installed, the page shows instead:
  `Cloned voices need about 2.3 GB of tools.` `[ Download voice tools ]` — and, if the dictation model isn't installed
  yet, `(plus the 1.6 GB dictation model, used to time the words)`.
- **Video form:** Voice row = `Kokoro, male`, `Kokoro, female`, then one button per saved voice (its name). With no
  saved voices: a muted `Your voice` button that opens Settings → Voice.
- **Errors (copy):** clip too short/long → `Use a clip between 10 and 60 seconds.`; unreadable file →
  `That file isn't audio we can read.`; duplicate name → `You already have a voice called {name}.`
- **Storage:** `<data>/voices/<id>.json` = `{ id, name, embedding: number[192], createdAt, consentedAt }` (id = slug + short random).
- **Limits (owner):** up to 4 voices (adding a fifth → `You can keep up to 4 voices. Delete one first.`); names 1–30 characters, trimmed; duplicates checked case-insensitively.
- **Deleting a voice** deletes its file; videos store only `clone:<id>` (no fingerprint copy), so re-narrating a video
  whose voice was deleted fails with the message below — deletion really deletes.
  The upload is written to a temp file, converted to 44.1 kHz mono WAV with the runtime's ffmpeg, embedded, then both
  temp files are deleted (also on failure).
- **Video settings:** `VideoVoice` becomes `"am_puck" | "af_heart" | \`clone:${string}\``. A video whose clone voice was
  deleted fails at narration with `The voice "{name}" was deleted. Pick another voice.`
- **Runtime pieces (Apple Silicon only), feature `voice`:**
  - `zonos-env` — a uv venv built from a checked-in hash lock `python/zonos-requirements.lock` (zonos3-mlx pinned to a
    ZONOS3-Mini git commit, plus `mlx-whisper` at the same version as the dictation env so one process can generate and
    time words).
  - `zonos-model` — the three GGUF files above, pinned to an HF revision with SHA-256s.
  - plus the existing `uv`, `python`, `ffmpeg` (clip conversion) and `whisper-model` (shared with dictation): the
    `voice` feature pulls in whatever is missing; the size shown on the page is computed from the missing pieces.
  - Downloaded when the user clicks `Download voice tools` (`POST /api/runtime/request {feature:"voice"}`), never at
    first open. Settings → Tools gains rows `Voice clone Python` (check: imports `zonos3_mlx` and `mlx_whisper`) and
  `Voice clone model` (check: a folder with `backbone-ptq.gguf`, `spk-encoder.gguf`, `zac-keep2.gguf`), each with
  "Use mine…" per Amendment 1b (own copies aren't hash-pinned, as with the other items).
- **When voice tools aren't ready:** saved voices on the video form are disabled with a `Set up…` link to
  Settings → Voice; a raced narration fails with `Voice tools aren't set up yet.`. On machines other than Apple Silicon,
  Settings → Voice shows `Cloned voices need a Mac with Apple silicon.` and the form shows no cloned voices.
- **Narration backend** `python/video_utils/tts_zonos.py`, same interface and `durations.json` schema as `tts_kokoro`:
  split sentences as Kokoro does; for each sentence generate with the fingerprint (fixed seed per sentence for
  repeatability); Whisper word timestamps mapped back onto the script's words (reuse the sentence/cue helpers from
  `tts_kokoro`); if the word match is below 0.8, regenerate with a new seed (up to 3 tries), then keep the best take;
  silence gaps and cue times exactly as Kokoro. Runs outside the sandbox (server-owned), offline (`HF_HUB_OFFLINE=1`),
  with the runtime env and secrets scrubbed, like Kokoro narration today.
- **Pace:** script length targets use 160 WPM for cloned voices; the existing post-narration calibration corrects
  drift when review is off.
- **APIs:** `GET /api/voices`, `POST /api/voices` (multipart: name, file, consent=true — refused without it),
  `DELETE /api/voices/:id`.

## Constraints

- Apple Silicon, macOS 14+ (MLX); nothing downloads unless asked.
- Every download pinned and verified; nothing written outside `runtime/` except the voice JSON files in the data folder.
- Uploaded audio is never kept and never leaves the machine.

## Left to the builder

- Exact pins (ZONOS3-Mini commit, HF revision, SHA-256s, lock contents), as long as each is hash-pinned.
- How the backend keeps the engine warm within one narration run.
- Test fixtures (owner: minimal tests).
