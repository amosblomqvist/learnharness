# New video page: remove the subtext — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove every grey subtext line from the New video page.

**Architecture:** Delete the lines in `components/videos/create-form.tsx` and the code that only fed them. Nothing else changes.

**Tech Stack:** Next.js 16, React, TypeScript.

**Spec:** docs/superpowers/specs/2026-12-01-new-video-subtext-design.md

## Global Constraints

- Kept: labels (From, Length, Concept, Voice), the toggle text "Let me review the script before it renders", the
  "Add notes, slides or a paper (.pdf, .pptx, .tex, .md)" button, field placeholders, `VideoSetupNote`, errors.
- Layout, order and behavior unchanged. Owner: minimal tests (none needed; no test reads these strings).

## Review Focus

- A video started from a lesson ("Make a video" on a lesson) still arrives with its sources filled in — only the
  "Started from …" line goes, not the seeding (`takeVideoSeed` still applies `kind` and `sources`).
- The Create button still disables without sources or while setup is blocked (`VideoCreateAction` keeps `runtime`,
  `hasSources`, `busy`, `label`).

---

### Task 1: Remove the subtext

**Files:**
- Modify: `components/videos/create-form.tsx`

- [ ] **Step 1: Delete these from `VideoCreate`'s JSX**
  - The right-hand `<span>` "A lesson, fields or claims, or your notes" in the From label (keep `<span>From</span>`).
  - `{from && <p …>Started from …</p>}`.
  - Full: the `<p>` "~{n} min: … About {n} words." and the `<p>` "1080p at 30 fps, captions burned in, .srt alongside."
  - Short: the `<p>` box "About a minute, vertical…".
  - The right-hand `<span>` "Optional: otherwise the most exam-relevant one" in the Concept label.
  - The `<p>` under the review toggle.
- [ ] **Step 2: Drop the button hint:** remove the `hint` prop from `VideoCreateAction` (its signature becomes
  `{ runtime, hasSources, busy, label }`) and the `<span>` that showed it; keep the button row's right alignment.
- [ ] **Step 3: Remove what became unused:** the `from` state and `setFrom(seed.from)` (keep the rest of the seed
  effect), `const a = allocation(...)`, and the now-unused imports (`allocation`, `wordTarget` if unused).
- [ ] **Step 4: Verify**

Run: `npx tsc --noEmit -p . && npx eslint components/videos/create-form.tsx && NODE_ENV=test LH_DATA_DIR=$(mktemp -d) npx tsx --test tests/video*.test.ts tests/video*.test.tsx`
Expected: tsc and eslint clean; video tests pass. Then open http://localhost:3000/videos/new: no grey subtext in
Full or Short.

- [ ] **Step 5: Commit**

```bash
git add components/videos/create-form.tsx docs/superpowers/specs/2026-12-01-new-video-subtext-design.md docs/superpowers/plans/2026-12-01-new-video-subtext.md
git commit -m "feat(videos): remove the subtext from the New video page (owner approved)"
```
