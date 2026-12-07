# Fork sync & upstream workflow

Rules and repeatable commands for keeping `rinopatrick/learnharness` synced with `amosblomqvist/learnharness` and preparing clean upstream candidates. See [ADR 0003](../adr/0003-fork-sync-and-upstream-workflow.md).

## Remotes

- `origin` -> `rinopatrick/learnharness` (writable fork; all fork issues, sync PRs, and branches go here).
- `upstream` -> `amosblomqvist/learnharness` (read-only for agents; never push branches, comments, issues, or PRs here).

## Syncing fork `main` from `upstream/main`

Merge `upstream/main` into `main` on-demand (weekly or before starting major feature work) via a dedicated sync PR. Never rebase fork commits onto `upstream/main` and never force-push `main`.

PowerShell sequence:

```powershell
git fetch upstream; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
git checkout main; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
git pull --ff-only origin main; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
git checkout -b sync/upstream-YYYY-MM-DD; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
git merge --no-ff upstream/main
```

After merging:

1. Resolve any conflicts once, keeping fork-only files (`docs/agents/`, `docs/adr/`, the `## Agent skills` block in `AGENTS.md`) and accepted fork features (`study-schedule.json`, data safety, pinned figures, Antigravity ACP, Windows scripts/CI matrix) intact.
2. Verify locally before pushing: `npm run typecheck`, `npm test`, `npm run lint`.
3. Push `sync/upstream-YYYY-MM-DD` to `origin` and open a dedicated sync PR against `rinopatrick/learnharness` `main` so Ubuntu + Windows CI validates the merge before landing.

## Preparing an upstream candidate (`upstream/<topic>`)

Fork `main` contains fork-only files and features that must never leak into an upstream PR. Always start upstream candidates from `upstream/main`:

1. Read `CONTRIBUTING.md` and check upstream issues, PRs, and the public work board first. If the change touches behavior, architecture, storage format, major workflows, new features, or new integrations, the human must open an upstream GitHub Discussion before any PR.
2. Fetch upstream and branch directly from `upstream/main`:

   ```powershell
   git fetch upstream; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
   git checkout -b upstream/<topic> upstream/main
   ```

3. Cherry-pick or cleanly replay only the upstream-worthy commits onto `upstream/<topic>`.
4. Audit the full diff against `upstream/main`:

   ```powershell
   git diff --stat upstream/main
   git diff upstream/main -- AGENTS.md
   ```

   Confirm **zero** leakage of `docs/agents/`, `docs/adr/`, the `## Agent skills` block in `AGENTS.md`, fork-only features (`#22` Study routine / `study-schedule.json`), or `rinopatrick/learnharness` issue URLs.
5. Verify locally (`npm run typecheck`, `npm test`, `npm run lint`), push `upstream/<topic>` to `origin` only (`git push -u origin upstream/<topic>`), and hand off to the human to open the upstream Discussion or PR.

## Contribution classification

| Path | Criteria (`CONTRIBUTING.md`) | Current fork examples |
| --- | --- | --- |
| **Upstream: Discussion before PR** | Behavior, architecture, storage format, major workflows, new features, new integrations | `#2` (Data safety & storage recovery), `#21` (Pinned figures), `#20` (Antigravity ACP) |
| **Upstream: Direct Issue / PR** | Focused bug fixes restoring intended behavior, cross-platform tooling/CI, docs, test portability | `#5` (Windows workflow, Node 24 alignment, Windows CI), `#23` (list continuation if small focused fix) |
| **Fork-only (keep on fork)** | Fork governance, agent skills/ADRs, personal workflow features | `docs/agents/`, `docs/adr/`, `AGENTS.md` `## Agent skills`, `#22` (Study routine) |

## Fork GitHub Actions workflows

Keep all `.github/workflows/*.yml` files intact from upstream (aside from intentional fork CI additions in `ci.yml`) rather than deleting them, so upstream syncs avoid `modify/delete` conflicts:

| Workflow | File | Fork state | Notes |
| --- | --- | --- | --- |
| CI | `.github/workflows/ci.yml` | `active` | Runs Ubuntu + Windows quality gates and standalone builds on fork PRs |
| Discord public progress | `.github/workflows/discord-progress.yml` | `active` (no-op) | Guarded by `github.repository == 'amosblomqvist/learnharness' && ... && fork == false` |
| Notify website of public desktop release | `.github/workflows/notify-website.yml` | `active` (no-op) | Guarded by `github.repository == 'amosblomqvist/learnharness'` |
| Desktop release | `.github/workflows/release.yml` | `disabled_manually` | Disabled via `gh api --method PUT repos/rinopatrick/learnharness/actions/workflows/release.yml/disable` until fork desktop distribution is decided |
