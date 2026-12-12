# ADR 0010: Lint Rules and Dependency Hygiene

- **Status:** Accepted
- **Date:** 2026-12-13
- **Issue:** https://github.com/rinopatrick/learnharness/issues/16

## Context

Inspection of `main` and `amosblomqvist/learnharness` (open PRs and open issues on `2026-12-12`) identified four lint and dependency hygiene gaps:

1. **No React Hooks lint rules and ignored Node/Electron code (`eslint.config.mjs`):**
   - `eslint.config.mjs` enforced only `import/no-restricted-paths` and `@next/next` recommended rules. Neither `eslint-plugin-react-hooks` nor `@typescript-eslint/eslint-plugin` (`no-floating-promises`) was installed, `@eslint/js` and `globals` were only present transitively rather than declared in `devDependencies`, and `electron/**` (`19` `.cjs` files) plus `scripts/**` (`28` `.cjs`/`.mjs` plus `.ts` files) were completely excluded from lint.
   - `tsconfig.json` only includes `.ts`/`.tsx`; running `tsc --allowJs --checkJs` against `electron/*.cjs` currently produces `32` JSDoc/type errors across upstream desktop modules.
   - Running the two classic React Hooks rules across the codebase yields `0` `react-hooks/rules-of-hooks` errors and `23` pre-existing `react-hooks/exhaustive-deps` warnings across `13` files.
2. **Eight unused runtime dependencies (`package.json`):**
   - Zero source, test, plugin, build, or lockfile reverse-dependency references exist for `@rive-app/react-webgl2`, `@xyflow/react`, `cmdk`, `embla-carousel-react`, `media-chrome`, `next-themes`, and `tokenlens`, and `nanoid` is only mentioned in two JSDoc comments in `src/core/contracts/graph.ts` (`postcss` carries its own nested copy). By contrast, `linkedom` is actively used at runtime by `src/agent/subagents/annotation-svg.ts`.
3. **Unchecked `electron-updater` / `jose` ASAR closure (`electron-builder.yml`):**
   - Because `electron-builder.yml` uses `"!**/*"` followed by explicit `node_modules/<pkg>/**/*` entries, updating `electron-updater` or `jose` without updating the hand-maintained transitive list silently disables packaged auto-updates (`electron/main.cjs`).
4. **Update automation (`Dependabot` / `Renovate`):**
   - No `.github/dependabot.yml` or Renovate config exists on the repository.

## Decision

Adopt incremental, low-churn lint and dependency hygiene in one focused PR on the fork (`Closes #16`):

1. **Enforce classic React Hooks rules and un-ignore `electron/**` + `scripts/**` (`eslint.config.mjs`, `package.json`):**
   - Add `eslint-plugin-react-hooks`, `@eslint/js` (`^9.39.5`), and `globals` (`^14.0.0`) explicitly to `devDependencies`.
   - On `app/**/*.{ts,tsx}`, `components/**/*.{ts,tsx}`, `lib/**/*.{ts,tsx}`, and `src/**/*.{ts,tsx}`, enable only the two classic hooks rules — `"react-hooks/rules-of-hooks": "error"` and `"react-hooks/exhaustive-deps": "warn"` — deliberately excluding newer React Compiler rules from `eslint-plugin-react-hooks`'s `recommended` preset.
   - Remove `electron/**` and `scripts/**` from `globalIgnores`, add `"core-plugins/**"` and `"plugins/**/dist/**"` to `globalIgnores`, and apply `@eslint/js` recommended rules:
     - `electron/**/*.cjs` & `scripts/**/*.cjs`: CommonJS with `globals.node`, `"no-control-regex": "off"`, `"no-empty": ["error", { allowEmptyCatch: true }]`.
     - `scripts/**/*.mjs`: ESM with `{ ...globals.node, ...globals.browser }`, `"no-control-regex": "off"`, `"no-empty": ["error", { allowEmptyCatch: true }]`, `"no-unsafe-finally": "off"` (preserving intentional smoke cleanup assertions in `finally`), and `"@next/next/no-assign-module-variable": "off"` (plain Node ESM scripts are not Next.js modules; lexical `module` variables are valid).
   - Fix the `4` genuine findings in `electron/`: remove unused `http` import (`electron/main.cjs:42`), unused `reject` (`electron/main.cjs:259`), unused `m` (`electron/main.cjs:626`), and unnecessary `\[` character-class escape (`electron/desktop-entry.cjs:25`).
   - Defer `@typescript-eslint/no-floating-promises` (requires type-aware ESLint parser project service across `npm run lint`) and defer `tsc --checkJs` on `electron/*.cjs` until upstream adds JSDoc/strict typing or a focused follow-up justifies touching all `.cjs` desktop files.

2. **Prune unused runtime dependencies and guard `electron-builder.yml` (`package.json`, `package-lock.json`, `tests/electron-builder-deps.test.ts`):**
   - Uninstall the `8` unused runtime dependencies (`@rive-app/react-webgl2`, `@xyflow/react`, `cmdk`, `embla-carousel-react`, `media-chrome`, `nanoid`, `next-themes`, `tokenlens`) while retaining `linkedom`.
   - Add `tests/electron-builder-deps.test.ts` to compute the transitive `node_modules` dependency closure of `electron-updater` and `jose` and verify exact parity with `electron-builder.yml`'s `node_modules/<pkg>/**/*` allow-list.
   - Do **not** add Dependabot or Renovate on the fork, avoiding automated `package-lock.json` bump PRs that conflict with `upstream/main` sync merges ([ADR 0003](./0003-fork-sync-and-upstream-workflow.md)).

3. **Keep lint regressions covered (`tests/lint-hygiene.test.ts`):**
   - Verify via ESLint's Node API that `electron/main.cjs` and `scripts/run-tests.mjs` are linted, `core-plugins/**` is ignored, `react-hooks/rules-of-hooks` errors, `react-hooks/exhaustive-deps` warns, and `no-undef` fails in `electron/**/*.cjs`.

## Upstream Candidacy vs Fork-Only

Per [ADR 0003](./0003-fork-sync-and-upstream-workflow.md):

| Item | Classification | Rationale |
| --- | --- | --- |
| Prune `8` unused runtime dependencies (`package.json`, `package-lock.json`) | **Direct upstream PR candidate** | Clean dependency removal with zero runtime references. |
| `electron-builder.yml` transitive dependency test (`tests/electron-builder-deps.test.ts`) | **Direct upstream PR candidate** | Prevents silent packaged auto-updater breakage on dependency bumps without altering behavior. |
| `electron/main.cjs` & `electron/desktop-entry.cjs` cleanup | **Direct upstream PR candidate** | Dead code and unnecessary regex escape cleanup. |
| Expanded `eslint.config.mjs` (`react-hooks`, `electron/`, `scripts/`) + `tests/lint-hygiene.test.ts` | **Upstream Discussion first** (or **Fork-only**) | Expands repo lint policy (`devDependencies` additions + new `react-hooks/exhaustive-deps` warnings). |
| `docs/adr/0010-lint-rules-and-dependency-hygiene.md` & no-Dependabot policy | **Fork-only** | Fork ADR and fork sync hygiene policy. |
