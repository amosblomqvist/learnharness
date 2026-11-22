# Antigravity

LearnHarness can use **Antigravity** as an **External CLI** provider backed by Google's official single-binary `antigravity` / `agy` CLI (`v1.5.13+`) over ACP stdio (`acp --gemini-dir <profileDir> --app-data-dir antigravity-acp`). Antigravity owns authentication, routing, model availability, and quota/billing (**CLI billing**); LearnHarness never reads raw API keys for this provider and case-insensitively scrubs ambient Google/Gemini/Vertex keys from child processes.

## Set up

1. Open **Settings → Providers → External CLI** and enable **Antigravity**. This app-wide opt-in is **off by default** and never probes binaries, touches `~/.t3/`, or contacts manifest/download endpoints while disabled.
2. Provide an **Antigravity Runtime** (`v1.5.13+`) using any supported source (see precedence below). If none is detected, click **Install runtime** to download and verify Google's official CLI binary into LearnHarness's data directory.
3. Once the runtime status is **Ready**, click **Sign in with Google**, open the Google sign-in link, and paste the authorization code (or full `https://antigravity.google/oauth-callback?...` URL) into **Complete sign-in**.
4. After sign-in finishes, LearnHarness automatically discovers available models and supported thinking levels and adds them to the model picker.

### Runtime discovery precedence

When Antigravity is enabled, LearnHarness resolves the runtime in strict priority order:

1. **`LH_ANTIGRAVITY_BIN`** environment variable (source badge: **Env override**).
2. **Custom binary path** saved in Settings (`antigravity.binaryPath`, source badge: **Custom path**). Legacy `agy_acp_server` (`< 1.5.13`) binaries are rejected with an explicit upgrade message.
3. **LearnHarness-managed runtime** under `<LH_DATA_DIR>/antigravity/runtime/<platform>-<arch>/` (source badge: **Managed**).
4. **`agy` / `antigravity` CLI** found on `PATH` or common user/system locations (`~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`, Nix profiles, or `%LOCALAPPDATA%\Programs\Antigravity\bin` including `.cmd` wrappers on Windows), validated at **v1.5.13+** via a bounded five-second `--version` check with `AGY_CLI_DISABLE_AUTO_UPDATE=1` (source badge: **System CLI**).
5. **T3 Code auto-detection** under `~/.t3/tools/antigravity-acp/<platform>-<arch>/` supporting T3 Code `0.1.11` markers (`harness: null` / omitted, `v1.5.13+`; older `1.4.5` markers report update required) (source badge: **T3 Code (read-only)**).

If `LH_ANTIGRAVITY_BIN` or a custom binary path is configured but missing, not executable, or points to legacy `agy_acp_server`, LearnHarness reports an explicit error rather than silently falling back.

### Managed runtime download vs external runtimes

- **Install runtime** / **Install managed copy** fetches Google's Cloud Run manifest (`antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/<target>.json`) across all 8 supported targets (`linux_amd64`, `linux_arm64`, `linux_amd64_musl`, `linux_arm64_musl`, `darwin_amd64`, `darwin_arm64`, `windows_amd64`, `windows_arm64`) **only** when clicked, enforces `version >= 1.5.13` and a strict `https://storage.googleapis.com/antigravity-public/antigravity-cli/...` URL allowlist, verifies exact **SHA-512** digest and `<= 512 MiB` size caps, extracts the single `antigravity` regular file on POSIX via a zero-dependency streaming `node:zlib` + ustar/PAX extractor (rejecting symlinks, hardlinks, traversal, and extra entries) or installs raw `agy.exe` on Windows, probes ACP `initialize` (`Antigravity ACP Server`, `auth.logout`, `oauth-personal`), writes atomic completion markers, and prunes older inactive managed versions.
- When using T3 Code auto-detection or System CLI, **Install managed copy** lets you switch to a LearnHarness-managed install if desired.
- **Remove** deletes **only** LearnHarness-managed files under `<LH_DATA_DIR>/antigravity/runtime/` and never modifies T3 Code, system CLI, or custom binary paths.

## Google OAuth (`acp --login`)

Antigravity uses uniform `oauth-personal` code-entry authentication (`ADR-0001`) that works identically on local desktops and remote/headless servers:

1. Clicking **Sign in with Google** starts an authentication attempt (`starting` → `waiting` → `verifying` → `succeeded | failed | cancelled`) and spawns `antigravity acp --login --gemini-dir <profileDir> --app-data-dir antigravity-acp` with `DISPLAY`, `WAYLAND_DISPLAY`, and `SSH_CONNECTION` stripped.
2. LearnHarness strictly validates the emitted `https://accounts.google.com/o/oauth2/auth` link (`response_type=code`, single non-empty `state`, `redirect_uri=https://antigravity.google/oauth-callback`), opens it in a new tab (with **Open link ↗** and **Copy link**), and prompts for the authorization code or callback URL.
3. Submitting the code or callback URL (`POST /api/antigravity/auth` with `{ action: "submit", code, attemptId }`) validates against whitespace/newline injection and timing-safe `state` matching before delivering it on `stdin`. Invalid pastes return HTTP 400 while keeping the attempt in `waiting`.
4. **Cancel** terminates an in-progress attempt cleanly. **Sign out** invokes ACP `logout` (when advertised), deletes `antigravity-oauth-token` and `cache/acp-auth-state.json`, removes cached `models.json`, and immediately removes Antigravity models from the model picker.

## Antigravity Profile vs `LH_DATA_DIR` boundaries

LearnHarness strictly separates OAuth secrets from shareable learning data (`ADR-0002`):

| Path | Contents | Boundary |
| --- | --- | --- |
| `<dirname(LH_AUTH_FILE)>/antigravity-profile/` | **Antigravity Profile** (`--gemini-dir`): `0700` dir, `0600` `antigravity-acp/settings.json` (`oauth-personal`), `antigravity-oauth-token`, `cache/acp-auth-state.json`, `cache/antigravity-keyring-unavailable`, plus optional best-effort `~/.gemini` skills symlinks | Machine-local secrets; excluded by `.gitignore`, `next.config.ts` (`outputFileTracingExcludes`), and refused by `scripts/build-server.mjs` |
| `<LH_DATA_DIR>/antigravity/runtime/` | Managed single-binary `antigravity` / `agy.exe` + atomic markers | Non-secret runtime install |
| `<LH_DATA_DIR>/antigravity/models.json` | Cached discovered model IDs, context limits, and `thinkingLevelMap` | Non-secret capability cache |

Every Antigravity child process runs in a disposable temporary directory (`cwd` + `tmp`), refreshes `cache/antigravity-keyring-unavailable` so `1.5.13+` never touches the host OS keyring, case-insensitively strips LearnHarness-reflected BYOK keys (`externalCliEnv`) plus ambient Google/Gemini/Vertex/GCloud/SSH/internal variables (`ANTIGRAVITY_ENV_STRIP_KEYS`), injects `AGY_CLI_DISABLE_AUTO_UPDATE=1`, sets `TEMP`/`TMP` on Windows or `TMPDIR` on POSIX, launches Windows `.cmd`/`.bat` wrappers via ComSpec (`cmd.exe /d /s /c ...`) with `shell: false` and `windowsVerbatimArguments: true` so paths containing spaces stay intact, sets fallback Linux `SSL_CERT_FILE` only when both `SSL_CERT_FILE` and `SSL_CERT_DIR` are unset, and injects `SSH_CONNECTION` on non-auth ACP spawns so expired sessions never pop an unsolicited browser window.

## Dynamic models, context, usage, and CLI billing

- **Discovery**: Sign-in completion and **Refresh models** probe ACP `session/new` (sending `clientInfo: { name: "learnharness", title: "LearnHarness", version }`), read models from `configOptions` (or `models.availableModels` fallback), disambiguate duplicate display names as `Name (modelId)`, and call `setConfigOption` per model (4-second timeout with graceful fallback) to map `thought_level` / `thinking` options into Pi's seven-level `thinkingLevelMap`.
- **Picker readiness**: Antigravity models appear in `GET /api/models` and the model picker only when **all four** gates pass: Antigravity enabled, signed in (`antigravity-oauth-token` present), non-empty `models.json`, and a synchronously resolvable runtime. Server boot and `GET /api/models` never spawn ACP processes or contact the network.
- **Usage & billing**: Antigravity `1.5.13+` already includes `thoughtTokens` inside `outputTokens`. LearnHarness preserves inclusive `output` without double-counting (while normalizing disjoint custom ACP servers), exposes `Usage.reasoning`, captures `cliContextWindow` live from `usage_update.size`, and keeps dollar costs **unpriced** (`cost: null`, **CLI billing**). See [accounting](compaction-accounting.md).

## Tool bridge, permissions, process parking, and disposable session hygiene

- **MCP bridge & security boundary**: LearnHarness exposes declared harness tools over a loopback (`127.0.0.1`) `StreamableHTTPServerTransport` MCP server (`learnharness`) protected by a per-run 32-byte bearer token. Sessions send `clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }`, capability-gated `_meta.antigravity.systemPrompt.append`, and forward-compatible `_meta.disableBuiltInTools: true` (currently a no-op stub on `1.5.13`'s default agent). The enforced boundary is `session/request_permission`, which approves **only** declared tools on server `learnharness` for the active session (`mcp_learnharness_<declaredTool>`, `call_mcp_tool` targeting `learnharness` + `<declaredTool>`, or defensive `_meta.is_mcp_tool_call`) and unconditionally declines all native Antigravity tools and external MCP servers.
- **Process parking & replay**: When a turn calls a LearnHarness tool such as `ask_user_question` or a quiz/problem tool, the live ACP child parks for up to **10 minutes** idle (`ANTIGRAVITY_PARK_IDLE_TIMEOUT_MS`; Antigravity itself cancels held MCP calls after ~180s). On expiry, cancellation, restart, or configuration/history mismatch, LearnHarness cold-starts a fresh ACP session and replays history as labelled `[user]`, `[assistant]`, `[tool call ...]`, and `[tool result ...]` blocks preserving text and images.
- **Disposable session hygiene & shutdown**: Before closing discovery or turn sessions, LearnHarness sends best-effort `session/close` (when advertised), closes `stdin` first (400 ms grace, or 50 ms on forced abort/cancel) escalating directly to `SIGKILL` without `SIGTERM`, and deletes `<profileDir>/antigravity-acp/{conversations/<id>.*,brain/<id>,annotations/<id>.pbtxt}` without following symlinks and without `node:sqlite`.

## Consumer plan disclosure

Per [Google's Antigravity FAQ](https://antigravity.google/docs/faq), wrapping `agy` in third-party apps is not supported on consumer plans and can result in account suspension or termination.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Models absent from picker | Confirm **Antigravity** is enabled, status is **Ready**, Google sign-in shows **Signed in with Google**, and at least 1 model is discovered (**Refresh models**). |
| Custom path or `LH_ANTIGRAVITY_BIN` error | Verify the path exists, is executable, and points to `agy`/`antigravity` CLI **v1.5.13+** (legacy `agy_acp_server` is rejected). |
| System CLI or T3 runtime says update required | Upgrade `agy`/`antigravity` (or T3 Code) to **v1.5.13+**, or click **Install runtime**. |
| Linux `arm64` 4 KiB page-size error (`page-size.cc`) | Google's `linux-arm64` runtime requires a 4 KiB page-size kernel (systems such as Asahi Linux or Raspberry Pi 5 using 16 KiB pages must use a compatible executable or 4 KiB kernel). |
| Linux `AF_INET6` / `enforce_kernel_ipv6_support` failure | Enable kernel IPv6 support on the Linux host and retry. |
| Sign-in says subscription required or session expired | Verify your Google account has an eligible Antigravity subscription and re-run **Sign in with Google** in **Settings → Providers**. |
| Answer cold-starts a new process | Expected after ~3 minutes on held MCP calls, the 10-minute idle orphan-reap ceiling, server restart, or any change to model, thinking level, prompt, or tools. |
| No dollar cost or missing context limit | Antigravity uses **CLI billing** (unpriced); missing context limits reflect omitted runtime metadata until `usage_update.size` arrives on a live turn. |

## Maintainer entry points

- **Contracts & ADRs**: [`src/core/contracts/antigravity.ts`](../src/core/contracts/antigravity.ts), [`ADR-0001`](adr/0001-antigravity-acp-server-oauth.md), [`ADR-0002`](adr/0002-antigravity-profile-secret-boundary.md).
- **Agent runtime**: [`src/agent/antigravity/`](../src/agent/antigravity/) (`installation.ts`, `release.ts`, `profile.ts`, `auth.ts`, `acp-client.ts`, `models-discovery.ts`, `tool-bridge.ts`, `live-processes.ts`, `reuse-context.ts`, `transcript.ts`, `stream.ts`, `provider.ts`, `constants.ts`).
- **Server, catalog & routes**: [`src/server/antigravity-config.ts`](../src/server/antigravity-config.ts), [`src/server/antigravity-provider.ts`](../src/server/antigravity-provider.ts), [`src/server/antigravity.ts`](../src/server/antigravity.ts), [`app/api/antigravity/`](../app/api/antigravity/), [`src/agent/models.ts`](../src/agent/models.ts), [`src/server/model-catalog.ts`](../src/server/model-catalog.ts), [`src/server/pricing.ts`](../src/server/pricing.ts).
- **UI**: [`components/settings/antigravity-status.tsx`](../components/settings/antigravity-status.tsx).
- **Automated tests**: `tests/antigravity-*.test.*` use synthetic fake-ACP fixtures and run completely offline without real Google credentials.
