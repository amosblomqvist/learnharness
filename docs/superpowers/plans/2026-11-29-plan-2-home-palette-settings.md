# Plan 2: Home, ⌘K Palette, Settings, First Run — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild everything outside lessons and the graph in the new style: home (option C), a ⌘K command palette, settings reorganized into the design's pages, and the first-run setup.

**Architecture:** Reuse existing data and APIs (`GET /api/chats`, `PUT /api/settings/<section>`, `SessionStarter`, `useModelSetup`, the keyboard registry). New presentational components; existing section components are re-hosted into new pages where their internals already work, restyled through the shared `components/settings/controls.tsx` primitives. The full graph moves to its own route `/graph`; home always shows option C.

**Tech Stack:** as plan 1, plus `cmdk` (already a dependency) for the palette.

**Spec:** `docs/superpowers/specs/2026-11-29-interface-overhaul-design.md` §8.3, §8.5, §8.6, §8.7, §10.

## Global Constraints

Plan 1's Global Constraints apply unchanged (colors, fonts, radii, motion, copy, no decorative dots, identity, `components/` → `@/src/core` only).

## Review Focus

1. ⌘K while typing in the message box or a Why field must still open the palette (it is a global, modified shortcut) — test in Task 2.
2. A palette query matching nothing + Enter starts a lesson with exactly that text (same guards as home: unconfigured → setup dialog) — test in Task 2.
3. Settings deep links used elsewhere (`open("keys", DEEPGRAM_KEY_ID)`, `open("plugin:<id>")`, `lh:open-plugin-settings`) still land on a page — test in Task 4.
4. The Usage page with sessions that have no priced turns shows "—", never "$0.00" — test in Task 5.
5. Home "Continue" with zero sessions renders no empty-state filler sentence — test in Task 1.

---

### Task 1: Home (option C) and `/graph`

**Files:**
- Create: `app/graph/page.tsx` (renders the existing `GraphView` full-screen, plan 3 replaces it), `components/home-continue.tsx` (`ContinueList()`), `components/continue-meta.ts` (`continueMeta(chat: ChatListItem): string`).
- Modify: `components/home.tsx` (option C layout: left column headline "What do you want to *understand?*" with the last word in CMU Concrete italic, start box with Attach + Dictate + Start ↵, `ContinueList` below; right column a "What you know" card with counts from `/api/graph` and an "Open graph" link to `/graph` — plan 3 swaps in the live preview), `components/sidebar.tsx` (Knowledge graph → `/graph`; remove the Practice nav item), `components/keyboard-shortcuts.tsx` (`jump-graph` → `/graph`).
- Test: `tests/continue-meta.test.ts`, `tests/render-home.test.tsx`.

**Interfaces:** `continueMeta(chat)`: `busy` → "Working"; `pendingQuestion` → "Waiting for your answer"; `pendingProblem` → "Problem waiting"; otherwise "" (row shows only the title and time). Time uses `shortAgo` (plan 1).

- [ ] Step 1: tests — `continueMeta` cases; `<Home initialConfigured>` static render contains "What do you want to", "understand", a Start button, `data-testid="continue-list"`, no "Practice" mode switch, and no "No sessions" filler.
- [ ] Step 2: run → FAIL. Step 3: implement. Step 4: run + `tests/page-surface-integration.test.tsx tests/render-minimal-home.test.tsx` (update pins) → PASS. Step 5: commit.

### Task 2: ⌘K command palette

**Files:**
- Create: `components/command-palette.tsx` (`CommandPalette()`, mounted in `AppShell`; opens on `lh:kbd-command-palette`; dimmed backdrop; `cmdk` list; groups Actions, Go to, Lessons, Practice, Plugins; footer hints ↵ Open, ↑↓ Move, esc Close), `components/palette-items.ts` (`paletteItems(input: { chats: ChatListItem[]; pathname: string; plugins: PaletteCommand[] }): PaletteItem[]`).
- Modify: `src/core/keyboard.ts` (add action `command-palette` → `mod+k`; move `open-model-picker` → `mod+shift+k`; `sessions-search` now dispatches the palette), `components/keyboard-shortcuts.tsx`, `components/sidebar.tsx` (remove the search input), keyboard tests that pin mod+k.
- Test: `tests/palette-items.test.ts`, `tests/render-command-palette.test.tsx`.

**Interfaces:** `type PaletteItem = { id: string; group: "Actions" | "Go to" | "Lessons" | "Practice" | "Plugins"; label: string; meta?: string; keys?: string; run: () => void }`. Actions: New lesson, Export this session as Markdown (only on `/chat/<id>`), Toggle sidebar, Open settings. Go to: Home, Knowledge graph, Settings, Usage. No match: Enter calls `startDraftSession(query)` (from `components/new-session.tsx`) via the same guards as home.

- [ ] Steps: tests (items per pathname; Export only on a chat route; mod+k binding; palette opens from a typing surface; empty-match Enter starts a lesson) → FAIL → implement → PASS → commit.

### Task 3: Settings frame and navigation

**Files:**
- Modify: `components/settings/settings-dialog.tsx` (sections, in order: `models` Models, `keys` Providers and keys, `dictation` Dictation, `usage` Usage, `graph` Knowledge graph, `plugins` Plugins, `prompts` Prompts, `tools` Tools and context, `keyboard` Shortcuts; plugin pages after; a 1-level nav on the left; title in the dialog bar "Settings / <page>"; ⌘, opens; old ids `agent` → `models`, `appearance` and `general` → `models`, `core-plugins` → `plugins` keep resolving), `components/settings/controls.tsx` (restyle rows: 14px Inter labels, 12.5px mute hints, hairline separators, 3px controls).
- Test: `tests/settings-sections.test.tsx`.

- [ ] Steps: test (section ids/labels/order; `open("agent")` lands on Models; `open("keys", DEEPGRAM_KEY_ID)` lands on Dictation; `open("plugin:x")` still works) → FAIL → implement → PASS (update `tests/render-settings.test.tsx` pins) → commit.

### Task 4: Settings pages

**Files:**
- Create: `components/settings/models-page.tsx` (Main / Light / Vision rows mapping to the engine's strong / cheap / vision slots, each with "Used for…" line, model + thinking pickers reusing `ModelMenuList`/`ThinkingMenuList`; an "Override for one agent" row expanding a list of agents (researcher, demoBuilder, visualMaker, extractor, auditor, sideQuestion) with a model picker each, writing `PUT /api/settings/agent` with `agent.models`; the model catalog refresh row; worker concurrency), `components/settings/prompts-page.tsx` (the existing prompt segment rows), `components/settings/tools-page.tsx` (the existing tools, file access, search engine and compaction groups), `components/settings/dictation-page.tsx` (the existing dictation key row + language until plan 6), `components/settings/graph-page.tsx` (existing `GraphSection` content + "Import notes" + sources list with delete, reusing `components/notes-import.tsx`).
- Modify: `components/settings/keys-section.tsx` (drop the dictation group; it moved), `components/settings/plugins-section.tsx` (one page, "Included" then "Installed by you", toggle + Settings per row, Open plugins folder, Reload, the one-line trust warning; "Rich code blocks" displays as "Diagrams"), `components/settings/keyboard-section.tsx` (restyle only).
- Test: `tests/settings-models-page.test.tsx` (labels Main/Light/Vision with their Used-for lines; overrides list writes `agent.models.extractor`), plus updated existing settings tests.

**Values:** Used-for lines — Main: "Teaching, probing and side questions"; Light: "Research, demos and building the graph"; Vision: "Diagrams and reading PDFs".

- [ ] Steps: tests → FAIL → implement → PASS → commit.

### Task 5: Usage page

**Files:**
- Create: `components/settings/usage-page.tsx` (`UsagePage()`), `components/usage-summary.ts` (`summarizeUsage(rows: { chatId: string; title: string; turns: TurnUsage[]; pricing: SessionPricing }[], now: Date): { week: number | null; month: number | null; sessions: { chatId: string; title: string; tokens: number; cost: number | null }[] }`).
- Data: `GET /api/chats`, then `GET /api/chats/<id>?view=stats` per session (sequential, cached for the dialog's lifetime); graph building cost from `GET /api/graph/costs` as its own row "Graph building".
- Test: `tests/usage-summary.test.ts` (week/month windows by `turn.at`; a session with no priced turns → cost `null` rendered "—"; totals null when nothing priced).

- [ ] Steps: test → FAIL → implement → PASS → commit.

### Task 6: First-run setup

**Files:**
- Modify: `components/setup-dialog.tsx` (restyle; slot names Main / Light / Vision with the Used-for lines; copy in sentence case, no filler), `components/setup-cta.tsx` (`ZeroKeysPill` and "Set up your models" restyled as quiet buttons).
- Test: update `tests/setup-dialog-interaction.test.tsx`, `tests/zero-keys.test.tsx`, `tests/model-catalog-setup.test.tsx` pins.

- [ ] Steps: adjust tests → implement → PASS → commit.

### Task 7: Verification

- [ ] `npm run typecheck`, `npm run lint`, full `npm test` (only the two known Claude-CLI environment failures allowed).
- [ ] Screenshots of home, palette, each settings page; fix mismatches.
- [ ] Log decisions; commit.
