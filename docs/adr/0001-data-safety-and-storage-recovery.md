# ADR 0001: Data Safety, Rolling Backups, Quarantine, and Data-Directory Locking

- **Status:** Accepted
- **Date:** 2026-12-07
- **Issue:** https://github.com/rinopatrick/learnharness/issues/2

## Decision

1. **Rolling backup + quarantine recovery (`2.1`)**
   - JSON stores persist a sibling `.bak` copy (`<file>.bak`) before overwriting an existing valid record, only after validating that the on-disk primary bytes parse cleanly (and pass any structural validation) so corrupt bytes never overwrite a healthy backup.
   - When a JSON store fails to parse or fails structural validation (excluding explicit newer-schema downgrade refusals):
     - If a valid sibling `.bak` exists, the corrupt primary file is quarantined to `<file>.corrupt-<timestamp>`, restored atomically from `.bak`, and recorded as a `restored_from_backup` storage health incident.
     - If no valid `.bak` exists, a deduplicated copy of the corrupt bytes is written to `<file>.corrupt-<timestamp>`, a `quarantined` incident is recorded, and write operations refuse with `CorruptStoreError` (`CORRUPT_STORE`) instead of silently overwriting with empty/default state.

2. **Strict data-directory lock + JSONL torn-line visibility (`2.2`)**
   - Server boot (`instrumentation.ts`, `NEXT_RUNTIME === "nodejs"`, skipped when `NODE_ENV === "test"` unless forced) acquires an exclusive `DATA_ROOT/.lock` file recording `{ pid, startedAt }`.
   - If `.lock` is held by another living PID (`process.kill(pid, 0)`), boot throws `DataDirectoryLockError`; stale or corrupt lockfiles whose owner PID is no longer alive are cleaned up and re-acquired.
   - Graph JSONL ledgers (`nodes.jsonl`, `chains.jsonl`, `sessions.jsonl`, `coverage.jsonl`) keep skipping corrupt/torn lines so the home graph remains usable, while logging and publishing the skipped `corruptLineCount` to storage health.

3. **Non-intrusive diagnostics (`2.3`)**
   - Incidents are exposed via `GET/POST /api/storage/health` and SSE event `storage-health-changed`, surfaced in a dismissible `StorageHealthBanner` showing only store names, basenames, quarantine filenames, and counts—never file contents or secrets.

4. **Store coverage & security invariants (`2.4`)**
   - Covered JSON stores: `sources.json`, `chats/*.json` (with `listChats` separating directory read errors from empty folders), `settings.json`, `auth.json`, `study-schedule.json` (fork-only), and `source-organization.json`.
   - **Security invariants preserved:**
     - `readFileAccessSettings()` continues failing closed directly against `settings.json` (never trusting `.bak` to relax restrictions), and `.bak` recovery of `settings.json` clamps missing/unrestricted `fileAccess` fail-closed.
     - `auth.json`, `auth.json.bak`, and `auth.json.corrupt-*` use `0o600` permissions on POSIX and are denied by `isSensitivePath()` in `src/agent/tools/fs-shared.ts`.
   - **Upstream candidacy:** Core storage safety primitives, lockfile, health endpoint/banner, and upstream store hardening (excluding fork-only `study-schedule.json`) are structured cleanly to propose upstream via a GitHub Discussion first.
