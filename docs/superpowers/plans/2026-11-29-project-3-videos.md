# Videos (project 3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make 3Blue1Brown-style explainer videos and vertical shorts inside Just Learn Things, rebuilt from the owner's `/notes-to-video` skill: the app's agents write the script and the Manim code; the server runs the skill's `video_utils` for speech, layout checks, rendering, joining and captions.

**Architecture:** A video is a record in `data/videos/<id>/` laid out like the skill's project folder. A server pipeline (single-flight per video, one render at a time across videos) runs nine resumable steps. Two agents on `runSubagent` (writer, scene coder) do the judgment work with fixed tools; every piece of model-written Python runs through `sandbox-exec`.

**Tech Stack:** Next.js 16 / React 19 / TypeScript, node:test + tsx + linkedom, pi agent runtime (`runSubmitAgent`, `runSubagent`), Python 3.12 venv at `~/tools/.venv` (Manim 0.22.1, Kokoro), `~/tools/video_utils`, ffmpeg, macOS `sandbox-exec`.

**Spec:** `docs/superpowers/specs/2026-11-29-videos-design.md` (mockup `docs/superpowers/specs/2026-11-29-videos-mockups/videos.html`). Skill: `~/.claude/skills/notes-to-video/SKILL.md`.

## Global Constraints

- Branch `practice`; never touch LearnHarness's data folders; videos live in `data/videos/`.
- New code in new files; engine edits minimal and logged in `docs/superpowers/decisions.md` (78 onward).
- Tools root: `~/tools`, overridable with `LH_VIDEO_TOOLS`. Python: `<root>/.venv/bin/python`; Fish: `<root>/.venv-fish/bin/python` with `<root>/voices/myvoice.wav`.
- Every model-written Python run (`run_python`, the validator, Manim) goes through `sandbox-exec`: writes only to the video folder and a per-run temp folder; no network; reads only rendering needs; env stripped of keys and auth; timeout.
- Server-owned `video_utils` calls (TTS, `extract_pptx`, captions, rewind, ffmpeg) run outside the sandbox.
- Writer and coder use the Main slot (`resolveRoleSpec("teacher")`); screenshot review uses the Vision slot (`resolveRoleSpec("pdfReader")`).
- Full video: 1080p 24 fps default (`-qh --fps 24`), 1440p 30 (`-qp --fps 30`), 4K 60 (`-qk --fps 60`); sentence/segment gap 350/500 ms. Short: `vertical()` → 1080×1920 @ 30, 55–59 s, ≤ 160 words, Kokoro speed 1.05, gaps 250/400 ms, burned-in word captions, `add_rewind(duration=1.2)`.
- Length presets 5, 8, 12, 15, 20, 25, 30 min. Split: motivation `max(1, round(m × 0.15))`, worked example `round(m × 0.33)`, wrap 1, concepts the rest.
- Voices: Kokoro male `am_puck` (default) and Kokoro female `af_heart`; the Fish voice clone only when `.venv-fish` and `voices/myvoice.wav` exist. WPM for word targets: `am_puck` 158, `af_heart` 164, Fish clone 165.
- Script rules (writer validation): full segments 60–100 words, 3–5 per scene; short segments 20–50 words; total within ±15 % of the target (shorts ≤ 160 words); cues `\{[A-Z0-9_]+\}` unique per segment; claim ids only from the list given.
- Layout loop: fast check must reach 0 issues; Vision findings advisory; cap 6 rounds; render errors get 2 repair rounds per scene.
- Copy: sentence case; progress lines exactly: "Writing the script", "Waiting for another video to finish", "Generating narration", "Writing animation code", "Checking layout (round N of 6)", "Rendering scene N of M", "Joining audio and video", "Adding captions".
- Design tokens `jlt-*`; no decorative dots or shadows; green/red only for right/wrong.

## Review Focus

- **The tools are missing or half-installed** (no Kokoro, no ffmpeg, no LaTeX): create is disabled with the missing piece named and its install line; a running video fails at the step with the same message. Test in Task 2.
- **The sandbox blocks something rendering legitimately needs** (a font, a TeX file, the HF cache): the error carries the denied path. Test in Task 2 (a denied read reports the path).
- **The app restarts mid-render**: the video shows "Interrupted. Try again." and Try again resumes at the step that was running, reusing finished steps' files. Test in Task 7.
- **Stop during a render**: the Python child is killed, nothing keeps running, status is `stopped`, Try again resumes. Test in Task 7.
- **A second video started while one renders**: it writes its script, then waits as `queued` with "Waiting for another video to finish" and starts when the first finishes or fails. Test in Task 7.

---

### Task 1: Video core (shapes and pure rules)

**Files:**
- Create: `src/core/videos.ts`
- Modify: `src/core/index.ts` (export it)
- Test: `tests/videos-core.test.ts`

**Interfaces:**
- Produces:
  - `type VideoKind = "full" | "short"`; `type VideoStatus = "writing" | "review" | "queued" | "making" | "ready" | "failed" | "stopped"`
  - `type VideoStep = "sources" | "script" | "review" | "narration" | "code" | "layout" | "render" | "join" | "captions"` and `VIDEO_STEPS: readonly VideoStep[]` in that order
  - `interface VideoSource { kind: "lesson" | "claims" | "file"; label: string; chatId?: string; claimIds?: string[]; file?: VideoFile }`, `interface VideoFile { id: string; name: string; kind: "pdf" | "pptx" | "text"; pages: number; bytes: number }`
  - `interface VideoSettings { kind: VideoKind; sources: VideoSource[]; minutes: number; resolution: "1080p24" | "1440p30" | "2160p60"; captions: "soft" | "burned" | "both"; voice: VideoVoice; review: boolean; concept: string }`, `type VideoVoice = "am_puck" | "af_heart" | "fish"`
  - `interface VideoSegment { key: string; text: string; onScreen: string; edited?: boolean }`, `interface VideoScene { name: string; title: string; part: "concepts" | "example"; segments: VideoSegment[] }`, `interface VideoScript { title: string; slug: string; scenes: VideoScene[]; check: string; claims: string[] }`
  - `interface VideoRecord { version: 1; id; title; kind; createdAt; updatedAt; settings; status; step: VideoStep; progress?: string; error?: { message: string; step: VideoStep }; script?: VideoScript; steps: Partial<Record<VideoStep, { startedAt: string; endedAt?: string }>>; chapters?: { title: string; start: number }[]; outputs?: { video?: string; captioned?: string; srt?: string; cover?: string }; durationSeconds?: number; usage: { writer?: JobUsage; coder?: JobUsage; reviewer?: JobUsage }; models?: { writer?: string; coder?: string; reviewer?: string }; parent?: string; layoutRounds?: number }`
  - `LENGTH_PRESETS = [5, 8, 12, 15, 20, 25, 30]`, `VOICE_WPM: Record<VideoVoice, number>`, `VOICE_LABEL: Record<VideoVoice, string>`
  - `allocation(minutes: number): { motivation: number; concepts: number; example: number; wrap: number }`
  - `wordTarget(s: Pick<VideoSettings, "kind" | "minutes" | "voice">): number` (short → 155)
  - `scriptWords(script: VideoScript): number`; `segmentWords(text: string): number` (cue markers don't count)
  - `estimateSeconds(words: number, voice: VideoVoice): number`
  - `validateScript(script: VideoScript, s: VideoSettings, knownClaims: ReadonlySet<string>): string | null`
  - `ttsScenes(script: VideoScript): Record<string, { segments: Record<string, string> }>`
  - `chaptersFrom(durations: unknown, script: VideoScript): { title: string; start: number }[]` (scene starts are cumulative `scene_duration` in script order)
  - `transcriptFrom(durations: unknown, script: VideoScript): { text: string; start: number; end: number }[]` (sentence starts offset by the scene start and the segment's position; segment gap from `meta.segment_gap`)
  - `parseVideoSettings(raw: unknown): { ok: true; settings: VideoSettings } | { ok: false; error: string }`
  - `videoSummary(r: VideoRecord): VideoSummary` (`id, title, kind, status, step, progress, durationSeconds, createdAt, updatedAt`)
  - `slugify(title: string): string` (lowercase `[a-z0-9_]`, ≤ 24 chars, never empty → `"video"`)

- [ ] **Step 1: Write the failing tests** — `allocation(12)` → `{ motivation: 2, concepts: 5, example: 4, wrap: 1 }`; `wordTarget({kind:"full",minutes:12,voice:"am_puck"})` → 1896; `segmentWords("Here's {EQ} the idea.")` → 3; `validateScript` rejects (with the message naming the segment) a 40-word full segment, a 2-segment full scene, a duplicate cue in one segment, `{eq}` lowercase cue, an unknown claim id, a full script 20 % under target, a short over 160 words; accepts a valid fixture; edited segments are exempt from the per-segment word limits; `ttsScenes` maps scene names to `{segments: {key: text}}` in order; `chaptersFrom` with two scenes of 100.5 s and 80 s → starts `[0, 100.5]`; `transcriptFrom` offsets the second segment's first sentence by first segment duration + 0.5 s; `parseVideoSettings` requires at least one source, clamps minutes to a preset, forces `captions: "burned"` and ignores minutes for shorts; `slugify("Gradient descent, explained!")` → `"gradient_descent_explain"`.
- [ ] **Step 2: Run** `NODE_ENV=test npx tsx --test tests/videos-core.test.ts` — expect failures (module missing).
- [ ] **Step 3: Implement `src/core/videos.ts`** and export from `src/core/index.ts`.
- [ ] **Step 4: Run the test** — PASS.
- [ ] **Step 5: Commit** `feat(videos): core shapes and script rules`.

### Task 2: Tools check and the sandbox runner

**Files:**
- Create: `src/server/video-tools.ts`, `src/server/video-sandbox.ts`
- Modify: `config.ts` (`VIDEOS_DIR = data/videos`), `src/server/index.ts`
- Test: `tests/video-sandbox.test.ts`

**Interfaces:**
- Produces:
  - `videoToolsDeps` seam: `{ root(): string; exists(p: string): boolean; run(cmd: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> }`
  - `videoToolsStatus(): Promise<{ ready: boolean; missing: { what: string; install: string }[]; fish: boolean }>` — checks `.venv/bin/python` imports `manim, kokoro, pydub, soundfile`, `video_utils/manim_helpers.py`, `ffmpeg`, `latex` (via `/Library/TeX/texbin` or PATH). Install lines from the skill's Environment Setup, e.g. `pip install manim pydub "kokoro>=0.9.4" soundfile`, `brew install ffmpeg`.
  - `scrubbedEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv` — drops names matching `/KEY|TOKEN|SECRET|PASSWORD|AUTH|COOKIE|CREDENTIAL/i` and every `LH_*`; sets `HOME`, `PATH` (adds `/Library/TeX/texbin`), `MPLCONFIGDIR` and `TMPDIR` to the run's temp folder.
  - `sandboxProfile(o: { writable: string[]; readable: string[] }): string` — `(version 1)(deny default)` plus process exec/fork, sysctl, mach-lookup basics, `file-read*` on system paths and `readable`, `file-write*` on `writable` and `/dev/null`, no `network*`.
  - `runSandboxed(args: string[], o: { cwd: string; videoDir: string; timeoutMs: number; signal?: AbortSignal; onChild?(c: ChildProcess): void }): Promise<{ code: number | null; stdout: string; stderr: string; denied: string[]; timedOut: boolean }>` — `denied` parsed from stderr `Operation not permitted` / `deny(1) file-*` lines.
  - `SANDBOX_READABLE(root): string[]` = `[root, python install prefix, "/Library/TeX", "/usr/local/texlive", "/System/Library/Fonts", "/Library/Fonts", "~/Library/Fonts", "~/.cache/huggingface", spaCy site-packages under the venv, "/opt/homebrew", "/usr/local/bin"]`

- [ ] **Step 1: Write failing tests** — profile text contains no `network` allow and has `(subpath "<videoDir>")` under `file-write*`; `scrubbedEnv({ANTHROPIC_API_KEY:"x", LH_AUTH_FILE:"y", PATH:"/bin"})` keeps neither key; `videoToolsStatus` with fake deps reports `{ what: "ffmpeg", install: "brew install ffmpeg" }` when missing; and, skipped when `sandbox-exec` or `~/tools/.venv` is absent: a sandboxed Python that writes inside `videoDir` succeeds, writing `~/Documents/jlt-sbx-probe` fails, `urllib` to `https://example.com` fails, `import manim` succeeds, a read of `~/.ssh` lands its path in `denied`.
- [ ] **Step 2: Run** `NODE_ENV=test npx tsx --test tests/video-sandbox.test.ts` — FAIL.
- [ ] **Step 3: Implement both files.** Widen the readable list only with paths the real `import manim` + `MathTex` render needs (run one `MathTex("x^2")` render under the profile while developing).
- [ ] **Step 4: Run the test** — PASS, including the live sandbox cases on this Mac.
- [ ] **Step 5: Commit** `feat(videos): tools check and sandbox runner`.

### Task 3: Store, uploads and sources

**Files:**
- Create: `src/store/videos.ts`, `src/server/video-sources.ts`
- Test: `tests/video-store.test.ts`

**Interfaces:**
- Consumes: `practice` store patterns (`writeFileAtomicSync`, id format), `sessionMarkdown`, `getChat`, `stores.graphStore`, `pdfExtract`.
- Produces:
  - `newVideoId()`, `videoDir(id)`, `readVideo(id)`, `writeVideo(r)`, `listVideos()`, `deleteVideo(id)`, `type ProjectPaths = { root; intermediate; src; assets; audio; review; output; final; sceneFile; durations }` (all `string`) and `projectPaths(id, slug): ProjectPaths` (skill layout, slug-named)
  - `stageVideoUpload(name: string, bytes: Uint8Array): Promise<VideoFile>` — accepts PDF, `.pptx` (zip magic `PK` + extension), `.tex`, `.md`, `.txt`; 80 MB cap
  - `gatherSources(r: VideoRecord): Promise<{ text: { name: string; body: string }[]; claims: { id: string; name: string; statement: string }[]; assets: string[] }>` — lesson → `sessionMarkdown(...,{anchors:false})` and the claims whose `nodeSessions` include that chat; claims source → those claims plus the chains among them as `A, B ⇒ C` lines; pdf → `pdfExtract`; pptx → `<python> <root>/video_utils/extract_pptx.py <file> <assets>` then `slides.md`; text → contents. Total text capped at 80 000 chars, split evenly.

- [ ] **Step 1: Failing tests** — round-trip/list/delete with bad ids refused; `.pptx` sniffed, `.exe` refused; `gatherSources` with fakes: a lesson source yields its markdown and only that lesson's claims; a claims source yields the chain line `a, b ⇒ c`; a files-only video yields `claims: []`; the cap trims evenly with the `[…the rest is cut for length]` marker.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS. **Step 5: Commit** `feat(videos): store, uploads, sources`.

### Task 4: The writer agent

**Files:**
- Create: `src/agent/video/writer.ts`, `src/agent/video/prompts/writer.md`
- Test: `tests/video-writer.test.ts`

**Interfaces:**
- Consumes: Task 1 (`validateScript`, `wordTarget`, `allocation`), `runSubmitAgent`, Task 2 `runSandboxed` (injected).
- Produces: `writeScript(o: { settings: VideoSettings; sources: Awaited<ReturnType<typeof gatherSources>>; target: number; feedback?: string; previous?: VideoScript; measuredWpm?: number; runPython: (code: string) => Promise<string>; engine: PiEngine; signal?: AbortSignal; onStep?(u: Usage, m: string): void }): Promise<VideoScript>`

`writer.md` contains, verbatim from SKILL.md: "Video Structure: Concepts First, Then a Worked Example", Step 2a's calibration paragraph, Step 3's narration rules (TOP RULE, bridge, cues, segment sizes, derivation guidance), and for shorts the whole "The user's short format" section. The prompt the agent receives adds: target words, the allocation line, the source text, the claim list, and when present the feedback, the previous script with edited segments marked "keep word for word", and the measured WPM. Tools: `run_python(code)` (returns stdout/stderr, 30 s timeout) and `submit_script` (TypeBox schema mirroring `VideoScript`; `validate` = `validateScript`; scene `name` must be a Python class name `Scene\d+_[A-Za-z0-9_]+`).

- [ ] **Step 1: Failing tests** with a faux engine (as `tests/claude-code-stream.test.ts` uses `fauxAssistantMessage`): the prompt contains the TOP RULE line verbatim and the target `1896 words`; a short prompt contains "55–59 s"; edited segments come back unchanged even when the faux model rewrites them (the server re-applies edited text after submit); a submit that fails `validateScript` gets the error back and a corrected second submit is accepted.
- [ ] **Step 2–4: Run / implement / pass.** **Step 5: Commit** `feat(videos): script writer`.

### Task 5: The scene coder and screenshot reviewer

**Files:**
- Create: `src/agent/video/coder.ts`, `src/agent/video/prompts/coder.md`, `src/agent/video/reviewer.ts`
- Test: `tests/video-coder.test.ts`

**Interfaces:**
- Consumes: Task 1 script, Task 2 `runSandboxed`, `getHeadless().renderPdfPages` (crop) for figures.
- Produces:
  - `codeScenes(o: { record: VideoRecord; paths: ProjectPaths; durations: unknown; repair?: { scene: string; error: string }; tools: CoderTools; engine: PiEngine; signal?; onStep?; onRound?(n: number): void }): Promise<{ rounds: number }>`
  - `interface CoderTools { writeSceneFile(code: string): Promise<void>; listAssets(): Promise<string[]>; cropPdfFigure(file: string, page: number, clip: {x;y;width;height}): Promise<string>; validate(): Promise<{ issues: number; report: string }>; screenshots(): Promise<string>; renderCheck(scene: string): Promise<{ ok: boolean; error?: string }> }`
  - `reviewScreenshots(pngs: string[], o: { engine: PiEngine; kind: VideoKind }): Promise<string>` (Vision; returns findings text, "No problems." when clean)

`coder.md` contains, verbatim from SKILL.md: Step 4a (imports, sync cue system, `make_sync_helpers` usage), Derivation scenes, 3b1b scene design rules, Anti-overlap rules, Motion Polish, Step 1a's "In Manim" figure snippet, and for shorts "Short mechanics" and the short format's visual points 3, 4 and 6. The scene file header is fixed by the server (imports from `<root>`, `DURATIONS_FILE` = `paths.durations`, `vertical()` for shorts); the agent writes the classes below it. `submit()` is accepted only when the last `validate()` reported 0 issues; after 6 `validate()` calls with issues the run throws `LayoutCapError`.

- [ ] **Step 1: Failing tests** (fake tools): `submit` before a clean `validate` returns an error to the model; 6 failing validates throw `LayoutCapError`; `screenshots` output reaches the model as text; the written file always starts with the fixed header; a repair run's prompt names the scene and the render error.
- [ ] **Step 2–4.** **Step 5: Commit** `feat(videos): scene coder and screenshot review`.

### Task 6: Media steps (narration, render, join, captions)

**Files:**
- Create: `src/server/video-media.ts`
- Test: `tests/video-media.test.ts`

**Interfaces:**
- Produces (all take `paths`, `settings`, an `AbortSignal`, and an `onChild` hook so Stop can kill):
  - `generateNarration(script, paths, settings): Promise<unknown /* durations */>` — runs `<python> -c` with a fixed program reading `{scenes, audio_dir, short, voice}` JSON on stdin and calling `video_utils.tts.generate_and_save(..., short=…, voice=…)` with `NOTES_TO_VIDEO_TTS=kokoro|fish`; Fish uses `.venv-fish/bin/python`. Deletes the audio dir first (never append).
  - `renderScene(name, paths, settings)` — sandboxed `python -m manim render <quality> --fps <n> --disable_caching src/video_<slug>.py <name>` with `cwd = paths.intermediate`; returns the MP4 path under `media/videos/video_<slug>/<res>/`.
  - `joinVideo(sceneNames, paths, settings): Promise<string>` — per-scene `ffmpeg -y -i v -i a -c:v copy -c:a aac -b:a 192k -shortest`, then concat list → `final/<slug>.mp4`; shorts: `add_rewind(rendered, rewound, duration=1.2)` then mux with `-filter:a apad -shortest` → `final/<slug>_short.mp4`, cover `ffmpeg -ss 1 … -frames:v 1 final/<slug>_cover.png`.
  - `addCaptions(paths, settings): Promise<{ srt?: string; captioned?: string }>` — full: `generate_srt` (+ `burn_captions` when `burned|both`); short: `generate_ass_words` + `burn_captions` + `.srt`.
  - `mediaDeps` seam: `{ python(args, opts); ffmpeg(args, opts); sandboxed: typeof runSandboxed }`.

- [ ] **Step 1: Failing tests** with fake runners recording argv: narration passes `short: true` and Kokoro `voice` and deletes the old audio dir; 1440p uses `-qp --fps 30`; a short never passes `--fps` (vertical sets it) and its join calls the rewind then `apad`; captions `soft` writes only `.srt`, `both` writes both; a non-zero exit surfaces the last stderr line.
- [ ] **Step 2–4.** **Step 5: Commit** `feat(videos): narration, render, join, captions`.

### Task 7: The pipeline (steps, queue, stop, resume)

**Files:**
- Create: `src/server/videos.ts`
- Test: `tests/videos-server.test.ts`

**Interfaces:**
- Consumes: Tasks 1–6.
- Produces: `createVideo(settings): VideoRecord`, `getVideo(id)`, `listVideoSummaries()`, `updateScript(id, edits: { key: string; text: string }[])` (marks `edited`), `reviseScript(id, feedback)`, `approveVideo(id)`, `stopVideo(id)`, `retryVideo(id)`, `makeShortFrom(id): VideoRecord` (`parent` set, same sources, `concept` = parent title), `deleteVideo(id)`, `videoIdle(id)` (tests), `videoDeps` seam (engines, writer, coder, reviewer, media, sources).

Rules: steps in `VIDEO_STEPS` order, each recorded in `steps[step]`; after `script`, status `review` (if `settings.review`) or continue; steps `narration`…`captions` hold a global render lock on `globalThis.__jltVideos` (FIFO; waiting videos are `queued` with "Waiting for another video to finish"); calibration after narration only when `!settings.review` and `|audio − target| / target > 0.15`, at most once, then regenerate narration; render errors → `codeScenes({repair})` up to 2 per scene; `LayoutCapError` → `failed` at `layout`; Stop aborts the signal and kills the child (`stopped`); restart reconcile → `failed` with "Interrupted. Try again." at the running step; `retryVideo` resumes at `error.step` (or the stopped step) with a fresh layout budget; `chapters`, `durationSeconds`, `outputs` filled at the end; `usage` per agent via `accumulateJobUsage`.

- [ ] **Step 1: Failing tests** (all deps faked): review-on stops at `review` with the script saved, approve runs to `ready` with chapters; review-off runs straight through; a second video created during a render is `queued` with the exact progress line and runs after; calibration fires once when review is off and the fake audio is 20 % long, never when review is on; a fake render error triggers one repair then succeeds; layout cap → `failed` at `layout`; Stop during render kills the fake child and leaves `stopped`, Try again resumes at `render` without re-running narration; restart reconcile; `updateScript` keeps edits through `reviseScript`; `makeShortFrom` copies sources and sets `parent`.
- [ ] **Step 2–4.** **Step 5: Commit** `feat(videos): pipeline with queue, stop and resume`.

### Task 8: Routes

**Files:**
- Create: `app/api/videos/route.ts` (GET list, POST create), `app/api/videos/tools/route.ts`, `app/api/videos/uploads/route.ts`, `app/api/videos/[id]/route.ts` (GET, PATCH `{ title }` or `{ edits }`, DELETE), `.../[id]/revise`, `.../[id]/approve`, `.../[id]/stop`, `.../[id]/retry`, `.../[id]/short`, `.../[id]/files/[name]/route.ts`
- Test: `tests/videos-routes.test.ts`

`files/[name]` serves only names in `outputs` or `review/*.png`, with HTTP `Range` support for MP4 (206 + `Content-Range`), and `<slug>.vtt` converted from the `.srt` for the player's track.

- [ ] **Step 1: Failing tests** — a `Range: bytes=0-99` request returns 206 with 100 bytes; `../` names 404; `.vtt` converts `00:00:01,500` to `00:00:01.500` with a `WEBVTT` header; create with no sources → 400 naming it.
- [ ] **Step 2–4.** **Step 5: Commit** `feat(videos): routes`.

### Task 9: Screens

**Files:**
- Create: `app/videos/new/page.tsx`, `app/videos/[id]/page.tsx` (server-reads the record for first paint, like practice), `components/videos/{video-api.ts, video-seed.ts, create-form.tsx, script-review.tsx, making-view.tsx, watch-view.tsx, video-screen.tsx}`
- Test: `tests/videos-ui.test.tsx`

Follow the mockup exactly: Create (Full video / Short; From chips with lesson/field/claim suggestions reusing `useTopicSuggestions` plus lessons, and file drop; length presets with the allocation line; resolution; captions; voice with the clone only when `fish`; the review switch with its two hint lines; button "Write the script" / "Make video" / "Make short"; tools-missing state); Review (outline Concepts / Worked example; segments with cue tags rendered as small mono tags; click to edit; word count and time vs target; Python check; Ask for changes; Render); Making (steps list with timings, layout thumbnails from `review/`, scene progress, Stop; failed/stopped show the step and Try again); Watch (`<video>` with VTT track, chapters, transcript highlighting the current sentence from `transcriptFrom`, downloads, Covers these claims, Make a short from this, Practice this → practice seed with the claims or the title).

- [ ] **Step 1: Failing tests** — pure helpers: `segmentTags(text)` splits text and cues; `currentSentence(transcript, t)`; the create button label for each of the three states; the review word counter turns "over" past +15 %; the making list marks the running step.
- [ ] **Step 2–4.** **Step 5: Commit** `feat(videos): create, review, making, watch screens`.

### Task 10: Entry points and integration

**Files:**
- Modify: `components/sidebar.tsx` (Videos door after Knowledge graph; Videos section), `components/palette-items.ts` (+ "New video", videos list), `components/command-palette.tsx`, `components/chat.tsx` title-bar menu ("Make a video" seeds the lesson), `components/graph/claim-panel.tsx` and `components/graph/group-panel.tsx` ("Make a video"), `components/home-continue.tsx` (videos in review/queued/making/failed), `components/settings/usage-page.tsx` (a "Videos" row)
- Test: extend `tests/practice-ui.test.tsx`-style pure tests in `tests/videos-ui.test.tsx`

- [ ] Steps: failing tests for `videoRowMeta` (sidebar right-hand note: "script", "queued", "12:20", "failed"), palette items, Continue lines; implement; pass; commit `feat(videos): entry points`.

### Task 11: Verification and the live run

- [ ] Log decisions 78+ in `docs/superpowers/decisions.md` (anything decided while building).
- [ ] `npx tsc --noEmit`, `npm run lint`, `npm test` (only the 2 known Claude Code environment failures), `npm run build`.
- [ ] Live, on throwaway data with Claude Code models: one **short** end to end (review off) — check the MP4 is 1080×1920, 55–59 s plus the 1.2 s rewind, captions burned in, last frame rewinds to frame 0; read the contact sheet of frames at cue times. Then one **5-minute full video** with review on: edit a line, Ask for changes (the edit survives), Render, watch chapters and the transcript follow.
- [ ] Commit `docs(videos): decisions and results`.
