# Development

For product setup, see [Getting started](getting-started.md). For runtime flows, see [Architecture](architecture.md). These guides follow [the repository source](README.md#about-these-docs).

## Setup

Run the commands in this guide from `workspace/` with **Node 26**, the lockfile, and a compatible native build environment.

```sh
cd workspace
npm ci
npm run plugins:setup  # generate local SDKs and install locked source-plugin dependencies
npm run dev            # normally http://localhost:3000
npm run desktop:dev    # Next dev + Electron on localhost:3000
```

`plugins:setup` prepares each source package under `plugins/`: it generates its ignored `.sdk/` when needed, then runs `npm ci`. Run it after a fresh checkout and again after public API or plugin lockfile changes. Root typecheck/build includes plugin sources, so CI uses the same preparation. It does not build plugin bundles, install/enable plugins in your learning-data directory, or populate `core-plugins/`.

`npm run plugins:build-core` builds the five IDs in `core-plugins.json` and stages complete app-owned packages in generated `core-plugins/<id>/`. `dev` and `build` run it automatically; `desktop:dev`, `desktop:dist` and `dev:fresh` use those entry points. Core code loads directly from this directory; restart the server after source edits/rebuilding (there is no plugin hot reload). Do not use raw `next dev`/`next build` without first staging core packages. Fresh checkouts need `plugins:setup` before these commands.

`desktop:dev` waits for the development server to answer HTTP before opening its Electron window, including core-package staging and first-route compilation. Startup has a 30-second total budget; an unavailable server produces a terminal/log error and unsuccessful exit, while Next's development error pages remain visible normally.

For a community/developer plugin, build in its source directory and follow the [installation guide](plugin-authoring.md#package-and-installation). Generated `core-plugins/`, plugin `dist/`, `.sdk/` and `node_modules/` stay out of Git. UI Showcase remains a developer example, not a shipped core package. Never install a community package using a reserved core ID.

Core data lives in `<learning data>/core-plugin-data/<id>/`; community code/data remains `<learning data>/plugins/<id>/{dist,data}/`. All newly discovered plugins start disabled. Core code is never copied into the learning-data directory, and switching to this layout does not migrate old development data.

No key is needed to open the UI. Configure connections and the Strong/Cheap/Vision slots before model-driven use; there are no factory model selections. OpenRouter is supported, not mandatory.

```sh
npm run build          # stage core plugins, then Next production/standalone build
npm start              # serve the production build with Next
```

`npm run desktop:dist` is the local **signed macOS** packaging path, not a portable unsigned shortcut. Prerequisites and Windows/Linux instructions are in [Desktop builds and releases](desktop-release.md).

### Windows double-click launcher

Double-click [`Launch LearnHarness.cmd`](../../Launch%20LearnHarness.cmd) in the repository root. It finds `workspace/` relative to the launcher, including in paths containing spaces. From a terminal in `workspace/` with Node.js 26.x and npm already available, you can also run `npm run desktop:windows`.

The double-click launcher checks for a working **Node.js 26.x with npm**. If needed, it downloads the latest stable 26.x Windows ZIP for your architecture from `nodejs.org`, verifies its published SHA-256 checksum, and installs it under `%LOCALAPPDATA%\LearnHarness\runtime\node26-<architecture>`. It uses this per-user runtime immediately and reuses it on later launches without a download. Administrator access and a system PATH change are not required. Other Node.js installations remain available to other applications. Windows PowerShell 5.1 or later and 64-bit Windows (x64 or ARM64) are required for automatic installation.

On first launch it installs locked app and plugin dependencies and downloads the Electron desktop runtime if needed. Internet access and any native build prerequisites are required. The launcher generates one SDK for the plugin installs and the authoring download. Later launches reuse setup and build outputs under `workspace/` when their inputs and generated files still match.

Electron starts its own development server on `localhost:3000` and waits for that process to confirm it owns the listener before loading the window. If the port is occupied, startup fails. The checkout's development data and auth locations are described below.

The launcher exits when the desktop window opens. Closing the app stops its server, and the app quits if its server stops. The double-click launcher keeps the console open on startup errors. Desktop and server diagnostics are recorded in the development profile's `logs/main.log`.

After a successful double-click launch, open a new PowerShell or Command Prompt and run `learn` from any folder. The launcher adds it to your Windows user PATH and creates a LearnHarness shortcut that opens the app when you sign in. You can disable or re-enable it in **Task Manager → Startup apps**. If you move the checkout, double-click `Launch LearnHarness.cmd` in its new location to update both launchers.

Use `learn restart` to close and reopen the Windows checkout desktop. The command waits up to 30 seconds for the previous instance and its server to stop. If the desktop is closed, it opens normally. To upgrade an existing `learn` command, close LearnHarness and double-click `Launch LearnHarness.cmd` once.

### Linux double-click launcher

Double-click [`Launch LearnHarness.desktop`](../../Launch%20LearnHarness.desktop) in the repository root. The first time, the file manager asks whether to trust the launcher (Thunar: **Mark as trusted and launch**). It opens a terminal and finds `workspace/` next to the launcher file, including in paths containing spaces. From a terminal in `workspace/` with Node.js 26.x and npm already available, you can also run `npm run desktop:linux`. `desktop:windows` and `desktop:linux` run the same launcher and each refuses on the other platform.

The double-click launcher (`scripts/bootstrap-linux.sh`) uses the first Node.js 26.x with npm on `PATH`. If there is none, it downloads the latest stable 26.x `linux-x64` or `linux-arm64` archive from `nodejs.org`, verifies its published SHA-256 checksum, and installs it under `${XDG_DATA_HOME:-~/.local/share}/LearnHarness/runtime/node26-<architecture>`. Administrator access is not required, and the runtime is used only by the launcher. Automatic installation needs `curl`, `tar`, `xz`, `sha256sum` and `flock`. Setup caching, the owned server on `localhost:3000`, closing the terminal when the window opens, and `logs/main.log` work as on Windows; on a startup error the terminal waits for Enter.

The single-launcher lock and the restart channel are Unix sockets in `$XDG_RUNTIME_DIR/learnharness/`, a folder only your user can open. A socket left by a crash is replaced on the next launch.

After a successful double-click launch, run `learn` from any terminal. The launcher writes `~/.local/bin/learn` and prints a hint if that folder is not on your `PATH`. It never replaces a `learn` command it did not write. Use `learn restart` to close and reopen the Linux checkout desktop. If you move the checkout, double-click `Launch LearnHarness.desktop` in its new location to update the command. The Linux launcher does not open the app at sign-in.

### Linux Electron sandbox

If Electron exits with `SIGTRAP` before the window opens, check `journalctl -k` for an Electron transition to `unprivileged_userns` followed by an AppArmor denial of `sys_admin`. On systems that restrict unprivileged user namespaces, Electron needs permission to create and use a namespace for its Chromium sandbox. [Ubuntu documents per-executable AppArmor profiles for this case.](https://documentation.ubuntu.com/release-notes/24.04/#unprivileged-user-namespace-restrictions)

Ask an administrator to install a trusted Electron distribution matching the checkout's installed Electron version and architecture. The administrator should keep the distribution and its parent directories protected from user writes and load a profile in `/etc/apparmor.d/` attached to the exact Electron executable.

The AppArmor allowance applies to the Electron runtime. Anyone who can execute that binary can use the allowance with their own Electron app. On a shared host, restrict access to the runtime directory to the intended account or a dedicated group. For example, the administrator can make the directory root-owned, assign it to a dedicated group, and set mode `0750` so group members can use the runtime without being able to replace it.

On Ubuntu with the AppArmor 4.0 ABI available, a distribution installed at `/opt/learnharness-electron` can use this profile:

```text
abi <abi/4.0>,
include <tunables/global>

profile learnharness-electron /opt/learnharness-electron/electron flags=(unconfined) {
  userns,
}
```

Once the administrator loads that profile, the Linux checkout launcher uses the matching runtime in `/opt/learnharness-electron` automatically. Launch from `workspace/` as your ordinary user:

```sh
bash scripts/bootstrap-linux.sh --register
```

After registration, run `learn` from any terminal. For a trusted distribution installed at another path, set `ELECTRON_OVERRIDE_DIST_PATH` to the directory containing the `electron` binary. When the checkout upgrades Electron, have the administrator update the trusted distribution to match. The launcher reports a version mismatch for the automatically selected runtime. This setup retains Chromium's sandbox and keeps the system-wide restriction enabled.

### Other devices on your network

For private iPhone access and a connected local phone viewport, use [Mobile Access](mobile-access.md) in the desktop app. It shares the existing loopback server through a same-account Tailscale TCP forward only: no short-lived pairing codes, and no LAN, Funnel, or public URL is advertised. The desktop phone viewport stays on localhost.

`npm run dev`, `npm start`, and `desktop:dev` listen on `localhost` only. Browser-only mode has **no login**: anyone who can reach the port can read every chat and setting, change saved keys, and start agent turns. To open it from another device on a network you trust, pass a later host flag:

```sh
npm run dev -- -H 0.0.0.0     # then browse to http://<this machine's IP>:3000
```

The API accepts `localhost` and IP addresses as the host name. To use any other name (`mymac.local`, a reverse-proxy domain), list it in `LH_ALLOWED_HOSTS`. Browser writes must come from the same origin as the page.

## Configuration

Nonsecret settings are deltas in `<data root>/settings.json`; absent values resolve through `src/core/settings.ts` and `settings-resolution.ts`. Models and role overrides are settings, not environment variables. [Prompt overrides](../src/agent/prompts/README.md) live under `<data root>/prompts/` and require explicit enable switches.

| Variable | Purpose |
| --- | --- |
| `LH_DATA_DIR` | Mutable chats/jobs/graph/settings/prompts, stored in `workspace/data/` by default. Under `NODE_ENV=test` an unset value resolves to a fresh temp folder, so tests never touch the real profile. |
| `LH_AUTH_FILE` | Keys and custom-endpoint binding, stored in `workspace/auth.json` by default (temp folder under `NODE_ENV=test` when unset). |
| `LH_CONVEX_URL` | Optional HTTPS `.convex.cloud` URL that overrides the shared thread sync deployment. See [Google sign-in and thread sync](cloud-sync.md). |
| `LH_CLOUD_CALLBACK_PORT` | Optional desktop Google sign-in return port; default `3211`, bound only to `127.0.0.1`. |
| Provider API-key variables | Optional, selected-provider dependent; UI names are in `src/core/auth-keys.ts`. |
| `TAVILY_API_KEY`, `BRAVE_API_KEY`, `EXA_API_KEY`, `FIRECRAWL_API_KEY`, `OLLAMA_API_KEY` | Optional search adapters. Without a Settings pin, the first keyed engine wins: Tavily → Brave → Exa → Firecrawl → Ollama. A pinned engine requires its own key; no silent fallback. Ollama search is hosted at ollama.com, not a local model server. Page fetching is independent; research can fetch known URLs without a search key. |
| `CHROME_PATH` | Chrome/Chromium executable fallback for demo verification; Electron's browser helper is primary. No extra Chromium is downloaded. |
| `LH_ALLOWED_HOSTS` | Browser-only mode: extra host names the API accepts besides `localhost` and IP addresses. Comma-separated, case-insensitive, port ignored, no wildcards. |

Ordinary Next development can read `workspace/.env.local`. Real environment keys take precedence over saved keys. Saved auth is restrictive-permission plaintext, not an encrypted vault. Packaged Electron sets separate data/auth locations under `userData`; it does not use the repo development profile.

If you update a checkout from before the workspace move, move its local `.env.local`, `data/`, `auth.json`, and `*-credentials.json` files into `workspace/` before starting the app. The ignore rules for those files now apply within `workspace/`.

Provider-specific setup and limitations: [Claude Code](claude-code.md), [custom endpoints](custom-providers.md), [context/cost accounting](compaction-accounting.md).

### Subscription connections in web/dev

`npm run dev` and `npm start` support ChatGPT, GitHub Copilot, and Grok sign-in. `desktop:dev` uses those same dev-server connections; packaged desktop has a separate main-process credential owner/private transport. Subscription routes do not fall back to API-key billing.

Web/dev writes `chatgpt-credentials.json`, `github-copilot-credentials.json`, and `xai-credentials.json` **beside `LH_AUTH_FILE`**, in `workspace/` by default. Git/build exclusions cover these files and their write temporaries. Refresh serialization is process-local: use one server per credential directory.

ChatGPT's callback listener is `127.0.0.1` on the **server's machine**; complete sign-in in a browser there. Copilot/Grok use device codes. Allow the initiating browser's sign-in tab if blocked; Electron dev opens provider pages in the system browser. Connected browsers share server credentials, background-use consent, keys, and learning data.

This is **trusted local/shared development**, not multi-user hosting. The API's host-name and same-origin checks block DNS rebinding and cross-site writes from other websites, but they are not user authentication; nor are the short-lived, origin-bound, one-use browser-opening actions. Do not expose the server to untrusted users/public Internet without an independent access gate. Per-user isolation, remote ChatGPT callback routing, and credential import are not implemented.

## Safe local work

Use a disposable data root and a separate empty `{}` auth file:

```sh
LH_DATA_DIR=/absolute/path/to/scratch/data \
LH_AUTH_FILE=/absolute/path/to/scratch/auth.json \
npm run dev -- --port 3001
```

These variables isolate app records/saved keys, **not every external effect**. Ambient keys still win; subscription files follow the auth directory; Claude Code can use its native profile. File tools have broad read access under the server's user, subject to the [path guard](architecture.md#file-access-and-external-services). A scratch data root is not a filesystem or credential sandbox. Use synthetic fixtures/fake providers for automated reproduction and avoid personal files or ambient credentials.

Do not commit `.env.local`, credentials, or learning records. Do not copy a personal profile into a fixture. Avoid separate writers against live profiles; store initialization and maintenance scripts can mutate data or invoke model stages. Inspect scripts before using them. See [storage and compatibility](architecture.md#storage-and-notifications) before changing formats.

Read the relevant installed Next guide under `node_modules/next/dist/docs/` before framework-facing changes. The import restrictions live in `eslint.config.mjs`; they do not enforce every architectural convention. [Architecture's code map](architecture.md#code-boundaries) and [prompt composition](../src/agent/prompts/README.md) identify the main entry points. For plugins, start with the [authoring/capability map](plugin-authoring.md), [host source map and verification](plugin-architecture.md), [`examples/plugins/`](../examples/plugins/) templates and [`plugins/`](../plugins/) feature sources.

## Debugging

- `LH_PROVIDER_EVENTS=1` saves raw provider events under the selected data root. They may contain private lesson/provider content.
- `LH_BACKGROUND_CAPTURE=auditor` (or comma-separated roles, or `all`) captures background requests/results. Roles are `researcher`, `demoBuilder`, `extractor`, `auditor`, `visualMaker`, and `pdfReader`; foreground teaching/probing is excluded.

For example:

```sh
LH_BACKGROUND_CAPTURE=auditor npm run desktop:dev
```

The flag must reach the **Next server**; restart an existing server to change it. Captures are off by default and written to `<data root>/debug/background-captures/<role>-<run ID>.json`. Each file retains the last request and response/error/tool results, with prior conversation in that request and compact per-turn timings—not every request body.

`request.format: provider` means adapter-exposed outgoing payload after app transport restrictions; `context` means model-facing conversation, not HTTP wire (for example, CLI). Captures do not enable thinking or recover reasoning a provider did not return. Request options/auth headers are not recorded, recognized nested credential/header fields are redacted, and POSIX files are owner-only. They still contain private source/graph content, have **no automatic expiry**, and require review before sharing and manual deletion when no longer needed. Capture/serialization errors do not fail workers.

For frontend failures, inspect the actual UI, requests, console, and state. A static render alone does not establish that an interaction works.

## Checks

```sh
npm test               # node:test via tsx; injected engines, fixtures, fake transports
npm run typecheck      # tsc --noEmit
npm run lint           # ESLint, including import restrictions
npm run build          # Next production build
```

The suite requires no paid models or real sign-in. Some tests use temporary files, native processes, or local fake endpoints: deterministic does not mean every test is pure or cannot bind a loopback port. Inspect focused-suite setup before running beside a live app.

[Golden fixtures](../tests/fixtures/golden-data/README.md) exercise saved records through production paths. Keep compatibility expectations with intentional format changes; do not hand-edit fixture content to make tests pass. [Standalone skill-reader tests](../tests/skills/README.md) run separately with Python and no app runtime.

Additional runtime gates have prerequisites:

| Check | Prerequisite / purpose |
| --- | --- |
| `node scripts/smoke-provider-runtime.mjs` | Fresh build; traced provider payload/runtime paths with fixtures. Also used during packaging. |
| `node scripts/smoke-web-subscriptions.mjs` | Build, no dev server running; isolated synthetic connection checks, external traffic blocked. Briefly changes/restores a source mtime to exercise reload. |
| `node scripts/build-plugin-types.mjs` | Builds the portable type-only plugin SDK under `dist/plugin-sdk`. |
| `node scripts/build-server.mjs` then `node scripts/smoke-server.mjs --isolated --browser` | Fresh build; assemble/verify a source-free standalone copy, installed plugin backends and browser UI. Add `--electron` for Electron's bundled Node; browser checks require local Chrome/Chromium. |
| Other `scripts/smoke-*.mjs` | Standalone/native renderers, image workers, demo helper, compression, file paths, opening. Read each script and the [release guide](desktop-release.md) before running. |

Run checks proportionate to the change. Offline gates prove exercised contracts, not live entitlements or model-authored lesson quality.
