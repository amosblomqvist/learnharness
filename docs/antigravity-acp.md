# Antigravity (ACP) Integration — Architecture & ToS Compliance Record

This document records the exact technical architecture, runtime boundaries, and Antigravity Terms of Service compliance design of the **Antigravity (ACP)** integration in this LearnHarness fork (`feat/antigravity-acp`).

---

## 1. Summary

LearnHarness integrates with Google Antigravity strictly as a **third-party ACP (Agent Client Protocol) frontend** paired with a **standard loopback MCP server**:

* **Unmodified official binary:** Launches the user's locally installed, unmodified `agy` binary via its documented `agy acp --stdio` subcommand.
* **No OAuth handling:** LearnHarness never reads, extracts, stores, stages, or proxies Google/Antigravity OAuth tokens or credential files. Authentication is managed exclusively by `agy` outside LearnHarness.
* **No tool-loop hijacking / no raw API proxy:** `agy acp` owns the entire agent loop, model calls, and tool-execution loop end-to-end. LearnHarness does **not** pause `agy` on tool calls to drive an external `pi-agent-core` loop, and does **not** expose `agy` as an OpenAI-compatible or raw LLM API proxy.
* **Standard MCP server:** LearnHarness exposes its domain tools (lesson planning, knowledge graph, learner questions, etc.) over a standard JSON-RPC 2.0 MCP server (`127.0.0.1`, ephemeral port, per-turn random 32-byte Bearer token). Each `tools/call` executes the tool directly and returns the result immediately to `agy acp`.

---

## 2. Exact Runtime Behavior

### Process Launch (`src/agent/antigravity/acp-agent.ts`)
* **Executable discovery (`src/agent/antigravity/binary.ts`):** Locates `agy.exe` (Windows) or `agy` (POSIX) on `PATH` or standard install directories (`%LOCALAPPDATA%\agy\bin`, `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`). Direct `spawn()` with no shell (`windowsHide: true`).
* **Exact command & flags:**
  ```text
  agy acp --stdio --include-default-customizations=false --sandbox
  ```
* **Scoped ACP permissions:** Handles `session/request_permission` by approving only `mcp_learnharness_*` tool calls and declining unintended built-in shell/filesystem tools.
* **Persistent per-chat sessions:** Keeps one live `agy acp` session per `chatId` (15-minute idle expiry, reset automatically on phase/tool/system-prompt changes) so follow-up learner turns send only new delta messages and preserve prompt caching.
* **Working directory:** Fresh empty temporary directory (`lh-agy-acp-*` under `os.tmpdir()`), deleted when the session closes.
* **Environment:** `externalCliEnv()` (`src/core/auth-env.ts`), which strips API keys injected by LearnHarness's own key store and leaves the user's native OS/CLI environment untouched.
* **Version probe (`src/agent/antigravity/installation.ts`):** Settings → Providers → External CLI only runs `agy --version` (5s timeout, no auth or model calls). Minimum required version: `1.5.16`.

### ACP Wire Protocol (`src/agent/antigravity/acp-client.ts`)
LearnHarness speaks standard ACP JSON-RPC 2.0 over `stdin`/`stdout`:
1. `initialize` (`protocolVersion: 1`, `clientInfo: { name: "learnharness", version }`)
2. `session/new` (`cwd`, `mcpServers: [learnharnessMcpConfig]`, `_meta.antigravity.systemPrompt.append`)
3. `session/set_model` (`sessionId`, `modelId` mapped from model + thinking level via `toAcpModelId()`)
4. `session/prompt` (`sessionId`, `prompt` content blocks — text + images)
5. `session/cancel` on user abort

As `agy acp` runs its own loop, LearnHarness subscribes to `session/update` notifications (`agent_thought_chunk`, `agent_message_chunk`, `usage_update`) and renders them onto LearnHarness's UI SSE stream.

### Direct-Execution MCP Server (`src/agent/antigravity/mcp-server.ts`)
* Bound exclusively to `127.0.0.1:0` (loopback only, never exposed to the network).
* Authenticated with a fresh per-turn `Authorization: Bearer <64-hex-char random token>` header using constant-time comparison (`timingSafeEqual`).
* Handles standard MCP JSON-RPC 2.0 methods (`initialize`, `ping`, `tools/list`, `tools/call`).
* On `tools/call`, directly invokes `tool.execute(toolCallId, args, signal)` and returns the resulting `CallToolResult` immediately to `agy acp`.
* Closed and torn down as soon as the turn finishes or aborts.

### Tool-Free Fallback (`src/agent/antigravity/stream.ts`)
* For simple non-tool operations (e.g., compaction or side questions without tools), `streamAntigravity` runs a single plain `session/prompt` with `mcpServers: []`.
* If called with tools (`tools.length > 0`), it explicitly fails closed rather than acting as an MCP tool-loop bridge.

---

## 3. Compliance Boundary Check (vs. Prohibited Patterns)

| Pattern | Status in This Fork | Evidence |
| :--- | :--- | :--- |
| Running unmodified `agy` binary via documented ACP interface (`agy acp --stdio`) | **Yes (Used)** | `src/agent/antigravity/acp-agent.ts`, `acp-client.ts` |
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
* `src/agent/antigravity/installation.ts` — `agy --version` check
* `src/agent/antigravity/provider.ts` — Model catalog metadata & `toAcpModelId()`
* `src/agent/antigravity/acp-client.ts` — Standard ACP JSON-RPC 2.0 stdio client
* `src/agent/antigravity/mcp-server.ts` — Direct-execution loopback MCP server
* `src/agent/antigravity/acp-agent.ts` — True ACP frontend adapter for `chat-handler.ts`
* `src/agent/antigravity/stream.ts` — Tool-free single-turn ACP stream
* `src/agent/antigravity/transcript.ts` — Message/image to ACP `ContentBlock[]` converter
* `src/server/antigravity-config.ts` — Opt-in settings check
* `src/server/antigravity.ts` & `app/api/antigravity/route.ts` — Same-origin installation status endpoint
* `components/settings/antigravity-status.tsx` — Settings → Providers → External CLI toggle & status UI
* `tests/antigravity-acp.test.ts` — Unit tests

### Modified Wiring Files
* `src/agent/models.ts`, `src/agent/side-chat.ts`
* `src/core/index.ts`, `src/core/settings.ts`, `src/core/native-messages.ts`
* `src/server/chat-handler.ts`, `src/server/index.ts`, `src/server/keys.ts`, `src/server/model-catalog.ts`, `src/server/plugin-inference.ts`, `src/server/pricing.ts`, `src/server/settings-body.ts`, `src/server/side-context-budget.ts`
* `components/model-catalog.ts`, `components/settings-signal.ts`, `components/settings/keys-section.tsx`, `components/settings/model-menu.tsx`, `components/stats-bar.tsx`

---

## 5. Short Appeal Reference (If Ever Flagged by Automated Enforcement)

> I am using the unmodified official Antigravity CLI (`agy` v1.5.20+) exclusively through its documented Agent Client Protocol stdio server (`agy acp --stdio`) wrapped by a local third-party UI (a fork of open-source LearnHarness).
>
> * The UI does not read, extract, store, or stage any Google/Antigravity OAuth tokens or credentials; `agy` manages authentication directly.
> * The UI does not proxy Antigravity into a raw model API endpoint or hijack `agy`'s tool loop via a paused MCP bridge.
> * `agy acp` owns the full agent and tool execution loop; LearnHarness only renders ACP `session/update` events and exposes its local tutoring tools through a standard loopback MCP server passed via ACP `session/new` (`mcpServers`).
> * Full source code for the integration is available on branch `feat/antigravity-acp` (`src/agent/antigravity/`).
