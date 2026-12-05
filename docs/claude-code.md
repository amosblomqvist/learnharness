# Claude Code

Just Learn Things can use an externally installed **Claude Code CLI** as a model provider. This is separate from the Anthropic API and built-in subscription connections. The CLI owns authentication, routing, model access, and billing; Just Learn Things does **not** guarantee subscription-only use.

## Set up

1. [Install and authenticate Claude Code](https://code.claude.com/docs/en/setup) outside Just Learn Things, on **the machine running the Just Learn Things server**, under its OS user. No always-running CLI process is needed.
2. Make the executable discoverable in that server's `PATH` or a common user/native installation location. On Windows, a directly runnable `claude.exe` is required; `claude.cmd` alone does not qualify. Desktop launch environments may differ from terminals.
3. Enable **Settings → Providers and keys → External CLI → Claude Code**. This app-wide opt-in is **off by default**. Use **Check again** to refresh installation status.
4. Select a Claude Code model: `opus`, `sonnet`, `haiku`, or `fable`. These are CLI aliases, not pinned underlying versions.

The minimum version is **2.1.259** ([contract](../src/core/contracts/claude-code.ts)). The check runs only `--version`, not authentication or inference. Fresh model processes check again (once per executable: again only when the file is replaced or updated) and refuse old/unverifiable versions. Passing proves neither account access, quota, billing method, nor complete protocol compatibility.

Install, update, sign in, and change CLI accounts externally. Just Learn Things has no CLI account-status or reauthentication control. Disabling the opt-in blocks future requests without rewriting model selections or signing out the CLI; it does not interrupt an already admitted turn. Use normal cancellation for running work.

## What goes through the CLI

Just Learn Things keeps control of its agent loop, tools, questions, saved history, and jobs. It supplies prompts, relevant history, and tool results to the CLI's configured service.

The launcher removes credentials injected **only by the app's key store**. Original launch-environment credentials, native CLI authentication, and routing remain available and may affect billing. Just Learn Things does not copy its saved API keys into this provider.

Each child runs without a shell in an empty temporary working directory, one shared by all children for the server's lifetime: the CLI writes that path into the prompt and keys a `~/.claude/projects` folder on it. Just Learn Things disables built-in tools, hooks, slash commands, CLI session persistence, and permission prompts, and exposes its own declared tools through a token-protected loopback MCP bridge. Streamed tool intent is insufficient: execution requires an authenticated MCP request whose unique identity, name, and arguments match the stream. There is no stdout-only fallback.

These are integration boundaries, **not an OS sandbox or a provider-policy certification**. User settings/authentication remain available. Managed settings still take precedence where the CLI defines them. Bounded CLI stderr is logged when the process closes, so server logs can contain CLI diagnostics.

### Instruction loading

Just Learn Things forces `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1` in the child environment **and** inline settings, and pins `outputStyle: default`. User auth/routing settings otherwise remain available. The CLI's documented memory switch excludes user/project/managed-policy `CLAUDE.md` instructions, their imports/rules, and auto memory; it does not remove managed settings.

These controls depend on the CLI honoring them. Instruction isolation at the accepted minimum **2.1.259 has not been runtime verified**. Official documentation does not establish the switch's first supported version or exact startup evaluation order; managed settings can outrank inline settings. This is not a guarantee against every plugin instruction channel or CLI-added account context.

Official references: [memory switch](https://code.claude.com/docs/en/env-vars#variables), [managed instruction files](https://code.claude.com/docs/en/memory#deploy-organization-wide-claude-md), [settings precedence](https://code.claude.com/docs/en/settings#settings-precedence), and [settings environment values](https://code.claude.com/docs/en/settings-reference#env).

## Questions, reuse, and cancellation

The persisted Just Learn Things transcript—not a CLI saved session—is authoritative. A child normally exits after its final response. It can stay alive while tools await results, including a learner question, and resume only for the same owner/session and compatible history, tools, model, prompt, effort, and environment.

Held children expire after **10 minutes** idle. The CLI MCP timeout is **30 minutes**, providing headroom rather than a general model deadline. If no eligible child remains after timeout/restart/configuration change, the next call starts fresh and replays active history as labelled user/assistant/tool text, preserving user/tool images. This is not CLI `--resume` or exact native-role/thinking restoration. The replay is one content block per message (an assistant message shares its block with the tool results answering it), and the blocks join to the same text as one block would. Each replay therefore starts with the previous one block for block, so a fresh child reads the history up to the previous request from the prompt cache and writes only what is new: the last answer, the new message and the CLI's environment block. The first message of a chat is sent unlabelled, so the second turn rewrites it once. The cache looks back about 20 blocks, so a turn that adds more (a long tool run) is written whole once. Admitted compatibility failures are reported, not silently hidden by replay.

Abort terminates the child and active stream. Cancelling a queued tool request prevents later admission but cannot undo already admitted work. Normal exit, failure, abort, and idle expiry close bridge calls/listeners and remove the child's private temporary directory, escalating process termination if necessary. Cleanup is not guaranteed after an OS crash or forced server termination.

## Usage and troubleshooting

Tokens come from CLI stream usage, including cache counts (5-minute and 1-hour cache writes). A model slot's cache retention sets the CLI's cache lifetime: short is 5 minutes, long is 1 hour, none turns caching off; unset keeps the CLI's own (1 hour on a Claude subscription). A best-effort local CLI query may report an effective context budget; it can be lower than the nominal model window because of CLI auto-compaction. Missing metadata leaves the maximum unknown, not guessed.

Dollar costs remain **unpriced** and menus say **CLI billing**. Just Learn Things does not import successful CLI result-line dollar totals; internal zero rates are placeholders, not free inference. Check actual charges and entitlements independently. See [accounting](compaction-accounting.md).

| Symptom | Check |
| --- | --- |
| Model absent/unavailable | Enable opt-in; check executable discovery under the server's OS user/environment. |
| Not found, unchecked, or update required | Repair/update the external executable, then **Check again**. The bounded version probe times out after five seconds. |
| Meets minimum but requests fail | Check native authentication, routing, model access, and quota externally. |
| MCP identity/admission error | Investigate installed-CLI compatibility; do not bypass the bridge's admission checks. |
| Answer starts a new process | Expected after idle expiry, restart, or failed reuse validation. |
| No context maximum/dollar estimate | Missing budget metadata or CLI-controlled billing—not zero usage. |

## Maintainer entry points

[`src/agent/claude-code/`](../src/agent/claude-code/) contains discovery/launch, stream adaptation, MCP admission, reuse, replay, and context-window probing. The engine is registered in [`models.ts`](../src/agent/models.ts); credential provenance is in [`auth-env.ts`](../src/core/auth-env.ts). Settings status is exposed by [`server/claude-code.ts`](../src/server/claude-code.ts).
