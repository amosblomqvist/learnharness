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

# Electron rules

Only when editing `electron/` or `electron-builder.yml`, read [`docs/electron-security.md`](docs/electron-security.md) first. Skip it for any other change.

ESLint also lints `electron/**` with security-only rules: no `nodeIntegration: true`, `contextIsolation: false`, `webSecurity: false` or `sandbox: false`. A further rule, `lh/electron-open-external`, allows `shell.openExternal` only as a direct call inside the functions listed for each file in its `allow` option in `eslint.config.mjs`. Today that is `openExternalLink` and `openExternalFromMain` in `electron/main.cjs`. The rule also covers references, aliases of `shell`, `.call`/`.apply`/`.bind`, destructured `openExternal` and `shell` stored in an object literal (known limits: `shell` passed as a function argument, runtime-computed keys, and IPC handlers passed by name). Functions in its `mainOnly` option (today `openExternalFromMain`) are errors, called or passed as a value, inside an inline `ipcMain`/`*Ipc` `.handle`/`.on`/`.once` callback; a justified exception needs a one-line `eslint-disable-next-line` with a reason. Renderer links go through `openExternalLink`. Do not widen that list to get green.

# Generated files

`docs/plugin-api/` is generated. Never edit it by hand. Run `npm run generate:plugin-api` and commit the result. `npm run check:generated` fails when the committed files drift.

# Lint baseline and ratchet

ESLint (`eslint.config.mjs`, local rules in `eslint-rules/`) enforces the import law, React hooks rules, `lh/pill-class` and `lh/theme-tokens`. Existing violations are frozen in `eslint-suppressions.json`. `reportUnusedDisableDirectives` is an error, so a stale `eslint-disable` fails lint.

- Never add entries to `eslint-suppressions.json`. Do not run `eslint --suppress-all` or `--suppress-rule` to silence new code.
- After fixing a frozen violation, run `npm run lint:prune-suppressions` and commit the smaller file.
- Never add `eslint-disable` comments to get around these rules without the user's approval.

`npm run check:ratchet` (`scripts/check-ratchet.mjs`) fails when a debt marker count grows in any file that differs from the base (see below). It counts per file:

- entries in `eslint-suppressions.json`
- `eslint-disable` comments that name `lh/*` or `react-hooks/*`, or name no rule
- `@ts-expect-error` and `@ts-ignore`
- skipped and todo tests
- `any` types, found with the TypeScript AST (markers inside strings do not count)

`check:ratchet`, `check:plugins` and `test:changed` share one base (`scripts/lib/base-ref.mjs`): the merge-base of `HEAD` with `--base <ref>` (not available on `test:changed`), else `LH_RATCHET_BASE`, else `origin/dev`, else `dev`. With no default base they warn and skip (exit 0). An explicit ref that does not resolve exits 2. Exit 1 means a count grew, exit 2 means a bad argument, an unresolvable explicit base or no git repo.

Never suppress, disable or skip to get green. Fix the cause: the lint error, the type error, the failing test. A test that only applies to one platform returns early (`if (IS_WINDOWS) return;`) instead of using `skip`, because the ratchet counts every skip.

# Plugin checks

`npm run check:plugins` (`scripts/check-plugins.mjs`, the `plugins` verify step) validates the plugins under `plugins/` and `examples/plugins/` that differ from the shared base. `--all` validates every plugin; `--base <ref>` overrides the base (an unresolvable one exits 2). Before validating, it runs `plugins:build-core` when a `plugins/*` plugin is in scope, and `npm run build` in each non-core `plugins/*` package that has a `build` script. Exit 1 on any failure.
