# Antigravity (ACP) integration

LearnHarness can connect to an existing Google Antigravity installation using its native Agent Client Protocol (ACP). This integration is opt-in and keeps authentication, model calls, native agent history and the agent loop in the official CLI. It is not a generic Gemini API replacement.

The [Antigravity Additional Terms of Service](https://antigravity.google/terms-of-service) describe supported use of the unmodified harness through ACP, headless CLI and supported customizations, and prohibit reusing credentials, sharing entitlements and repurposing the harness as a raw model proxy. LearnHarness follows the native-agent architecture rather than a model-proxy architecture. This describes the implementation, not Google certification or a guarantee against enforcement. Check the current terms and your plan before enabling it.

---

## 1. Summary

LearnHarness integrates with Google Antigravity strictly as a **third-party ACP (Agent Client Protocol) frontend** paired with a **standard loopback MCP server**:

* **Unmodified official binary:** Launches the user's locally installed, unmodified `agy` binary via its native `agy acp` subcommand over stdio.
* **No OAuth handling:** LearnHarness never reads, extracts, stores, stages, or proxies Google/Antigravity OAuth tokens or credential files. Authentication is managed exclusively by `agy` outside LearnHarness.
* **No tool-loop hijacking / no raw API proxy:** `agy acp` owns the agent loop, model calls, and tool invocation decisions end-to-end. LearnHarness does **not** pause `agy` on tool calls to drive an external `pi-agent-core` loop, and does **not** expose `agy` as an OpenAI-compatible or raw LLM API proxy.
* **Standard MCP server:** LearnHarness exposes its domain tools (lesson planning, knowledge graph, learner questions, etc.) over a standard JSON-RPC 2.0 MCP server (`127.0.0.1`, ephemeral port, private random 32-byte Bearer token). Each `tools/call` uses the same public Pi tool execution machinery for preparation, validation and execution, returning the result directly to the native agent.

---

## 2. Exact Runtime Behavior

### Process Launch (`src/agent/antigravity/acp-agent.ts`)
* **Executable discovery (`src/agent/antigravity/binary.ts`):** Locates `agy.exe` (Windows) or `agy` (POSIX) on `PATH` or standard install directories (`%LOCALAPPDATA%\agy\bin`, `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`). Direct `spawn()` with no shell (`windowsHide: true`).
* **Exact command & flags:**
  ```text
  agy acp --stdio --include-default-customizations=false --sandbox
  ```
* **Scoped ACP permissions:** Handles `session/request_permission` by approving only `mcp_learnharness_*` tool calls and declining unintended built-in shell/filesystem tools.
* **Per-chat sessions:** Keeps one live `agy acp` session per chat, with a 15-minute idle expiry. A compatible follow-up sends only the new learner input (including answers to posed questions). Verified native history is resumed with `session/resume` after the process expires or the server restarts. The chat stores only a native session reference, synchronized message count and cryptographic fingerprint of the exact model-visible projection and configuration. This local reference is not part of the exported transcript or public chat response. It is invalidated before a native mutation and replaced only after verified durable settlement. Incompatible transcript/configuration, compaction, retry or uncertain execution cannot silently reuse an old native session. A failed native resume reports an error instead of silently retrying. On a fresh session after an incompatible history/configuration (for example prober-to-teacher handoff), the existing transcript reconstruction supplies context as a prompt. This is distinct from ordinary native resume; Google's earlier forum guidance on external transcript replay makes this path less clearly supported on personal subscription plans.
* **Working directory:** Fresh empty temporary directory (`lh-agy-acp-*` under `os.tmpdir()`), deleted when the session closes.
* **Environment:** `externalCliEnv()` (`src/core/auth-env.ts`), which strips credentials injected by LearnHarness's own key store and leaves the user's native OS/CLI configuration untouched. Billing follows the CLI's own sign-in, configuration and ambient credentials, which may not be a consumer subscription. The provider label identifies the route, not a verified billing plan.
* **Installation gate (`src/agent/antigravity/installation.ts`):** Settings → Providers → External CLI checks `agy --version` (5s timeout). Minimum required version: `1.5.16` for the native ACP/HTTP MCP interface. Each ACP process also identifies itself and reports its version in `initialize`; older or unidentifiable runtimes cannot create a session.
* **Catalog discovery (`src/agent/antigravity/catalog.ts`):** Opt-in only. A disposable scratch-directory ACP session with no tools reads the signed-in CLI's model and thinking-level configuration options. A bounded survey selects the offered models to learn each model's own effort choices. No `authenticate` or `session/prompt` is sent, and the app does not inspect Antigravity credential files. The discovered models exist only in memory, cached for five minutes (failed checks for 15 seconds); **Check again** explicitly refreshes. Discovery is not a quota check or guarantee that inference will succeed. Disabled, unsupported, or failed discovery cannot supply selectable models.

### ACP Wire Protocol (`src/agent/antigravity/acp-client.ts`)
LearnHarness speaks standard ACP JSON-RPC 2.0 over `stdin`/`stdout`:
1. `initialize` (`protocolVersion: 1`, `clientInfo: { name: "learnharness", version }`)
2. `session/new` or verified `session/resume` (`cwd`, `mcpServers: [learnharnessMcpConfig]`, `_meta.antigravity.systemPrompt.append`; resume also takes the saved session ID)
3. `session/set_config_option` for the advertised model ID, then its advertised thinking level, and default permission mode where offered. Model/effort selections are confirmed by the runtime's response. Legacy `session/set_model` is used only for an exact ID offered by the legacy model list. The CLI's own default is retained where no supported effort option is advertised; no fabricated model suffix is sent.
4. `session/prompt` (`sessionId`, `prompt` content blocks — text + images)
5. `session/cancel` on user abort

As `agy acp` runs its own loop, LearnHarness subscribes to `session/update` notifications (`agent_thought_chunk`, `agent_message_chunk`, `usage_update`) and renders them onto LearnHarness's UI SSE stream. On runtimes supporting native mid-turn steering, a second `session/prompt` sends the new input. The host does not assume internal inference-step boundaries are observable. The ACP `usage_update.used` and `size` reports describe occupancy and context budget, respectively; cumulative prompt usage is retained separately for accounting.

### Direct-Execution MCP Server (`src/agent/antigravity/mcp-server.ts`)
* Bound exclusively to `127.0.0.1:0` (loopback only, never exposed to the network).
* Authenticated with a private per-server `Authorization: Bearer <64-hex-char random token>` header using constant-time comparison (`timingSafeEqual`); foreign browser origins are rejected.
* Handles standard MCP JSON-RPC 2.0 methods (`initialize`, `ping`, `tools/list`, `tools/call`).
* On `tools/call`, runs Pi's public `runToolCall` with the original tool schema and hooks, including preparation, validation, tool updates and error results. AGY receives the result and decides its next native model step.
* Only an active native prompt admits tool executions. Requests are bound to their turn and executed serially. A successful learner-question stop revokes admission immediately, including queued sibling calls; ACP does not expose a reliable model-issued batch boundary. Cancellation aborts the turn and suppresses stale callbacks. An already-running tool that ignores cancellation cannot be forcibly interrupted by the host.

### Tool-Free Fallback (`src/agent/antigravity/stream.ts`)
* For simple non-tool operations (e.g., compaction or side questions without tools), `streamAntigravity` runs a single plain `session/prompt` with `mcpServers: []`.
* If called with tools (`tools.length > 0`), it explicitly fails closed rather than acting as an MCP tool-loop bridge.

---

## 3. Runtime boundary checks

| Pattern | Status in This Fork | Evidence |
| :--- | :--- | :--- |
| Running unmodified `agy` binary via native ACP interface | **Yes (Used)** | `src/agent/antigravity/acp-agent.ts`, `acp-client.ts` |
| Wrapping `agy` with a third-party UI via ACP | **Yes (Used)** | `src/server/chat-handler.ts` (`createAcpFrontendAgent`) |
| Providing domain tools via a standard MCP server | **Yes (Used)** | `src/agent/antigravity/mcp-server.ts` |
| Extracting, reading, storing, or staging OAuth tokens/grants | **No (Never)** | No credential/OAuth code anywhere in `src/agent/antigravity/` |
| Reverse-engineering internal Google/Cloud Code endpoints | **No (Never)** | Communicates only with local `agy acp --stdio` |
| Driving an external agent's tool loop through a paused MCP bridge | **No (Removed)** | `tool-bridge.ts` removed; `mcp-server.ts` executes tools directly; `stream.ts` rejects tool-bearing calls |
| Exposing `agy` as a raw OpenAI/LLM HTTP API proxy | **No (Never)** | No proxy endpoint exists |

---

## 4. File Inventory (`feat/antigravity-acp`)

### New Files
* `src/core/contracts/antigravity.ts` — Provider ID (`"antigravity"`), minimum CLI version (`1.5.16`), and status type
* `src/agent/antigravity/constants.ts` — API ID (`"antigravity-acp"`) and error messages
* `src/agent/antigravity/binary.ts` — Local `agy` binary discovery
* `src/agent/antigravity/installation.ts` — Version and ACP runtime identity checks
* `src/agent/antigravity/provider.ts` — Dynamic provider registration
* `src/agent/antigravity/catalog.ts` — Prompt-free metadata discovery and in-memory catalog
* `src/agent/antigravity/model-selection.ts` — Advertised model, effort and permission mode selection
* `src/agent/antigravity/acp-client.ts` — Standard ACP JSON-RPC 2.0 stdio client
* `src/agent/antigravity/mcp-server.ts` — Direct-execution loopback MCP server
* `src/agent/antigravity/acp-agent.ts` — Native ACP frontend adapter and session synchronization
* `src/agent/app-agent.ts` — App agent factory selecting the correct loop before observers bind
* `src/core/antigravity-resume.ts` — Local native session resume reference
* `src/store/chats.ts` — Durable resume reference invalidation and settlement
* `src/agent/antigravity/stream.ts` — Tool-free single-turn ACP stream
* `src/agent/antigravity/transcript.ts` — Message/image to ACP `ContentBlock[]` converter
* `src/server/antigravity-config.ts` — Opt-in gate and bounded catalog refresh/cache
* `src/server/antigravity.ts` & `app/api/antigravity/route.ts` — Same-origin installation and catalog status endpoint
* `components/settings/antigravity-status.tsx` — Settings → Providers → External CLI toggle & status UI
* `tests/antigravity-acp.test.ts` — Unit tests

### Modified Wiring Files
* `src/agent/models.ts`, `src/agent/side-chat.ts`
* `src/core/index.ts`, `src/core/settings.ts`, `src/core/native-messages.ts`
* `src/server/chat-handler.ts`, `src/server/index.ts`, `src/server/keys.ts`, `src/server/model-catalog.ts`, `src/server/plugin-inference.ts`, `src/server/pricing.ts`, `src/server/settings-body.ts`, `src/server/side-context-budget.ts`
* `components/model-catalog.ts`, `components/settings-signal.ts`, `components/settings/keys-section.tsx`, `components/settings/model-menu.tsx`, `components/stats-bar.tsx`

---

## 5. References

The initial implementation came from LearnHarness PR #1045. The native-session design also draws on OpenMausBot's [v0.1.193](https://github.com/milind-soni/OpenMausBot/releases/tag/v0.1.193) release and [Google sign-in changes](https://github.com/milind-soni/OpenMausBot/pull/8335), and its [later native steering changes](https://github.com/milind-soni/OpenMausBot/pull/8991). LearnHarness's [Claude Code integration](claude-code.md) is a reference for local CLI lifecycle and tool behavior, not for moving AGY's loop into Pi. These are engineering references, not provider approval of this application.
