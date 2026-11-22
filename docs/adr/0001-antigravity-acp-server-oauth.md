# Use official Antigravity CLI ACP with local acp --login OAuth instead of direct OAuth replay

Status: accepted

To integrate Google Antigravity subscriptions into LearnHarness without maintaining hardcoded model lists or rotating private client headers, we use Google's official single-binary `antigravity` / `agy` CLI (`v1.5.13+`) over ACP stdio (`acp --gemini-dir <profileDir> --app-data-dir antigravity-acp`), rather than replaying Google OAuth PKCE requests directly against `daily-cloudcode-pa.googleapis.com`. Per [Google's Antigravity FAQ](https://antigravity.google/docs/faq), wrapping `agy` in third-party apps is not supported on consumer plans and can result in account suspension or termination; this decision does not eliminate that documented policy risk.

## Consequences

- Authentication runs through `antigravity acp --login` with `DISPLAY`, `WAYLAND_DISPLAY`, and `SSH_CONNECTION` stripped so the CLI uniformly prints a `https://accounts.google.com/o/oauth2/auth` link (`redirect_uri=https://antigravity.google/oauth-callback`) to `stdout` and accepts the pasted authorization code or callback URL on `stdin` for both local desktops and remote/headless servers.
- ACP initialize exchanges identify LearnHarness via `clientInfo: { name: "learnharness", title: "LearnHarness", version }`; `acp --login` runs directly over stdout/stdin. Every Antigravity spawn refreshes `cache/antigravity-keyring-unavailable` so tokens stay file-backed inside `antigravity-profile/` without touching the host OS keyring.
- Available models and per-model thinking capabilities are discovered dynamically from `session/new` (`configOptions` or `models.availableModels` fallback) and `setConfigOption`, cached to `models.json` on sign-in and manual Refresh.
