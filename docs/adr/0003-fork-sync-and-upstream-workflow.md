# ADR 0003: Fork Sync Cadence, Upstream Contribution Path, and Fork Workflows

- **Status:** Accepted
- **Date:** 2026-12-07
- **Issue:** https://github.com/rinopatrick/learnharness/issues/3

## Decision

1. **Sync method and cadence (`upstream/main` -> fork `main`)**
   - Merge `upstream/main` (`amosblomqvist/learnharness`) into fork `main` via dedicated sync PRs (`sync/upstream-YYYY-MM-DD`) on-demand (weekly or before starting major feature work).
   - Never rebase fork commits onto `upstream/main` and never force-push fork `main`.
   - Each sync PR resolves conflicts once (preserving fork-only files and accepted fork features) and must pass the full Ubuntu + Windows `quality` CI matrix before merging.
   - The currently pending 50-commit upstream catch-up (including `v0.8.0`) will be executed in its own dedicated sync PR right after this policy PR is merged, before starting Issue #13 (Security hardening).

2. **Branch layout and fork-only isolation**
   - Fork `main` carries fork-only operational files (`docs/agents/`, the `## Agent skills` section in `AGENTS.md`, `docs/adr/`) and fork-only features (such as Study Routine / `study-schedule.json`, Issue #22).
   - Every upstream candidate must be prepared on a clean `upstream/<topic>` branch created directly from `upstream/main` (via cherry-pick or clean replay) with **zero** fork-only files, fork-only features, or fork-specific issue links.

3. **Upstream contribution path (strict `CONTRIBUTING.md` compliance)**
   - **GitHub Discussion on `amosblomqvist/learnharness` before PR** for changes to project direction, behavior, architecture, storage format, major workflows, new features, or new integrations. Current fork candidates in this bucket: `#2` (Data safety & storage recovery), `#21` (Pinned figures), `#20` (Antigravity ACP integration).
   - **Direct focused Issue / PR** for concrete bug fixes restoring intended behavior, cross-platform tooling/CI improvements, documentation, and test portability fixes that do not alter architecture or storage format. Current fork candidates in this bucket: `#5` (Windows workflow, Node 24 alignment, and Windows CI) and `#23` (list continuation, if scoped as a small focused fix).
   - **Fork-only (do not offer upstream):** `docs/agents/`, the `## Agent skills` section of `AGENTS.md`, `docs/adr/`, and personal/fork-specific workflows (`#22` Study routine).
   - Opening any upstream Discussion, Issue, or PR is always an explicit human action; agents never write to `upstream`.

4. **GitHub Actions workflows on `rinopatrick/learnharness`**
   - Keep all four `.github/workflows/*.yml` files intact from upstream (aside from intentional CI matrix additions in `ci.yml`) so future upstream merges avoid `modify/delete` conflicts.
   - `ci.yml`: **active** (runs Ubuntu + Windows quality gates and standalone builds on fork PRs).
   - `discord-progress.yml` and `notify-website.yml`: **active (no-op)** — both already guard `github.repository == 'amosblomqvist/learnharness'` (and `fork == false` for Discord).
   - `release.yml`: **disabled via GitHub Actions API (`disabled_manually`)** so accidental `v*` tag pushes to `origin` cannot create fork draft releases until fork desktop distribution is explicitly decided.
