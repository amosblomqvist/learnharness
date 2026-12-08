# Electron shell: security rules

Mandatory for any change under `electron/` or to `electron-builder.yml`. Treat the renderer as untrusted: any page script, plugin UI or rendered markdown can call everything the preload exposes.

## IPC

- Register renderer channels only through `trustedIpc.handle` / `trustedIpc.on` ([`electron/ipc-trust.cjs`](../electron/ipc-trust.cjs)), never on `ipcMain` directly. The wrapper requires the sender to be a window in `trustedAppWindows`, its main frame, at the app origin. `tests/ipc-trust.test.ts` fails on a direct `ipcMain` registration.
- Validate every argument in main (type, enum, length); an unknown `op` fails. Model: `chatGPTControl` in [`electron/chatgpt-ipc.cjs`](../electron/chatgpt-ipc.cjs).
- The preload exposes named functions with fixed channels. Never expose `ipcRenderer` or a generic `send(channel, …)` / `invoke(channel, …)`.
- Subscriptions return an unsubscribe function. No `sendSync`.
- Full OAuth URLs (query included) and tokens stay in main; the renderer gets at most origin + path for display, and opens them only by opaque action ID.

## Windows and navigation

- `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`. Fixed.
- Navigation is pinned to the app origin; `window.open` is always denied.
- Renderer-originated links open only through `openExternalLink` (http, https, mailto). Never pass a renderer URL to `shell.openExternal`.
- Permissions are deny-by-default. Adding one to `allowedPermissions` needs an owner ruling.

## Processes

- The server is an `ELECTRON_RUN_AS_NODE=1` child: never disable the `RunAsNode` fuse.
- The `--browser-service` helper exposes CDP and owns no user data; its Chromium profile lives in `<appData>/LearnHarness-forked/browser-service`, never in the original app's folder. An explicit `--user-data-dir` (the demo smoke passes one) replaces that folder, and the helper never resolves `appData` then. It is not an app window: never add it to `trustedAppWindows`.

## Packaging

- In `electron-builder.yml` `files`, `!**/*` stays first. A new runtime dependency of the shell needs explicit `node_modules/` entries for its whole tree.
- The server ships via `extraResources`, never inside the asar.

## Generic Electron advice that does not apply here

- A CSP set through `onHeadersReceived` with `script-src 'self'` breaks Next.
- electron-vite, TypeScript main/preload layouts and Vitest are not used in this repo.
