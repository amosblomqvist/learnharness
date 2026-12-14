# Mission: the native macOS app on Bun (JIT vs AOT)

Branch `native-macos-bun` from `native-macos-shell` (PR #9, fd67af6a) in the
fork `sargon17/learnharness`. Design and limits: [`native/README.md`](native/README.md).
PR #9's report (Node in the app) is in that branch's `MISSION.md`.

## Result in short

- The native app's JavaScript runs on **Bun** in **one compiled executable**,
  `Contents/MacOS/lh-server`: the host (`native/host.cjs` + the unchanged
  `electron/*.cjs` shell modules), the Hono server, both image workers and every
  npm dependency, the N-API addons and Photon's WASM included. The same
  executable runs as host and, started again with `LH_NATIVE_ROLE=server`, as
  the server. No Node binary and no `node_modules` in the app.
- Both Bun builds were made and measured against the Node build of PR #9.
- **Winner: AOT (`bun compile`)**, now the default of `npm run native:mac`.
  Against Bun JIT it uses 79 MB less RSS at launch and 92 MB less after a chat
  turn, and its first window shows 243 ms sooner. It costs 29 MB of app size
  and needs Bun's experimental compiler, which ships only in canary builds; the
  build pins one canary from npm (immutable version + SHA-256). JIT stays one
  flag away: `npm run native:mac -- --jit` (stable Bun 1.4.5).
- Against Node (PR #9): app 272 → 195 MB (−28%), RSS at launch 600 → 453 MB
  (−24%), RSS after a chat turn 791 → 608 MB (−23%), first window 816 → 619 ms.
- `--trim` works with both and saves nothing here (details below).
- The Electron build (Windows, Linux) still runs the server on Node. Its payload
  smoke tests pass on this branch.

## Build

```sh
npm ci && npm run plugins:setup        # once per fresh checkout
npm run native:mac                     # AOT (default)
npm run native:mac -- --skip-web --jit # JIT, reusing dist-server/standalone
```

AOT, clean checkout state (`rm -rf dist-client dist-server dist-native`), output tail
(home folder shortened to `~`):

```
[native:mac] downloading Bun 1.4.5-canary.20261211.1
[native:mac] compiling lh-server with Bun 1.5.0-canary.1+11f320e47 (AOT: bun compile)
… 50 warnings (see below) …
  [1.64s]  bundle  2,965 modules
  [2.95s]   check  513,244 lines  75 files compiled without types
  [2.24s] compile  ~/code/learnharness-native/dist-native/LearnHarness.app/Contents/MacOS/lh-server  168.2 MB  75.1k lines/s
         build id  281df40b60754959fa365a43a4b0186d
             note  … regular expressions in zod, typebox, ajv, hono, … are compiled at run time
[native:mac] lh-server compiled in 6.9 s
[native:mac] copying the server's run-time files
[native:mac] self-test of lh-server
ok   @napi-rs/canvas: PNG 18646 bytes (0 ms)
ok   resize worker: 2400x1600 -> 800x533 (144 ms)
ok   learner-image worker: 1600x1067 image/png (398 ms)
ok   @resvg/resvg-js: PNG 480 bytes (542 ms)
ok   pdfjs text: 3 pages, mean text 45 (12 ms)
ok   pdfjs render: page 1 PNG 11282 bytes (13 ms)
ok   puppeteer-core import: function (3 ms)
selftest: all passed
[native:mac] signing (ad hoc)
[native:mac] done: 195M	~/code/learnharness-native/dist-native/LearnHarness.app
real 70.51
```

The AOT warnings: 38 × TS100150 (other platforms' `.node` binaries of
`@napi-rs/canvas` and `@resvg/resvg-js`, not installed), 4 × TS100151
(optional packages `canvas`, `kerberos`, `proxy-agent`, `yauzl`, not used),
4 × TS100082 (`new Worker(variable)`: our workers are explicit entry points;
pdfjs's real-worker path is not used in Node mode), 4 × TS100058 (a regular expression built from a variable is compiled at run time). None fails
the build; the self-test covers what they could break.

JIT (`--skip-web --jit`), output tail:

```
[native:mac] downloading Bun 1.4.5
[native:mac] compiling lh-server with Bun 1.4.5+a7733435c (JIT: bun build --compile)
[native:mac] lh-server compiled in 0.7 s
Warning: Cannot load "@napi-rs/canvas" package: "Error: Cannot find native binding. …"
selftest: all passed
[native:mac] done: 167M	…/dist-native/LearnHarness.app
real 12.53
```

The JIT warning comes from pdfjs's own module-level `require("@napi-rs/canvas")`,
which a bundle cannot resolve. It is harmless: `loadPdfjs` sets `DOMMatrix`
and `Path2D` first and gives pdfjs a canvas factory; the render check passes.

App path: `dist-native/LearnHarness.app` (`~/code/learnharness-native/dist-native/LearnHarness.app`).
Checks on both builds (the build script also fails on either):

```
$ find dist-native/LearnHarness.app -name node -type f   # no output
$ find dist-native/LearnHarness.app -name node_modules   # no output
$ find dist-native/LearnHarness.app -iname '*electron*'  # no output
$ codesign --verify --deep dist-native/LearnHarness.app && echo codesign-ok
codesign-ok
$ du -sh Contents/MacOS/* Contents/Resources/server      # AOT
124K  Contents/MacOS/LearnHarness
160M  Contents/MacOS/lh-server
 33M  Contents/Resources/server   (dist-client, prompts, core-plugins, plugin-authoring, plugin loader, pdfjs fonts)
```

`Resources/server` holds only files the server reads at run time; the
executable holds all code.

## What had to change for Bun

| Problem in the compiled executable                                                                                                                                | Change                                                                                                              |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `config.ts` ROOT comes from `import.meta.url` (`/$bunfs/…`)                                                                                                       | `LH_APP_ROOT` overrides it; the app sets it to `Resources/server`                                                   |
| Worker paths `cwd/src/agent/image-processing/*.mjs` do not exist                                                                                                  | workers are extra entry points (`native/bun/*-worker.mjs`); `lib/bun-standalone.ts` picks the embedded name         |
| Bun bakes `__dirname` in at build time, so Photon read its WASM from the build checkout                                                                           | `native/bun/photon-wasm.mjs` embeds the WASM; `photon.mjs` redirects that one read                                  |
| pdfjs loads `@napi-rs/canvas` and its fake worker by runtime `require`/`import()`                                                                                 | `loadPdfjs` imports both literally; a canvas factory is passed under Bun only                                       |
| pi-ai loads OAuth flows and Bedrock by variable import                                                                                                            | `native/bun/main.mjs` calls pi-ai's `registerLazyOAuthFlows` / `registerLazyBedrockProvider`                        |
| `electron/subscriptions.cjs` loads pi-ai from the payload's `node_modules`                                                                                        | the host passes its own loader with literal imports                                                                 |
| Bun's `net.Socket` cannot adopt fd 3 ("Socket is closed")                                                                                                         | the host reads fd 3 with a stream and writes with `fs.writeSync` (works in Node too)                                |
| `headless.ts` `require("electron")` bundled the electron npm package, which downloads Electron and re-runs `process.execPath` (found by the isolation test below) | `browserServiceBinary()` returns null under Bun; `--external electron`                                              |
| `@hono/node-server`                                                                                                                                               | `Bun.serve` under Bun (`src/http/bun-serve.ts`, `idleTimeout: 0` for event streams); Node keeps `@hono/node-server` |

Under Node nothing changes: every new branch keys on `Bun.isStandaloneExecutable`
or the `Bun` global, or is equivalent (pdfjs worker and canvas globals are the
same modules pdfjs loads itself).

## Measurements

Same method and harness as PR #9 (`native/bench/measure.py`, now with
`--app label=path` to compare several native builds in one interleaved run):
LaunchServices start with a fake home copied from one template, local
OpenAI-compatible mock model (170-word streamed reply), WebKit data cleared
before every run. Memory: 5 runs + 1 discarded warm-up per app, **median of
runs 2–5**. Launch: 7 runs + 1 warm-up. MacBook Pro (Mac15,6, Apple M3 Pro).
All three apps were measured in the same session; the Node row is PR #9's app
(fd67af6a), measured again today. PR #9's own published Node numbers are in
the last column for reference (other day, other conditions).

| Metric                                           | Node (PR #9 app, today) | Bun JIT      | **Bun AOT**  | PR #9 published   |
| ------------------------------------------------ | ----------------------- | ------------ | ------------ | ----------------- |
| App bundle (`du -sk`)                            | 272.1 MB                | **166.0 MB** | 194.8 MB     | 284 MB (`du -sh`) |
| RSS, all app processes, 10 s after launch        | 599.6 MB                | 532.0 MB     | **453.4 MB** | 601.4 MB          |
| RSS after a lesson + one streamed reply          | 791.3 MB                | 700.9 MB     | **608.4 MB** | 752.4 MB          |
| phys_footprint at launch                         | 466.6 MB                | **244.4 MB** | 327.6 MB     | 333.5 MB          |
| phys_footprint after the reply                   | 590.2 MB                | 517.3 MB     | **464.3 MB** | 445.5 MB          |
| First window on screen (median of 7)             | 816 ms                  | 862 ms       | **619 ms**   | 737 ms            |
| Composer in the accessibility tree (median of 7) | 3116 ms                 | 3177 ms      | 3017 ms      | 3048 ms           |
| `lh-server` compile time                         | —                       | **0.7 s**    | 6.9 s        | —                 |
| Full `npm run native:mac` (web + payload + app)  | —                       | —            | 70.5 s       | —                 |

Read these honestly:

- RSS is stable run to run; phys_footprint is not (run 5 of every app jumps
  by about 130–190 MB, see raw runs). I treat RSS as the primary number.
- The footprint at launch ranks AOT above JIT. Per process the Bun part is
  smaller under AOT: one run each, 10 s after launch, `footprint -p`:
  JIT host 35 MB + server 56 MB (RSS 96 + 107 MB); AOT host 12 MB + server
  29 MB (RSS 52 + 69 MB). The remaining difference is in the WebKit
  processes, which are the same code in both apps.
- AOT's machine code makes the executable larger (160 vs 131 MB); `--trim`
  cannot remove much (next section).
- The AOT build peaks at about 1.7 GB RSS (`/usr/bin/time -l`) for ~7 s.

Per-process RSS after use (run 5):

- Node: WebContent 304.3, server `node` 193.0, host `node` 117.7, app 103.5, GPU 44.8, Networking 28.2 MB.
- JIT: WebContent 293.4, `lh-server` 111.1, app 103.9, `lh-server` 97.1, GPU 44.6, Networking 29.3 MB.
- AOT: WebContent 293.1, app 102.1, `lh-server` 69.6, `lh-server` 51.3, GPU 44.7, Networking 28.4 MB.

Commands (`<S>` = a scratch folder with the template home, the mock and the probe from PR #9):

```sh
python3 native/bench/measure.py --app node=.cache/bench/LearnHarness-node.app \
  --app jit=.cache/bench/LearnHarness-jit.app --app aot=.cache/bench/LearnHarness-aot.app \
  --template <S>/bench-home --mock-log <S>/mock/mock.log --runs 5 --out bench-mem.json
python3 native/bench/measure.py --launch-only --probe <S>/window-probe \
  --app node=… --app jit=… --app aot=… --template <S>/bench-home --runs 7 --out bench-launch.json
du -sk .cache/bench/*.app
```

The measured JIT and AOT apps were built from this branch before two last
changes that do not touch run-time behaviour: `bun-standalone.ts` moved from
`src/server/` to `lib/` (lint rule), and the build script now downloads the
pinned npm canary, which is the same Bun revision (`1.5.0-canary.1+11f320e47`)
as the GitHub canary used for the measured build.

Raw memory runs (MB; RSS launch → used, footprint launch → used; all 15 runs sent the message):

```
node 1   604.7 →  804.5    464.9 →  596.4
node 2   599.7 →  746.6    464.0 →  583.6
node 3   599.5 →  796.6    466.8 →  596.8
node 4   595.3 →  791.1    467.3 →  644.8
node 5   601.2 →  791.5    466.3 →  466.4
jit  1   518.8 →  698.1    243.5 →  520.1
jit  2   530.5 →  708.0    244.5 →  521.3
jit  3   533.5 →  704.9    244.7 →  520.3
jit  4   521.5 →  696.8    244.2 →  514.3
jit  5   538.4 →  679.5    243.6 →  328.6
aot  1   454.5 →  608.3    327.9 →  466.4
aot  2   455.6 →  612.4    327.4 →  463.3
aot  3   454.1 →  607.9    327.7 →  465.6
aot  4   452.1 →  608.9    329.5 →  465.3
aot  5   452.7 →  589.2    192.9 →  277.6
```

Raw launch runs (window ms / composer ms):

```
node 816/3131 914/3116 758/3047 1148/3429 798/3104 858/3156 728/3032
jit  968/3310 803/3082 953/3262 897/3192 862/3177 718/3029 827/3122
aot  720/3091 619/2822 633/3017 608/3128 888/3112 544/2705 581/2728
```

### `--trim`

`npm run native:mac -- --trim` (and `--jit --trim`) builds and passes the self-test,
but the executable is the same size (AOT 167,245,344 vs 167,228,928 bytes;
JIT identical). Bun 1.4.5 does not list `--trim` in `bun build --help`.
`bun compile --trim --explain=trim` says why little goes: it removes only the
CLI tools (test runner, bundler, repl, …); it keeps the runtime APIs because
the program calls `eval`/`new Function` (ajv, photon), imports by dynamic path
(pi-ai, the subscription loader), runs code from disk (plugins, pdfjs, yargs)
and loads native addons. The default build does not pass `--trim`.

## Parity (Bun AOT app, the final build of this branch unless noted)

"Tested" means I drove the app (agent-desktop, System Events keys) or the
executable and saw the result.

| Item                                                                | How tested                                                                                                                                                                                                                                                                                                                                                                                 | Result                       |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------- |
| Server start/stop with the shell                                    | Launch: app + 2 `lh-server` (host, server), host log "server up" ~0.15 s after start. Quit (menu, via AppleScript): 0 processes left. `kill -9` of the app: host logs "shutting down (app closed the link)", server exits code 0, 0 processes left.                                                                                                                                        | pass                         |
| SPA loads; desktop API gate                                         | Window shows the sessions; relaunch keeps the theme. `curl` to the app origin without the cookie: `403`.                                                                                                                                                                                                                                                                                   | pass                         |
| Lesson chat turn (mock-tutor)                                       | Opened the saved lesson, sent "Explain it again with an example": streamed reply rendered (`docs/native/shots-bun/bun-chat.png`, from an earlier AOT build of this branch). Also 5/5 benchmark runs per app sent and got the reply.                                                                                                                                                        | pass (JIT and AOT)           |
| Image attach + resize (both workers)                                | Attachment picker → `big-photo.png` chip. Mock model called the `read` tool on a 3448×2230 JPEG: tool result "displayed at 2000x1294" with a PNG (resize worker). Self-test in the executable runs both workers directly (resize worker 2400×1600 → 800×533; learner-image worker → 1600×1067 PNG).                                                                                        | pass                         |
| PDF attachment                                                      | Mock model called `pdf` on `tests/fixtures/sample-3page.pdf`; the PDF-reader sub-agent called `pdf_render` page 1 and got a PNG; UI shows "PDF reading complete · read 1 page" (`bun-pdf.png`). Self-test: pdfjs text (3 pages) + render.                                                                                                                                                  | pass                         |
| Headless browser service start                                      | No Chromium in the native app (as in PR #9): system Chrome via puppeteer-core. `LH_SELFTEST_BROWSER=1` self-test runs a demo page and reads a probe (`"42"`) in both JIT and AOT. Not driven through a real lesson demo tool (the mock cannot reach the teaching phase's demo tool). Once, one headless Chrome stayed alive after a JIT self-test run; two reruns of each build left none. | pass, with the note          |
| Attachment picker (files) and folder picker                         | Composer → Attach files → Files: native sheet, Go to Folder → image: chip inserted. → Folder: `sample-course` chip. Sent: the server received both full paths (chat file) (`bun-attachments.png`).                                                                                                                                                                                         | pass                         |
| Subscription sign-in window                                         | Settings → GitHub Copilot → Connect → consent → enterprise prompt → Continue: host fetched a device code from GitHub (pi-ai OAuth inside the executable) → Open browser: native "Sign in — LearnHarness" window on github.com/login/device (`bun-signin.png`); closed and cancelled.                                                                                                       | pass (full sign-in not done) |
| Plugins (backends load from disk, AOT `--aot-allow-code-from-disk`) | Enabled `flashcards` and `coding-questions` over the server API: both `active`; Flashcards appears in the sidebar.                                                                                                                                                                                                                                                                         | pass                         |
| Nothing loads from the checkout                                     | Copied both apps elsewhere, renamed this checkout's `node_modules`, ran the full self-test with the browser check: all pass in JIT and AOT. This test found the `electron` bundling bug above.                                                                                                                                                                                             | pass                         |
| Electron/Node path                                                  | `tsc --noEmit` clean; eslint clean on changed files; 203 Node tests (pdf, headless, image, desktop, server-bundle, server-launch, electron-front, …) pass; `scripts/smoke-server.mjs` and `scripts/smoke-provider-runtime.mjs` pass on the Rolldown payload under Node 24.                                                                                                                 | pass                         |

Screenshots (AOT app; no home-folder paths or Mac name in them):

|                                      |                                                |
| ------------------------------------ | ---------------------------------------------- |
| Main screen, light (Ivory)           | ![](docs/native/shots-bun/bun-light-main.png)  |
| Main screen, dark (Default)          | ![](docs/native/shots-bun/bun-dark-main.png)   |
| Lesson reply streamed                | ![](docs/native/shots-bun/bun-chat.png)        |
| File + folder chips from the pickers | ![](docs/native/shots-bun/bun-attachments.png) |
| PDF reader sub-agent finished        | ![](docs/native/shots-bun/bun-pdf.png)         |
| Sign-in window (GitHub Copilot)      | ![](docs/native/shots-bun/bun-signin.png)      |

## Not done or not verified

- A complete ChatGPT, Copilot or Grok sign-in (needs the user's accounts);
  ChatGPT's and Grok's Connect flows were not opened on this branch.
- A demo built by the teaching agent end to end (only the self-test demo run).
- Claude Code CLI spawns (`/api/claude-code`): not exercised; no `claude` setup in the test home.
- Dictation, downloads, drag and drop, window drag, `expand-window`: as in PR #9, not verified.
- The full `npm test` suite and the Electron e2e suite were not run; the
  Electron app itself was not started.
- AOT relies on an experimental compiler from a Bun canary. The docs warn
  that a compiler bug can read wrong memory; `--aot-harden` was not tried.
- Developer ID signing, notarization: unchanged from PR #9 (ad hoc only). JIT
  under a hardened runtime would need the JIT entitlements Bun documents; AOT
  runs without a JIT.

## PR

See the PR description for the URL and head SHA.
