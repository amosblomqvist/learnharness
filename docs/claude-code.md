# Claude Code

LearnHarness can use an externally installed **Claude Code CLI** as a model provider. This is separate from the Anthropic API and built-in subscription connections. The CLI owns authentication, routing, model access, and billing; LearnHarness does **not** guarantee subscription-only use.

## Set up

1. [Install and authenticate Claude Code](https://code.claude.com/docs/en/setup) outside LearnHarness, on **the machine running the LearnHarness server**, under its OS user. No always-running CLI process is needed.
2. Make the executable discoverable in that server's `PATH` or a common user/native installation location. On Windows, a directly runnable `claude.exe` is required; `claude.cmd` alone does not qualify. LearnHarness also checks WinGet Links (`%LOCALAPPDATA%\Microsoft\WinGet\Links`, with `~\AppData\Local` as the default root), Scoop shims (`%SCOOP%\shims` or `~\scoop\shims`), and the native executable inside a global npm install (`<npm prefix>\node_modules\@anthropic-ai\claude-code\bin`), which the `claude.cmd` shim launches. Desktop launch environments may differ from terminals.
3. Enable **Settings → Providers → External CLI → Claude Code**. This app-wide opt-in is **off by default**. Use **Check again** to refresh installation status.
4. Select a Claude Code model: `opus`, `sonnet`, `haiku`, or `fable`. These are CLI aliases, not pinned underlying versions.

The minimum version is **2.1.259** ([contract](../src/core/contracts/claude-code.ts)). The version check runs only `--version`, not inference. Version output such as `2.1.310 (Claude Code)` or `claude 2.1.330.1781` is accepted; the optional fourth numeric build component is ignored for display and minimum-version comparison. Settings and fresh model processes both check candidates in discovery order (PATH first, then known installation locations) and select the first executable meeting the minimum version, skipping old or unverifiable candidates. If none qualifies, model launch is refused. Passing proves neither account access, quota, billing method, nor complete protocol compatibility.

Install, update, sign in, and change CLI accounts externally. LearnHarness shows the [account source](#account-source) but has no reauthentication control. Disabling the opt-in blocks future requests without rewriting model selections or signing out the CLI; it does not interrupt an already admitted turn. Use normal cancellation for running work.

### Account source

Settings and model menus show whether Claude Code would use a Claude plan or an API key. LearnHarness runs `claude auth status --json` with the same environment as lessons and a five-second limit. This makes no model request and does not run an `apiKeyHelper` script. It is information only: API keys are never blocked.

| CLI reports | Settings | Model menus |
| --- | --- | --- |
| Claude login with a known plan and no key | Claude plan (Pro, Max, Team, or Enterprise) | Claude plan |
| API key, including one set beside a Claude login | API key | API key |
| `apiKeyHelper` | Key from the helper script | API key |
| Bedrock, Vertex, or another cloud provider | Cloud provider account | CLI billing |
| `ANTHROPIC_AUTH_TOKEN` or `CLAUDE_CODE_OAUTH_TOKEN` | Token; plan or API billing unclear | CLI billing |
| Signed out | Not signed in | CLI billing |
| Plan login beside a Console key saved by `/login`, a failed check, or unrecognized output | Couldn't determine the account | CLI billing |

With both a login and `ANTHROPIC_API_KEY`, lessons send the key. CLI 2.1.259 still reports `authMethod: "claude.ai"` there, so LearnHarness reads `apiKeySource` first. The server returns only the category and plan name. It does not log or return the rest of the output, which includes the account's email and organization. These results were checked on 2.1.259 and 2.1.358 with synthetic credentials and a local API stand-in. Settings checks on open and on **Check again**; model menus check each time they open.

## What goes through the CLI

LearnHarness keeps control of its agent loop, tools, questions, saved history, and jobs. It supplies prompts, relevant history, and tool results to the CLI's configured service.

The launcher removes credentials injected **only by LearnHarness's key store**. Original launch-environment credentials, native CLI authentication, and routing remain available and may affect billing. LearnHarness does not copy its saved API keys into this provider.

Each child runs without a shell in an empty temporary working directory. LearnHarness disables built-in tools, hooks, slash commands, CLI session persistence, and permission prompts, and exposes its own declared tools through a token-protected loopback MCP bridge. Streamed tool intent is insufficient: execution requires an authenticated MCP request whose unique identity, name, and arguments match the stream. There is no stdout-only fallback.

LearnHarness starts its Claude Code sessions in Manual mode (`default`), overriding the CLI's `permissions.defaultMode` for those sessions only. Explicit permission rules and managed policies still apply. Standalone Claude Code sessions are unaffected.

These are integration boundaries, **not an OS sandbox or a provider-policy certification**. User settings/authentication remain available. Managed settings still take precedence where the CLI defines them. Bounded CLI stderr is logged when the process closes, so server logs can contain CLI diagnostics.

### Instruction loading

LearnHarness forces `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1` in the child environment **and** inline settings, and pins `outputStyle: default`. User auth/routing settings remain available. The CLI's documented memory switch excludes user/project/managed-policy `CLAUDE.md` instructions, their imports/rules, and auto memory; it does not remove managed settings.

These controls depend on the CLI honoring them. With synthetic user files, user `CLAUDE.md`, rules, hooks, and output style did not reach the request on 2.1.259 or 2.1.358. Official documentation does not establish the switch's first supported version or exact startup evaluation order; managed settings can outrank inline settings. This is not a guarantee against every plugin instruction channel or CLI-added account context.

Official references: [memory switch](https://code.claude.com/docs/en/env-vars#variables), [managed instruction files](https://code.claude.com/docs/en/memory#deploy-organization-wide-claude-md), [settings precedence](https://code.claude.com/docs/en/settings#settings-precedence), and [settings environment values](https://code.claude.com/docs/en/settings-reference#env).

### Personal settings

LearnHarness still loads the user settings file, because it can hold keys and routing. Inline settings give these preferences neutral values for lessons only:

| Setting | Effect without the override |
| --- | --- |
| `language` | Adds a response-language instruction |
| `CLAUDE_CODE_EFFORT_LEVEL` | Replaces the effort chosen in LearnHarness |
| `alwaysThinkingEnabled`, `MAX_THINKING_TOKENS`, `CLAUDE_CODE_DISABLE_THINKING` | Can turn thinking off |

The variables are overridden whether they come from user settings or the server's environment. Managed settings can still win.

This is a fixed list, so a preference added by a later CLI can still reach lessons. These also still apply: model routing and restrictions (`ANTHROPIC_DEFAULT_*_MODEL`, `modelOverrides`, `availableModels`), `ANTHROPIC_CUSTOM_HEADERS`, `CLAUDE_CODE_EXTRA_BODY`, `CLAUDE_CODE_MAX_OUTPUT_TOKENS`, `DISABLE_PROMPT_CACHING`, `autoCompactWindow`, and permission rules. A `permissions.deny` rule matching `mcp__learnharness__*` removes the lesson tools.

## Questions, reuse, and cancellation

The persisted LearnHarness transcript—not a CLI saved session—is authoritative. A child normally exits after its final response. It can stay alive while tools await results, including a learner question, and resume only for the same owner/session and compatible history, tools, model, prompt, effort, and environment.

A harness tool called by its bare name (without `mcp__learnharness__`) or with unparsable JSON input is left for the CLI to reject. Skipped bare-name calls are logged as warnings with the tool name and session ID when available as short, single-line identifiers. The warning does not include call arguments or transcript content. These calls are not published as executable tools, and the CLI can continue with its own next response. This does not repair malformed input or change MCP admission. When a `send_to_user` is skipped for either reason in a response handed to the teacher, its narration guard rejects a built-in question if no valid preceding `send_to_user` in that response has delivered prose. This gives the model a chance to resend through MCP before posing the question. The signal is private to the running response, not part of the transcript. This shares the guard's two-block budget per run; it does not guarantee delivery or change non-question tool behavior.

When only one format in a quizzing pair is declared (`quiz`/`explain` for the teacher, `probe`/`recall` for the prober), the CLI may still emit a bare or MCP-prefixed call to the other format, for example after a settings switch. LearnHarness logs and skips that call without publishing or executing it. The CLI handles the rejection and the model can retry with a declared tool; LearnHarness does not translate the call or start another request. Valid sibling calls still need normal MCP admission, and the bridge rejects requests for undeclared tools.

Held children expire after **10 minutes** idle. The CLI MCP timeout is **30 minutes**, providing headroom rather than a general model deadline. If no eligible child remains after timeout/restart/configuration change, the next call starts fresh and replays active history as labelled user/assistant/tool text, preserving user/tool images. Historical Claude Code calls to tools the new child exposes use their current MCP names in the replay, as do results that match those calls. Other or ambiguous names are left as recorded. This only changes replay labels; it does not guarantee that the model will call the tool correctly. This is not CLI `--resume` or exact native-role/thinking restoration. Admitted compatibility failures are reported, not silently hidden by replay.

Fresh replay keeps the original blocks of a leading user message unlabelled and closes a segment after each later user-role message, including side-question references. When the next replay extends a user-ending replay without changing its earlier content or tool labels, it can reuse that prefix from a warm, eligible prompt cache. This does not recover the held child's native conversation. A replay ending in a text tool result (such as a late quiz answer) can still have a growing last block. Compaction, changes to exposed tools, or later tool calls/results that make an earlier tool label ambiguous can change the prefix. Cache hits depend on the CLI and service.

Abort terminates the child and active stream. Cancelling a queued tool request prevents later admission but cannot undo already admitted work. Normal exit, failure, abort, and idle expiry close bridge calls/listeners and remove temporary directories, escalating process termination if necessary. Cleanup is not guaranteed after an OS crash or forced server termination.

## Usage and troubleshooting

Tokens come from CLI stream usage, including cache counts. A best-effort local CLI query may report an effective context budget; it can be lower than the nominal model window because of CLI auto-compaction. Missing metadata leaves the maximum unknown, not guessed.

Dollar costs remain **unpriced** and menus say **Claude plan**, **API key**, or **CLI billing** ([account source](#account-source)). LearnHarness does not import successful CLI result-line dollar totals; internal zero rates are placeholders, not free inference. Check actual charges and entitlements independently. See [accounting](compaction-accounting.md).

| Symptom | Check |
| --- | --- |
| Model absent/unavailable | Enable opt-in; check executable discovery under the server's OS user/environment. |
| Not found, unchecked, or update required | Repair/update the external executable, then **Check again**. Each version probe times out after five seconds; checking several candidates can take longer. |
| Meets minimum but requests fail | Check the account line in Settings, then native authentication, routing, model access, and quota externally. |
| Model refused to complete the request | The provider declined the request. LearnHarness displays any refusal category and explanation supplied in the terminal stream; missing details leave the generic refusal message. |
| MCP identity/admission error | Investigate installed-CLI compatibility; do not bypass the bridge's admission checks. |
| Answer starts a new process | Expected after idle expiry, restart, or failed reuse validation. |
| No context maximum/dollar estimate | Missing budget metadata or CLI-controlled billing—not zero usage. |

## Maintainer entry points

[`src/agent/claude-code/`](../src/agent/claude-code/) contains discovery/launch, the account check, stream adaptation, MCP admission, reuse, replay, and context-window probing. The engine is registered in [`models.ts`](../src/agent/models.ts); credential provenance is in [`auth-env.ts`](../src/core/auth-env.ts). Settings status is exposed by [`server/claude-code.ts`](../src/server/claude-code.ts).

The `tests/claude-code-*.test.*` suites use synthetic CLI processes and MCP requests. They cover adapter contracts, not live account eligibility, provider approval, billing, or lesson quality.
