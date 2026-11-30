# Runtime Amendment 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Download only TeX on first open; Whisper on first dictation; video tools only when the user picks **Download tools** on a Videos setup card, or let them **Use my own tools…** instead; gate practice on TeX; show a reason under every setup failure; refuse a piece when disk space is short; plus the final-review fixes.

**Architecture:** The setup job (`src/server/runtime/setup.ts`) gains *wanted features*: `practice` is always wanted on supported machines; `dictation` and `videos` become wanted when requested (persisted in `runtime/requested.json`, or implied when any of their pieces is already installed). The engine classifies failures into a short `reason` and checks free space per piece. Video lookups resolve through one function that returns either the runtime's tools or the user's own (saved in settings after a check). UI: a Videos setup card, a Settings → Videos page, practice gating, a reason line.

**Tech Stack:** Next.js server (Node, TypeScript, `node:test` via tsx), React client (linkedom + react-dom `act` for rendered tests, as in `tests/answered-card-layout.test.tsx`), macOS `sandbox-exec`.

**Spec:** `docs/superpowers/specs/2026-11-30-self-contained-runtime-design.md` — the "Amendment 1" section at the end is binding and supersedes "everything on first open".

## Global Constraints

- Everything in the parent plan's Global Constraints still holds (`docs/superpowers/plans/2026-11-30-self-contained-runtime.md`), except "download everything on first open" and "no fallback" *for videos when the user explicitly chose own tools*.
- Wanted features: `practice` = [tex] always on supported machines; `dictation` = [uv, python, whisper] after `requestFeature("dictation")`; `videos` = [uv, python, video-env, kokoro, ffmpeg] after `requestFeature("videos")` (TeX comes from practice). With own tools, `videos` = [kokoro] only (Kokoro is downloaded with the user's Python).
- A feature is wanted if `runtime/requested.json` lists it or any of its pieces is already installed (`state.json` entry). Requests persist across restarts; re-open repairs only wanted features.
- Failure reasons (exact copy, shown as a second muted line under `Setup failed · Retry`):
  - network error (ENOTFOUND, ECONNREFUSED, ECONNRESET, ETIMEDOUT, EAI_AGAIN, fetch failed) → `No internet connection.`
  - ENOSPC, or the pre-check → `Not enough disk space.`
  - macOS older than 14 → `Videos need macOS 14 or later.`
  - anything else → `Couldn't install {label}.` with labels: tex `LaTeX`, uv `uv`, python `Python`, video-env `Video tools`, kokoro `Voice model`, ffmpeg `ffmpeg`, whisper `Dictation model`.
- Disk check before each piece install: free bytes on the runtime's volume (`fs.statfsSync`) must be ≥ `piece.bytes × 2 + 2e9`; otherwise the piece fails with `Not enough disk space.` (no download starts).
- Videos setup card copy (exact):
  ```
  Videos need about 2.1 GB of tools
  (Python, Manim, ffmpeg, a voice model).
  [ Download tools ]
  Already have them?
    Use my own tools…
  ```
- Own-tools form (exact labels): `Python:`, `ffmpeg:`, `LaTeX:` (a TeX bin folder), button `Check & use`. Checks: Python `-I -c "import manim, kokoro, pydub, soundfile, fitz, pptx"`; ffmpeg `-filters` lists `ass` and `subtitles`; LaTeX folder contains executable `latex`, `dvisvgm`, `kpsewhich`. Failed checks listed one per line as `{Python|ffmpeg|LaTeX}: {problem}` (problems: `not found`, `can't import {modules}`, `no caption support (libass)`, `missing {programs}`).
- Settings → Videos page: row `Tools` with value `Downloaded` or `Your own`; buttons `Use my own tools…` / `Use downloaded tools` (the latter clears own tools and requests the videos download).
- Practice create: disabled with `Setting up… ({n}%)` until `ready.practice`; `Setup failed · Retry` + reason if TeX failed. The server also refuses practice creation before calling any model while TeX isn't ready.
- Dictation: the first turn-on calls `requestFeature("dictation")`; while setting up, the dictation button's visible label is `Setting up… ({n}%)` and its `aria-label` matches; on failure `Setup failed · Retry` + reason.
- On machines where setup is skipped (CI, `NODE_ENV=test`) the status reports `skipped: true` and the UI renders no setup line.

## Review Focus

1. **Own tools that later disappear** (user uninstalls MacTeX / deletes the venv) → videos refuse at start with the own-tools check's problem list, never a cryptic render error. (Task 3 test `own tools that stopped passing their check block videos with the problem list`.)
2. **Request while another server holds the lock** → the request is recorded and the waiting server installs nothing; whichever holds the lock picks it up on its next run. (Task 1 test `a request recorded while another process holds the lock is installed by the next run`.)
3. **Switching from own tools back to downloaded tools mid-download** → no double job; status reflects the download. (Task 3 test `switching back requests the download once`.)
4. **Sandbox with own tools under denied trees** (MacTeX at /Library/TeX, Homebrew ffmpeg) → those exact install roots are readable, everything else under the denied trees stays blocked. (Task 2 live test.)
5. **Leftover lock after a quit, then a reboot that reuses the PID** → treated as stale. (Task 1 test `a lock older than boot time is stale even if its PID is alive`.)

---

### Task 1: On-demand features, failure reasons, disk check, stale lock, installer env

**Files:** Modify `src/server/runtime/setup.ts`, `src/server/runtime/engine.ts`, `src/server/runtime/manifest.ts` (add `reasonLabel` per piece), `src/server/runtime/pieces/common.ts`; create `app/api/runtime/request/route.ts` (POST `{ feature: "videos" | "dictation" }`); export from `src/server/index.ts`. Tests: `tests/runtime-setup.test.ts`, `tests/runtime-engine.test.ts`.

**Interfaces (produces):**
- `requestFeature(feature: "videos" | "dictation"): void` — persists to `runtime/requested.json` (atomic write), starts/extends the job.
- `RuntimeStatus` gains `skipped: boolean`, `wanted: Record<Feature, boolean>`; `PieceStatus` gains `reason?: string` (exact copy above).
- `classifyFailure(error: unknown, piece: Piece): string`.
- Engine option `freeBytes?: (dir: string) => number` (test seam; default `fs.statfsSync(dir).bavail * bsize`).
- `startRuntimeSetup` installs only wanted features' pieces (practice always).

- [ ] **Step 1: Failing tests:** `first open installs only TeX`; `requesting videos installs the video pieces once and persists the request` (restart → still wanted); `a request recorded while another process holds the lock is installed by the next run`; `a piece whose pieces are already installed counts as wanted without a request`; each reason copy from a thrown error (ENOTFOUND→`No internet connection.`, ENOSPC→`Not enough disk space.`, the macOS message passes through, other→`Couldn't install Voice model.`); `a piece fails with Not enough disk space. before downloading when free space is short` (fetch never called); `a lock older than boot time is stale even if its PID is alive`; `the signal handler releases the lock before re-raising`; `installer children get no API keys and no UV_/PIP_/PYTHON* overrides, and UV_LINK_MODE=clone`; `skipped status on CI`.
- [ ] **Step 2: Run** `NODE_ENV=test LH_DATA_DIR=$(mktemp -d) npx tsx --test tests/runtime-setup.test.ts tests/runtime-engine.test.ts` → FAIL.
- [ ] **Step 3: Implement.** Lock: store `{pid, startedAt}`; stale when the PID is dead, or `startedAt < Date.now() - os.uptime()*1000` (older than boot). Release the lock synchronously in the signal handler before re-raising.
- [ ] **Step 4: Run** → PASS; `npx tsc --noEmit -p .` clean.
- [ ] **Step 5: Commit** `feat(runtime): download only what's wanted, with reasons and a disk check`.

### Task 2: Sandbox hardening and small review fixes

**Files:** `src/server/video-sandbox.ts`, `src/server/runtime/paths.ts`, `src/server/video-media.ts` (render path), `src/agent/video/coder.ts` (header helper), `src/server/video-sources.ts:44`, `scripts/build-server.mjs`, `scripts/smoke-plan-labels.mjs`. Tests: `tests/video-sandbox.test.ts`, `tests/runtime-paths.test.ts`, `tests/desktop-payload.test.ts`, `tests/video-media.test.ts`.

**Interfaces (produces):** `sandboxReadable(extra?: string[])` realpaths every entry; `sandboxDenied(allowRoots: string[]): string[]` (on supported machines: `/usr/local`, `/Library/TeX`, `/opt/homebrew`, `/Library/Frameworks/Python.framework`; `allowRoots` are re-allowed after the deny); `rewriteSceneHeader(file: string, header: string): void` (replaces the fixed header block when it differs, used before render and validate).

- [ ] **Step 1: Failing tests:** profile denies the four trees and re-allows given roots after the deny (unit, exact rule order); live: `/usr/local/bin/gs*` (if present) blocked, a chosen root under `/Library/TeX` readable while a sibling stays blocked; read list realpaths a symlinked runtime; `mainCheckoutRoot` resolves a relative `gitdir:`; build check fails when `python/whisper-requirements.lock` is missing; an old scene file with `sys.path.insert(0, "/Users/x/tools")` gets the current header before render; the pptx error no longer suggests `pip install`.
- [ ] **Step 2–4:** run → FAIL, implement, run → PASS (+ live sandbox tests), tsc clean. `smoke-plan-labels.mjs` sets `CI: "1"`.
- [ ] **Step 5: Commit** `fix(runtime): tighter sandbox on Apple silicon; old projects render; review fixes`.

### Task 3: Use my own tools (server)

**Files:** `src/core/settings.ts` (`videos?: { ownTools?: { python: string; ffmpeg: string; texBin: string } }`, parsed/validated as absolute paths), create `src/server/video-own-tools.ts`, modify `src/server/video-tools.ts` (`videoPython()`), `src/server/video-media.ts` (ffmpeg/ffprobe/kpsewhich), `src/server/video-sandbox.ts` (allowRoots), `src/server/runtime/setup.ts` (videos feature = [kokoro] with own tools), `src/server/runtime/pieces/kokoro.ts` (download with the own Python when set), `src/server/videos.ts` (gate), create `app/api/videos/tools/route.ts` (POST check+save, DELETE switch back). Tests: `tests/video-own-tools.test.ts`, `tests/videos-server.test.ts`.

**Interfaces (produces):**
- `checkOwnTools(t: OwnTools): Promise<{ ok: true } | { ok: false; problems: string[] }>` (exact problem copy in Global Constraints).
- `videoTools(): { python: string; ffmpeg: string; ffprobe: string; texBin: string; own: boolean }` — the single lookup every video path uses.
- `ownToolsRoots(t: OwnTools): string[]` — realpath'd install roots (Python's `sys.prefix` and `sys.base_prefix`, ffmpeg's realpath dir, the TeX tree root above `texBin`).
- POST `/api/videos/tools` `{ python, ffmpeg, texBin }` → `{ ok, problems? }`; on ok saves settings and calls `requestFeature("videos")`. DELETE clears own tools and calls `requestFeature("videos")`.

- [ ] **Step 1: Failing tests:** each check's problem copy with fake executables; `videoTools()` returns own paths when set and runtime paths otherwise; videos feature with own tools = kokoro only; `own tools that stopped passing their check block videos with the problem list` (re-checked at pipeline start); `switching back requests the download once`; the sandbox profile for a render includes `ownToolsRoots`.
- [ ] **Step 2–4:** FAIL, implement, PASS; live: check `~/tools/.venv/bin/python` + `/Library/TeX/texbin` + the runtime's own ffmpeg (if present on this machine) passes and a short sandboxed MathTex render works with them. tsc clean.
- [ ] **Step 5: Commit** `feat(videos): use my own tools`.

### Task 4: UI — Videos setup card, Settings → Videos, practice gate, reason line, dictation

**Files:** `components/runtime-status.tsx`, `components/videos/create-form.tsx` (card when `!wanted.videos` or not set up), create `components/videos/own-tools-form.tsx`, create `components/settings/videos-page.tsx` + register it in the settings dialog the way `dictation-page.tsx` is, `components/practice/create-form.tsx`, `src/server/practice.ts` (refuse before any model call when `!ready.practice`), `components/dictation.tsx`, `components/settings/dictation-page.tsx` (refresh on `runtime-changed`). Tests: `tests/runtime-ui.test.tsx`, `tests/videos-ui.test.tsx`, a practice test for the server refusal.

- [ ] **Step 1: Failing rendered tests:** card renders the exact copy when videos aren't wanted; **Download tools** POSTs `/api/runtime/request {feature:"videos"}` once; **Use my own tools…** opens the form; `Check & use` POSTs `/api/videos/tools` and lists returned problems one per line; Settings → Videos shows `Downloaded` / `Your own` and the matching button; practice Create disabled with `Setting up… (40%)`, and `Setup failed · Retry` + `No internet connection.` when TeX failed; the reason line renders under every `Setup failed · Retry`; dictation first click POSTs the dictation request, then the button label and aria-label read `Setting up… (n%)`; `skipped` status renders nothing; the server refuses practice creation without calling the writer while TeX isn't ready.
- [ ] **Step 2–4:** FAIL, implement (existing type scale and components only), PASS; tsc clean; `npm test` (only the 2 known model-catalog failures).
- [ ] **Step 5: Commit** `feat(runtime): videos setup card, own tools, practice gate, failure reasons`.

### Task 5: End-to-end

- [ ] **Step 1:** Restart the main checkout's dev server (port 3000). Confirm: `/api/runtime` shows practice wanted+ready, videos/dictation not wanted (the main checkout already has their pieces installed → they count as wanted; note it).
- [ ] **Step 2:** Fresh clone (scratch, node_modules via `cp -cR`, plugins copied, data/settings.json + onboarding.json copied, port 3010, disk rule: stop under 3 GB free): first open downloads only TeX (check `runtime/` contents and `/api/runtime`); the Videos page shows the card (screenshot); **Download tools** via the API; make one short video to `ready` (needs the Claude Code CLI under its spend limit; if the limit blocks it, report and stop there); practice PDF works; dictation request downloads Whisper (or skip if disk is short — report). Delete the clone.
- [ ] **Step 3:** In the main checkout, switch Videos to own tools (`~/tools/.venv/bin/python`, an ffmpeg with libass, `/Library/TeX/texbin`) via the API and run one short video's render (or report what the check refused); then switch back.
- [ ] **Step 4:** Report; no commit unless a fix was needed (then a separate reviewed fix).
