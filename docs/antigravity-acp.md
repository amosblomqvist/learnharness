# Antigravity (ACP)

LearnHarness can use a Google Antigravity plan by running Google's own Antigravity CLI (`agy`) as an [Agent Client Protocol](https://agentclientprotocol.com) agent, the way [T3 Code](https://github.com/pingdotgg/t3code) does. agy runs the agent loop and calls LearnHarness's tutoring tools; LearnHarness never handles your Google credentials.

## Set up

1. [Install Antigravity CLI](https://antigravity.google/docs/getting-started) on the machine running LearnHarness. LearnHarness needs `agy` 1.5.16 or newer; 1.5.22 or newer is recommended. On Windows a directly runnable `agy.exe` is required (on `PATH` or in `%LOCALAPPDATA%\agy\bin`).
2. Open **Settings → Providers → Antigravity (ACP)** and turn it on.
3. Choose **Sign in with Google**. Starting agy can take up to a minute on Windows.
4. Open the Google link, sign in, copy the code Google's Antigravity page shows, paste it into LearnHarness, and choose **Finish sign-in**. LearnHarness then asks agy which models your account has.
5. Choose Antigravity models for your model slots.

The sign-in lives in a profile that belongs to LearnHarness (`antigravity-profile` beside the app's credential files), separate from agy in your terminal and from other apps. **Sign out** deletes that profile; it does not revoke access at Google.

**Allow background use** (on by default) lets helper agents (research, graph extraction, figures, PDF reading), automatic follow-ups and background plugin calls use Antigravity. Their requests count toward your plan.

Google records Antigravity interactions to improve its products unless you turn that off in Antigravity's settings. Antigravity's terms and plan limits apply.

## How it works

- **Unmodified binary, its own sign-in.** LearnHarness starts `agy acp` with no shell and pins it to the profile:
  ```text
  agy acp --gemini-dir <profile> --app-data-dir antigravity-acp --include-default-customizations=false --sandbox
  ```
  Sign-in runs the same command with `--login`. agy prints Google's link; LearnHarness checks that it is a Google authorization link that returns to `https://antigravity.google/oauth-callback`, and writes only the pasted code (or that page's callback URL) to agy's stdin. agy exchanges the code and stores the token. LearnHarness only checks that the token file exists; it never opens it.
- **The Google link stays on the server.** As with the other subscription sign-ins, the Settings page gets only a one-use `/api/antigravity/browser?id=…` link that redirects to Google. In the desktop app, the main process resolves that link and opens Google in your browser.
- **Models from your account.** agy 1.4 and newer report their models as a `model` session option, and the selected model's thinking levels as a `thought_level` option. After sign-in, LearnHarness opens one session without a prompt, selects each model once to read its thinking levels, and leaves agy on the model it started with. The list is saved on the profile and refreshed from every later session. Until agy has reported a list, the built-in one is offered. A turn selects its model and thinking level with `session/set_config_option`; an agy that reports no options gets `session/set_model` with a model ID instead.
- **Clean environment.** Inherited Google and Gemini credentials and project variables are removed, token storage is forced into the profile, agy's auto-update is off, and a small helper takes the place of a browser so agy prints links instead of opening them.
- **agy owns the loop.** LearnHarness passes its tools to agy as a loopback MCP server (`127.0.0.1`, random port, per-session 32-byte bearer token) in `session/new`. Because `agy` 1.5.x silently drops MCP tools whose `tools/list` declaration exceeds ~335 bytes, `tools/list` publishes compact `{ args }` declarations (empty schema for zero-parameter tools) so every tool loads eagerly, while the full parameter schemas and usage rules are appended to the session system prompt. Each `tools/call` unwraps `{ args, toolSummary }`, applies tool argument healing, validates against the real schema before signaling tool start, runs the tool, and returns its result to agy. LearnHarness renders agy's `session/update` messages, thinking and usage. A posed question ends agy's turn with `session/cancel`, so the learner answers before the lesson goes on.
- **Narrow permissions.** When agy asks permission, LearnHarness approves only its own tools that the current turn offers, matched by exact name, and only once. Everything else (shell commands, file edits, agy's own web search, other MCP servers) is rejected. The client tells agy it offers no file system or terminal, and refuses those requests if they come anyway. If agy attempts a blocked non-LearnHarness tool and ends the turn with no assistant text or LearnHarness tool calls, LearnHarness completes the turn with `stopReason: "error"` naming the blocked tool instead of leaving a blank message.
- **Clear sign-in errors.** If the profile has no sign-in, or agy reports that one is needed (including a stale sign-in that makes agy try to open a browser), the turn stops with a message pointing to Settings. If agy does not answer its start-up requests within 60 seconds, the turn stops and agy is ended.
- **Process cleanup.** One agy session is kept per chat for 15 idle minutes. Closing it ends agy's whole process tree on Windows.
- **The agent's own file tools** treat the profile as a protected credential location and never read it.

Source: `src/agent/antigravity/`. Parts are adapted from T3 Code under the MIT license; see `src/agent/antigravity/THIRD_PARTY_NOTICES.md`.

## Terms of service

Google's [Antigravity terms](https://antigravity.google/terms/) permit "running the unmodified Antigravity harness through its supported interfaces—such as wrapping it with a third-party user interface (e.g., via agent client protocol) … or configuring it through supported customization and extension mechanisms (such as custom agents, MCP servers …)". They forbid using Antigravity's credentials "within third-party software, tools, or services outside the official Antigravity runtime" and "repurposing the Antigravity harness to act as a raw model proxy for an external agent loop or inference backend". The stated consequence of a violation is suspension of Antigravity access with an appeal path, with no impact on the broader Google account.

This integration is built to stay inside the permitted wording: the official binary, its own sign-in, its own agent loop, and LearnHarness's tools as an MCP server. No design can promise that an account will never be flagged.

## Limits

- Thinking levels are matched by name (`low`, `medium`, `high`, `xhigh`, …). A level agy names differently is not offered, and agy uses its own default for it. A model that a slot names but your account does not have fails with a "no model" error until you pick another.
- One Google account (the LearnHarness profile). Several accounts, a generic ACP provider for other agents, and showing agy's usage limits are not built yet.
- agy cannot remove its own built-in tools; they are refused when they ask for permission. Tools that run without asking cannot be stopped this way.
- The tutor prompt is appended to agy's own system prompt, which is written for coding.
