# Antigravity Terms of Service & Enforcement Risk Assessment

> **Snapshot & disclaimer (December 2026):** This document is LearnHarness's own technical engineering assessment of how its Antigravity integration interacts with Google's policies and automated enforcement. It is **not** legal advice and **not** an official compliance rating from Google. Google does not publish its automated anti-abuse (`policy_guardian`) classifier rules, and Google's interpretation or enforcement can change at any time.

Official Google references:
- [Google Antigravity Additional Terms of Service](https://antigravity.google/terms/)
- [Google Antigravity FAQ](https://antigravity.google/docs/faq)
- [Antigravity ACP Documentation](https://antigravity.google/docs/ide/extensions/acp/)
- [Anthropic Commercial Terms](https://www.anthropic.com/legal/commercial-terms) *(applies only if a third-party Claude model is selected/exposed)*

---

## 1. Executive Summary (Risk Tiers)

LearnHarness splits Antigravity features into three estimated risk tiers. All higher-risk switches sit under **Settings → Providers → Antigravity → Advanced settings** and are **off by default**.

| Tier | Switches | What it enables | Estimated risk & notes |
| --- | --- | --- | --- |
| **Low** *(default)* | All optional usage switches off | Interactive chats (`prober`, `teacher`, `practice`) and side questions over unmodified `agy acp` with declared LearnHarness MCP tools only. | Lowest operational footprint LearnHarness can achieve within ACP, **not zero risk** (see [Section 5](#5-remaining-risk-factors-in-default-mode-why-risk-is-not-zero) for Section 6(b) grey areas and automated false positives). |
| **Moderate** *(opt-in)* | `ACK context preloading`, `Auto-retry empty responses`, or `Allow plugin inference` | Splits prompts > 190 KB into synthetic `ACK` turns, sends a hidden follow-up prompt on thinking-only stops, or lets LearnHarness plugins invoke Antigravity directly. | Adds synthetic/automated turn patterns or third-party plugin traffic (plugin risk depends on the plugin). |
| **Moderate to high** *(opt-in)* | `Allow background use` *(plus `Allow plugin inference` for background plugin calls)* | Antigravity as the compaction model, follow-up wakes without a click, background subagent jobs (`researcher`, `demoBuilder`, `visualMaker`, `pdfReader`), knowledge-graph extraction (`extractor`, `auditor`), and `purpose: "background"` plugin calls. | Runs autonomous multi-step loops and chunked prompts without a direct user turn. |

---

## 2. Google's Terms vs. Real-World Enforcement (December 2026)

### Section 6 boundaries
Under **Section 6** of the [Google Antigravity Additional Terms of Service](https://antigravity.google/terms/) and the [Antigravity FAQ](https://antigravity.google/docs/faq):

- **Explicitly permitted:** Running the **unmodified** Antigravity harness (`agy`) through its supported interfaces — including wrapping it with a third-party UI via the Agent Client Protocol (ACP), calling it as a tool or subagent from another harness, running the CLI in headless mode (`agy -p`), and extending it via custom agents, MCP servers, skills, rules, hooks, plugins, or supported prompt extensions.
- **Explicitly prohibited:**
  - **6(a) Credential extraction/reuse:** Using Antigravity entitlements or credentials (such as OAuth tokens) directly inside third-party software outside the official Antigravity runtime.
  - **6(b) Runtime bypass / raw model proxying:** Modifying or bypassing the Antigravity runtime, or repurposing the Antigravity harness to act as a **raw model proxy for an external agent loop or inference backend**.
  - **6(c) Entitlement sharing:** Sharing, pooling, or reselling individual entitlements across multiple users.

### Practical enforcement realities
1. **Antigravity-only blast radius:** Violations or automated `403 TOS_VIOLATION` flags suspend **Antigravity access only** and **do not affect your broader Google Account** (Gmail, Drive, Photos, etc.).
2. **Single-appeal policy:** Google provides an appeal form for an initial suspension, **but accounts reinstated once and flagged a second time are subject to permanent Antigravity suspension with no further appeal**.
3. **Opaque automated detection & support limits:** Google support cannot inspect specific classifier triggers, verify third-party integrations, or manually expedite/reinstate accounts. Appeals run in periodic batch cycles over days or weeks with no outbound status email, and temporary portal/client desynchronizations (portal showing "Active" while the CLI still returns `403`) have been observed.
4. **Telemetry vs. service inspection:** LearnHarness passes `--disable-telemetry` by default, which disables optional CLI telemetry. Per Google's Terms, Google still processes request and interaction metadata needed to provide the service and enforce anti-abuse checks.

---

## 3. What LearnHarness Guarantees (Strictly Avoided Violations)

LearnHarness is engineered to stay strictly clear of Section 6(a), 6(c), and binary-tampering prohibitions:

- **Unmodified official runtime only:** Runs Google's official `agy` binary (or user-configured official binary / legacy `agy_acp_server`) without patching binaries or intercepting internal HTTP calls.
- **Zero OAuth token extraction:** Never reads, decrypts, refreshes, stores for external use, or replays Antigravity OAuth tokens against Google APIs (`daily-cloudcode-pa`, etc.). Credential readiness checks read only token presence (boolean) or Windows `cmdkey` metadata.
- **No silent API-key billing:** Scrubs ambient `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `GOOGLE_APPLICATION_CREDENTIALS`, and Vertex/GCloud project variables from Antigravity child processes.
- **Honest client identity:** Identifies itself in ACP `initialize` as `{ name: "learnharness", version }` — never spoofs Zed, JetBrains, Android Studio, or Xcode. *(Per Google's ACP documentation, third-party models such as Claude are only exposed to those allowlisted IDE clients, not arbitrary ACP clients.)*
- **Base system prompt preserved:** Uses `_meta.antigravity.systemPrompt.append` with an honest ACP/MCP framing preamble rather than stripping or replacing Antigravity's built-in system prompt.
- **Single-user consent flow:** Displays a single-user, Terms of Service, Interactions, and Anthropic Commercial Terms notice before starting Google OAuth sign-in.

---

## 4. Default-Mode Mitigations Already Implemented

With all **Advanced settings** usage switches off, LearnHarness applies several safeguards to minimize proxy-like traffic patterns:

| Area | Implemented mitigation |
| --- | --- |
| **Native session continuity** | Parks the live `agy` process across LearnHarness tool waits (up to 150 s on CLI) and persists a non-destructive 4-entry `session/fork` checkpoint ring keyed on `{ provider, id, api }` with canonical JSON hashing and case-insensitive Windows path validation, sending only new user deltas. |
| **Single-prompt cold-start replays** | When a cold start is unavoidable (model switch, history edit, expired checkpoint, compaction), the replay is one prompt within the CLI's 190,976-byte request limit. Older turns beyond it go to the local read-only Inline-MCP context store (`lh_search_session_context`, `lh_read_session_context`) instead of `ACK` turns. Main-chat replays carry a summary of the offloaded part, written by the compaction model (never Antigravity while background use is off) and cached per history state. Replays are not size-capped below the request limit, so a cold start can send up to about 190 KB in one prompt. |
| **Isolated side-question threads** | Follow-ups and retries within an existing side-question thread reuse an isolated per-thread `session/fork` namespace (`antigravitySideSessionId`) instead of launching fresh stateless replays, without touching the main lesson's checkpoints or spoiler boundary. |
| **No routine account or quota probes** | Opening or polling Settings reads the 15-minute account cache. Local `--version` checks are cached separately per executable and may run on a cold lookup, after a binary change or when retrying a failed check. Account email and `agy usage` quotas are fetched once automatically after sign-in and otherwise only on explicit **Refresh usage** / **Check CLI status** clicks and when **Session stats** open with an Antigravity model selected and the cache is older than 5 minutes. |
| **Minimal model discovery** | Startup and enabling Antigravity do not trigger background ACP discovery. Discovery runs only after sign-in, explicit CLI installation, an actual CLI version change on update, or manual **Refresh model list**, and skips redundant probing for the default initial model when `session/new` already reports `thought_level`. |
| **Standard ACP permission denials** | Unapproved native tools requested via `session/request_permission` are declined using `reject_once` (falling back to `cancelled` only when `reject_once` is not offered) instead of aborting the whole turn. |
| **Strict 1-user-action = 1-turn** | No hidden auto-retry on thinking-only stops (`autoRetryEmptyResponses` off), no follow-up wakes, no background subagents, no graph extraction, and no plugin inference on Antigravity. Finished results from other models never start a turn on their own: they ride the learner's running or next run, and what waits when the learner's own run ends cleanly (the lesson start after the probe, job results) continues in at most one foreground turn right after it. Later results wait for a **Continue** / **Start lesson** click. |
| **Compaction off Antigravity** | Session compaction summarizes with the chosen compaction model (default: the cheap slot), which cannot be an Antigravity model while background use is off. Antigravity never receives a tool-less summarizer prompt; the next user turn cold-starts the session from the summary. |

---

## 5. Remaining Risk Factors in Default Mode (Why Risk Is Not Zero)

Even with every opt-in switch off, automated systems and Section 6(b) leave **residual risk**:

| Factor | What happens on the wire / locally | Why it matters under Section 6(b) / automated detection | Relative impact |
| --- | --- | --- | --- |
| **1. External agent loop (`Pi`) & parked MCP tools** | LearnHarness disables ACP `fs`/`terminal` capabilities, suppresses `run_workflow` and `search_web` via `_meta.antigravity.disabledTools`, declines any other native tool permissions, and parks HTTP MCP calls on the `learnharness` bridge while Pi runs LearnHarness tools (`ask_user_question`, quizzes, plan tools, etc.). | Google's line between *"permitted third-party ACP UI with MCP"* and *"prohibited raw model proxy for an external agent loop"* remains a grey area in practice. Unmodified `agy acp` setups with custom MCP loops have reported automated `403 TOS_VIOLATION` flags. | **Primary architectural factor** |
| **2. First turn of each new side-question thread** | Opening a new side thread on a selected passage starts a fresh tool-less `session/new` (`tools: []`) carrying the `<lesson>` snapshot (to preserve the main teacher spoiler boundary). Follow-ups in that thread fork cleanly, but each distinct anchor starts a new session. | Opening many separate side threads in a single lesson generates multiple short-lived, tool-less sessions. Returning to an older thread after advancing the lesson also changes `<lesson>` and triggers a replay. | **Low to moderate** *(scales with number of distinct threads)* |
| **3. Unavoidable cold-start replays** | Model ID switches, history edits, or pruned/expired checkpoints start a fresh `session/new` with serialized `[user]` / `[assistant]` / `[tool call]` / `[tool result]` transcript blocks (up to the 190 KB request limit inline + read-only MCP store). | Frequent synthetic history replays look less like native editor chat continuation and more like stateless host replay; replays near the request limit make each one larger. | **Low to moderate** *(rare in steady single-model chats)* |
| **4. Post-login `login --status` & `usage` check** | Once after OAuth sign-in, on manual **Refresh usage**, and when **Session stats** open with an Antigravity model and the cached quota is older than 5 minutes, LearnHarness runs `agy login --status` (account email) and `agy usage --json` (quotas). Only a quota-classified Antigravity failure may run one additional `agy usage --json` check, after closing the failed worker and only if the profile is free. | Accounts combining `agy acp` with headless `agy -p "/usage"` checks have been among reported automated flags; LearnHarness uses the documented `agy usage` command instead, and a single post-login check (15-min cache) is far quieter than periodic polling. | **Low** *(higher if **Refresh usage** is clicked repeatedly)* |
| **5. Undocumented local CLI / profile mechanisms** | Per-worker ephemeral `--gemini-dir` writing `config/mcp_config.json` (`timeoutSeconds: -1`, `tools.<name>.eager: true`), `_meta.antigravity.disabledTools`, and `antigravity-keyring-unavailable` + `AGY_ACP_FORCE_FILE_STORAGE=1`. | These do not extract OAuth tokens, but they rely on undocumented CLI internals rather than pure minimal editor ACP (`agy acp`), increasing divergence from first-party clients and breakage risk across `agy` updates. | **Low (enforcement) / Moderate (CLI fragility)** |
| **6. Account & network multipliers *(outside LearnHarness)*** | VPN/exit-IP hops, country/payments-profile mismatches, multi-machine/account sharing, or using an account that already used its one-time appeal. | Automated Trust & Safety flags combine client traffic with IP/account signals. On a previously reinstated account, **any** second false positive can be permanent. | **High multiplier on blast radius** |

---

## 6. Additional Risk Factors for Opt-In Switches (Off by Default)

| Switch | Extra behavior | Why it elevates Section 6(b) risk | Relative impact |
| --- | --- | --- | --- |
| **ACK context preloading** (`ackContextPreloading`) | Splits prompts > 190 KB into sequential hidden `session/prompt` turns instructing the model to reply `"ACK"`. | Artificial multi-turn prompt-stuffing sequences strongly resemble proxy/context-injection workarounds. | **Moderate** *(triggered on > 190 KB prompts)* |
| **Auto-retry empty responses** (`autoRetryEmptyResponses`) | Automatically sends a synthetic user prompt when a turn ends with thinking only and no visible text or tool call. | Generates an automated follow-up prompt without direct user action. | **Moderate** *(low frequency, but adds a hidden unprompted turn)* |
| **Allow plugin inference** (`allowPluginInference`) | Exposes Antigravity models to installed LearnHarness plugins (`inference.catalog()` / `stream()` / `complete()`). | Third-party plugins can run arbitrary toolless or looping prompts over your Antigravity account. | **Moderate** *(depends on plugin behavior)* |
| **Allow background use** (`allowBackgroundUse`) | Allows Antigravity as the compaction model, queued follow-up wakes without a click, background subagent jobs, knowledge-graph extraction, and (with `Allow plugin inference`) background plugin calls. | High-frequency, autonomous multi-agent/chunking traffic without direct user turns is the closest pattern to an external inference backend. | **Moderate to high** *(highest autonomous/non-interactive traffic)* |

---

## 7. Lower-Risk & Sanctioned Alternatives

- **Zero Antigravity ToS risk:** If you want strict compliance guarantees for LearnHarness's external Pi agent loop — especially if you rely on **background jobs, graph extraction, or plugin inference**, or if your Google account has **already used its one-time Antigravity appeal** — use a standard **Gemini API key** (Google AI Studio or Vertex AI) via LearnHarness's Google provider instead of an Antigravity subscription.
- **If you choose to use Antigravity (beta):**
  - Keep all **Advanced settings** usage switches (`ACK context preloading`, `Auto-retry empty responses`, `Allow background use`, `Allow plugin inference`) **off**.
  - Avoid rapid model switching, frequent **Refresh usage** clicks, or VPN/region changes during sessions.
  - Do not connect an account whose Antigravity access has already been reinstated once after a prior ToS suspension.
