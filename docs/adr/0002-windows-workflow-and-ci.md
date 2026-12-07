# ADR 0002: Cross-Platform Windows Workflow, Node 24 Pinning, and Windows CI

- **Status:** Accepted
- **Date:** 2026-12-07
- **Issue:** https://github.com/rinopatrick/learnharness/issues/5

## Decision

1. **Zero-dependency cross-platform Node runners (`5.1`)**
   - Replace POSIX-only `NODE_ENV=test ...` / `LH_DEV_URL=...` prefixes and bash-only `dev:fresh` with tiny Node `.mjs` runners (`scripts/run-tests.mjs`, `scripts/desktop-dev.mjs`, `scripts/dev-fresh.mjs`) so `npm test`, `npm run desktop:dev`, and `npm run dev:fresh` run identically on Windows `cmd.exe`, PowerShell, macOS, and Linux without adding dependencies (`cross-env` is unnecessary).
   - Keep `scripts/dev-fresh.sh` and macOS `desktop:dist` intact for backwards compatibility.

2. **LF repository normalization & full Ubuntu + Windows CI (`5.2`)**
   - Add `.gitattributes` enforcing `* text=auto eol=lf` (with explicit binary rules and Windows script `.bat`/`.cmd`/`.ps1` CRLF exceptions) without mass-renormalizing historical commits.
   - Expand the CI `quality` job (`.github/workflows/ci.yml`) into a matrix over `ubuntu-24.04` and `windows-2025` (`fail-fast: false`), running `npm run typecheck`, `npm test`, and `npm run lint` on both platforms.
   - Fix Windows-specific test portability issues by root cause (CRLF normalization, POSIX-only `0o600` assertions gated with `process.platform !== "win32"`, `pathToFileURL()` for dynamic ESM imports, preserving Windows `SystemRoot`/`TEMP`/`TMP`/`LOCALAPPDATA`/`ComSpec` in synthetic child environments, and path normalization) rather than weakening POSIX checks.

3. **Node 24 runtime parity (`5.3`)**
   - Pin `"engines": { "node": ">=24" }` in `package.json`, add `.nvmrc` (`24`), and switch `.github/workflows/ci.yml` `node-version` from `"26"` to `"24"` so CI matches Electron's bundled Node 24 server runtime while permitting local Node 24+.

4. **Local unsigned Windows packaging (`5.4`) & upstream candidacy**
   - Add `npm run desktop:dist:win` (`scripts/desktop-dist-win.mjs`) executing the documented local Windows build + smoke + `electron-builder --win --x64 --publish never` sequence.
   - All changes under Issue #5 contain no fork-only business logic and are marked as an upstream candidate.
