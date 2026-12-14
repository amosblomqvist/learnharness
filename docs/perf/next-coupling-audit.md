# Next.js coupling audit

Repository: `amosblomqvist/learnharness` at `a762701` (main, 2026-12-04). Read-only audit; no source file was changed.
Question: how tightly is the app bound to Next.js 16, and is a move to a Vite / TanStack Router SPA (or TanStack Start) with the agent backend in Electron main/IPC worth it?

**Short answer.** The coupling is **shallow and concentrated**. Next.js is used as (a) a file-system router for 6 pages, (b) an HTTP router for 47 thin route handlers that already use plain Web `Request`/`Response`, and (c) a server bundler/tracer for the standalone build. There are no server actions, no `next/image`, no `next/headers`, no caching APIs. The expensive part of a migration is not the UI; it is replacing Next's output-file tracing in the build, and — only if you choose IPC — rewriting the transport.

All counts below exclude `node_modules`, `.next` and `dist`, and were re-checked with `git grep` / `git ls-files`.

---

## 1. Inventory of Next-specific surface

### 1.1 `app/` routes

`app/` holds 54 files: 6 pages/layouts, 47 route handlers, `globals.css`. No `loading`, `error`, `not-found`, `template`, `default`, or metadata files (icon, sitemap, opengraph).

| File                                       | Route                        | Kind                             | Next features used                                                                                                                                                            |
| ------------------------------------------ | ---------------------------- | -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app/layout.tsx`                           | root                         | async server component, 57 lines | `next/font/google` (`:2`, `:16-17`), `connection()` from `next/server` (`:3`, `:29`), `export const metadata` (`:19-22`), reads theme from disk via `readThemeBoot()` (`:30`) |
| `app/page.tsx`                             | `/`                          | server component                 | `dynamic = "force-dynamic"` (`:8`); reads settings record from disk                                                                                                           |
| `app/chat/new/page.tsx`                    | `/chat/new`                  | async server component           | `force-dynamic` (`:5`); `searchParams.mode`; reads settings                                                                                                                   |
| `app/chat/[id]/page.tsx`                   | `/chat/:id`                  | async server component           | `force-dynamic` (`:6`); `notFound()` (`:17`); `searchParams.prompt`; reads chat, settings, turn state (`:16-38`)                                                              |
| `app/plugins/[pluginId]/[viewId]/page.tsx` | `/plugins/:pluginId/:viewId` | async server component, 6 lines  | only awaits `params`                                                                                                                                                          |
| `app/settings/page.tsx`                    | `/settings`                  | server component                 | only `redirect("/chat/new")` (`:10`)                                                                                                                                          |

Route handlers: **47** `route.ts` files under `app/api/`, **1,686 lines total** (avg ~36, median ~24). Full list with methods and callers is in §2.4.

- 29 route handlers (plus 3 pages) export `dynamic = "force-dynamic"`; 7 export `runtime = "nodejs"` (plugins, plugin assets/call/documents, subscriptions). No `revalidate`, `maxDuration`, `generateStaticParams`, `generateMetadata`.
- 20 handlers read `params` as a `Promise` (Next 15+ convention).
- **0** handlers import `next/server`; all use the standard `Request`/`Response` globals.

### 1.2 Server vs client components

- **146** files carry `"use client"`, all under `components/` (196 tracked files there).
- Server components are only the 6 `app/` page/layout files. Four of them read data at render time, all in-process from disk via the `@/src/server` barrel (never over HTTP):
  - `app/layout.tsx:30` — `readThemeBoot()` → theme class + CSS variables server-rendered to avoid a wrong-theme first frame (comment `:25-28`).
  - `app/page.tsx` — `readSettingsRecord()` → `initialConfigured`, `rendering`.
  - `app/chat/new/page.tsx` — `readSettingsRecord()`.
  - `app/chat/[id]/page.tsx:16-38` — `getChat`, `turnFailure`, `isTurnRunning`, `compactionInFlight`, passes full `chat.messages` as `initialMessages`.
- No client component imports `src/server`, `src/store` or `src/agent` (`git grep "@/src/server" -- components` → 0 hits). The `server-only` package is unused. Client imports of `@earendil-works/pi-*` are `import type` only (e.g. `components/model-picker.tsx:5`).

### 1.3 Server actions

**None.** `git grep "use server"` → 0 files. No `"use cache"`.

### 1.4 `proxy.ts` and `instrumentation.ts`

- `proxy.ts` (23 lines; Next 16's renamed middleware): `proxy(request: NextRequest)` calls `apiRequestRefusal()` from `src/server/desktop-access.ts:59` and returns `NextResponse.json(..., {status: 403})` or `NextResponse.next()` (`proxy.ts:8-17`). Matcher `["/api", "/api/((?!plugins/[^/]+/documents/markdown/?$).*)"]` (`:22`); the streamed documents route re-checks inside its handler to avoid Proxy body cloning. **The policy itself is framework-free**; only the 10-line wrapper is Next.
- `instrumentation.ts` (11 lines): `register()` runs on `NEXT_RUNTIME === "nodejs"` (`:4`), calls `initializeModelCatalog()` and `initializePlugins()` (`:5-9`). A one-call startup hook in any other server.

### 1.5 `next/*` imports

| Module                                                                                            | Files           | Where                                                                                                                                                                              |
| ------------------------------------------------------------------------------------------------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `next/navigation`                                                                                 | 9               | `app/chat/[id]/page.tsx`, `app/settings/page.tsx`, `components/{chat,home,keyboard-shortcuts,new-session,plugin-view,plugins,sidebar}.tsx`                                         |
| `next/link`                                                                                       | 3               | `components/graph-view.tsx`, `components/plugin-view.tsx`, `components/sidebar.tsx`                                                                                                |
| `next/server`                                                                                     | 2 app + 4 tests | `app/layout.tsx` (`connection`), `proxy.ts` (`NextRequest`, `NextResponse`); tests: `browser-api-access`, `desktop-api`, `plugin-document-browser-access`, `plugin-document-proxy` |
| `next/font/google`                                                                                | 1               | `app/layout.tsx:2` (JetBrains Mono, Source Sans 3)                                                                                                                                 |
| `next/image`, `next/headers`, `next/cache`, `next/dynamic`, `next/script`, `next/head`, `next/og` | 0               | —                                                                                                                                                                                  |
| `next-themes`                                                                                     | 0               | declared in `package.json` but never imported                                                                                                                                      |

Hooks used from `next/navigation`: `useRouter` (only `.push`), `usePathname`, plus server-side `redirect` and `notFound`. **No** `useSearchParams`, `useParams`, `router.replace/back/refresh`. Search params (`?mode=practice`, `?prompt=`) are read only by server components, so an SPA needs a client reader for them.

### 1.6 `next.config.ts` (127 lines)

| Option                                | Line       | Purpose                                                                                                                                                                                                                                               | SPA equivalent                 |
| ------------------------------------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `env`                                 | `:9`       | `LH_VERSION`, `LH_HOMEPAGE` → `process.env.LH_*` in `components/settings/update-settings.tsx`, `plugins-section.tsx`                                                                                                                                  | Vite `define`                  |
| `experimental.proxyClientMaxBodySize` | `:13`      | body size for notes import through Proxy                                                                                                                                                                                                              | server body limit              |
| `output: "standalone"`                | `:19`      | produces `.next/standalone/server.js` that Electron spawns                                                                                                                                                                                            | own server bundle              |
| `outputFileTracingExcludes`           | `:52-61`   | keep `data/`, `auth.json`, `*-credentials.json*`, `.env*` out of the bundle                                                                                                                                                                           | build allow-list               |
| `outputFileTracingIncludes`           | `:73-113`  | ~15 globs the tracer misses: `@puppeteer/browsers` data, `pdfjs-dist` legacy + fonts, `@napi-rs/canvas-*`, `@resvg/resvg-js-*`, photon, pi-ai provider/OAuth data, `gcp-metadata`/`json-bigint`/`bignumber.js`, prompt `.md`, image-processing `.mjs` | **must be re-encoded by hand** |
| `serverExternalPackages`              | `:117-124` | pi-ai, pi-agent-core, pdfjs-dist, @napi-rs/canvas, photon-node, resvg-js stay unbundled                                                                                                                                                               | bundler `external` list        |

Not used: `headers`, `rewrites`, `redirects`, `images`, `basePath`, custom `webpack`/`turbopack`.

### 1.7 Other coupling

- Tooling: `tsconfig.json:32` (`next` TS plugin), `:38-42` (`next-env.d.ts`, `.next/types`); `eslint.config.mjs:2,32,37` (`@next/eslint-plugin-next` recommended rules).
- CSS: `app/globals.css:313` `@source "../node_modules/streamdown/dist/*.js"` — Tailwind v4, portable to `@tailwindcss/vite`.
- Tests bound to Next internals: **13** test files import `next/dist/...` (router contexts `AppRouterContext`/`PathnameContext` in 11 of them for mocks, `body-streams` in `plugin-document-proxy`, `collect-build-traces` and `picomatch` in `provider-tracing`), e.g. `tests/helpers/plugin-chrome.tsx`, `tests/provider-tracing.test.ts:9-10`. Two tests use `unstable_doesMiddlewareMatch` from `next/experimental/testing/server` (`tests/desktop-api.test.ts:6`, `tests/plugin-document-proxy.test.ts:8`). `tests/render-layout.test.tsx` renders `app/layout.tsx`.
- Electron: `electron/startup-messages.cjs:120-121` special-cases "Next.js hydration replaces history at the same URL".

---

## 2. How the server is built, shipped, started and called

### 2.1 Build

- `package.json:16` `dev` = plugin builds + `next dev -H localhost`; `:27` `desktop:dist` = `rm -rf` → `npm run build` (`next build`) → `smoke-provider-runtime.mjs` → `build-server.mjs` → `smoke-server.mjs` → `electron-builder --mac --arm64`.
- `scripts/build-server.mjs` (152 lines) post-processes `.next/standalone`: requires `server.js` (`:27-30`); copies `.next/static` and `public/` in (`:32-42`); refuses to ship `data/`, `auth.json`, credentials, `.env` (`:44-64`); copies `scripts/plugin-loader.cjs` (plugins load in native Node outside Next's module graph, `:70`) and `core-plugins/` (`:71-80`); builds plugin authoring kit (`:84`); prunes `plugins/`, `dist/`, `node_modules/electron` (`:94-100`); rejects nested symlinks for Windows installers (`:102-135`); asserts required files (`:137-151`). No native-module rebuild — native deps ride on the tracing config.
- `scripts/smoke-server.mjs` (228 lines) spawns `server.js` like main does (`ELECTRON_RUN_AS_NODE=1`, `HOSTNAME=127.0.0.1`, free port), waits for `GET /` 200, probes `/api/graph`, `/api/models`, `/api/settings`, `/api/plugins` (`:51`, `:191-195`), then verifies core plugins.
- `scripts/after-pack.cjs` only swaps the macOS icon — unrelated to Next.

### 2.2 Packaging (`electron-builder.yml`)

- `files` (`:29-85`): only `electron/**`, `package.json`, `electron-updater` tree, `jose`. The asar is shell-only (comments note the earlier asar was 502 MB with Next inside).
- `extraResources` (`:86-101`): `from: .next`, filter `standalone/**/*` → `Resources/server/standalone/` (the `from: .next` trick at `:90-97` dodges electron-builder dropping `node_modules`/`.next` from a copy root). No `asarUnpack`.
- `mac.extraResources`: `electron/server-title-guard.cjs` outside the asar.

### 2.3 Main-process bootstrap

- The server is a **child process**, not in-process: `startServer()` `electron/main.cjs:214-260` does `spawn(process.execPath, [serverEntry()])` with `ELECTRON_RUN_AS_NODE=1`, `PORT`, `HOSTNAME=127.0.0.1`, `LH_DATA_DIR`, `LH_AUTH_FILE`, `LH_DESKTOP_SERVER=1`, `LH_DESKTOP_API_SECRET`, and stdio `["ignore","pipe","pipe","ipc"]`. `serverEntry()` = `Resources/server/standalone/server.js` (`:73-77`).
- Port from `freePort()` (`:174`), readiness via `waitUntilUp()` polling (`:263`).
- Auth: a 32-byte random secret (`main.cjs` `randomBytes`, prod only). `session.webRequest.onBeforeSendHeaders` + `electron/desktop-api.cjs:7-24` inject `x-learnharness-desktop` only for `/api` requests from a trusted main frame on the owned origin; `proxy.ts` + `src/server/desktop-access.ts:24` (`timingSafeEqual`) verify it.
- Window: `BrowserWindow` with `contextIsolation`, `sandbox`, no `nodeIntegration`, preload (`:346-352`), then `win.loadURL("http://127.0.0.1:<port>")` (`:407`). Navigation pinned to origin.
- Dev: `LH_DEV_URL` (`:129`) → no spawn, no secret; window loads `next dev` with HMR; `electron/dev-server-readiness.cjs` waits for it.
- Next-specific pieces in main: the standalone `server.js` path and its `PORT`/`HOSTNAME` env contract, `server-title-guard.cjs` (exists only because Next sets `process.title`, see its header comment), and the hydration special-case in `startup-messages.cjs`. Everything else (free port, readiness, origin pinning, header injection) is framework-agnostic.

### 2.4 IPC vs HTTP

**IPC (renderer ↔ main)** covers only desktop-shell concerns — 9 `ipcMain.handle` + 3 `ipcMain.on` channels in `electron/main.cjs` (ChatGPT/subscription login control, attachment folder picker, updater, zoom, appearance, window expand, startup message), exposed as one `window.lh` object in `electron/preload.cjs`.

**Main ↔ server** uses the Node child `ipc` stdio channel for credential leases (`lh:chatgpt`, `lh:subscriptions`: `electron/chatgpt-ipc.cjs`, `src/agent/chatgpt-bridge.ts`, `src/agent/subscription-bridge.ts`) so OAuth tokens never touch HTTP or the renderer.

**All app data goes over HTTP** to `/api/*`. **The renderer calls all 47 route handlers**; none are dead, none are server-to-server only:

- 44 via `fetch`/`EventSource` from ~35 files (33–36 depending on how comments are counted) under `components/` + `lib/` (e.g. `components/session-core.ts`, `sidebar.tsx`, `graph-view.tsx`, `plugin-manager.ts`, `settings/*`).
- 3 by other means: `/api/chats/[id]/markdown` (anchor `href`, `sidebar.tsx`), `/api/plugins/[id]/assets/[...file]` (ESM `import(url)` via `public/plugin-loader.js:3`), `/api/subscriptions/browser` (navigated tab / main-process POST from `electron/web-subscription-browser.cjs`).
- **6 streaming endpoints**: `POST /api/chat` (SSE, `src/server/pi/ui-stream.ts`), `GET /api/chats/[id]/stream` (SSE, `src/server/turn-runs.ts`), `GET /api/events` (SSE, `src/server/events-stream.ts`), side-chat `POST` and `GET .../side-chats/[threadId]` (`ReadableStream`, `src/server/side-chat.ts`), plugin `documents/markdown` (streamed request body).

---

## 3. Server-only vs UI-only

| Area          | Files (approx.)        | Class          | Notes                                                                                                                                                                                                                                     |
| ------------- | ---------------------- | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/agent/`  | 71 `.ts` (105 tracked) | server-only    | pi-ai / pi-agent-core, Claude Code CLI spawn (`claude-code/`), MCP SDK (`claude-code/tool-bridge.ts`), fs tools, `tools/safe-fetch.ts` (undici), puppeteer-core + resvg (`subagents/headless.ts`), photon (`image-processing/photon.mjs`) |
| `src/server/` | 49                     | server-only    | composition, chat-handler, turn-runs, jobs, plugin host (spawns `scripts/plugin-loader.cjs` sidecar), events stream; `index.ts` barrel                                                                                                    |
| `src/store/`  | 14                     | server-only    | JSON/JSONL files via `node:fs`; graph at `<LH_DATA_DIR>/graph/*.jsonl` + JSON sidecars (`config.ts`), chats in `chats/`. No database                                                                                                      |
| `src/core/`   | 78                     | shared         | contracts, projections, layout (`layout.ts` uses d3-force); a few Node-bound modules kept out of the browser barrel                                                                                                                       |
| `components/` | 196                    | UI-only        | 146 `"use client"`; no server imports                                                                                                                                                                                                     |
| `app/api/**`  | 47                     | thin transport | import only from `@/src/server`; largest is `chats/[id]/route.ts` (124 lines)                                                                                                                                                             |
| `plugins/*`   | 5 packages             | mixed          | server entries run in the sidecar; UI bundles served as assets                                                                                                                                                                            |
| `electron/`   | 15 `.cjs`              | main process   | already owns credentials, updater, windows                                                                                                                                                                                                |

**No module under `src/`, `lib/` or `plugins/` imports any `next/*` API**; in `components/` only `next/navigation` (7 files) and `next/link` (3 files) appear. The ~212 server-side modules are plain TypeScript that would run unchanged under any Node host (a different HTTP server, a `utilityProcess`, or main). `docs/architecture.md` already describes `app/` as "Pages and HTTP transport".

---

## 4. Migration effort (files touched)

Two target shapes give very different numbers. "SPA + HTTP" keeps today's child-process server but swaps Next for a small router (Hono / `node:http`); "SPA + IPC" moves the backend behind Electron IPC as the question proposes.

| Bucket                | SPA + HTTP sidecar               | SPA + IPC backend                   | What changes                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --------------------- | -------------------------------- | ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Routing**           | ~18                              | ~18                                 | 6 `app/` pages/layout → route defs + `index.html`/entry (~4 new); 8 component files using `next/navigation`/`next/link`; client reader for `mode`/`prompt` search params; 13 tests importing `next/dist`                                                                                                                                                                                                                                                                      |
| **Data loading**      | ~8                               | ~8                                  | 4 render-time reads + theme boot become fetches. `GET /api/chats/[id]` already returns `turnInFlight`/`turnError`/`compacting` (`app/api/chats/[id]/route.ts:46-49`); settings exist at `/api/settings`. Theme boot needs a new endpoint or an inline bootstrap script to avoid a wrong-theme flash (`app/layout.tsx:25-30`); `Chat`/`Home`/`NewSession` gain loading states                                                                                                  |
| **API routes**        | ~5 (+47 trivial)                 | ~90                                 | HTTP: one router table mapping the 47 existing `GET/POST/...` exports (they already take `Request`, return `Response`), a `params` adapter, `proxy.ts` → middleware, `instrumentation.ts` → startup call; drop `dynamic`/`runtime` exports optionally. IPC: 47 handlers re-expressed as IPC endpoints, 6 streams re-built over `MessagePort`, ~35 client call-site files rewritten, preload surface grown, auth model redone, plugin asset loading moved to a custom protocol |
| **Build / packaging** | ~12                              | ~14                                 | `next.config.ts` → bundler config (esbuild/tsup server + Vite client) re-encoding the externals and the ~15 trace-include globs; `build-server.mjs`, `smoke-server.mjs`, `electron-builder.yml`, `electron/main.cjs` (entry/env), `server-title-guard.cjs` (probably delete), `dev-server-readiness.cjs`, `package.json` scripts, `tsconfig.json`, `eslint.config.mjs`, `globals.css` (`@source`, fonts), `tests/provider-tracing.test.ts`                                    |
| **Total**             | **~45 files, mostly mechanical** | **~130 files, much of it redesign** |                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

### Blockers and risks

No hard blocker for a SPA. Material risks:

1. **Browser-only mode is a supported product mode** (`docs/development.md:37`, `:57`; `src/server/desktop-access.ts:6`): `npm run dev` / `npm start` serve the full app at `localhost:3000` with a host allow-list. An IPC-only backend removes it. **This is the main argument against the IPC shape.**
2. **Output-file tracing is load-bearing.** `next.config.ts:73-113` encodes runtime files the tracer cannot see (native binaries, pdfjs fonts, provider OAuth data). A new bundler must reproduce this exactly, or packaged builds fail at runtime only. `smoke-server.mjs` is the safety net and must be ported first.
3. **Running the agent in Electron main** (not a `utilityProcess`/child) would put CPU-heavy work (photon, resvg, pdfjs, compaction) on the thread that drives all windows. Today's child-process isolation is a feature.
4. **6 streaming endpoints** — trivial over HTTP, real work over IPC (backpressure, replay-on-attach semantics in `turn-runs.ts`/`events-stream.ts`).
5. **Plugin contract.** Plugin UIs load ESM from `/api/plugins/[id]/assets/...` and call `/api/plugins/[id]/call`; plugin docs reference HTTP paths (`docs/plugin-api/contracts-models.md:245`, `docs/plugin-api/events.md:228`). An IPC move changes a published plugin surface.
6. **Theme first frame** loses SSR; needs an inline boot script.

**TanStack Start** would keep an HTTP server and SSR, so it trades one server framework for a younger one with the same build/tracing problem and little gain over "SPA + HTTP".

---

## 5. Dependency overlap

All five families are really imported (not only declared):

| Package                                                                    | Imported in                                                                                                                          | Side   |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------ |
| `radix-ui`                                                                 | `components/ui/{button-group,collapsible,button,separator,tooltip}.tsx`                                                              | client |
| `@radix-ui/react-focus-scope`                                              | `components/host-dialog.tsx:8`                                                                                                       | client |
| `@radix-ui/react-popper`, `react-presence`, `react-use-controllable-state` | `components/ui/tooltip.tsx:5-7`                                                                                                      | client |
| `streamdown`                                                               | `components/md-blocks.tsx:38`, `question-preview.tsx:4`, `ai-elements/message.tsx:37`, `ai-elements/reasoning.tsx:25` (+3 type-only) | client |
| `@streamdown/math` / `cjk` / `code`                                        | `components/transcript-math.ts:1`, `ai-elements/message.tsx:16-17`                                                                   | client |
| `d3-force`                                                                 | `src/core/layout.ts:34` (value), `components/graph-canvas.ts:56` (type)                                                              | shared |
| `d3-selection`, `d3-zoom`                                                  | `components/graph-canvas.ts:54-55`                                                                                                   | client |
| `d3-shape`, `dagre-d3-es`                                                  | `components/plan-layout.ts:35-39`                                                                                                    | client |
| `undici`                                                                   | `src/agent/tools/safe-fetch.ts:2` (`Agent`, `buildConnector`, `fetch`) — direct dep `package.json:83`, also transitive               | server |
| `puppeteer-core`                                                           | `src/agent/subagents/headless.ts` (dynamic import) + smoke scripts/tests                                                             | server |

All UI libraries are framework-neutral React and move to Vite as-is (streamdown needs the Tailwind `@source` line kept). `undici` and `puppeteer-core` are server-only and unaffected by the UI choice.

Side finding: 8 declared dependencies have no import anywhere in source, scripts or tests — `@rive-app/react-webgl2`, `@xyflow/react`, `cmdk`, `embla-carousel-react`, `media-chrome`, `nanoid`, `next-themes`, `tokenlens` (check for indirect use before removing).

---

## 6. Measurements (rough prototype, 2026-12-04)

Linux x64, Node 22, 12 cores; throwaway data dir; host Node (not Electron-as-Node) for both sides. Baseline = `npm run build` + `scripts/build-server.mjs` output (`.next/standalone`). Prototype = a `node:http` server that imports the real handlers from `app/api/{graph,settings,models,plugins,chats,events}/route.ts`, runs the `proxy.ts` check and the `instrumentation.ts` init, bundled with esbuild (externals = `serverExternalPackages` + `puppeteer-core`). All 47 route files also bundle without errors (6.2 MB), but only those 6 were run.

| Metric                                                              | Next standalone               | Plain Node server + SPA assets                      | Change                  | Kind                 |
| ------------------------------------------------------------------- | ----------------------------- | --------------------------------------------------- | ----------------------- | -------------------- |
| Shipped server dir, raw (`*.map`, `*.d.ts`, `*.md` removed on both) | 195 MB                        | 140 MB                                              | −55 MB (−28%)           | measured             |
| Same, `zip -9` (installer-size proxy)                               | 72.3 MB                       | 47.9 MB                                             | −24 MB (−34%)           | measured             |
| Cold start → first 200 on `/api/graph` (median of 5)                | 1,229 ms                      | 461 ms                                              | −770 ms (2.7× faster)   | measured             |
| Cold start → first 200 on `/`                                       | 1,610 ms                      | + a few ms for static `index.html`                  | ≈ −1.1 s                | measured / estimated |
| Warm API latency (`/api/graph`, `/api/settings`, median of 20)      | 2.9 ms, 2.7 ms                | 1.2 ms, 1.0 ms                                      | −1.5 ms (imperceptible) | measured             |
| Warm page render (`/`, `/chat/new`)                                 | 8.5 ms, 7.2 ms                | 0 (client-side navigation; data fetch still needed) |                         | measured / estimated |
| Server RSS after warm-up (incl. children)                           | 243 MB                        | 130 MB                                              | −113 MB                 | measured             |
| Client JS (`.next/static/chunks`)                                   | 15.5 MB raw / 3.3 MB gzip     | ≈ 15.3 MB                                           | ≈ −0.2 MB (−1.5%)       | estimated            |
| `next build` wall time                                              | 74 s (incl. plugin pre-steps) | not measured                                        |                         | measured             |

Where the size goes: Next-only packages in the standalone are ~36 MB raw (`next` 14.8 MB, `@img`+`sharp` 19.8 MB for image optimisation the app never uses, `react-dom` 1.3 MB). Next's compiled `.next/server` is 40 MB versus a 6 MB server bundle. The app's own heavy dependencies stay on both sides (`@napi-rs/canvas` 35 MB, `pdfjs-dist` 17 MB, shiki 10 MB).

Caveats:

- The prototype's dependency set is an **upper bound**: whole packages copied, no file tracing (e.g. `openai` 24 MB vs Next's traced 1.4 MB). A traced/pruned build would be smaller still.
- The prototype tree includes the client assets (`.next/static`, `public/`) and `core-plugins/` for a like-for-like size, but not `plugin-authoring/`.
- Only 6 of 47 routes ran; loading all 47 may add some startup time. The `/api/events` SSE stream was not exercised. The cold-start gap was not profiled.
- Linux x64 native binaries differ in size from macOS arm64. No `electron-builder` run; zip size is a proxy for the installer delta.
- Client JS split between "Next runtime" and React DOM is inferred from chunk sizes in the build manifest, not from a Vite build.

### 6.1 Hono and Bun (same 6-route prototype, same session)

Same handlers, same access check, same startup init. "Plain" = hand-written `node:http` adapter; Hono 4 via `@hono/node-server` on Node and `Bun.serve` on Bun 1.4.4. Median of 5 cold runs, 20 warm requests each. All measured.

| Server                       | Cold start → `/api/graph` 200 | Warm `/api/graph` | Warm `/api/settings` | Warm `/api/models` | RSS    |
| ---------------------------- | ----------------------------- | ----------------- | -------------------- | ------------------ | ------ |
| Next.js standalone, Node 22  | 1,211 ms                      | 3.0 ms            | 2.7 ms               | 3.6 ms             | 191 MB |
| Plain `node:http`, Node 22   | 460 ms                        | 1.2 ms            | 1.1 ms               | 1.9 ms             | 131 MB |
| Hono, Node 22                | 459 ms                        | 1.0 ms            | 0.8 ms               | 1.7 ms             | 130 MB |
| Plain `node:http`, Bun 1.4.4 | 295 ms                        | 0.9 ms            | 0.8 ms               | 1.5 ms             | 109 MB |
| Hono, Bun 1.4.4              | 290 ms                        | 0.6 ms            | 0.5 ms               | 1.2 ms             | 104 MB |

- Hono costs nothing measurable over a hand-written adapter and gives routing, params and middleware for free; it fits because the handlers already take `Request` and return `Response`.
- Bun saves a further ~170 ms cold start and ~25 MB RSS. But Electron already ships Node (`ELECTRON_RUN_AS_NODE`), so Bun means shipping a second runtime: the Bun 1.4.4 Linux binary is 107 MB raw / 52 MB gzip, which outweighs the ~24 MB the Next removal saves.
- Only the 6 read-only routes were exercised under Bun. Agent turns, provider SDKs, native modules (`@napi-rs/canvas`, resvg, photon, pdfjs), puppeteer, the Claude Code CLI spawn and the plugin sidecar (spawned via `process.execPath`) were not tested on Bun.

### 6.2 Full app start (server + UI until home screen shows data)

Measured for Next.js with headless Chromium (puppeteer-core, a fresh browser context per run, so the cache is cold, as in Electron, where the random port gives a new origin on every launch). The clock starts at server spawn. Median of 5 runs, empty data directory. The SPA column is an **estimate**: Hono/Node server start (measured in §6.1), the client-side part copied from the Next run, static `index.html`.

| Phase                                                                    | Next.js (measured)                                         | Vite SPA + Hono/Node (estimated)                                                 |
| ------------------------------------------------------------------------ | ---------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Server process ready                                                     | 1,207 ms                                                   | 459 ms (measured, §6.1)                                                          |
| Browser opens page (harness overhead)                                    | ~80 ms                                                     | ~80 ms                                                                           |
| First HTML response                                                      | 522 ms (first server render: loads page modules on demand) | ~5 ms (static file)                                                              |
| HTML parsed → JS loaded, run, hydrated (`load`)                          | ~460 ms (1.3 MB scripts)                                   | ~460 ms (same React code)                                                        |
| First data fetches done (`/api/graph`, `/api/graph/costs`, `/api/chats`) | ~180 ms (route modules load on first hit)                  | ~20–50 ms (modules already loaded; plus the theme/settings fetch SSR used to do) |
| **Home screen with data**                                                | **2,436 ms**                                               | **≈ 1.0–1.1 s**                                                                  |

- About 1.4 s (≈ 55%) of start-up would go away: ~750 ms server boot, ~500 ms first page render, ~150 ms first API calls.
- The client part (~460 ms of JS loading, running and hydration) stays the same; the React code does not get faster.
- Electron's `waitUntilUp` polls every 200 ms (`electron/main.cjs:263`), which adds ~100 ms on average to both columns; it is not in the table.
- Not measured: a real Vite build, real Electron (Chromium headless stands in for the renderer), macOS.

### 6.3 The React (client) part

Measured with headless Chromium against a warm Next server, so only browser-side cost counts. The browser was relaunched 6 times with the **same profile and the same origin** (fixed port).

| Launch           | HTML parsed → `load` | Main-thread task time | Scripts from cache       |
| ---------------- | -------------------- | --------------------- | ------------------------ |
| 1st (cold)       | 360 ms               | 381 ms                | 0 of 8                   |
| 2nd              | 341 ms               | 394 ms                | 8 of 8 (HTTP cache only) |
| 3rd–6th (median) | ~115 ms              | ~169 ms               | 8 of 8 (+ V8 code cache) |

- **The app never reaches the warm rows today.** `electron/main.cjs` picks a new random port on every launch (`freePort()`, `:174`), so the origin changes and Chromium's HTTP cache and V8 code cache start empty every time. A stable origin (an `app://` custom protocol for the SPA, or a fixed port) cuts the React part from ~360 ms to ~115 ms from the third launch on. This works with or without Next.
- **The home screen loads 4.2 MB of JavaScript in 8 files**; one file is 3.2 MB and contains markdown/math/diagram rendering code (KaTeX and Mermaid grammar strings found in it) that an empty home screen does not show. Lazy-loading the markdown stack (`components/md-blocks.tsx`, `ai-elements/message.tsx`, `mermaid-render`) should cut the cold first launch; size of that gain not measured.
- A static `index.html` can paint the theme and an app skeleton before any JS runs, which hides the remaining time.

Reading: the **server-side** gains are real and sizeable (≈ −1 s cold start, ≈ −24 MB download, ≈ −110 MB memory). The **client-side** gain is negligible: the renderer bundle is dominated by app code, not Next.

---

## Verdict

**Next.js is a thin shell here, not a foundation.** Swapping the UI to a Vite + TanStack Router SPA is a moderate, mostly mechanical job (~45 files), as long as the backend stays an HTTP server in a child process. The real cost is rebuilding the standalone server bundle and its trace includes, not the React code.

**Moving the backend into Electron main over IPC is not worth it** on current evidence: it roughly triples the work (~130 files), drops the documented browser-only mode, changes the plugin HTTP contract, rewrites 6 streaming endpoints, and risks blocking the UI thread — for little gain, since the server is already a sandboxed child with a secret-header gate.

Recommended path if you move at all: **Vite SPA + small Hono/`node:http` server in the existing child process**, migrated in this order: server bundle + smoke test → router table for the 47 handlers → SPA routing → theme boot. TanStack Start is not recommended.

**Confidence: medium-high.** Counts and file locations were checked by grep. File-touch estimates are approximate (±30%). §6 numbers come from a rough 6-route prototype on Linux, so expect real-build results to differ, most likely in the prototype's favour on size and slightly against it on startup.
