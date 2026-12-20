# Native macOS shell (no Electron)

An additional macOS target for LearnHarness: a Cocoa app with one `WKWebView`,
in the style of [N3 Code](https://github.com/jasonkneen/n3code). The Electron
build stays as it is and is still the Windows and Linux target.

```sh
npm ci && npm run plugins:setup   # once per checkout
npm run native:mac                # web client + server payload + LearnHarness.app
open dist-native/LearnHarness.app
```

`npm run native:mac -- --skip-web` reuses an existing `dist-server/standalone`.
Requirements: Apple Silicon, macOS 14 or later, Xcode command line tools
(`clang`, `strip`, `codesign`). The first build downloads Bun (pinned versions
and SHA-256 in `scripts/build-native-macos.mjs`) into `.cache/native-bun/`.

The server runs on **Bun**, not Node: `bun build --compile` puts the host, the
server, the image workers and every npm dependency (N-API addons and Photon's
WASM too) into one executable, `Contents/MacOS/lh-server`. The app has no Node
binary and no `node_modules`. The Electron build (Windows, Linux) still runs
the same server on Node. The default build compiles ahead of time with
`bun compile` (experimental, so the build pins one Bun canary from npm);
`npm run native:mac -- --jit` uses `bun build --compile` on stable Bun.
MISSION.md compares both.

## Why not `scriptc` and libnode

N3 Code links its Cocoa shell against a static core that Vercel's `scriptc`
compiles from TypeScript, and starts its server through a launcher that
`dlopen`s an embedded `libnode`. For LearnHarness that buys little:

- The shell logic that is not Cocoa (ChatGPT and subscription sign-in,
  startup messages, the app origin proxy) already exists as pure-Node CommonJS
  in `electron/`. Running it in Node reuses it unchanged; porting it to
  `scriptc` would fork it.
- Official Node.js releases ship no `libnode`. A `libnode` build means
  building Node from source for every upgrade.
- `scriptc` is not installed on the build Mac and is not needed by anything else.

So the shell is plain Objective-C (`native/macos/main.m`, about 1,150 lines).
The JavaScript half was first the official `node` binary plus the Electron
server payload (284 MB app); it is now one Bun executable (see below).

## Architecture

```
LearnHarness.app/Contents
├── MacOS/LearnHarness        Cocoa: window, menus, WKWebView, dialogs, sign-in windows
├── MacOS/lh-server           Bun executable (native/bun/main.mjs): host + server + workers + deps
└── Resources
    ├── bridge.js             window.lh, injected at document start (main frame only)
    └── server/               files the server reads: dist-client, prompts, core-plugins,
                              plugin-authoring, scripts/plugin-loader.cjs, vendor/pdfjs-dist fonts
```

Processes: the app, `lh-server` as the host (`native/host.cjs` with the
unchanged `electron/{chatgpt,subscriptions,front,startup-messages,…}.cjs`
bundled in), `lh-server` again as the server (`LH_NATIVE_ROLE=server`,
`src/http/server.ts` on `Bun.serve`), and WebKit's own XPC helpers
(WebContent, Networking, GPU). The app and the host talk over one Unix socket
on fd 3 (newline-delimited JSON). The host talks to the server over inherited
IPC, exactly as Electron's main process does. If the app dies, the socket
closes and the host stops the server and exits.

### What the Bun executable needs

- `LH_APP_ROOT` (set by the app) replaces `config.ts`'s `ROOT`: in the
  executable `import.meta.url` is `/$bunfs/…`, so files on disk are found from
  `Resources/server`.
- The two image workers are extra entry points; `lib/bun-standalone.ts` gives
  `new Worker()` their embedded names (`./native/bun/*-worker.mjs`).
- Bun bakes `__dirname` in at build time, so Photon would read its WASM from
  the build checkout. `native/bun/photon-wasm.mjs` embeds the file and
  `photon.mjs` redirects that one read.
- pdfjs finds `@napi-rs/canvas` and its fake worker through runtime `require`
  and `import()`; `loadPdfjs` (pdf-ops.ts) loads both with literal imports and
  gives pdfjs a canvas factory.
- pi-ai's OAuth flows and Bedrock client are variable imports;
  `native/bun/main.mjs` registers pi-ai's literal-import loaders.
- Bun's `net.Socket` cannot adopt an fd, so the host reads fd 3 with a stream
  and writes it with `fs.writeSync`.
- `electron` is external: `headless.ts` must not bundle the npm package, which
  downloads Electron and re-runs `process.execPath`.
- Plugin backends (`core-plugins/*/backend.cjs`, the user's plugins) still load
  from disk at run time.
- `LH_NATIVE_ROLE=selftest lh-server` checks the workers, the addons, pdfjs and
  (with `LH_SELFTEST_BROWSER=1`) a demo in the system Chrome. The build runs it.

### Desktop API capability

Electron adds the `x-learnharness-desktop` header to every `/api` request from
the trusted window in the browser process. WKWebView has no per-request hook.
The native shell sets a per-launch `HttpOnly; SameSite=Strict` cookie for the
app origin before the first load; the front proxy in the host drops any
header the page sent, and swaps a valid cookie (with `Sec-Fetch-Site` absent
or `same-origin`) for the server's secret header. The server is unchanged. A
page in another browser has no cookie and gets the same refusal as before.

### `window.lh`

`native/macos/bridge.js` exposes the same API as `electron/preload.cjs`. Calls
go to one `WKScriptMessageHandlerWithReply`; the app accepts them only from
the main frame of the app window at the exact app origin (Electron's
`trustedSender`). Events (`lh:zoom`, `lh:chatgpt:changed`, …) come back through
`evaluateJavaScript`.

Two Chromium-only renderer features have stand-ins:

- `getPathForFile(file)`: WebKit gives the page no paths. The app reports the
  paths of the files it hands to the page (open panel, drag and drop) before
  the page receives them; `getPathForFile` looks a `File` up by name and size.
- `-webkit-app-region: drag`: a mouse-down on an `.lh-drag` band that is not
  on a control asks the app to drag the window (`performWindowDragWithEvent`);
  a double click zooms or minimizes per the system setting.

The SPA detects the native shell by its user agent (`LearnHarnessNative`), next
to `Electron` (`components/sidebar.tsx`), so the desktop chrome CSS applies.

## Story voice

`Contents/Resources/server/voice/` holds the program that speaks stories: `lh-voice`
(`native/voice/lh-voice.cpp`, one small C++ file), the speech engine and word-timing
libraries from [pocket-reader](https://github.com/sargon17/pocket-reader) (pinned commit),
and `licenses/` (about 41 MB). It holds no models. The app downloads those (five speech
models, `michael.kv`, the word-timing model) into the data folder, and the server starts
`lh-voice --models <that folder>`. Protocol: one JSON line in, one out (`MISSION.md`).

`node scripts/build-story-voice.mjs` makes the folder in `.cache/story-voice`. The first run
builds the engine and aligner from source (about 4 minutes); later runs are instant until
the script, `lh-voice.cpp` or the pinned commit changes. `npm run native:mac` runs it, copies
the folder into the app, signs each file, and checks that the signed program runs. On
Linux the same script builds a CPU copy for development.

The main window's web view may play sound without a click
(`mediaTypesRequiringUserActionForPlayback = None`): the tutor starts stories. The
sign-in window is unchanged.

## Differences from the Electron shell

- **Updates are not wired.** `getUpdateState()` reports `disabled`, so
  Settings → General shows the version and release-notes link without the
  Check button, and "Check for Updates…" opens Settings → General only. Sparkle needs a signed appcast feed and EdDSA keys that the release
  pipeline does not make yet; electron-updater's `latest-mac.yml` + zip feed
  cannot drive it.
- **Demo browser service.** Electron serves demos with its own Chromium
  (`--browser-service`). There is no Chromium in the native app, so the server
  uses its existing fallback: system Chrome or `CHROME_PATH`.
- **Runtime.** Bun, not Node 24. The server code is the same; under Bun it
  listens with `Bun.serve` (`src/http/bun-serve.ts`) instead of
  `@hono/node-server`.
- **Separate identity.** Bundle id `com.learnharness.native`, data in
  `~/Library/Application Support/LearnHarness-Native`, app origin
  `http://127.0.0.1:43128`. The Electron app (43127, `LearnHarness`) can run
  beside it. Set `LH_USER_DATA` to use another data folder.
- **Signing.** Ad hoc only; no Developer ID signature, notarization or DMG yet.
- **Icon.** `build/icon.icns`; the layered Liquid Glass `Assets.car` that
  `electron-builder` compiles with `actool` is not made.
- **DevTools.** The web view is inspectable: Safari → Develop → LearnHarness.
- **Dev mode.** The host supports `LH_DEV_URL` (no server, web subscription
  transport), but there is no `npm run` entry for a native dev shell.

## Logs

`~/Library/Application Support/LearnHarness-Native/logs/main.log` (app) and
`host.log` (host and server output).

## Measuring

`native/bench/measure.py` compares an Electron build and the native build of
the same commit (bundle size, RSS of all app processes, launch time). See the
docstring and `MISSION.md` in the repository root.
