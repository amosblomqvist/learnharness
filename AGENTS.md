<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# No guessing

All design authority belongs to the human. **Never guess a design or implementation decision.** If anything is ambiguous — naming, behavior, data shapes, UX, defaults, scope boundaries, prompt wording — STOP and ask with the ask-user-question tool before proceeding. If you are "a little unsure," you are unsure: ask. A wrong guess is far more expensive than a question. Ask early, ask specific, one question per call.

Concretely: first investigate and plan rigorously (asking the user design questions along the way), get the plan approved by the user, and only then implement. Implementation should be mechanical execution of an approved plan — not interpretation.

# UI rules

**Pill buttons:** before writing or reviewing any UI with a fully rounded element that holds text (pill, chip, badge, pill segmented control), read and follow [`docs/pill-buttons.md`](docs/pill-buttons.md). It is mandatory: use `.lh-pill`, never equal hand-picked padding.

**Surfaces:** floating chrome, popovers, tinted cards, fields and scrims use the surface roles in [`docs/themes.md`](docs/themes.md#surface-roles) (`.lh-surface-floating`, `-raised`, `-subtle`, `.lh-field`, `.lh-scrim`), never hand-rolled translucent fills or backdrop blur. `lh/surface-roles` enforces it. Style values (radius, shadow, blur, motion) come from the `--lh-*` tokens through `styledThemeVars`, never a literal.

# Electron rules

Only when editing `electron/` or `electron-builder.yml`, read [`docs/electron-security.md`](docs/electron-security.md) first. Skip it for any other change.

ESLint also lints `electron/**` with security-only rules: no `nodeIntegration: true`, `contextIsolation: false`, `webSecurity: false` or `sandbox: false`. `lh/electron-browser-window` requires every `new BrowserWindow({…})` to pass `webPreferences` inline with `contextIsolation: true`, `sandbox: true` and `nodeIntegration: false`. A further rule, `lh/electron-open-external`, allows `shell.openExternal` only as a direct call inside the functions listed for each file in its `allow` option in `eslint.config.mjs`. Today that is `openExternalLink` and `openExternalFromMain` in `electron/main.cjs`. The rule also covers references, aliases of `shell`, `.call`/`.apply`/`.bind`, destructured `openExternal` and `shell` stored in an object literal. Functions in its `mainOnly` option (today `openExternalFromMain`) are errors, called or passed as a value, inside an inline `ipcMain`/`*Ipc` `.handle`/`.on`/`.once` callback; a justified exception needs a one-line `eslint-disable-next-line` with a reason. Known limits: `shell` passed as a function argument, runtime-computed keys (`shell[k]`), object literals mutated after creation, and for `mainOnly`, handlers on `webContents.ipc`, on an alias like `const ipc = ipcMain`, or passed by name. Renderer links go through `openExternalLink`. Do not widen that list to get green.

# Verify your work

`npm run verify` is the definition of done. Run it before you report a task finished, whether or not a hook runs it for you. It runs six steps in order: `typecheck`, `lint`, `generated` (`check:generated`), `ratchet` (`check:ratchet`), `plugins` (`check:plugins`) and `tests` (`test:changed`). It keeps going after a failure and prints the tail of each failing step. See [Automatic checks](#automatic-checks) for the hooks that run it.

- `npm run verify -- --failures-only` prints only the error lines of each failing step (tsc errors, ESLint problems, failing tests) and falls back to the raw tail when it finds none. The Stop hook uses it.
- `npm run verify -- --full` runs the whole `npm test` in the `tests` step instead of `test:changed`. CI runs this, with `--stream`.
- `--stream` pipes each step's output live, prefixed with `[<step>]` (or grouped with `::group::` when `GITHUB_ACTIONS` is set), so a hanging step is visible. It is on by default when `CI` is set; `--no-stream` turns it off. The Stop hook never streams.
- `--skip=<step>[,<step>]` skips named steps.
- Exit codes: `0` all steps passed, `1` a step failed, `2` bad argument or lock/IO error (verify did not run), `3` lock wait timed out, `130`/`143`/`129` interrupted by SIGINT/SIGTERM/SIGHUP. On interrupt, verify stops the running step's whole process tree before it releases the lock.
- One verify run per checkout at a time. A lock file in the git dir (`lh-verify.lock`) makes a second run print `[verify] waiting for lock held by pid N` and wait. It gives up after 10 minutes with exit code 3; set `LH_VERIFY_LOCK_TIMEOUT_MS` to change that. The Stop hook waits only 5 seconds, then warns that another verify holds the lock (pid N) and does not block. A lock whose holder is dead, or older than 30 minutes, is taken over.
- `test:changed` (`scripts/test-changed.mjs`) picks tests by file name. It prints `[test:changed] no matching tests for: ...` and exits 0 only when no changed file has a matching test. When at least one does, the other source files go untested with no warning. Green does not mean tested: run the area script for the code you touched.
- Full `npm test` takes about 4 to 5 minutes. Prefer the area script:

| Area | Script |
| --- | --- |
| Settings, models, file access | `npm run test:settings` |
| Chat, side chat | `npm run test:chat` |
| Notes | `npm run test:notes` |
| Workspaces, Activities | `npm run test:workspaces` |
| Directory, sources | `npm run test:directory` |
| Plugins | `npm run test:plugins` |
| Sidebar, archive | `npm run test:sidebar` |
| SVG | `npm run test:svg` |
| Providers, subscriptions | `npm run test:providers` |
| Graph, topics, chains, layout | `npm run test:graph` |

- `npm run test:e2e` (`tests/e2e/`) is a Puppeteer smoke test of chat, Activities and settings. It starts its own `next dev` (the first run includes compile warm-up, so use a long command timeout; interrupted runs clean up automatically). It needs Chrome (set `CHROME_PATH` if it is not found). Next allows one `next dev` per checkout, so stop any dev server running in the same checkout first. Run it after UI, routing or layout changes. It is not part of `verify` (not even with `--full`); CI runs it as a separate job.
- To see a UI change in the running app, use the project skill in `.claude/skills/run/`. Agents other than Claude: read [`.claude/skills/run/SKILL.md`](.claude/skills/run/SKILL.md) and follow it. Never run against the user's real data or profile.

## Test runner guards

`npm test` and the `test:*` scripts (except `test:e2e`) run through `scripts/run-tests.mjs`, which adds two guards. A failing assertion on a DOM node once used about 50 GB and froze the machine (2026-12-10).

- Memory cap. On Linux with a systemd user manager, the run goes into a transient user scope with no swap and `MemoryMax=max(8G, 3G per worker)`. Workers come from `--test-concurrency` or `TEST_CONCURRENCY` (default 2). `TEST_MEMORY_MAX` sets another cap, `off` or `0` disables it, and values under 256M are rejected with a note and the default is used. OOM kills the whole scope. Only a real cap OOM prints one `run-tests: killed by the ... memory cap` line and exits 137. Ctrl-C and SIGTERM stop the scope. macOS, Windows, and Linux without a user manager run uncapped, and Linux prints one stderr note.
- DOM-safe asserts. `tests/support/dom-safe-assert.ts` is preloaded with `--import`. It covers `equal`, `strictEqual`, `deepEqual`, `deepStrictEqual`, `partialDeepStrictEqual`, their `not*` forms, and `match`/`doesNotMatch` with a node. Nodes anywhere in the operands (any depth, class instances, symbol keys, Maps, Sets) are found by a fail-safe walk, and Node's own pass/fail logic then runs with a sentinel Error message so no diff is built; a short message replaces it. Other failures keep Node's diff. Nodes hidden behind getters are not seen. Still assert on plain values: `menu() === null`, text content, attributes.

Bypasses: `tsx --test` run directly, `test:e2e`, and the CI `npx electron --import tsx --test ...` steps in `.github/workflows/ci.yml` and `release.yml` skip both guards. Run single files with `node scripts/run-tests.mjs tests/<name>.test.ts`.

## Automatic checks

Claude Code, Codex and Antigravity run the same two hooks. After an edit, this checkout's ESLint checks each edited `.ts`/`.tsx`/`.js`/`.mjs`/`.jsx` file inside it; files in other repos are skipped. When the agent tries to stop with changed code files or new commits since session start, the Stop hook runs `npm run verify -- --failures-only` and sends the failures back, each failing step with its own tail. It blocks at most 3 times in a row on unchanged code, then lets the agent stop with a warning. Exit codes 2, 3 and 129/130/143 only warn: they mean verify could not start, the lock is held, or something other than the hook's own timeout interrupted verify, which the agent cannot fix by editing code, so the hook never blocks on them. If `git status` or `git diff HEAD` fails, the hook prints one `[stop-gate]` line on stderr and allows the stop.

| Agent | Config | Per-file lint | Stop gate | Notes |
| --- | --- | --- | --- | --- |
| Claude Code | `.claude/settings.json` | `Edit`, `Write`, `MultiEdit`. Errors go back to the model | `decision: block` | Cap warning via `systemMessage` |
| Codex | `.codex/hooks.json` | `apply_patch`. Errors arrive as `additionalContext`, the edit stands | `decision: block` | Shell edits are not linted, the Stop gate catches them |
| Antigravity | `.agents/hooks.json` | `write_file`, `edit_file`. Errors replace the tool result, which says the edit was applied | `decision: continue` | Cap warning on stderr only. Not tested live |

- Codex ignores project config until the project is trusted, then asks you to approve each hook. Review them with `/hooks`. For `codex exec`, pass `--trust`, plus `--dangerously-bypass-hook-trust` if the hooks were never approved. Editing a hook voids its approval.
- Codex hooks did not fire in an untrusted linked worktree (`git worktree add`). Trusting the worktree may fix this, nobody has checked. If no hook runs, run `npm run verify` yourself.
- The Codex and Antigravity hook commands run through POSIX `sh` (Linux, macOS, WSL or Git Bash). Claude Code's hooks call `node` directly.
- Without `node_modules`, per-file lint is skipped and the Stop hook warns instead of blocking. Run `npm ci`.
- If verify hits the Stop hook's 280 s limit, the hook warns and names the step that was running, so run that step yourself.
- The Stop hook keeps its per-session state in `lh-stop-verify-<hash>.json` in the OS temp dir. The name is a hash of the session id. Files older than 7 days are deleted at session start.
- Known limitations, not covered by tests against the real agents: Antigravity's `overwriteResult` (the per-file lint reply) has not been checked live; Codex hooks need a trusted project (`--trust` for `codex exec`) and per-file lint covers only `apply_patch`; both configs run through POSIX `sh -c`, so they do not run on native Windows.
- `npm run hooks:doctor` checks that hooks can run in this checkout: git and a work tree, the Node version against `engines.node`, POSIX `sh`, `node_modules/.bin`, ESLint, that each agent config parses and points at existing adapters, and a session-start dry run per adapter. It is read-only and exits 1 when a required check fails. Run it when a hook seems silent.
- Hook logic lives in `scripts/hooks/core/` (`lint-file.mjs`, `stop-gate.mjs`). The files in `scripts/hooks/adapters/` only translate each agent's payloads, so change behavior in core.

# Generated files

`docs/plugin-api/` is generated. Never edit it by hand. Run `npm run generate:plugin-api` and commit the result. `npm run check:generated` fails when the committed files drift.

# Lint baseline and ratchet

ESLint (`eslint.config.mjs`, local rules in `eslint-rules/`) enforces the import law, React hooks rules, `lh/pill-class` and `lh/theme-tokens`. Existing violations are frozen in `eslint-suppressions.json`. `reportUnusedDisableDirectives` is an error, so a stale `eslint-disable` fails lint.

- Never add entries to `eslint-suppressions.json`. Do not run `eslint --suppress-all` or `--suppress-rule` to silence new code.
- After fixing a frozen violation, run `npm run lint:prune-suppressions` and commit the smaller file.
- Never add `eslint-disable` comments to get around these rules without the user's approval.

`npm run check:ratchet` (`scripts/check-ratchet.mjs`, the `ratchet` verify step) fails when a debt marker count grows in any file that differs from the base (see below). It counts per file:

- entries in `eslint-suppressions.json`
- `eslint-disable` comments that name `lh/*` or `react-hooks/*`, or name no rule
- `@ts-expect-error` and `@ts-ignore`
- skipped and todo tests
- `any` types, found with the TypeScript AST (markers inside strings do not count)

`check:ratchet`, `check:plugins` and `test:changed` share one base (`scripts/lib/base-ref.mjs`): the merge-base of `HEAD` with `--base <ref>` (not available on `test:changed`), else `LH_RATCHET_BASE`, else `origin/dev`, else `dev`. With no default base they warn and skip (exit 0). An explicit ref that does not resolve exits 2. Exit 1 means a count grew, exit 2 means a bad argument, an unresolvable explicit base or no git repo.

Never suppress, disable or skip to get green. Fix the cause: the lint error, the type error, the failing test. A test that only applies to one platform returns early (`if (IS_WINDOWS) return;`) instead of using `skip`, because the ratchet counts every skip.

# Plugin checks

`npm run check:plugins` (`scripts/check-plugins.mjs`, the `plugins` verify step) validates the plugins under `plugins/` and `examples/plugins/` that differ from the shared base. `--all` validates every plugin; `--base <ref>` overrides the base (an unresolvable one exits 2). Before validating, it runs `plugins:build-core` when a `plugins/*` plugin is in scope, and `npm run build` in each non-core `plugins/*` package that has a `build` script. Exit 1 on any failure. If a `plugins/*` package declares dependencies that are not installed, it exits 1 before building and says to run `npm run plugins:setup` first.

# Tests and fixtures

- Never hand-edit golden fixtures to make a test pass. See [`tests/fixtures/golden-data/README.md`](tests/fixtures/golden-data/README.md).
- Never delete or skip a failing test to get green. Ask the user. `check:ratchet` fails on new skips.

# Code map

Boundaries: [`docs/architecture.md`](docs/architecture.md). Setup and workflow: [`docs/development.md`](docs/development.md). Lint enforces the layers:

- `components/` imports only the `@/src/core` barrel.
- `app/` imports only the `@/src/core` and `@/src/server` barrels.
- `src/core/` is pure: no imports from `src/agent`, `src/server` or `src/store`.
- `src/agent/` never imports `src/server` or `src/store`; its dependencies arrive through factories.
