# Plan 1: Foundation and Lesson — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the app its own identity and the new visual system, and make a teaching session fully usable in the new interface.

**Architecture:** Keep `SessionModel` / `useChatSession` and the orchestration inside `components/chat.tsx` unchanged; replace what it renders. New presentational components take the data `Chat` already derives (pending question, plan tree, steer queue, busy state). Pure helpers (confidence mapping, plan steps, labels) live in small files with node:test coverage. Styling is Tailwind v4 CSS-first tokens in `app/globals.css`, mirrored in `BUILTIN_THEMES[0]`.

**Tech Stack:** Next.js 16, React 19, Tailwind v4, Electron, KaTeX 0.18, node:test via tsx, linkedom for DOM tests.

**Spec:** `docs/superpowers/specs/2026-11-29-interface-overhaul-design.md` (mockups in `docs/superpowers/specs/2026-11-29-interface-overhaul-mockups/`).

## Global Constraints

- Colors: canvas `#2b2622`, soft `#383330`, hairline `#3f3a36`, ink `#f7f5f0`, strong `#dad2c1`, body `#c9c0ad`, mute `#aea69c`, sunk `#24201d`, hover `#322d29`, active `#423c37`, faint `#7d756c`, track `#4a443f`, ok `#8cbf7a`, bad `#e2816f`. Green/red mean right/wrong only.
- Fonts: interface Inter 400/500; numbers, timestamps, status bar, key hints DM Mono; lesson reading text (body, headings, questions, options, explanations) CMU Concrete; math KaTeX.
- Radii: 3px buttons/inputs, 4px cards, 6px windows/popovers. No drop shadows on cards; no gradients (except the transcript bottom fade).
- Motion: hovers 100–150ms; panels 260ms `cubic-bezier(.32,.72,0,1)`; popovers ~160ms from 0.97 scale; respect `prefers-reduced-motion`.
- Copy: sentence case, no filler sentences, no decorative dots (`·`, status dots, bullets).
- Engine directories (`src/agent`, `src/core`, `src/server`, `src/store`) change only where a task says so.
- App identity: product name **Just Learn Things**, package name `justlearnthings`, app ID `com.justlearnthings.app`; never reads or writes LearnHarness folders; updater off.
- `components/` may import from `src/` only via `@/src/core`.

## Review Focus

1. A question with 2 options: "Guess" must send a value above chance (≥ 51) — test in Task 5.
2. Multi-select ("select all that apply"), "Other…" (ask questions) and text/recall questions still submit after the restyle — tests in Task 5.
3. "I don't know" answered card shows neither Correct nor Incorrect in red/green — test in Task 6.
4. Typing digits in the message box or the Why field must not pick answers — test in Task 5.
5. A plan whose DAG has branches still yields a stable, complete step list (every node exactly once) — test in Task 4.

---

### Task 1: App identity and updater off

**Files:**
- Modify: `package.json` (name, desktopName, homepage, description, author left as-is), `electron-builder.yml` (appId, productName, publish removed, mic usage text), `electron/main.cjs` (`PRODUCT_NAME`, dev userData suffix, `setupAutoUpdater` always disabled, remove "Check for Updates…" menu item), `app/layout.tsx` (metadata title), `scripts/verify-release.ts`, update-copy strings in `components/**` and `electron/*.cjs` that say "LearnHarness" in UI copy.
- Test: `tests/automatic-updates.test.ts`, `tests/verify-release.test.ts`, `tests/desktop-platform.test.ts`, `tests/external-links.test.ts`, `tests/chatgpt-auth.test.ts`, `tests/server-title-guard.test.ts` (update expectations); new `tests/app-identity.test.ts`.

**Interfaces:** Produces: `PRODUCT_NAME = "Just Learn Things"` in `electron/main.cjs`; userData `~/Library/Application Support/Just Learn Things` (dev: `Just Learn Things-dev`).

- [ ] **Step 1:** Write `tests/app-identity.test.ts`: reads `package.json` → `name === "justlearnthings"`; reads `electron-builder.yml` → contains `appId: com.justlearnthings.app` and `productName: Just Learn Things` and no `publish:` block; reads `electron/main.cjs` → contains `const PRODUCT_NAME = "Just Learn Things"` and does not contain `"Check for Updates`.
- [ ] **Step 2:** Run `NODE_ENV=test npx tsx --test tests/app-identity.test.ts` → FAIL.
- [ ] **Step 3:** Apply the identity edits. In `setupAutoUpdater()` report `"disabled"` and return before requiring `electron-updater`. Keep the `lh:update:*` IPC handlers (they return the disabled state). Keep `LH_*` env var names and `x-learnharness-*` headers (internal protocol, not identity).
- [ ] **Step 4:** Update the pinned tests listed above to the new identity/disabled updater; run them plus the new test → PASS.
- [ ] **Step 5:** Commit `feat(identity): Just Learn Things app identity, updater off`.

### Task 2: Design tokens and fonts

**Files:**
- Modify: `app/globals.css` (`:root,.dark` token block, `--radius`, `--lh-success`/`--lh-error`, new `--jlt-*` tokens for sunk/hover/active/faint/track/strong/body/mute, font tokens), `src/core/themes.ts` (`BUILTIN_THEMES[0]` = the Warp palette so `tests/themes.test.ts` stays green), `app/layout.tsx` (load Inter + DM Mono via `next/font/google`, drop JetBrains Mono / Source Sans 3 loading), `public/fonts/` (add CMU Concrete woff2 roman/italic/bold + `OFL.txt` entry).
- Create: `tests/design-tokens.test.ts`.

**Interfaces:** Produces CSS variables `--background:#2b2622 --card:#383330 --border:#3f3a36 --foreground:#f7f5f0 --muted-foreground:#aea69c --accent:#322d29 --lh-success:#8cbf7a --lh-error:#e2816f` and `--jlt-sunk --jlt-hover --jlt-active --jlt-faint --jlt-track --jlt-strong --jlt-body --jlt-mute`; Tailwind fonts `font-ui` (Inter), `font-mono` (DM Mono), `font-prose` and `font-title` (CMU Concrete). Utility classes `bg-jlt-sunk`, `bg-jlt-hover`, `bg-jlt-active`, `text-jlt-faint`, `text-jlt-strong`, `text-jlt-body`, `text-jlt-mute`, `bg-jlt-track`, `text-ok`, `text-bad`, `border-ok`, `border-bad`, `bg-ok` via `@theme inline`.

- [ ] **Step 1:** Write `tests/design-tokens.test.ts`: parse `app/globals.css` and assert each Global Constraints color appears on its variable; assert `@font-face` for `"CMU Concrete"` with `font-weight: 400` and `700` and the woff2 files exist in `public/fonts/`; assert `--font-prose` resolves to a stack starting with `"CMU Concrete"`.
- [ ] **Step 2:** Run it → FAIL.
- [ ] **Step 3:** Vendor CMU Concrete (from npm `computer-modern@0.1.2`, OFL) into `public/fonts/`; edit tokens, theme default, font loading. Set Appearance defaults so reading font = CMU Concrete.
- [ ] **Step 4:** Run `tests/design-tokens.test.ts tests/themes.test.ts tests/button-custom-colors.test.tsx` → PASS; `npm run typecheck` → clean.
- [ ] **Step 5:** Commit `feat(skin): Warp palette, Inter/DM Mono/CMU Concrete`.

### Task 3: Shell — sidebar, title bar, status bar

**Files:**
- Modify: `components/sidebar.tsx` (`SessionsSidebar`, `SessionRow`: no status dots; New lesson / Practice / Knowledge graph nav; Lessons and Practice sections; relative time via `timeAgo` in DM Mono; right-click menu Rename/Delete; `ActivitySection` removed from sidebar; Plugins section placeholder at bottom), `components/top-bar.tsx` (breadcrumb `Lesson title` with `/` separators, sidebar toggle at left, ⌘K hint and path progress slot at right; remove phase chip and coverage ring from view), `components/stats-bar.tsx` (26px bar: model, effort, `83.7k of 1M`, cost; left slot shows background-work line).
- Create: `components/background-work-line.tsx` (`BackgroundWorkLine()` reads `useActivity()`; renders the first running job as "Making a diagram for step 4"-style label, nothing when idle), `components/work-label.ts` (`workLabel(job: ActivityJobLike): string`).
- Test: `tests/work-label.test.ts`, `tests/render-sidebar-row.test.tsx`.

**Interfaces:** Produces `workLabel(job: { kind: "research"|"pdf"|"demo"|"visual"|"extraction"|"plugin"; title?: string }): string` with exact labels: research → "Researching", pdf → "Reading a PDF", demo → "Building a demo", visual → "Making a diagram", extraction → "Updating the graph", plugin → `title ?? "Running a plugin"`; when `title` is given for non-plugin kinds append ` for ${title}`.

- [ ] **Step 1:** Write `tests/work-label.test.ts` asserting each label above; write `tests/render-sidebar-row.test.tsx` rendering `SessionRow` statically and asserting no `·` and no element with a status-dot class, and that the relative time is present.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement `workLabel`, `BackgroundWorkLine`; restyle sidebar, top bar, status bar per mockup `lesson.html`. Sidebar starts closed on `/chat/[id]` (existing `useSidebar` state).
- [ ] **Step 4:** Run the two tests and existing sidebar/top-bar/stats tests → PASS; typecheck clean.
- [ ] **Step 5:** Commit `feat(shell): new sidebar, title bar, status bar`.

### Task 4: Path progress (replaces plan chip, marginalia, popup in the lesson)

**Files:**
- Create: `components/plan-steps.ts` (`planSteps(tree: PlanTree, statuses: { current: string|null; visited: Set<string>|string[] }): PlanStep[]`), `components/path-progress.tsx` (`PathProgress({ messages }: { messages: LhViewMessage[] })`: segmented bar + "4/9" in DM Mono; click opens a popover list numbered 1..n with ✓ on visited, current highlighted; Esc/click-outside closes).
- Modify: `components/top-bar.tsx` (mount `PathProgress` when `planExists(messages)`), `components/chat.tsx` (stop rendering `PlanMarginalia` and the Plan chip/popup).
- Test: `tests/plan-steps.test.ts`.

**Interfaces:** Consumes `latestTree(messages)` (`components/plan-block.tsx`), `derivePlanStatuses`, `derivedNodeStatus` (via `@/src/core`). Produces `type PlanStep = { id: string; title: string; status: "visited"|"current"|"upcoming"; index: number }`.

- [ ] **Step 1:** Write `tests/plan-steps.test.ts`: linear tree a→b→c with current b → `[visited a, current b, upcoming c]`, indices 1..3; branching DAG (a→c, b→c, c→d) → every node exactly once, every node after all its predecessors, ties broken by the tree's node order; empty tree → `[]`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement `planSteps` as Kahn's topological sort with ties by original node order; build `PathProgress`.
- [ ] **Step 4:** Run → PASS; typecheck clean.
- [ ] **Step 5:** Commit `feat(lesson): path progress bar and step list`.

### Task 5: Question card

**Files:**
- Create: `components/confidence-choice.ts` (`CONFIDENCE_CHOICES = ["guess","fairly","certain"] as const`; `confidenceValue(choice: ConfidenceChoice, optionCount: number): number`; `confidenceChoiceOf(value: number, optionCount: number): ConfidenceChoice`; `CONFIDENCE_LABEL: Record<ConfidenceChoice,string> = { guess: "Guess", fairly: "Fairly sure", certain: "Certain" }`).
- Modify: `components/question-dock.tsx` (visual layer only: no top label; question text in CMU Concrete; options as outlined rows with numbered badges `1..n`, "I don't know" last for quizzes, "Other…" kept for ask; keys `1`–`9` toggle row n when focus is not in a text field; replace the confidence slider with a three-way segmented control feeding `confidenceValue`; Why field single-line growing textarea with placeholder "Why? (optional)"; Submit ↵ button), `components/confidence-rail.tsx` (left in place, no longer rendered by the dock).
- Test: `tests/confidence-choice.test.ts`, `tests/render-question-dock.test.tsx`.

**Interfaces:** Produces `confidenceValue("guess", n) = min(65, ceil(100 / n) + 10)` (4 → 35, 2 → 60, 3 → 44), `confidenceValue("fairly", n) = 70`, `confidenceValue("certain", n) = 90`; `confidenceChoiceOf(v, n)` = `"certain"` if v ≥ 85, `"fairly"` if v ≥ 66, else `"guess"`.

- [ ] **Step 1:** Write `tests/confidence-choice.test.ts` asserting the values above, and that for every n in 2..9 `confidenceValue("guess", n) > 100 / n`.
- [ ] **Step 2:** Write `tests/render-question-dock.test.tsx` (live linkedom DOM, pattern of `tests/button-custom-colors.test.tsx`): mount a quiz with 3 options; pressing `2` marks row 2 selected; pressing `2` while focus is in the Why textarea does not; the segmented control shows Guess / Fairly sure / Certain; submitting with Guess calls the submit path with `confidence === 44`; a multi-select question allows two rows selected; a text (recall) question renders a textarea and submits its text.
- [ ] **Step 3:** Run both → FAIL.
- [ ] **Step 4:** Implement `confidence-choice.ts`; restyle the dock. `buildAnswer` / `captureRequest` / `DockSelection` stay; only the confidence source changes from `CONFIDENCE_STOPS[index]` to `confidenceValue(choice, optionCount)`.
- [ ] **Step 5:** Run both + existing question tests (`tests/*question*`) → PASS; typecheck clean.
- [ ] **Step 6:** Commit `feat(lesson): new question card with numbered answers and three-way confidence`.

### Task 6: Answered card

**Files:**
- Modify: `components/answered-card.tsx` (options listed with the correct one `border-ok` + filled `bg-ok` badge + ✓, a wrong pick `border-bad` + × (no "Your answer" label), others faded; result line `Correct` (`text-ok`) / `Incorrect` (`text-bad`) + `You said <label>` via `confidenceChoiceOf`; explanation always visible in reading type (no "Why" toggle); learner's Why note quoted below; "I don't know" → result line "You didn't know" in `text-jlt-mute`, correct option still marked green; dismissed → "Skipped"; text/recall → "Your answer" and "Reference answer" blocks).
- Test: `tests/render-answered-card.test.tsx`.

**Interfaces:** Consumes `answerForPresentation`, `answeredOptionLetters` (`@/src/core`), `confidenceChoiceOf`, `CONFIDENCE_LABEL`.

- [ ] **Step 1:** Write the test (static render): wrong quiz answer → contains "Incorrect", a `border-bad` row with "×", a `border-ok` row with "✓", no text "Your answer"; right answer → "Correct"; dontKnow → contains "You didn't know" and neither "Correct" nor "Incorrect"; confidence 70 → "You said Fairly sure".
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run + existing answered-card tests → PASS.
- [ ] **Step 5:** Commit `feat(lesson): answered card with green/red marks and visible explanation`.

### Task 7: Message box

**Files:**
- Modify: `components/composer.tsx` (`ChatSessionComposer`: one-line soft box pinned under the reading column, paperclip left, grows to ~6 lines; placeholder `"Message the teacher"` when idle and `"Steer this turn"` when busy; when busy the send button is replaced by `Stop` + `esc` hint button (calls `onStop`); send button filled ink when there is content), `components/chat.tsx` (pass `busy`-based placeholder; position the composer pinned at the bottom of the reading column; keep the existing `ownsDock` hide rule, animating the box out with a 260ms slide/fade).
- Create: `components/composer-placeholder.ts` (`composerPlaceholder(busy: boolean): string`).
- Test: `tests/composer-placeholder.test.ts`, extend existing composer render test if present.

- [ ] **Step 1:** Test `composerPlaceholder(false) === "Message the teacher"`, `composerPlaceholder(true) === "Steer this turn"`; static render of `ChatSessionComposer` busy+empty shows "Stop" and "esc", idle shows no "Stop".
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run + `tests/*composer*` → PASS.
- [ ] **Step 5:** Commit `feat(lesson): message box with steer and stop states`.

### Task 8: Ask and Cite; side panel

**Files:**
- Modify: `components/selection-toolbar.tsx` (compact soft bar with text buttons "Ask" and "Cite", order Ask then Cite, popover motion), `components/chat.tsx` (render side threads only as `SideThreadPanel` docked on the right that slides in; stop using `SideThreadPopover` / float), `components/side-thread.tsx` (panel styling: header with quoted passage, close ×, Esc closes).
- Test: `tests/render-selection-toolbar.test.tsx` (labels and order).

- [ ] **Step 1:** Write the test: toolbar with cite + side-question actions renders buttons with text "Ask" then "Cite".
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run + `tests/*side-thread*` `tests/*citation*` → PASS.
- [ ] **Step 5:** Commit `feat(lesson): Ask/Cite toolbar and right-side question panel`.

### Task 9: Lesson typography and prediction phrasing

**Files:**
- Modify: `app/globals.css` (session transcript prose: `font-prose` at 18.5px / 1.6, headings `font-title` weight 400; blockquote/callout left rule `--jlt-mute`), `src/agent/prompts/teacher/28-predictions.md` (add: prediction questions open with "Why do you think…" or "What do you think…" and carry no label or preamble).
- Test: `tests/teacher-prompt-predictions.test.ts` (prompt file contains "Why do you think").

- [ ] **Step 1:** Write the test → FAIL. **Step 2:** Implement. **Step 3:** Run + `tests/*prompt*` → PASS.
- [ ] **Step 4:** Commit `feat(lesson): reading typography and prediction phrasing`.

### Task 10: Verification

- [ ] **Step 1:** `npm run typecheck`, `npm run lint`, `npm test` → all pass (compare against the baseline failures recorded before Task 1).
- [ ] **Step 2:** `npm run dev`, open a lesson with `playwright-cli`, screenshot idle lesson, question card, answered card, sidebar open, path popover; compare against the mockups and fix visible mismatches.
- [ ] **Step 3:** Record every judgment call in `docs/superpowers/decisions.md`; commit `chore: plan 1 verification`.
