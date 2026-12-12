# Use official Antigravity ACP runtime with local OAuth instead of direct OAuth replay

Status: accepted

To integrate Google Antigravity subscriptions into LearnHarness without maintaining hardcoded model lists and rotating private client headers, we use Google's official Antigravity ACP runtime (`agy acp` CLI, with legacy `agy_acp_server` fallback) over ACP stdio, rather than replaying Google OAuth PKCE requests directly against `daily-cloudcode-pa.googleapis.com`. Under [Google's Antigravity Terms of Service](https://antigravity.google/terms) and [FAQ](https://antigravity.google/docs/faq), running the unmodified Antigravity harness through supported interfaces (such as ACP and MCP servers) is permitted for personal single-user use, while extracting credentials outside the official runtime, repurposing the harness as a raw model proxy for an external agent loop/inference backend, or sharing entitlements across multiple users is prohibited.

## Consequences

- Authentication runs through the ACP runtime's `authenticate` (`oauth-personal`), capturing the OAuth URL via an executable `BROWSER` wrapper script and `stderr` fallback, with manual callback forwarding for remote/headless setups.
- ACP `initialize` identifies LearnHarness honestly as `{ name: "learnharness", version: "<package.json version>" }`, and CLI runtimes pass `--disable-telemetry` by default (configurable under Settings → Providers → Antigravity → Advanced).
- Available models and per-model `thought_level` capabilities are discovered dynamically from `session/new` and `setConfigOption`, cached to `models.json` on sign-in and manual Refresh.
