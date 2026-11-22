# Store Antigravity OAuth profile beside LH_AUTH_FILE rather than LH_DATA_DIR

Status: accepted

Google's `antigravity` / `agy` CLI (`v1.5.13+`) writes Google OAuth credentials (`antigravity-oauth-token`), auth method state (`cache/acp-auth-state.json`), and user settings under `--gemini-dir <profileDir> --app-data-dir antigravity-acp`. To preserve LearnHarness's boundary between shareable learning data (`LH_DATA_DIR`) and machine-local secrets (`LH_AUTH_FILE`), `antigravity-profile/` (`0700` permissions, `0600` files) lives beside `LH_AUTH_FILE`, while managed CLI binaries and the non-secret `models.json` cache live under `LH_DATA_DIR`.

## Consequences

- `touchAntigravityKeyringUnavailable()` refreshes `<profileDir>/antigravity-acp/cache/antigravity-keyring-unavailable` before every Antigravity spawn so the CLI never reads from or writes to the host OS keyring.
- `next.config.ts` (`outputFileTracingExcludes`), `.gitignore`, and `scripts/build-server.mjs` must explicitly exclude and refuse `antigravity-profile/` so dev OAuth tokens can never leak into packaged desktop builds.
- Child processes case-insensitively scrub ambient Google/Gemini/Vertex/GCloud API key and project environment variables and inject `AGY_CLI_DISABLE_AUTO_UPDATE="1"` so API keys never silently bill instead of Antigravity and the CLI never self-updates behind LearnHarness's back.
- Sign-out deletes `antigravity-oauth-token`, `cache/acp-auth-state.json`, and `<LH_DATA_DIR>/antigravity/models.json`.
