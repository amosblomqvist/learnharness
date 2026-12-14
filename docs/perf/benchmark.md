# Startup benchmark

`scripts/bench-startup.mjs` launches the real packaged Electron app several times and prints how long each startup step takes. Use it for before/after numbers when you change startup.

## Build and run

The script builds nothing. Build the app first (Linux; produces `dist/linux-unpacked`):

```sh
npm run build && node scripts/build-server.mjs && npx electron-builder --linux --dir
node scripts/bench-startup.mjs
```

Options:

- `--runs N` — launches per mode (default 5).
- `--mode cold|repeat|both` — default `both`.
- `--app <path>` — executable to launch (default `dist/linux-unpacked/learnharness`). Another build can be measured this way, for example the binary inside a macOS `.app` (`Contents/MacOS/LearnHarness`). Only Linux has been run so far.
- `--out <file>` — full JSON results (default `dist/bench-startup.json`, which is git-ignored).

Each launch uses a throwaway `--user-data-dir` under the OS temp dir and `--remote-debugging-port=0`; the script reads the real port from `DevToolsActivePort` in that directory. The app's profile, data, auth file and logs are isolated in that directory, so your real profile is never touched. The server child inherits the rest of the shell environment (the script only removes `LH_DEV_URL`, which would switch the app to dev mode). After each launch the script SIGKILLs the app's process group (Chromium helpers and the server child), waits until it is gone, and deletes the profile. On Ctrl-C or SIGTERM it does the same for the running launch.

A failed launch (early exit, timeout, changed log format) is recorded with its error and the last output lines, left out of the medians, and the script exits 1 after printing the tables and writing the JSON. A fresh profile must land on the home screen, or the three home API requests never appear and the launch times out.

The app opens a real window on the current desktop session. `--ozone-platform=headless` crashes the app at window creation (segfault), so it is not supported.

## Modes

- `cold` — a fresh profile for every launch: no HTTP cache, no storage.
- `repeat` — one profile reused for all launches. Each launch is listed on its own, because cache effects would show from the later launches.

With `--mode both` the launches alternate (cold 1, repeat 1, cold 2, ...), so drift in thermals or the OS file cache hits both modes alike.

## Columns

All values are milliseconds from the moment the script spawns the app. The table shows each launch and the median.

| Column        | Meaning                                                                                                                                                                                                          |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `serverSpawn` | The shell logs `starting server:` (just before it spawns the Next server).                                                                                                                                       |
| `serverUp`    | The shell logs `server up:` (its readiness poll got an answer).                                                                                                                                                  |
| `navStart`    | The window starts navigating to the server (`performance.timeOrigin`).                                                                                                                                           |
| `htmlEnd`     | The first HTML response has ended.                                                                                                                                                                               |
| `dcl`         | `DOMContentLoaded` event end.                                                                                                                                                                                    |
| `load`        | `load` event end.                                                                                                                                                                                                |
| `dataShown`   | For each of `/api/graph`, `/api/graph/costs` and `/api/chats`, its earliest completed request; `dataShown` is the latest of those three (home screen data).                                                      |
| `rendered`    | When the home screen first renders with its data: the `lh:home-data` performance mark, set once by the graph view (snapshot and costs) or the minimal home (graph, costs and chats). This is what the user sees. |
| `rssMB`       | Sum of RSS of the app process and all its descendants, read after `dataShown`.                                                                                                                                   |

## Method and limits

- Log lines are timed when they arrive on the app's stdout, not from their own timestamps.
- Page timings come from the page's Performance API over CDP (`puppeteer-core`). They are converted with `performance.timeOrigin`, so attaching late loses nothing. Wall clock is used on both sides.
- `dataShown` is when the API responses finish (resource timing `responseEnd`), not when React paints the result. Since the home reads start in `index.html`, responses can finish long before the page uses them; `rendered` is the user-facing number.
- `rssMB` adds RSS per process, so memory shared between Chromium processes counts more than once. Use it to compare runs, not as an absolute figure.
- Runs are sequential on one machine. Other load, the GPU and the compositor change the numbers; compare only runs from the same machine in the same state.
- The CDP port and the 100 ms poller are attached during measurement, so they add a little observer overhead.
- The window is shown on screen, so compositor cost is included. The server child shares the app's environment, so it still reads `HOME`.
- `repeat` reuses the profile directory only. The OS file cache is warm for every launch after the first in both modes; with `--mode both` the interleaving spreads that effect over both.

## Baseline

Date 2026-12-04, commit `a762701` (measured with the interleaved, 100 ms-poll version of the script). Linux, AMD Ryzen 5 PRO 4650GE (12 threads), Node 22.23.3 (runs the script), Electron 44.9.3, Wayland session. 5 launches per mode, median of each column, milliseconds.

| Mode   | serverSpawn | serverUp | navStart | htmlEnd | dcl  | load | dataShown | rssMB |
| ------ | ----------- | -------- | -------- | ------- | ---- | ---- | --------- | ----- |
| cold   | 261         | 1620     | 1706     | 1750    | 1815 | 2138 | 2402      | 1037  |
| repeat | 269         | 1654     | 1725     | 1768    | 1832 | 2154 | 2417      | 1020  |

The five `repeat` launches (`dataShown`: 2469, 2395, 2417, 2363, 2464) show no cache effect. This is expected today: the shell picks a new random port on every launch (`freePort()` in `electron/main.cjs`), so the page origin changes and Chromium's HTTP cache and V8 code cache never match a previous launch. The `repeat` rows should improve once the origin is stable. Reading the table: about 1.4 s passes between `serverSpawn` and `serverUp`, then about 0.7 s more until the home data is shown.

## Results log

Same machine and setup as the baseline. Each row runs the old and the new build back to back, 5 launches per mode. "Launches 3–5" is the median `dataShown` of the `repeat` launches after the V8 code cache has had two earlier loads to fill.

| Change                                                                                        | cold `dataShown` before → after | repeat `dataShown` before → after | repeat launches 3–5 before → after |
| --------------------------------------------------------------------------------------------- | ------------------------------- | --------------------------------- | ---------------------------------- |
| Stable port 43127 (`SERVER_PORT` in `electron/main.cjs`)                                      | 2435 → 2425                     | 2427 → 2244                       | 2416 → 2200 (−216 ms, −9%)         |
| Next.js → Hono server + Vite SPA (8 launches per mode)                                        | 2764 → 1544 (−1220 ms, −44%)    | 2583 → 1550 (−1033 ms, −40%)      | —                                  |
| Server bundle esbuild → Rolldown with route chunks (8 launches per mode)                      | 1513 → 1450 (−63 ms, −4%)       | 1492 → 1417 (−75 ms, −5%)         | —                                  |
| Claude Code stream loads on first use, not at server start (16 launches per mode, two rounds) | 1475 → 1427 (−48 ms, −3%)       | 1457 → 1429 (−28 ms, −2%)         | —                                  |

Stable port: the page `load` of `repeat` launches 3–5 drops from about 2170 ms to about 1955 ms. Launch 2 shows no gain yet. `serverUp` does not change, so the 1.4 s server start is still the largest cost.

Hono + Vite SPA: `serverUp` drops from 1827 ms to 943 ms, page `load` from about 2400/2170 ms (cold/repeat) to about 1340 ms, RSS from about 1040 MB to about 960 MB, and `dist/linux-unpacked` from 497 MB to 444 MB. The machine was loaded during this run (load average up to 18), so single launches on both sides were outliers; an earlier 5-launch run on a quieter machine gave the same picture (2736 → 1675 cold, 2530 → 1662 repeat). Unlike Next, the SPA's `repeat` launches are no faster than `cold`; why the code cache gives no gain there is not yet investigated.

Rolldown with route chunks: `serverUp` drops from 913 ms to 738 ms (cold) and from 912 ms to 704 ms (repeat), and page `load` from about 1300 ms to about 1100 ms. The server entry is 79 KB instead of 4.84 MB, with 67 chunks that load on first use; all server JavaScript is 3.69 MB instead of 4.84 MB. Most of the boot saving moves to the first API calls, which now load their route chunks: the gap from `load` to `dataShown` grows from about 200 ms to about 345 ms. Machine quiet (load average about 2).

Claude Code stream on first use: `src/agent/models.ts` imported the Claude Code stream statically, and with it the MCP SDK, ajv and zod, so the chunk the server loads before it listens was 899 KB. It is now 51 KB. The server starts listening about 25 ms sooner (timed inside the server: about 320 → 296 ms), RSS drops about 7 MB. ajv is CommonJS, which Rolldown runs only when first required, so it was never the cost. Most of the remaining 147 ms catalog import is pi-ai's provider catalog and zod.

## Halve mission (2026-12-04)

Per-change stages, each a packaged Linux app built from the same `node_modules`. Every stage carries the same `lh:home-data` marker. Fresh default profile (graph view home). Two rounds in opposite order, 8 launches per mode each, pooled to 16, load average under 4. Medians in ms; single-stage differences under about 30 ms are noise.

| Stage                                                                       | cold `rendered` | repeat `rendered` | cold `dataShown` | repeat `dataShown` | cold `serverUp` | cold `htmlEnd` |
| --------------------------------------------------------------------------- | --------------- | ----------------- | ---------------- | ------------------ | --------------- | -------------- |
| S0 `perf` (26d5da2)                                                         | 1525            | 1517              | 1430             | 1425               | 703             | 786            |
| S1 dead-code cuts + e2e safety net                                          | 1535            | 1522              | 1447             | 1438               | 702             | 794            |
| S2 Electron serves the SPA from disk while the server boots; `/api` proxied | 1141 (−394)     | 1113 (−409)       | 1057             | 1036               | 728             | 414            |
| S3 plugin package files read without re-walking each path                   | 1105 (−37)      | 1094 (−19)        | 1025             | 1027               | 639             | 409            |
| S4 home route modules loaded right after listen                             | 1023 (−82)      | 994 (−100)        | 933              | 911                | 636             | 410            |
| S5 home reads start in `index.html`                                         | 1014 (−9)       | 1007 (+13)        | 813              | 810                | 634             | 409            |
| S6 server spawned before Electron is ready                                  | 969 (−45)       | 973 (−34)         | 746              | 739                | 558             | 403            |
| S7 server spawned before the main-side setup                                | 962 (−7)        | 975 (+1)          | 672              | 659                | 498             | 398            |
| S8 review fixes (proxy leaks, timeouts, Host check, stale early reads)      | 935 (−27)       | 1007 (+33)        | 679              | 669                | 497             | 410            |
| S9 graph view and sidebar use the early reads                               | **894 (−41)**   | **902 (−106)**    | 672              | 679                | 498             | 405            |
| **S0 → S9**                                                                 | **−631 (−41%)** | **−616 (−41%)**   | **−758 (−53%)**  | **−746 (−52%)**    | −205            | −381           |

RSS stays at about 950–980 MB and the app size within 0.04% at every stage. S5 moves `dataShown` a lot but `rendered` hardly, because the default graph-view home did not use the early reads until S9. Tried and dropped: Node compile cache for the server (cold launches slower: `serverUp` 485 → 639 ms), creating the window earlier (no gain), listening before server start-up (no gain: start-up is CPU-bound on one thread).
