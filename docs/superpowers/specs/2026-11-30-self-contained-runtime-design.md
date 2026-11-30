# Self-contained runtime: clone, open, and it sets itself up

Status: for owner approval (2026-11-30)

## Intent

Anyone should be able to clone this repo onto an Apple Silicon Mac, open the app, and have it work:
nothing to install by hand, nothing read from elsewhere on the machine. Everything the app needs is
either checked into the repo or downloaded by the app into one folder inside the repo's base folder.

Why (owner): "clone and run on any Mac", narrowed to Apple Silicon Macs. Today the video pipeline
depends on a hand-built `~/tools` folder (copied from the notes-to-video skill), Homebrew/MacTeX
installs and the shared `~/.cache/huggingface`, and practice typesetting depends on MacTeX or
Homebrew. A fresh machine has none of it. The 2026-11-30 coder failure (the sandbox couldn't list
`~/tools`) is one symptom of the toolchain living outside the app.

## Goals

- First open of the app starts downloading every runtime piece in the background, automatically.
  No button, no command, no docs to read.
- Features that need nothing extra (chat, graph) work immediately. Practice PDFs, videos and
  dictation unlock as their pieces land, with a small progress indicator meanwhile.
- After setup, the app reads nothing from outside its folder except what the OS and the user own
  (see Non-goals).
- Re-opening the app re-checks the runtime and repairs only what is missing or out of date.

## Non-goals

- Intel Macs, Linux and Windows (owner: Apple Silicon Macs only). On any other machine automatic
  setup does not run, and today's behavior there is left unchanged (my call: the app still ships
  for Windows/Linux per README and CI; this work doesn't touch their lookups).
- Bundling Node, git or the Claude Code CLI and its login: those are the user's own installs and
  account, needed to clone and start the app in the first place.
- Downloading a browser. PDF pages render with pdfjs + `@napi-rs/canvas`, and the only browser users
  (demo-builder, visual-maker) already use the Electron Chromium that `npm install` puts in
  `node_modules`. `headless.ts` is unchanged.
- Changing what the video pipeline or practice produces.
- Keeping the notes-to-video skill and the app's copy of `video_utils` in sync automatically.

## Anti-goals (failure even if it "works")

- Writing anything outside the runtime folder (no `~/tools`, no `~/.cache`, no Homebrew installs).
- Blocking the app while downloading, or making chat wait on any download.
- A half-finished download that looks complete (every piece is verified before it counts).
- Widening the sandbox: model-written Python still reads only what rendering needs.
- Tests or CI pulling gigabytes.

## Approaches considered

1. **One setup command** (`npm run setup` downloads everything). Simplest, but a step to know about.
2. **Per feature, on first use.** Smaller start, but the first visit to Videos waits minutes.
3. **On `npm install` (postinstall).** Every install, test and CI run pulls gigabytes; fails offline.
4. **Everything on first open, in the background. — chosen (owner).** "Clone, open, and by the time
   you need it, it's there." Costs a ~3.5 GB download on first open even for users who never make a
   video; accepted.

## Decided by the owner

- **Trigger:** first open of the app, automatically, in the background.
- **Platform:** Apple Silicon Macs only.
- **`video_utils` is checked into the repo** (copied from `~/.claude/skills/notes-to-video/video_utils`,
  without `__pycache__`). From then on the app's copy is the app's; the skill keeps its own.
- **Practice uses the downloaded TeX too** (no MacTeX/Homebrew), and **TeX is the first download**,
  so practice PDFs work within a minute or two on a fresh clone.
- **Where downloads live:** `runtime/` at the **main checkout's** root, gitignored, never inside the
  data folder (so `dev:fresh` and test data folders don't wipe it). Git worktrees use the main
  checkout's `runtime/`. Automatic setup is **skipped when tests or CI run** (detected from
  `NODE_ENV=test` / `CI`, no user-facing setting).

## Proposed (my calls — correct any)

- **Trigger point:** the server's startup hook (`instrumentation.ts` `register()`) starts the setup
  job, so `npm run dev`, `npm start` and the desktop app behave the same. It never blocks startup.
- **Desktop app:** the `.app` bundle must never be written, so the desktop app keeps the same layout
  at `<userData>/runtime`, next to its `data/` folder. One function resolves the runtime folder
  (main-checkout root in a clone, `userData` in the desktop app).
- **What gets downloaded, in order:**
  | # | Piece | Used by | Approx. size |
  |---|---|---|---|
  | 1 | TinyTeX + the packages practice (`latexmk`, geometry, amsmath/amsthm/mathtools/bm, lmodern, enumitem, T1 fontenc), Manim (`dvisvgm`, standalone, …) and the captions (`cm-unicode`) need | practice PDFs; math on screen; caption font | 300 MB |
  | 2 | `uv` (standalone binary) | building the Python env; dictation worker | 40 MB |
  | 3 | Python 3.12 (uv-managed, `UV_PYTHON_INSTALL_DIR` inside `runtime/`) | everything Python | 60 MB |
  | 4 | Video Python env (manim, kokoro, misaki, pydub, soundfile, torch, pymupdf, python-pptx, spacy + its English model) from a checked-in, pinned lock file | videos | 1.4 GB |
  | 5 | Kokoro-82M voice model (`HF_HOME` inside `runtime/`) | narration | 330 MB |
  | 6 | ffmpeg + ffprobe with libass | captions, rewind, joins | 80 MB |
  | 7 | Whisper model (`mlx-community/whisper-large-v3-turbo`) and the mlx-whisper env (`UV_CACHE_DIR` inside `runtime/`) | dictation | 1.6 GB |
- **Pinned and verified:** each piece has a pinned version and SHA-256 in a checked-in manifest.
  A piece is "ready" only after its checksum (or, for envs, an import smoke test) passes. It is
  installed into a temp folder and moved into place, so an interrupted download never looks done.
- **Downloads run one at a time;** a failed piece retries with backoff (3 tries), then reports, and
  the pieces after it that don't depend on it continue.
- **Every lookup switches to `runtime/` (on Apple Silicon):** `toolsRoot()`/`videoPython()`,
  ffmpeg/ffprobe/latex/latexmk/kpsewhich lookups (including `src/server/latex.ts`'s `compileTex`),
  the caption fonts folder, and the Whisper `uv` and model paths. No fallback to Homebrew, MacTeX or
  `~/tools`: one path, so a fresh clone and this machine behave the same. `LH_VIDEO_TOOLS` and
  `LH_UV_PATH` are removed; tests use the existing test seams instead.
- **Child processes get the runtime env:** `PATH` starts with `runtime/bin`, plus `HF_HOME`,
  `UV_CACHE_DIR`, `UV_PYTHON_INSTALL_DIR` and TeX's variables, so nothing a tool spawns falls back
  to the user's home folder.
- **Sandbox:** readable paths become the runtime pieces rendering needs (Python install, video env,
  `video_utils`, TeX, ffmpeg, fonts), all inside one folder. The listing rule from the 2026-11-30
  fix points at the repo's `video_utils` parent instead of `~/tools`. The Whisper model stays
  unreadable to model code.
- **Progress indicator:** while anything is missing, a small line in the sidebar footer:

  ```
  ⟳ Setting up · 1.2 of 3.5 GB
  ```

  It disappears when everything is ready. On failure: `Setup failed · Retry`. The Videos page, the
  dictation button and practice's PDF export show "Setting up… (n%)" instead of today's
  "missing tools" list (that list and its install commands go away).
- **Status API:** the existing `GET /api/videos/tools` becomes a runtime status (per piece: missing /
  downloading with bytes / ready / failed with message), streamed over the existing events channel.
- **Existing `~/tools` and `~/.cache/huggingface` are not reused or deleted:** setup downloads
  fresh, so this machine follows the same path as a fresh clone. The user can delete the old
  folders themselves.
- **Coder prompt:** `src/agent/video/prompts/coder.md` stops naming `~/tools` (the model quoted it on
  2026-11-30); the header is described as "added for you."

## Constraints

- macOS `sandbox-exec` stays the sandbox for model-written Python.
- Downloads must be resumable or restartable without corrupting a ready piece.
- No secrets in `runtime/`; the HF cache must not hold a token (downloads are anonymous).
- The desktop app must not write inside its signed bundle.

## Left to the builder

- Exact download sources and versions (uv release, Python via uv, a static ffmpeg build with
  libass, TinyTeX release + the full `tlmgr` package list), as long as each is pinned with a
  checksum.
- The lock-file format for the video env (`uv pip compile` output is fine).
- How the main checkout's root is found from a worktree (e.g. `git rev-parse --git-common-dir`,
  falling back to the repo root when git isn't available).
- How the progress events plug into the existing events channel.
- Migration of tests that fake `~/tools` paths, and of `smoke-server.mjs`.

---

## Amendment 1 (owner, 2026-11-30, after the final review)

Supersedes "everything on first open" above. Everything else stands.

### When things download
- **On first open:** TeX only (~300 MB): practice needs it.
- **Dictation:** Whisper (~1.6 GB, plus its env) downloads the first time dictation is turned on.
- **Videos:** nothing downloads until the user chooses on a setup card (below).
- Pieces still install pinned, verified and resumable into `runtime/`; only the trigger changes. Re-opening the app still repairs (and re-verifies) only pieces the user has already asked for.

### Videos setup card
Shown on the Videos page while videos aren't set up:

```
Videos need about 2.1 GB of tools
(Python, Manim, ffmpeg, a voice model).

[ Download tools ]

Already have them?
  Use my own tools…
```

- **Download tools** installs uv, Python, the video env, Kokoro and ffmpeg (TeX is already there), with progress on the card and in the sidebar line.
- **Use my own tools…** asks for three paths and checks them before accepting:
  ```
  Python:  [ /path/to/python ]
  ffmpeg:  [ /path/to/ffmpeg ]
  LaTeX:   [ /Library/TeX/texbin ]
  [ Check & use ]
  ```
  - Python must import manim, kokoro, pydub, soundfile, fitz, pptx (same check as the video-env piece); ffmpeg must have libass (`ass`/`subtitles`); the LaTeX folder must have `latex`, `dvisvgm`, `kpsewhich`.
  - On success, videos use those three (narration, render, captions, joins) and the sandbox reads exactly those installs (each path's realpath'd install root). The Kokoro voice model still downloads into `runtime/` (~330 MB, pinned), so narration stays offline and pinned.
  - Narration stays Kokoro-only (owner). No "own voice" option.
  - Saved in settings; changeable later in Settings → Videos ("Use downloaded tools" switches back and starts the download).
- This replaces the "no fallback" rule for videos only: own tools are an explicit, checked choice, never a silent fallback.

### Practice
- Practice's create button is gated like Videos: disabled with `Setting up… (n%)` until TeX is ready; `Setup failed · Retry` if TeX failed. The model is never called until TeX works.

### Failure reasons
- Under every `Setup failed · Retry`, one short muted line with the reason (sidebar, Videos, practice, dictation).
- Reason copy (proposed, owner to confirm):
  - network errors → `No internet connection.`
  - disk full / not enough space → `Not enough disk space.`
  - macOS too old → `Videos need macOS 14 or later.`
  - anything else → `Couldn't install {piece label}.` (labels: LaTeX, uv, Python, Video tools, Voice model, ffmpeg, Dictation model)

### Disk space
- No up-front gate: the large downloads now only happen on request. Before each piece, if free space is below its size × 2 + 2 GB, that piece fails with `Not enough disk space.` instead of filling the disk.

### Also fixed in this round (no owner decision needed)
- A setup lock left by a quit/crash can no longer stall setup (stale after reboot or when its process is gone/reused; released before re-raising signals).
- Installer children get secrets scrubbed and no user `UV_*`/`PIP_*`/`PYTHON*` overrides (`UV_LINK_MODE=clone`).
- Sandbox on Apple silicon also denies the rest of `/usr/local` and python.org's `Python.framework` (except paths the user chose as own tools).
- Old video projects whose scene header points at `~/tools` get their header rewritten at render.
- Small fixes from the review: relative worktree gitdir, realpath'd sandbox read list, whisper lock in the build check, `CI=1` in `smoke-plan-labels.mjs`, stale pip hint, dictation button text/aria-label while setting up, Settings → Dictation refresh, CI/test machines show no setup line.

### Amendment 1b (owner, 2026-11-30): any download can be your own copy

Supersedes the three-path "Use my own tools…" form above.

- **Settings → Tools** lists every required download; each is either downloaded or pointed at the user's own copy, checked before it's accepted:
  ```
  Settings → Tools

  LaTeX            Downloaded ✓       [Use mine…]
  Video Python     Yours: ~/tools/.venv/bin/python ✓  [Use download]
  ffmpeg           Downloaded ✓       [Use mine…]
  Voice model      Not set up         [Download] [Use mine…]
  Dictation Python Not set up         [Download] [Use mine…]
  Dictation model  Not set up         [Download] [Use mine…]

  (uv and Python are only fetched when a Python env
   has to be built for you.)
  ```
- Items and what "mine" points at (the check before accepting):
  - **LaTeX** — a TeX bin folder with `latex`, `dvisvgm`, `kpsewhich`, `latexmk`. Used by practice and videos.
  - **Video Python** — an interpreter that imports manim, kokoro, pydub, soundfile, fitz, pptx.
  - **ffmpeg** — an ffmpeg binary whose `-filters` lists `ass` and `subtitles`; ffprobe next to it.
  - **Voice model** — a Kokoro-82M folder (config.json, the .pth weights, voices/).
  - **Dictation Python** — an interpreter that imports mlx_whisper.
  - **Dictation model** — a Whisper model folder (config.json + .safetensors/.npz weights).
- A pointed item is never downloaded; uv and the base Python download only when a Python env has to be built for you. The whisper download splits into Dictation Python (env) and Dictation model.
- The Videos card's **Use my own tools…** opens Settings → Tools. **Download tools** downloads every video item not pointed at your own copy.
- The sandbox reads the realpath'd install roots of the user's LaTeX, Video Python and ffmpeg (narration and dictation run outside the sandbox).
- If a pointed copy stops passing its check, the features using it show `Setup failed · Retry` with the reason `Your {item} no longer works: {problem}`.
