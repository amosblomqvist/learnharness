---
name: tdd
description: Test-driven development for this repo. Use when building features or fixing bugs test-first, when the user mentions "red-green-refactor", or when a ticket is being implemented.
---

# Test-Driven Development

TDD is the red → green loop. This skill is the reference that makes that loop produce tests worth keeping: what a good test is, where tests go, the anti-patterns, and the rules of the loop. Every section applies on every cycle: consult them before and during the loop, not after.

When exploring the codebase, read `GLOSSARY.md` (if it exists) so test names and interface vocabulary match the project's domain language, and respect ADRs in the area you're touching (see `docs/agents/domain.md`).

## What a good test is

Tests verify behavior through public interfaces, not implementation details. Code can change entirely; tests shouldn't. A good test reads like a specification: "an interrupted turn resumes from its saved output" tells you exactly what capability exists, and it survives refactors because it doesn't care about internal structure.

See [tests.md](tests.md) for examples and [mocking.md](mocking.md) for mocking guidelines. Their examples are written in a generic style; in this repo tests use `node:test` and `node:assert`, run through `tsx`.

## Seams: where tests go

A **seam** is the public boundary you test at: the interface where you observe behavior without reaching inside. Tests live at seams, never against internals.

**Test only at pre-agreed seams.** The seams are agreed with the user before any test is written. When you are implementing a ticket, they are the ones named in the spec's Testing Decisions. When you are working without a spec, write down the seams under test and confirm them with the user first, giving each a one-line note on what it catches and what it misses. No test is written at an unconfirmed seam. You can't test everything, so agreeing the seams up front is how testing effort lands on the critical paths and complex logic instead of every edge case.

When the shape of an interface is itself in question (how deep the module is, where the seam belongs, what the interface should expose), that is a design decision: stop and put it to the user. Do not settle it inside the loop.

In this repo the established seams are the framework-free handlers and services driven with injected engines, storage ports and fake transports. `docs/architecture.md` ("Verification starting points") lists the suites to read as prior art before adding a new one.

## Anti-patterns

- **Implementation-coupled**: mocks internal collaborators, tests private methods, or verifies through a side channel (reading the JSON file on disk instead of using the store's interface). The tell: the test breaks when you refactor but behavior hasn't changed.
- **Tautological**: the assertion recomputes the expected value the way the code does (`assert.equal(add(a, b), a + b)`, a snapshot derived by hand the same way, a constant asserted equal to itself), so it passes by construction and can never disagree with the code. Expected values must come from an independent source of truth: a known-good literal, a worked example, the spec.
- **Horizontal slicing**: writing all tests first, then all implementation. Bulk tests verify _imagined_ behavior: you test the _shape_ of things rather than user-facing behavior, the tests go insensitive to real changes, and you commit to test structure before understanding the implementation. Work in **vertical slices** instead: one test → one implementation → repeat, each test a **tracer bullet** that responds to what the last cycle taught you.
- **Editing fixtures to pass**: the golden fixtures under `tests/fixtures/` exercise saved records through production paths. Never hand-edit one to make a test green; an intentional format change updates the compatibility expectation instead (`docs/development.md`).

## Rules of the loop

- **Red before green.** Write the failing test first and watch it fail for the right reason, then write only enough code to pass it. Don't anticipate future tests or add speculative features.
- **One slice at a time.** One seam, one test, one minimal implementation per cycle.
- **Refactoring is not part of the loop.** It belongs to the review stage, not the red → green implementation cycle.

## Running the checks here

```sh
NODE_ENV=test npx tsx --test tests/<file>.test.ts   # one test file: every cycle
npm run typecheck                                    # tsc --noEmit: regularly
npm run lint                                         # ESLint, including the layer import rules: before reporting done
npm test                                             # the full suite: once, at the end
```

A fresh checkout or worktree needs `npm ci` and then `npm run plugins:setup` before any of these work. Some tests bind a loopback port or use temporary files, so do not run the suite beside a live app using the same data directory.

Report results as they actually came out. A failing or skipped check is reported as failing or skipped, with its output.
