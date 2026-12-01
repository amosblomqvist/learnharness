# Graph Follows the Plan Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every lesson has a plan map; a plan step's teaching enters the knowledge graph when its check is passed; leftovers enter when the lesson ends; the top-bar ring shows `{n} of {total} in your graph` with a step list.

**Architecture:** Server: a guard makes `plan_init` mandatory before teaching; the extraction trigger in `src/server/turn-service.ts` switches from the uncovered-token threshold to two events — a correct check answer with a `nodeId`, and lesson end — reusing the existing extractor → auditor → merge pipeline and coverage ledger. The chat's coverage block gains plan-step progress. Client: `components/extraction-coverage.tsx` ring shows steps.

**Tech Stack:** Next.js server + React, TypeScript, node:test via tsx.

**Spec:** `docs/superpowers/specs/2026-11-30-graph-follows-plan-design.md`

## Global Constraints
- **Owner: minimal tests** — one small focused test per behavior; `npm test` once per commit.
- Work in the worktree `/Users/tylerdinh/Documents/dev/justlearnthings-graph` on branch `graph-plan` only.
- Exact copy: ring label `{n} of {total} in your graph`; while running `Adding to your graph…`; popover heading `In your graph`; unpassed step suffix `pass its check to add`; button `Open graph`.
- Lesson end = the plan's goal (sink) node's check passes, or the learner starts a different lesson or practice.
- Remove the "Every N tokens" graph setting (`graph.extractionChunkTokens`) and its UI row; keep `graph.enabled`/`rendering`. Imports unchanged; practice never extracts.
- Already-covered messages are never re-extracted (existing coverage ledger).

## Review Focus
1. **Teacher tries to teach before a plan** → refused with a tool error telling it to call `plan_init` first. (Task 1 test.)
2. **A check passed twice for the same step** → its prose is extracted once. (Task 2 test.)
3. **Wrong answer on a step's check** → nothing added. (Task 2 test.)
4. **Learner starts a new lesson mid-lesson** → the old lesson's leftover prose is extracted once. (Task 2 test.)
5. **Old sessions with no plan** → no crash; their coverage still shows; ring shows `0 of 0`… hide the ring instead when a session has no plan. (Task 3 test.)

---

### Task 1: Plan map is mandatory
**Files:** `src/server/chat-handler.ts` (teach-phase tool execution guard), `src/agent/prompts/teacher/10-planning.md` (one line: the plan is required before any teaching). Test: `tests/plan-required.test.ts`.
- [ ] Failing test: in a teach-phase session with no successful `plan_init` in the record, a `send_to_user` (and any teaching tool: quiz, explain, demo/visual) call returns an error result `Create the lesson plan with plan_init before teaching.`; after a successful `plan_init` the same call passes.
- [ ] Implement via the existing tool-execution seam (find where teach-phase tools are wrapped); detect a prior successful `plan_init` from the record like `hasProbeDone`.
- [ ] Run test, tsc, `npm test`; commit `feat(lessons): every lesson has a plan map`.

### Task 2: Extraction follows plan steps
**Files:** `src/server/turn-service.ts` (`triggerExtraction`), `src/core/coverage.ts` (step attribution helper), `src/server/chats.ts` (coverage block), `src/core/settings.ts` (remove `extractionChunkTokens` and its floor/default; tolerate it in old settings files), callers in `src/server/chat-handler.ts`. Test: `tests/graph-steps.test.ts`.
**Interfaces (produces):**
- `stepSlots(messages, nodeId): CoverageSlot[]` — attribution rule (decided here): the teacher prose slots after the previous passed check (or the plan's presentation) up to the passed check for `nodeId`; document it in a comment.
- `triggerStepExtraction(stores, extraction, chatId, nodeId): void` and `triggerLessonEndExtraction(stores, extraction, chatId): void` — both extract only uncovered slots, through the existing pipeline.
- Coverage block gains `steps: { slug: string; title: string; inGraph: boolean }[]` and `running: boolean` (already there) — `inGraph` = the step's check was passed and its extraction completed.
- [ ] Failing tests (fake extraction): correct check with nodeId → its slots extracted; wrong answer → nothing; same step passed twice → extracted once; goal-node pass → leftovers extracted; starting another lesson (new chat turn in another session) → previous lesson's leftovers extracted once; no token-threshold trigger remains.
- [ ] Implement; remove the token trigger and setting; run tests, tsc, `npm test`; commit `feat(graph): updates follow the lesson plan`.

### Task 3: The ring shows plan steps
**Files:** `components/extraction-coverage.tsx` (ring label + popover step list + `Open graph`), `components/settings/appearance-section.tsx` (remove the "Every N tokens" row). Test: `tests/coverage-ring.test.tsx` (rendered, linkedom + react-dom `act`, as in `tests/answered-card-layout.test.tsx`).
- [ ] Failing tests: with 7 steps / 3 in graph the button reads `3 of 7 in your graph` and the ring fill is 3/7; running shows `Adding to your graph…`; popover lists ✓/○ rows with `pass its check to add` on unpassed ones and an `Open graph` button; a session with no plan renders no ring.
- [ ] Implement with existing styles; run tests, tsc, `npm test`; commit `feat(graph): the ring shows your plan steps`.
