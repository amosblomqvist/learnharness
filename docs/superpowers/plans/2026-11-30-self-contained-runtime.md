# Self-contained Runtime Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On an Apple Silicon Mac, the app downloads every tool it needs (TeX, uv, Python, the video env, the voice and Whisper models, ffmpeg) into one folder inside the repo on first open, in the background, and reads nothing from `~/tools`, Homebrew, MacTeX or `~/.cache`.

**Architecture:** A new server module `src/server/runtime/` owns where the runtime folder is (`paths.ts`), what goes in it (`manifest.ts` + `pieces/*.ts`), and a single background setup job with a status snapshot (`setup.ts`). The startup hook starts the job; a `runtime-changed` event plus `GET /api/runtime` feed a sidebar progress line and the Videos/dictation/practice states. Every existing lookup (video Python, ffmpeg, LaTeX, Whisper, the sandbox's readable paths) switches to `runtimePaths()`. `video_utils` moves into the repo at `python/video_utils/`.

**Tech Stack:** Next.js server (Node, TypeScript, `node:test` via tsx), React client, Python 3.12 via uv, TinyTeX, macOS `sandbox-exec`.

**Spec:** `docs/superpowers/specs/2026-11-30-self-contained-runtime-design.md`

## Global Constraints

- Platform: automatic setup and the runtime lookups apply only when `process.platform === "darwin" && process.arch === "arm64"`. Everywhere else, today's lookups are unchanged and setup never runs.
- Setup never runs when `NODE_ENV === "test"` or `process.env.CI` is set.
- Runtime folder: `LH_RUNTIME_DIR` when set (the desktop app sets `<userData>/runtime`); otherwise `<main checkout root>/runtime` — never inside `LH_DATA_DIR`.
- Download order (fixed): `tex` → `uv` → `python` → `video-env` → `kokoro` → `ffmpeg` → `whisper`.
- Every downloaded artifact is pinned (version + SHA-256) in `src/server/runtime/manifest.ts`; a piece counts as ready only after verification.
- No fallback to Homebrew, MacTeX, `~/tools`, `~/.cache/huggingface` or system `uv` on Apple Silicon. `LH_VIDEO_TOOLS` and `LH_UV_PATH` are removed.
- Nothing is written outside the runtime folder (child processes get `HF_HOME`, `UV_CACHE_DIR`, `UV_PYTHON_INSTALL_DIR`, `TEXMFVAR`/`TEXMFCONFIG` inside it).
- The sandbox for model-written Python never gains read access to the Whisper model, `runtime/staging`, or anything outside the pieces rendering needs.
- UI copy (exact): sidebar `Setting up · {done} of {total} GB` (one decimal), failure `Setup failed · Retry`; Videos/dictation/practice: `Setting up… ({n}%)`; on unsupported machines Videos shows `Videos need a Mac with Apple silicon.`
- Practice error while TeX is not ready: `LaTeX is still being set up ({n}%). Try again in a minute.`

## Review Focus

1. **Interrupted download / server restart mid-piece** → on next start the piece restarts cleanly from `staging`; a half-extracted folder is never reported ready. (Task 2 test `an interrupted install leaves the piece missing and the next run finishes it`.)
2. **No network on first open** → the piece fails after 3 tries with a readable message; chat keeps working; Retry re-runs only failed/missing pieces. (Task 2 test `three failed tries mark the piece failed and later pieces that need it are skipped`; Task 5 test `retry restarts only pieces that are not ready`.)
3. **Two servers sharing one runtime folder** (main checkout + a worktree, or two `npm run dev`s) → only one installs; the other waits and reports the same status. (Task 2 test `a second runner waits on the lock instead of installing`.)
4. **Checksum mismatch or tampered download** → the piece fails with `checksum mismatch`, nothing is moved into place. (Task 2 test `a checksum mismatch never installs`.)
5. **Dev hot reload re-running the startup hook** → one job per process (globalThis), no second download. (Task 5 test `starting twice runs one job`.)

---

### Task 1: Runtime folder, paths and environment

**Files:**
- Create: `src/server/runtime/paths.ts`
- Modify: `.gitignore` (add `runtime/`), `electron/main.cjs:225-237` (pass `LH_RUNTIME_DIR: path.join(app.getPath("userData"), "runtime")`)
- Test: `tests/runtime-paths.test.ts`

**Interfaces:**
- Produces:
  - `runtimeSupported(platform = process.platform, arch = process.arch): boolean`
  - `runtimeRoot(env = process.env, repoRoot = ROOT): string`
  - `mainCheckoutRoot(repoRoot: string): string` — reads `<repoRoot>/.git`; if it is a file `gitdir: <main>/.git/worktrees/<name>`, returns `<main>`; otherwise `repoRoot` (no `git` process).
  - `type RuntimePaths = { root; staging; state; lock; bin; texRoot; texBin; pythonInstalls; videoEnv; videoPython; whisperEnv; whisperPython; hfHome; uvCache; uv; ffmpeg; ffprobe }` (all absolute strings) and `runtimePaths(root = runtimeRoot()): RuntimePaths` with layout: `staging/`, `state.json`, `setup.lock`, `bin/` (uv, ffmpeg, ffprobe), `tex/` (TinyTeX; `texBin` = `tex/bin/universal-darwin`), `python/` (uv's Python installs), `envs/video/` (`videoPython` = `envs/video/bin/python`), `envs/whisper/`, `hf/`, `uv-cache/`.
  - `runtimeEnv(base: NodeJS.ProcessEnv, p = runtimePaths()): NodeJS.ProcessEnv` — `PATH` = `p.bin`, `p.texBin`, then base PATH; sets `HF_HOME`, `HF_HUB_DISABLE_TELEMETRY=1`, `UV_CACHE_DIR`, `UV_PYTHON_INSTALL_DIR`, `TEXMFVAR`/`TEXMFCONFIG` (inside `tex/`); deletes `HF_TOKEN`, `HUGGING_FACE_HUB_TOKEN`.

- [ ] **Step 1: Write failing tests** in `tests/runtime-paths.test.ts`:
  - `runtimeSupported`: `("darwin","arm64")` → true; `("darwin","x64")`, `("linux","arm64")`, `("win32","x64")` → false.
  - `runtimeRoot({ LH_RUNTIME_DIR: "/u/runtime" }, "/repo")` → `"/u/runtime"`; `runtimeRoot({ LH_DATA_DIR: "/d" }, repo)` → `<repo>/runtime` (never under `/d`).
  - `mainCheckoutRoot`: temp dir with a `.git` folder → itself; temp worktree dir whose `.git` file says `gitdir: /main/.git/worktrees/wt` → `/main`.
  - `runtimePaths("/r").videoPython === "/r/envs/video/bin/python"`, `.texBin === "/r/tex/bin/universal-darwin"`, `.hfHome === "/r/hf"`.
  - `runtimeEnv({ PATH: "/usr/bin", HF_TOKEN: "x" }, runtimePaths("/r"))`: `PATH` starts with `/r/bin:/r/tex/bin/universal-darwin:`, `HF_HOME === "/r/hf"`, `UV_CACHE_DIR === "/r/uv-cache"`, `HF_TOKEN === undefined`.
- [ ] **Step 2: Run** `NODE_ENV=test LH_DATA_DIR=$(mktemp -d) npx tsx --test tests/runtime-paths.test.ts` → FAIL (module not found).
- [ ] **Step 3: Implement `src/server/runtime/paths.ts`** per the Interfaces block; add `runtime/` to `.gitignore`; add `LH_RUNTIME_DIR` to the desktop server env.
- [ ] **Step 4: Run the test** → PASS.
- [ ] **Step 5: Commit** `feat(runtime): one runtime folder inside the repo, with its paths and env`.

### Task 2: The installer engine (download, verify, stage, lock, state)

**Files:**
- Create: `src/server/runtime/engine.ts`, `src/server/runtime/manifest.ts` (types only in this task)
- Test: `tests/runtime-engine.test.ts`

**Interfaces:**
- Consumes: `RuntimePaths` (Task 1).
- Produces:
  - `type PieceId = "tex" | "uv" | "python" | "video-env" | "kokoro" | "ffmpeg" | "whisper"`
  - `type Piece = { id: PieceId; label: string; version: string; bytes: number; needs: PieceId[]; install(ctx: InstallCtx): Promise<void>; verify(p: RuntimePaths): Promise<boolean> }`
  - `type InstallCtx = { paths: RuntimePaths; stage: string; signal: AbortSignal; download(url: string, sha256: string, bytes: number): Promise<string /* file in stage */>; run(cmd: string, args: string[], o?: { cwd?: string }): Promise<void /* throws with stderr's last line */>; progress(doneBytes: number): void }`
  - `type PieceStatus = { id: PieceId; label: string; state: "missing" | "waiting" | "installing" | "ready" | "failed" | "skipped"; doneBytes: number; totalBytes: number; error?: string }`
  - `runPieces(pieces: Piece[], o: { paths: RuntimePaths; signal: AbortSignal; onStatus(s: PieceStatus[]): void; fetch?: typeof fetch; retryDelaysMs?: number[] }): Promise<PieceStatus[]>`
- Behavior to implement (and test):
  - Takes an exclusive lock on `paths.lock` (`fs.openSync(lock, "wx")` holding the PID; a lock whose PID is dead is stale and removed). If another live process holds it, poll every 2 s, reporting every piece as `waiting`, then re-read state when it frees.
  - A piece is skipped as `ready` when `state.json[id] === piece.version && await piece.verify(paths)`.
  - Install: wipe and create `staging/<id>`, call `install(ctx)` (which builds the piece inside `stage` and moves its result into place itself as the last step via `fs.renameSync`), then `verify`, then write `state.json[id] = version` (write temp + rename).
  - `download`: streams to `stage/<basename>`; resumes with `Range` when a partial file exists; computes SHA-256; on mismatch deletes the file and throws `checksum mismatch for <basename>`.
  - A failing piece gets **3 tries in all**, waiting `retryDelaysMs` between them (default `[2000, 10000]`); then `failed` with the last error; pieces whose `needs` include a failed piece become `skipped`; independent pieces continue.
  - `onStatus` fires on every state change and at most every 500 ms during byte progress.
- [ ] **Step 1: Write failing tests** in `tests/runtime-engine.test.ts` using a local `http.createServer` fixture and fake pieces:
  - `a ready piece is not reinstalled` (state + verify true → install never called).
  - `a checksum mismatch never installs` → state `failed`, `error` matches `/checksum mismatch/`, nothing in place, `state.json` has no entry.
  - `an interrupted install leaves the piece missing and the next run finishes it` (abort mid-download → not ready; second run with the server supporting `Range` completes and the fixture saw a `Range` header).
  - `three failed tries mark the piece failed and later pieces that need it are skipped` (fixture returns 500; `retryDelaysMs: [0, 0]`; a piece with `needs: [failed]` → `skipped`; an independent later piece → `ready`).
  - `a second runner waits on the lock instead of installing` (hold the lock with the current PID from another runner; status shows `waiting`; after release, finishes without calling `install` twice).
  - `a stale lock from a dead process is removed`.
- [ ] **Step 2: Run** `... npx tsx --test tests/runtime-engine.test.ts` → FAIL.
- [ ] **Step 3: Implement `engine.ts`** per the behavior list (use global `fetch` with `o.fetch` as the test seam; `run` uses `spawn` with `runtimeEnv(process.env, paths)` and kills on `signal`).
- [ ] **Step 4: Run the test** → PASS.
- [ ] **Step 5: Commit** `feat(runtime): verified, resumable, locked piece installer`.

### Task 3: Vendor `video_utils` and pin the Python envs

**Files:**
- Create: `python/video_utils/` (copy of `~/.claude/skills/notes-to-video/video_utils`, excluding `__pycache__`), `python/video-requirements.in`, `python/video-requirements.lock`, `python/whisper-requirements.in`, `python/whisper-requirements.lock`, `python/README.md` (one paragraph: what these are, how to re-lock)
- Modify: `next.config.ts` `outputFileTracingIncludes["*"]` (add `"python/video_utils/**/*.py"`, `"python/*.lock"`)
- Test: `tests/runtime-python-files.test.ts`

**Interfaces:**
- Produces: `python/` is `toolsRoot()` from Task 6 on (its only children: `video_utils/`, the `.in`/`.lock` files, `README.md`).
- [ ] **Step 1: Write failing tests:** `python/video_utils/manim_helpers.py`, `validate_scenes.py`, `tts.py`, `captions.py`, `rewind.py`, `extract_pptx.py` exist; no `__pycache__` under `python/`; both `.lock` files exist and every requirement line carries `--hash=sha256:`; `video-requirements.lock` pins `manim==`, `kokoro==`, `misaki==`, `torch==`, `pymupdf==`, `python-pptx==`, `pydub==`, `soundfile==`, `spacy==` and the spaCy English model wheel; `whisper-requirements.lock` pins `mlx-whisper==`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Copy `video_utils`; write the `.in` files** with the versions currently in `~/tools/.venv` (`manim 0.22.1`, `kokoro 0.9.4`, `misaki 0.9.4`, `torch 2.15.0`, `pymupdf 2.2`, `python-pptx 1.0.2`, `pydub 0.25.1`, `soundfile 0.14.0`, `spacy 3.8.18`, `numpy 2.5.5`, plus `huggingface_hub`) and `mlx-whisper` at the version `uv` resolves today; produce the locks with `uv pip compile --generate-hashes --python-version 3.12 --python-platform aarch64-apple-darwin`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(runtime): video_utils and pinned Python envs live in the repo`.

### Task 4: The seven pieces

**Files:**
- Create: `src/server/runtime/pieces/tex.ts`, `uv.ts`, `python.ts`, `video-env.ts`, `kokoro.ts`, `ffmpeg.ts`, `whisper.ts`; fill `src/server/runtime/manifest.ts` with `PIECES: Piece[]` in the fixed order
- Test: `tests/runtime-pieces.test.ts` (unit) and `tests/runtime-live.test.ts` (live, skipped unless `LH_RUNTIME_LIVE=1` and `runtimeSupported()`)

**Interfaces:**
- Consumes: `Piece`, `InstallCtx` (Task 2); `RuntimePaths` (Task 1); `python/*.lock` (Task 3).
- Produces: `PIECES` (ids/needs below) and `TEX_PACKAGES: string[]`.

| id | needs | install (inside `stage`, then rename into place) | verify |
|---|---|---|---|
| `tex` | — | pinned TinyTeX darwin tarball → extract → `tlmgr install ${TEX_PACKAGES}` → `tex/` | `tex/bin/universal-darwin/latexmk` and `kpsewhich cmunorm.otf` succeed |
| `uv` | — | pinned `uv-aarch64-apple-darwin.tar.gz` → `bin/uv` | `bin/uv --version` equals the pin |
| `python` | uv | `uv python install <pinned 3.12.x>` with `UV_PYTHON_INSTALL_DIR` | `uv python find <pin>` resolves inside `python/` |
| `video-env` | python | `uv venv envs/video --python <pin>` + `uv pip sync --require-hashes python/video-requirements.lock` | `envs/video/bin/python -I -c "import manim, kokoro, pydub, soundfile, fitz, pptx, spacy"` |
| `kokoro` | video-env | `huggingface_hub.snapshot_download("hexgrad/Kokoro-82M", revision=<pinned commit>)` + `misaki`'s spaCy model already in the lock | snapshot folder at that revision exists in `hf/` |
| `ffmpeg` | — | pinned static arm64 ffmpeg + ffprobe build with libass → `bin/` | `bin/ffmpeg -filters` lists `ass`/`subtitles`; `bin/ffprobe -version` runs |
| `whisper` | python | `uv venv envs/whisper` + `uv pip sync --require-hashes python/whisper-requirements.lock` + `snapshot_download("mlx-community/whisper-large-v3-turbo", revision=<pinned>)` | `envs/whisper/bin/python -I -c "import mlx_whisper"` and the snapshot exists |

  `TEX_PACKAGES` must cover: practice's preamble (`latexmk`, `geometry`, `amsmath`, `amsthm` via `amscls`, `mathtools`, `bm` via `tools`, `lm` (lmodern), `enumitem`, `fontenc`/`cm-super`), Manim's TeX template (`standalone`, `preview`, `dvisvgm`, `doublestroke`, `relsize`, `everysel`, `setspace`, `rsfs`, `ragged2e`, `fundus-calligra`, `microtype`, `wasysym`, `physics`, `xcolor`, `babel-english`, `jknapltx`, `mathastext`, `cbfonts-fd`), and captions (`cm-unicode`). Pins (versions, URLs, SHA-256, Hugging Face revisions) are chosen by the implementer and written into `manifest.ts`.
- [ ] **Step 1: Write failing unit tests:** `PIECES.map(p => p.id)` equals the fixed order; every `needs` entry appears earlier in the order; every piece has a non-empty `version`, `bytes > 0`; every download URL in `manifest.ts` is `https://` and has a 64-hex SHA-256; `TEX_PACKAGES` includes `latexmk`, `dvisvgm`, `cm-unicode`, `enumitem`, `standalone`.
- [ ] **Step 2: Write the live test** `live: a fresh runtime installs and renders` (into a temp `LH_RUNTIME_DIR`): `runPieces(PIECES)` → all `ready`; `latexmk` compiles a practice-style `.tex` with the real preamble from `src/server/practice` to a PDF; `envs/video/bin/python` renders a Manim `MathTex` frame; `bin/ffmpeg` burns a one-line `.ass` into a 1 s clip.
- [ ] **Step 3: Run** unit tests → FAIL.
- [ ] **Step 4: Implement the pieces and manifest.**
- [ ] **Step 5: Run** unit tests → PASS; run `LH_RUNTIME_LIVE=1 ... npx tsx --test tests/runtime-live.test.ts` → PASS (several minutes; downloads ~3.5 GB).
- [ ] **Step 6: Commit** `feat(runtime): the seven pinned pieces`.

### Task 5: Setup job, status, events, API and startup hook

**Files:**
- Create: `src/server/runtime/setup.ts`, `app/api/runtime/route.ts` (GET status), `app/api/runtime/retry/route.ts` (POST)
- Modify: `src/core/events.ts` (add `"runtime-changed": Record<string, never>` to `ServerEvents` and `SERVER_EVENT_TYPES`), `instrumentation.ts` (call `startRuntimeSetup()` after plugins, never awaited, errors logged), `src/server/index.ts` (export the new functions), delete `app/api/videos/tools/route.ts`
- Test: `tests/runtime-setup.test.ts`

**Interfaces:**
- Consumes: `runPieces`, `PIECES`, `runtimeSupported`, `runtimePaths`.
- Produces:
  - `type RuntimeStatus = { supported: boolean; pieces: PieceStatus[]; doneBytes: number; totalBytes: number; ready: Record<"practice" | "videos" | "dictation", boolean>; percent: Record<"practice" | "videos" | "dictation", number> }` — `practice` = `tex`; `videos` = `tex, uv, python, video-env, kokoro, ffmpeg`; `dictation` = `uv, python, whisper`.
  - `startRuntimeSetup(o?: { env?: NodeJS.ProcessEnv; pieces?: Piece[] }): void` — no-op when unsupported, `NODE_ENV==="test"` (unless `o.pieces` is passed by a test) or `CI` set; one job per process via `globalThis.__jltRuntime`.
  - `runtimeStatus(): RuntimeStatus` (on first call with no job, computes from `state.json` + `verify`).
  - `retryRuntimeSetup(): void` — restarts only pieces not `ready`.
  - Emits `runtime-changed` on every status change (engine already throttles bytes to 500 ms).
- [ ] **Step 1: Write failing tests:** `starting twice runs one job`; `skipped in tests and CI` (env `{ CI: "1" }` → status stays `missing`, no install calls); `unsupported machines report supported: false and never install`; `status groups pieces per feature` (fake pieces: tex ready, others missing → `ready.practice === true`, `ready.videos === false`, percents from bytes); `retry restarts only pieces that are not ready`; `every status change emits runtime-changed` (subscribe via `src/core/events.ts`).
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** per Interfaces; routes are thin wrappers like `app/api/events/route.ts`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(runtime): background setup on first open, with live status`.

### Task 6: Point every lookup at the runtime

**Files:**
- Modify: `src/server/video-sandbox.ts` (`toolsRoot()` → `path.join(ROOT, "python")` on supported machines, `~/tools` lookup removed; `sandboxReadable()` → `[p.pythonInstalls, p.videoEnv, path.join(toolsRoot(), "video_utils"), p.texRoot, p.bin, path.join(os.homedir(), "Library", "Fonts")]` (narration runs outside the sandbox, so no model folder is readable) — Homebrew and `/usr/local` entries removed; `scrubbedEnv` PATH extras → `p.bin`, `p.texBin`), `src/server/video-tools.ts` (`videoPython()` → `runtimePaths().videoPython`; `videoToolsStatus` deleted, callers use `runtimeStatus()`), `src/server/video-media.ts` (`serverEnv` → `runtimeEnv`; ffmpeg/ffprobe → `p.ffmpeg`/`p.ffprobe`; `captionFontsDir` → `kpsewhich` from `p.texBin`), `src/server/video-sources.ts` (env), `src/server/videos.ts` (`tools: runtimeStatus` dep; refuse to start a video with `Setting up… ({n}%)` when `!ready.videos`), `src/server/latex.ts` (`findLatexmk` → `p.texBin/latexmk` on supported machines, unchanged elsewhere; when TeX isn't ready return the Global Constraints message), `src/server/whisper.ts` (on supported machines: no `uv`, `spawnWorker` runs `p.whisperPython` with the local snapshot path; `missing-uv` state replaced by `{ state: "setting-up"; percent: number }`), `src/agent/video/prompts/coder.md:20` (header shown with `<added for you>` instead of `~/tools`), `scripts/smoke-server.mjs` (set `CI=1`)
- Test: update `tests/video-sandbox.test.ts`, `tests/video-media.test.ts`, `tests/video-coder.test.ts`, `tests/videos-server.test.ts`, the whisper and latex tests that reference `LH_UV_PATH`/MacTeX paths; add `tests/runtime-lookups.test.ts`

**Interfaces:**
- Consumes: `runtimePaths`, `runtimeEnv`, `runtimeSupported`, `runtimeStatus`.
- [ ] **Step 1: Write failing tests** in `tests/runtime-lookups.test.ts` (with `LH_RUNTIME_DIR` pointing at a temp folder): `videoPython()` is inside it; `toolsRoot()` is `<repo>/python`; `sandboxReadable()` contains no path under `/opt/homebrew`, `/usr/local`, `~/tools` or `~/.cache`, and no `envs/whisper` and nothing under `hf/`; `compileTex` with TeX not ready returns `LaTeX is still being set up (`; `whisperState()` on a supported machine with whisper not ready is `setting-up`; `git grep -n "LH_VIDEO_TOOLS\|LH_UV_PATH\|~/tools" -- src` (run via `execFileSync`) is empty.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** the modifications listed above.
- [ ] **Step 4: Run** the new test and every test file listed → PASS. With the runtime from Task 4 installed in `runtime/`, run `tests/video-sandbox.test.ts` live tests → PASS (MathTex renders with the runtime TeX; the header loads; `~/tools` files are not readable).
- [ ] **Step 5: Commit** `feat(runtime): videos, practice and dictation use only the runtime folder`.

### Task 7: Setup progress in the UI

**Files:**
- Create: `components/runtime-status.tsx` (`useRuntimeStatus(): RuntimeStatus | null` — fetch `/api/runtime`, refetch on `runtime-changed` and on resync; `RuntimeSetupLine` component)
- Modify: `components/sidebar.tsx` (render `RuntimeSetupLine` at the bottom of the sidebar, above the Settings row), `components/videos/create-form.tsx` (replace the "Videos need a few tools on this Mac" block with `Setting up… ({n}%)`, `Setup failed · Retry`, or `Videos need a Mac with Apple silicon.`; disable Create until `ready.videos`), `components/videos/video-api.ts` (drop `tools()`), `components/dictation.tsx` (`setting-up` → button disabled with `Setting up… ({n}%)` tooltip), `components/settings/dictation-page.tsx` (same state)
- Test: `tests/runtime-ui.test.tsx`; update `tests/videos-ui.test.tsx`

**Interfaces:**
- Consumes: `RuntimeStatus` (Task 5), `"runtime-changed"` event, `POST /api/runtime/retry`.
- [ ] **Step 1: Write failing tests:** `RuntimeSetupLine` renders `Setting up · 1.2 of 3.5 GB` for `doneBytes ≈ 1.2e9, totalBytes ≈ 3.5e9`; renders nothing when every piece is `ready` or `supported === false`; renders `Setup failed · Retry` when any piece failed and clicking Retry POSTs `/api/runtime/retry`; create form shows `Setting up… (40%)` and a disabled Create for `percent.videos === 40`; shows `Videos need a Mac with Apple silicon.` when unsupported.
- [ ] **Step 2: Run** `... npx tsx --test tests/runtime-ui.test.tsx tests/videos-ui.test.tsx` → FAIL.
- [ ] **Step 3: Implement.** Match the sidebar's existing type scale (`font-ui text-xs text-jlt-mute`) and the existing `braille-spinner.tsx` for the ⟳.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(runtime): setup progress in the sidebar, Videos and dictation`.

### Task 8: Desktop payload and end-to-end check

**Files:**
- Modify: `scripts/build-server.mjs` (fail the build if `python/video_utils/manim_helpers.py` or `python/video-requirements.lock` is missing from the standalone payload)
- Test: run existing `npm test`, `npm run build` + the payload check; manual end-to-end below

- [ ] **Step 1: Add the payload check**, run `npm run build && node scripts/build-server.mjs` → the check passes.
- [ ] **Step 2: Full suite:** `npm test` → only the two pre-existing `tests/model-catalog.test.ts` claude-code failures (they fail on `main` too).
- [ ] **Step 3: Fresh-clone simulation:** `git clone . /tmp/<scratch>/jlt-fresh && cd` it, `npm install`, `npm run dev -- -p 3010`; with `HOME` unchanged confirm in the sidebar that setup starts on first open; after it finishes, confirm `ls ~/tools ~/.cache/huggingface` timestamps are unchanged (nothing written there), make one short video and one practice PDF in that clone.
- [ ] **Step 4: Commit** `chore(runtime): desktop payload carries video_utils and the env locks`.
