# Claude Code

LearnHarness can use an externally installed **Claude Code CLI** as a model provider. This is separate from the Anthropic API and built-in subscription connections. The CLI owns authentication, routing, model access, and billing; LearnHarness does **not** guarantee subscription-only use.

This is also the only way LearnHarness uses a **Claude subscription** (Pro, Max, Team, Enterprise). Anthropic does not permit third-party apps to offer Claude.ai login or to collect, store, or relay Claude.ai credentials ([Claude Code legal and compliance](https://code.claude.com/docs/en/legal-and-compliance#authentication-and-credential-use)), so there is no built-in Claude subscription connection. Sign-in always completes in the unmodified Claude Code CLI.

## Set up

1. [Install Claude Code](https://code.claude.com/docs/en/setup) on **the machine running the LearnHarness server**, under its OS user. No always-running CLI process is needed.
2. Make the executable discoverable in that server's `PATH` or a common user/native installation location. On Windows, a directly runnable `claude.exe` is required; `claude.cmd` alone does not qualify. For a global npm install, LearnHarness also looks for the `claude.exe` inside the package (`<npm prefix>\node_modules\@anthropic-ai\claude-code\bin`), which the `claude.cmd` shim launches. Desktop launch environments may differ from terminals.
3. Enable **Settings → Providers → External CLI → Claude Code**. This app-wide opt-in is **off by default**. Use **Check again** to refresh installation and sign-in status.
4. Sign in with your Claude account: **Sign in with Claude** in the desktop app, or `claude auth login` in a terminal (see [Sign-in](#sign-in)).
5. Select a Claude model by name, e.g. **Claude Opus 5.5** (see [Claude models and routes](#claude-models-and-routes)).

The minimum version is **2.1.259** ([contract](../src/core/contracts/claude-code.ts)). The version check runs only `--version`, not authentication or inference. Fresh model processes check again and refuse old/unverifiable versions. Passing proves neither account access, quota, billing method, nor complete protocol compatibility.

Install and update the CLI externally. Disabling the opt-in blocks future requests without rewriting model selections or signing out the CLI; it does not interrupt an already admitted turn. Use normal cancellation for running work.

## Sign-in

Once the CLI meets the minimum version, Settings shows how it is signed in, read from `claude auth status --json`: the plan and account email for a Claude subscription login, or a warning when it uses an API key, a cloud provider, or an environment access token instead. Those other methods keep working; the warning only says who bills them. Only the sign-in state, method, plan, and email reach the browser—never tokens, paths, or organization IDs.

In the **desktop app**:

- **Sign in with Claude** runs `claude auth login --claudeai`. The CLI opens your browser to claude.ai and finishes through its own localhost callback; its tokens stay in Claude Code's own storage. LearnHarness does not show or log the authorization URL and never relays a pasted code, so if the browser does not open or the callback fails, **Cancel** and run `claude auth login` in a terminal. There is no time limit; the attempt runs until it finishes, fails, or is cancelled.
- **Sign out** runs `claude auth logout` after a confirmation. It signs the CLI out on the whole machine, including Claude Code in your terminal. It cannot remove credentials that come from environment variables.

In **web/dev mode** the buttons are absent and the sign-in endpoint refuses changes, because the CLI and the browser it opens belong to the server's machine, which other visitors may share. Run `claude auth login` or `claude auth logout` in a terminal there.

## Claude models and routes

Each Claude model appears **once** in the model menus, by name (e.g. **Claude Opus 5.5**), and is stored as the Anthropic model (`anthropic/claude-opus-5-5`). The route that serves it is chosen per request:

- **Anthropic API key set:** the Anthropic API serves it, priced per token.
- **No Anthropic API key, Claude Code enabled and installed:** Claude Code serves the same model (`--model claude-opus-5-5`) through your own Claude sign-in; menus show the same API prices.
- Neither: the model is unavailable, as before.

So deleting or adding the API key changes the route, never a session's, slot's, or shortlist's model. The route shows in the quick menu's hover hint. Claude Code offers the same exact models as the API route, from LearnHarness's bundled Anthropic catalog; a model your plan does not include fails with the CLI's own error. Fast mode through Claude Code follows the CLI's rule (Claude Opus 5.x and 4.8). A key that is set but refused (for example a disabled organization) does not switch routes.

Selections saved by older builds under the CLI aliases (`claude-code/opus`, `sonnet`, `haiku`, `fable`) read as `anthropic/claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5`, and `claude-fable-5-2`.

## What goes through the CLI

LearnHarness keeps control of its agent loop, tools, questions, saved history, and jobs. It supplies prompts, relevant history, and tool results to the CLI's configured service.

The launcher removes credentials injected **only by LearnHarness's key store**. Original launch-environment credentials, native CLI authentication, and routing remain available and may affect billing. LearnHarness does not copy its saved API keys into this provider.

Each child runs without a shell in an empty temporary working directory. LearnHarness disables built-in tools, hooks, slash commands, CLI session persistence, and permission prompts, and exposes its own declared tools through a token-protected loopback MCP bridge. Streamed tool intent is insufficient: execution requires an authenticated MCP request whose unique identity, name, and arguments match the stream. There is no stdout-only fallback.

These are integration boundaries, **not an OS sandbox or a provider-policy certification**. User settings/authentication remain available. Managed settings still take precedence where the CLI defines them. Bounded CLI stderr is logged when the process closes, so server logs can contain CLI diagnostics.

### Instruction loading

LearnHarness forces `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1` in the child environment **and** inline settings, and pins `outputStyle: default`. User auth/routing settings otherwise remain available. The CLI's documented memory switch excludes user/project/managed-policy `CLAUDE.md` instructions, their imports/rules, and auto memory; it does not remove managed settings.

These controls depend on the CLI honoring them. Instruction isolation at the accepted minimum **2.1.259 has not been runtime verified**. Official documentation does not establish the switch's first supported version or exact startup evaluation order; managed settings can outrank inline settings. This is not a guarantee against every plugin instruction channel or CLI-added account context.

Official references: [memory switch](https://code.claude.com/docs/en/env-vars#variables), [managed instruction files](https://code.claude.com/docs/en/memory#deploy-organization-wide-claude-md), [settings precedence](https://code.claude.com/docs/en/settings#settings-precedence), and [settings environment values](https://code.claude.com/docs/en/settings-reference#env).

## Questions, reuse, and cancellation

The persisted LearnHarness transcript—not a CLI saved session—is authoritative. A child normally exits after its final response. It can stay alive while tools await results, including a learner question, and resume only for the same owner/session and compatible history, tools, model, prompt, effort, and environment.

Held children expire after **10 minutes** idle. The CLI MCP timeout is **30 minutes**, providing headroom rather than a general model deadline. If no eligible child remains after timeout/restart/configuration change, the next call starts fresh and replays active history as labelled user/assistant/tool text, preserving user/tool images. This is not CLI `--resume` or exact native-role/thinking restoration. Admitted compatibility failures are reported, not silently hidden by replay.

Abort terminates the child and active stream. Cancelling a queued tool request prevents later admission but cannot undo already admitted work. Normal exit, failure, abort, and idle expiry close bridge calls/listeners and remove temporary directories, escalating process termination if necessary. Cleanup is not guaranteed after an OS crash or forced server termination.

## Usage and troubleshooting

Tokens come from CLI stream usage, including cache counts. A best-effort local CLI query may report an effective context budget; it can be lower than the nominal model window because of CLI auto-compaction. Missing metadata leaves the maximum unknown, not guessed.

Dollar costs are estimated at the **Anthropic API's rates for the same model**: input, output, cache reads, and cache writes, with one-hour cache writes at twice the input rate. Menus show those prices. This is an API-equivalent estimate, not what a Claude plan charges; LearnHarness does not import successful CLI result-line dollar totals. Turns recorded before the one-hour write split was captured price their cache writes at the five-minute rate. Check actual charges and entitlements independently. See [accounting](compaction-accounting.md).

| Symptom | Check |
| --- | --- |
| Model absent/unavailable | Enable opt-in; check executable discovery under the server's OS user/environment. |
| Not found, unchecked, or update required | Repair/update the external executable, then **Check again**. The bounded version probe times out after five seconds. |
| Not signed in, or sign-in status could not be checked | Sign in with **Sign in with Claude** (desktop) or `claude auth login`; compare with `claude auth status` in a terminal under the server's OS user. |
| Sign-in didn't finish | The browser callback failed or the CLI exited. Run `claude auth login` in a terminal, then **Check again**. |
| Signed in but billed outside your plan | The warning names the method. Check `claude auth status` and the server's launch environment (for example `ANTHROPIC_API_KEY` or a third-party provider setting) outside LearnHarness. |
| Meets minimum but requests fail | Check routing, model access, and quota externally. |
| Model refused to complete the request | The provider declined the request. LearnHarness displays any refusal category and explanation supplied in the terminal stream; missing details leave the generic refusal message. |
| MCP identity/admission error | Investigate installed-CLI compatibility; do not bypass the bridge's admission checks. |
| Answer starts a new process | Expected after idle expiry, restart, or failed reuse validation. |
| No context maximum | Missing budget metadata—not zero usage. |

## Maintainer entry points

[`src/agent/claude-code/`](../src/agent/claude-code/) contains discovery/launch, stream adaptation, MCP admission, reuse, replay, and context-window probing; [`auth.ts`](../src/agent/claude-code/auth.ts) runs the `claude auth` status/login/logout commands. The engine is registered in [`models.ts`](../src/agent/models.ts), whose injected router lets [`keys.ts`](../src/server/keys.ts) (`routesThroughClaudeCode`) send keyless Anthropic choices through it; credential provenance is in [`auth-env.ts`](../src/core/auth-env.ts). Settings installation and sign-in status are exposed by [`server/claude-code.ts`](../src/server/claude-code.ts) (`/api/claude-code` and `/api/claude-code/auth`).

The `tests/claude-code-*.test.*` suites use synthetic CLI processes and MCP requests. They cover adapter contracts, not live account eligibility, provider approval, billing, or lesson quality.
