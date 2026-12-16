# Local CLI providers

Use **Settings → Providers → Add a provider** to connect **Claude Code**, **Antigravity**, or **Codex**. The first-run provider picker offers the same connections. They are also listed under **External CLI**.

Install and sign in to the CLI on the machine running the LearnHarness server, under the same OS user. LearnHarness reuses that authentication; it does not request an API key, start a separate sign-in flow, or copy credentials between CLIs. The CLI controls routing, model access, quota, and billing. CLI models are shown as unpriced, not free.

| Provider | Executable | Protocol |
| --- | --- | --- |
| Claude Code | `claude` | Print mode with streamed JSON and a LearnHarness MCP bridge |
| Antigravity | `agy` | ACP over stdio, with LearnHarness MCP tools |
| Codex | `codex` | App-server over private stdio, with LearnHarness dynamic tools |

These are structured integrations, not terminal emulators. In particular, the installed Antigravity CLI uses `agy acp`, not `agy exec`. No always-running CLI process is required.

## Connect and select models

Click **Connect**, then choose models and effort in **Models** or the conversation model picker. **Advanced → Executable path** overrides automatic discovery with one absolute executable path. Paths with spaces are supported; shell commands and argument strings are not accepted. On Windows, use a native executable rather than a shell wrapper.

Claude retains its existing aliases and accepts additional exact model IDs. Codex discovers available models and their supported effort levels through `model/list`; additional exact IDs can be entered when necessary, but unadvertised IDs have unknown reasoning capability. Antigravity accepts only models and effort levels advertised by ACP. A metadata check does not prove quota or successful inference. Errors remain visible and saved opt-in is separate from readiness.

**Disconnect** blocks new admissions without changing saved model selections, signing out the CLI, or cancelling a running turn. Use ordinary cancellation to stop a running request. **Check again** refreshes metadata. A missing or incompatible binary produces a visible error rather than falling back to an API provider.

## Default tools and advanced controls

LearnHarness tools use the existing tool execution, validation, and file-access controls.

- Claude disables its built-in tools and uses the authenticated LearnHarness MCP bridge.
- Antigravity runs a temporary custom agent with `excludeDefaultComponents: true` and an empty native component list. LearnHarness MCP tools are supplied separately. Other native permission requests are rejected.
- Codex disables native shell, search, image viewing, apps, plugins, memory tools, and additional agent tools. It uses a read-only sandbox and rejects native approval requests. Codex's internal planning tools and sandbox-denied patch attempts may remain available: its public app-server does not expose the internal dynamic-only tool policy.

In **Advanced**, explicitly enable **native CLI tools** to opt into the CLI's built-in tools. Working directory and additional directory options then apply. Claude offers default, plan, accept-edits, and bypass-permissions modes. Codex offers read-only, workspace-write, and full-access sandboxes. Antigravity offers its terminal sandbox or no sandbox, plus default, plan, and accept-edits modes. Antigravity's terminal sandbox is not a read-only filesystem policy. Unsupported combinations are rejected.

Native tools run under the CLI's controls, outside LearnHarness's tool permissions. Requests requiring an interactive terminal approval are rejected; actions already permitted by the selected CLI mode can run. Native tool activity is not represented as executable LearnHarness tool calls. Global MCP servers are not enabled by the Codex adapter. The app does not expose arbitrary CLI arguments or modify CLI configuration files.

CLI configuration is snapshotted for each run. Claude held processes and Antigravity resume references must match the configured CLI options before reuse. Antigravity references created before this change do not satisfy the new permission binding; start a new session if an older continuation is unavailable.

## History and cancellation

LearnHarness's transcript is authoritative for Codex. Each model step uses an ephemeral process; an authenticated dynamic tool request is handed back to LearnHarness after retiring that process. The next step replays labelled history and tool results, including images. This is not native Codex thread resume and can increase prompt usage. Native CLI tool internals are not replayed. Cancellation terminates owned processes and releases temporary files.

Claude retains its existing held MCP continuation behavior. Antigravity retains its managed ACP continuation behavior, with CLI options included in its resume binding.

Codex uses internal context/output budget placeholders until runtime usage reports a context window. The picker reports unknown limits and prices rather than treating these placeholders as advertised model specifications.

## Validation and references

`tests/local-cli*.test.*` covers configuration, route origin checks, settings interactions, subprocess failure/cancellation, tool admission and transcript replay using synthetic processes. Existing Claude and Antigravity suites cover their adapters. Live smoke checks exercise a harmless echo tool; they do not establish compatibility with every CLI version, model, or account.

Protocol references: [Codex app-server](https://developers.openai.com/codex/app-server/), [Antigravity ACP](https://antigravity.google/docs/ide/extensions/acp/), [Antigravity custom agents](https://antigravity.google/docs/subagents/?app=cli). See also [Claude Code](claude-code.md).
