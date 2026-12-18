# Antigravity (ACP) integration

The native ACP integration keeps authentication, model calls, native agent history and the agent loop in the official CLI; it is not a generic Gemini API replacement. It is an explicit opt-in, off by default, under Settings → Providers → External CLI.

The [Antigravity Additional Terms of Service](https://antigravity.google/terms-of-service) describe supported use of the unmodified harness through ACP, headless CLI and supported customizations, and prohibit reusing credentials, sharing entitlements and repurposing the harness as a raw model proxy. LearnHarness follows the native-agent architecture rather than a model-proxy architecture. This describes the implementation, not Google certification or a guarantee against enforcement. Check the current terms and your plan before enabling it.

---

## 1. Summary

The runtime integrates with Google Antigravity strictly as a **third-party ACP (Agent Client Protocol) frontend** paired with a **standard loopback MCP server**:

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
  agy acp --stdio --include-default-customizations=false --sandbox --process-per-session
  ```
* **Default native agent:** The official default agent (no `--agent` flag) runs the native loop. The custom-agent allowlist path reproduced the registry failure in upstream issue [#1603](https://github.com/google-antigravity/antigravity-cli/issues/1603); for now it is not used. [Antigravity 1.5.26](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.5.26) changed client-supplied MCP servers to lazy loading by default. LearnHarness requests eager loading of its own `learnharness` server using `_meta.antigravity.eagerMcpServers` on both `session/new` and `session/resume`, retaining exact-tool permission checks rather than approving the generic lazy dispatcher. `--include-default-customizations=false` suppresses the CLI's default customizations while leaving native auth and routing to the CLI, in the same spirit as the Claude Code integration's instruction-channel overrides.
* **Scoped ACP permissions:** A request must identify an exact registered active MCP tool; display titles and prefixes are not sufficient. Only `allow_once` can be selected. Unknown requests are declined. Native actions already permitted by the CLI's rules may bypass this callback, and `--sandbox` is a terminal sandbox, not a guarantee of a restricted native tool inventory. In particular, the default agent may expose native coding tools; the standalone check did not exercise or attest all of them. LearnHarness supplies its own tutoring tools and asks the native agent to use its file tools for learner files. If the main tutoring turn asks for a tool LearnHarness cannot approve and then ends without visible text or a real LearnHarness tool call, the chat gives a specific explanation with Retry. It does not record an assistant reply, publish a resume reference, or automatically rerun the turn.
* **Per-chat sessions:** Each app turn launches a fresh native process and one-shot MCP server. The official [ACP resume contract](https://agentclientprotocol.com/protocol/session-setup#resuming-sessions) restores a verified native session and reconnects its tools. Compatible follow-ups send only the new input, including a validated answer or cancellation for a posed question. Switching away does not discard an otherwise valid reference; switching back sends only what happened after the saved native prefix, with intervening replies bounded as historical context. Compatible tutoring phase changes can update the system-prompt append and reconnect the current tool registry on resume. A missing or incompatible reference instead starts a new native session; an expired native session can fall back to a new one only before prompt dispatch and after the failed process is confirmed stopped. There is no automatic retry after a prompt might have been sent.
* **History handoff:** A new native session continuing an existing conversation receives a one-time handoff from the active compaction cut, with thinking excluded and historical images replaced by placeholders. Current input and historical text share a UTF-8 byte budget independent of the model window: 192,000 bytes (the observed agy 1.5.30 request limit) minus 1 KiB for CLI framing. Current input is reserved first, followed by the relevant pending tool occurrence or validated sibling call-and-answer batch, necessary lesson context, any safe active compaction summary and the newest whole turns. Current learner input stays separate and is never shortened; if it alone exceeds the native request budget, the host refuses rather than sending a clipped answer. Antigravity still manages its own native context on ordinary follow-ups.
* **Local reference:** LearnHarness stores only the private native session ID, canonical message count and fingerprint binding the owner, model-visible projection and configuration. For an annotated plugin teaching question the fingerprint also binds occurrence metadata. The message count marks where future deltas start; it does not mean that every older message was sent in the bounded handoff. The reference is invalidated before native mutation and published only after a positive `session/close` acknowledgement, confirmed process retirement and durable settlement. Unconfirmed close or retirement remains a current-turn error. LearnHarness trusts the native CLI's successful resume; it cannot independently attest hidden native history. One-shot tasks require no saved reference and close the session only when advertised. Deleting a LearnHarness chat removes the local reference, not Antigravity's own session history.
* **Windows storage:** Accepting input and settling a native main or side turn requires an atomic rename, even when there is no saved native reference yet. A held file cannot trigger an in-place fallback for those writes. Ordinary writes keep their fallback even if they carry a reference from an earlier native turn.
* **Working directory:** A resumable session keeps its existing per-owner path under `os.tmpdir()`. LearnHarness reuses a real directory (not a link, and owner-only on POSIX) or recreates it at that path if missing; it does not remove it after a turn. Native tools may leave files in that workspace. A running LearnHarness process prevents overlapping runs in the same resumable workspace, even across different runtime chat keys, and keeps it blocked if writer retirement cannot be confirmed. This is not a cross-process lock: use one server per data/auth profile, and stop any leftover Antigravity process before restarting after a crash. A one-shot run without a resume owner uses a fresh random directory and removes it on a best-effort basis after retirement. On POSIX the runtime verifies child exit and retirement of its owned process group; it cannot attest escaped descendants. On Windows it checks the launched child’s exit, not all possible descendants.
* **Environment:** `externalCliEnv()` (`src/core/auth-env.ts`), which strips credentials injected by LearnHarness's own key store and leaves the user's native OS/CLI configuration untouched. CLI automatic updating is disabled for LearnHarness launches. Billing follows the CLI's own sign-in, configuration and ambient credentials, which may not be a consumer subscription. The provider label identifies the route, not a verified billing plan.
* **Installation gate (`src/agent/antigravity/installation.ts`):** Settings → Providers → External CLI checks `agy --version` (5s timeout). Minimum required version: `1.5.28`, with explicit eager loading of the LearnHarness MCP server. The version command's observed bare output line is parsed separately from the strict semantic version in `initialize.agentInfo.version`; unidentifiable, malformed or older runtimes (including `1.5.28-rc.1`) cannot create a session. Normal semantic-version ordering applies: newer versions above the supported minimum, including `1.5.29-rc.1`, are admitted but not individually proven.
* **Catalog discovery (`src/agent/antigravity/catalog.ts`):** Opt-in only. A disposable scratch-directory ACP session with no tools reads the signed-in CLI's model and thinking-level configuration options. A bounded survey selects the offered models to learn each model's own effort choices. No `authenticate` or `session/prompt` is sent, and the app does not inspect Antigravity credential files. The discovered models exist only in memory, cached for five minutes (failed checks for 15 seconds); **Check again** explicitly refreshes. Version and catalog checks disable CLI auto-updates (`AGY_CLI_DISABLE_AUTO_UPDATE=true`). The shared picker GET never waits for Antigravity: an opted-in cold-start read can request the dedicated status check independently, then refresh model choices once. A saved native task also prepares its catalog at admission. Offers require a supported installation, successful metadata discovery, acknowledgement of `session/close` when advertised, and bounded retirement of the launched process (its owned process group on POSIX). Unconfirmed retirement discards the offers and retains the scratch directory rather than removing it under a possible writer. Neither successful discovery nor an installed version establishes quota, inference success, or confinement of native tools.

### ACP Wire Protocol (`src/agent/antigravity/acp-client.ts`)
LearnHarness speaks standard ACP JSON-RPC 2.0 over `stdin`/`stdout`:
1. `initialize` (`protocolVersion: 1`, `clientInfo: { name: "learnharness", version }`)
2. `session/new` or verified `session/resume` (`cwd`, `mcpServers: [learnharnessMcpConfig]`, `_meta.antigravity.systemPrompt.append` and, for tool-bearing sessions, `_meta.antigravity.eagerMcpServers: ["learnharness"]`; resume also takes the saved session ID)
3. `session/set_config_option` for the advertised model ID, then its advertised thinking level, and default permission mode where offered. Model/effort selections are confirmed by the runtime's response. A permission-mode or effort acknowledgment may omit the active model; if it explicitly reports a different model from the selected one, setup fails before dispatch. Legacy `session/set_model` is used only for an exact ID offered by the legacy model list. The CLI's own default is retained where no supported effort option is advertised; no fabricated model suffix is sent.
4. `session/prompt` (`sessionId`, `prompt` content blocks — text + images)
5. `session/cancel` on user abort

As `agy acp` runs its own loop, LearnHarness subscribes to `session/update` notifications (`agent_thought_chunk`, `agent_message_chunk`, `usage_update`) and renders them onto LearnHarness's UI SSE stream. On runtimes supporting native mid-turn steering, a second `session/prompt` sends the new input. The host does not assume internal inference-step boundaries are observable. A main tutoring or practice turn that finishes without visible reply text or an admitted LearnHarness tool call reports an error rather than a successful empty turn. An answer already submitted to a posed question stays saved, but such a failed turn publishes no continuation reference and is not automatically replayed. The ACP `usage_update.used` and `size` reports describe occupancy and context budget, respectively; cumulative prompt usage is retained separately for accounting. Native occupancy and window reports apply only on the Antigravity route. After switching providers, LearnHarness uses the ordinary history estimator and context meter again, even before the next reply.

### Direct-Execution MCP Server (`src/agent/antigravity/mcp-server.ts`)
* Bound exclusively to `127.0.0.1:0` (loopback only, never exposed to the network).
* Authenticated with a private per-server `Authorization: Bearer <64-hex-char random token>` header using constant-time comparison (`timingSafeEqual`); foreign browser origins are rejected.
* Handles standard MCP JSON-RPC 2.0 methods (`initialize`, `ping`, `tools/list`, `tools/call`). A tool-bearing turn cannot dispatch its prompt until a successful authenticated `tools/list` response for the exact current registry has finished. An authenticated premature `tools/call` latches setup failure even if a later tool-list request succeeds. Discovery requests outside the MCP endpoint perform no actions.
* On `tools/call`, runs Pi's public `runToolCall` with the original tool schema and hooks, including preparation, validation, tool updates and error results. AGY receives the result and decides its next native model step.
* Only an active native prompt admits tool executions. One server and bearer are valid for one app run; the next run reconnects a fresh server on native resume. Google fixed persistence of client-provided MCP headers in [1.5.26](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.5.26), below the supported minimum. Each bearer authorizes only an ephemeral loopback server, revoked on retirement. It is not a Google account credential. Requests are bounded to 16 MiB and executed serially. A successful learner-question stop revokes admission immediately, including queued sibling calls; ACP does not expose a reliable model-issued batch boundary. Disconnect or failed response delivery makes the native run uncertain and revokes admission. Cancellation aborts the turn and suppresses stale callbacks. An already-running tool that ignores cancellation cannot be forcibly interrupted by the host.
* Set `LH_AGY_DIAGNOSTICS=1` on the LearnHarness server for opt-in aggregate ACP/MCP counts (registry/list readiness, native action kinds, permission callbacks and LearnHarness tool calls). These diagnostics omit raw tool parameters and output, paths, session IDs and credentials. Counts describe observed ACP notifications, permission callbacks and MCP requests, not an exhaustive record of native actions.
* Host-side preparation and validation run at observable tool boundaries before returning results where feasible. Native step counts and exact timing between internal inference steps are not observable; input delivery is tracked only after actual prompt dispatch, not after preparation.

### No generic raw inference route
Antigravity model metadata is not registered as a Pi stream provider. The generic stream guard and plugin `inference.stream`/`complete` refuse Antigravity. Managed native tasks use the ACP agent route, subject to the same opt-in and version checks. Side-question threads and managed plugin conversations have their own optional private reference, bound to the durable chat/thread or plugin-storage/definition/record identity. A fresh side session quotes the same spoiler-safe lesson shown to other side models. It keeps the redacted state of any open assessment and the relevant anchor, but ordinary lesson turns can be dropped, and the private compaction summary is never sent. When comparing lesson and side-thread turns for space, only the last projected contribution dates each turn. Ordinary native follow-ups do not resend prior lesson or assistant text. The fingerprint covers saved side questions, quotes and answers, not transient lesson and working context. Managed plugin conversations can also resume or start a fresh session with a bounded handoff that uses the validated, saved prepared input shown to the learner. A validated answer to an exact pending input-tool occurrence is accepted atomically with local reference invalidation; a local refusal before acceptance leaves it pending. One-shot managed workers never use a persistent native reference.

---

## 3. Runtime boundary checks

| Pattern | Status in This Fork | Evidence |
| :--- | :--- | :--- |
| Running unmodified `agy` binary via native ACP interface | **Yes** | `src/agent/antigravity/acp-agent.ts`, `acp-client.ts` |
| Wrapping `agy` with a third-party UI via ACP | **Yes** | `src/server/chat-handler.ts` (`createAcpFrontendAgent`) |
| Providing domain tools via a standard MCP server | **Yes; live tutoring and question continuation verified on supported minimum 1.5.28** | `src/agent/antigravity/mcp-server.ts` |
| Extracting, reading, storing, or staging OAuth tokens/grants | **No (Never)** | No credential/OAuth code anywhere in `src/agent/antigravity/` |
| Reverse-engineering internal Google/Cloud Code endpoints | **No (Never)** | Communicates only with local `agy acp --stdio` |
| Driving an external agent's tool loop through a paused MCP bridge or raw inference API | **No** | MCP executes tools directly; no Pi stream registration; generic plugin raw inference refuses AGY |
| Exposing `agy` as a raw OpenAI/LLM HTTP API proxy | **No (Never)** | No proxy endpoint exists |

---

### Live conformance evidence

A historical standalone check on 1.5.25 confirmed that the default native agent could invoke a synthetic MCP echo tool and resume with a fresh MCP connection. That version is below the supported minimum. On 1.5.28, with explicit eager registration, five synthetic in-app prompts on `gemini-4-hydrogen` at medium effort verified a fresh lesson (`list_sessions`), an interactive `ask_user_question` pose, a resumed learner answer producing a new `probe` pose, and a side question with native follow-up. Each of the three tutoring turns successfully listed all 11 current tools and executed one LearnHarness MCP call with an exact allow-once permission. The two side turns were tool-free. ACP reported no native tool actions on those five turns; this observation does not establish confinement. The supported minimum is 1.5.28, not a claim that every newer version or account configuration has been tested.

## 4. File Inventory (`feat/antigravity-acp`)

### New Files
* `src/core/contracts/antigravity.ts` — Provider ID (`"antigravity"`), minimum CLI version (`1.5.28`), and status type
* `src/agent/antigravity/constants.ts` — API ID (`"antigravity-acp"`) and error messages
* `src/agent/antigravity/binary.ts` — Local `agy` binary discovery
* `src/agent/antigravity/installation.ts` — Version and ACP runtime identity checks
* `src/agent/antigravity/provider.ts` — Fail-closed guard against raw Pi streams; Antigravity metadata is resolved separately for managed ACP tasks, with no Pi provider registration
* `src/agent/antigravity/catalog.ts` — Prompt-free metadata discovery and in-memory catalog
* `src/agent/antigravity/model-selection.ts` — Advertised model, effort and permission mode selection
* `src/agent/antigravity/acp-client.ts` — Standard ACP JSON-RPC 2.0 stdio client
* `src/agent/antigravity/diagnostics.ts` — Opt-in sanitized aggregate observations
* `src/agent/antigravity/mcp-server.ts` — Direct-execution loopback MCP server
* `src/agent/antigravity/acp-agent.ts` — Native ACP frontend adapter and session synchronization
* `src/agent/app-agent.ts` — App agent factory selecting the correct loop before observers bind
* `src/core/antigravity-resume.ts` — Local native session resume reference
* `src/store/chats.ts` — Durable resume reference invalidation and settlement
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

The initial implementation came from LearnHarness PR #1045. The native-session design also draws on OpenMausBot's [v0.1.193](https://github.com/milind-soni/OpenMausBot/releases/tag/v0.1.193) release and [Google sign-in changes](https://github.com/milind-soni/OpenMausBot/pull/8335), and its [later native steering changes](https://github.com/milind-soni/OpenMausBot/pull/8991). LearnHarness's [Claude Code integration](claude-code.md) is a reference for local CLI lifecycle and tool behavior, not for moving AGY's loop into Pi. These are engineering references, not provider approval of this application. In the [December 8 suspension discussion](https://discuss.ai.google.dev/t/antigravity-access-suspended-while-using-agy-acp-with-a-custom-agent-and-systemprompt-append-from-opencode-which-part-is-not-allowed/210892), Google support confirmed the unmodified ACP harness, custom agents, MCP and documented `systemPrompt.append` are permitted; it could not determine whether the reported host-owned full-history replay or other behavior contributed to the suspension. LearnHarness does not automatically replay the full transcript. It sends bounded historical context only when beginning a new native conversation or bridging a verified switch back.
