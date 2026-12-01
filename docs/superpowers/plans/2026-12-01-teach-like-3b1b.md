# Teach the 3Blue1Brown way, simple to complex — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The script writer and the clarity editor teach by the owner's 3Blue1Brown guide, and full videos are sequenced epitome → elaborations → fullest case → synthesis.

**Architecture:** Prompt text changes in `src/agent/video/prompts/`; `writer.ts` and `clarity.ts` re-anchor the TOP RULE and change a few strings. No format or code-path change.

**Tech Stack:** Markdown prompts, TypeScript, node:test via tsx.

**Spec:** docs/superpowers/specs/2026-12-01-teach-like-3b1b-design.md

## Global Constraints

- All new prompt text is copied **verbatim** from the spec's "The new text" section.
- The TOP RULE anchor is `- **Teach it the way 3Blue1Brown does`; it ends where it does today, at `- **Bridge every segment`.
- Unchanged: script format, `validateScript`, `allocation` minutes, the review screen, coder rules (except the one TOP RULE line in `coder-short.md`), the four example sub-bullets, the shorts' chain and clarity ruling.
- Owner: minimal tests.

## Review Focus

- The writer's closing "most important" block and the clarity editor both still contain the whole new TOP RULE (anchor found → non-empty). Covered by the updated heading assertions in Task 1.
- A short's writer system prompt still carries the chain, the smallest-case rule and the clarity ruling after the TOP RULE swap. Covered by the existing short-prompt tests (they must stay green).
- No prompt still tells the writer the old story recipe or "every number is said with what it means". Checked by Task 1's grep.

---

### Task 1: The new TOP RULE and Video Structure

**Files:**
- Modify: `src/agent/video/prompts/writer.md` (Video Structure ~18–27; TOP RULE ~48–53), `writer-short.md:22`, `coder-short.md:14`
- Modify: `src/agent/video/writer.ts:23`, `src/agent/video/clarity.ts:24` (anchor only)
- Test: `tests/video-clarity.test.ts:23,33`, `tests/video-writer.test.ts:32`

- [ ] **Step 1: Update the three assertions** from `/Explain it like a normal person explaining it to a friend \(TOP RULE, user preference\)/` (and the line-33 variant) to `/Teach it the way 3Blue1Brown does \(TOP RULE, owner\)/`.
- [ ] **Step 2: Run** `NODE_ENV=test LH_DATA_DIR=$(mktemp -d) npx tsx --test tests/video-clarity.test.ts tests/video-writer.test.ts` — Expected: FAIL on those three.
- [ ] **Step 3: Replace the text** in `writer.md` (TOP RULE bullet + sub-bullets; the whole Video Structure section, keeping the four example sub-bullets word for word) and the one line in `writer-short.md` and `coder-short.md`, verbatim from the spec. Change both anchors to `- **Teach it the way 3Blue1Brown does`.
- [ ] **Step 4: Run** the same command + `npx tsc --noEmit -p .` — Expected: PASS. Then `grep -nE "Explain it like a normal person|Set up the situation|Every number is said with what it means|Concepts First, Then a Worked Example" src/agent/video/prompts/*.md src/agent/video/*.ts` — Expected: no matches.
- [ ] **Step 5: Commit** `feat(videos): the writer teaches the 3Blue1Brown way, simple to complex (owner approved)`

### Task 2: Writer and editor wording

**Files:**
- Modify: `src/agent/video/writer.ts` (closing heading ~25; short line ~45; time split ~48), `src/agent/video/clarity.ts` (editor's report list ~52)
- Test: `tests/video-writer.test.ts` (~38–40)

- [ ] **Step 1: Tests:** in `video-writer.test.ts`, the time-split assertion becomes `/~12 min: 2 opening question → 5 epitome and elaborations → 4 fullest worked case → 1 synthesis/`; add to the short-prompt test `assert.match(short, new RegExp(\`never more than ${SHORT_MAX_WORDS}\`))`.
- [ ] **Step 2: Run** `NODE_ENV=test LH_DATA_DIR=$(mktemp -d) npx tsx --test tests/video-writer.test.ts` — Expected: FAIL on both.
- [ ] **Step 3: Implement** the four spec items: the closing heading and its sentence (verbatim), `never more than ${SHORT_MAX_WORDS}`, the time-split labels (same `allocation` numbers), and the clarity editor's three added report items (verbatim).
- [ ] **Step 4: Run** `npx tsc --noEmit -p . && NODE_ENV=test LH_DATA_DIR=$(mktemp -d) npx tsx --test tests/video*.test.ts tests/video*.test.tsx` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(videos): writer and clarity editor wording for the new teaching rule`
