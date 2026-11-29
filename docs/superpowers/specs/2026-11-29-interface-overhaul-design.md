# Just Learn Things: interface overhaul

Date: 2026-11-29
Status: design, awaiting final approval
Mockups: `2026-11-29-interface-overhaul-mockups/` next to this file (static HTML with live interactions; open in a browser)

## 1. Intent

**Just Learn Things** ("you can just learn things") is a personal fork of [amosblomqvist/learnharness](https://github.com/amosblomqvist/learnharness) (Next.js + Electron, TypeScript, AGPL-3.0), used mainly by its owner for learning hard material. Repo: `tylerdinh/justlearnthings`, with the original as the `upstream` remote.

The original's engine is good: probing what you know, planning a path to a goal, teaching step by step, a knowledge graph of what you've been taught. Its interface is not. It feels sloppy and crowded: three tab groups and a cost-ticking agent panel in the sidebar, a 0 to 100 confidence slider, a voice waveform, model pickers, token meters and an unreadable miniature plan graph all on the lesson screen, and a "starfield" knowledge graph whose labels cannot be read.

The goal is an interface with the functionality the owner uses, but **clear the way Linear and Obsidian are clear: nothing on screen makes you wonder what it is.** Secondary information exists but is tucked away.

This is the first of three projects, done in this order:

1. **Interface overhaul** (this document): rebuild the frontend, plus the few engine changes the new interface needs.
2. **LaTeX practice quizzes and exams**: generation, typeset PDFs, scan upload and grading. The *screens* were designed in this round and are recorded in section 9 so project 2 starts from them; building it is out of scope here.
3. **Explainer videos** in the style of the `notes-to-video` skill (Manim + TTS + ffmpeg). Not designed yet.

## 2. Goals, non-goals, anti-goals

**Goals**
- The features listed as kept in section 10 keep working, with a new interface.
- One deliberate visual system (section 5) everywhere, including plugin UI.
- Calm, purposeful motion (section 6).
- All math, everywhere, typeset with LaTeX (KaTeX).
- A knowledge graph that is readable at any size, organized by academic field.
- Keep pulling upstream engine improvements with few conflicts.

**Non-goals**
- Public release, installers for other people, onboarding for strangers, Windows/Linux polish. macOS desktop (Electron) is the target.
- Changing how teaching works pedagogically. Prober, teacher, plan and extraction stay as they are, except for section 7.
- Building quizzes/exams (project 2) or videos (project 3).

**Anti-goals** (it fails even if it technically works if…)
- Any screen reads as cluttered or "AI-made".
- UI copy reads as AI filler: explanatory placeholder sentences, "Nothing yet" sections, jargon labels like "PREDICT".
- Decorative dots: status dots, bullet markers, or `·` separators. Use spacing, slashes, numbers, checkmarks.
- Plugins look foreign or break.

## 3. Constraints

- **License:** AGPL-3.0 inherited; irrelevant for personal use.
- **Repo rule:** `AGENTS.md` forbids guessing design or implementation decisions; ambiguities go to the owner.
- **Upstream:** the original changes daily. Touch `src/agent`, `src/core`, `src/server`, `src/store` only where section 7 says so, keep those changes small and isolated, and merge upstream regularly.
- **Separate app identity:** Just Learn Things has its own app name, app ID and data folder, fully distinct from LearnHarness. It **starts fresh**: it never reads from, writes to, or copies LearnHarness's folders. The in-app updater is **turned off** (it would otherwise replace the fork with the original's releases).
- **Plugin compatibility:** plugin API v1 must keep working. Plugins draw through host-provided UI (`ctx.ui`, 15 public methods across 12 families, plus surfaces, contribution placements, the question/problem contracts, view context and submission interception; see `docs/plugin-authoring.md` and `docs/plugin-api/`). The new frontend must re-implement every one of these host pieces in the new style. This is real scope.
- **Recovery behavior:** the original's browser-side streaming, reattach and recovery logic (`components/session-core.ts`, `components/use-side-thread.ts` and related modules) is reused as the non-visual state layer, not rewritten.

## 4. Approaches considered

| Approach | Trade-off | Decision |
|---|---|---|
| **A. Keep the engine, rebuild the interface.** Leave the server/agent/core/store layers; write a new presentation layer (`app/` + `components/`) on one design system; reuse the non-visual browser state modules. | No usable UI until the new one covers teaching; upstream engine changes merge cleanly. | **Chosen.** |
| B. Restyle and prune in place. | App works throughout, but you inherit a 163 KB `chat.tsx`, the floating-panel logic and the structure that made it sloppy. | Rejected. |
| C. Run the original headless and build a separate app on its HTTP API. | Cleanest separation, but two processes and dependence on internal routes not meant as a public API. Overkill for one user. | Rejected. |

Measured: `components/` is ~1.9 MB / 196 files (largest: `chat.tsx` 163 KB, `graph-view.tsx` 77 KB, `graph-canvas.ts` 70 KB, `session-core.ts` 60 KB, `sidebar.tsx` 55 KB); the engine (`src/`) is ~2 MB.

## 5. Visual system

Modeled on **Warp's** design language (the owner supplied Warp's design tokens as the target). Linear and Obsidian are the references for clarity and structure; Warp is the reference for the look.

**Color** (dark only; theme files are dropped)

| Token | Value | Use |
|---|---|---|
| canvas | `#2b2622` | App background (warm brown-black; never pure black or neutral gray) |
| soft | `#383330` | Cards, popovers, question card, message box |
| hairline | `#3f3a36` | 1px borders and dividers |
| ink | `#f7f5f0` | Primary text **and** the only accent: primary buttons, selected states, current step |
| strong / body / mute | `#dad2c1` / `#c9c0ad` / `#aea69c` | Secondary text levels |
| sunk `#24201d`, hover `#322d29`, active `#423c37`, faint `#7d756c`, track `#4a443f` | | Derived warm shades for interaction states (approved) |

| ok | `#8cbf7a` | Right answers only (warm-muted green) |
| bad | `#e2816f` | Wrong answers only (warm-muted red) |

No chromatic accent apart from **green and red, which mean right and wrong and nothing else** (answer cards, quiz/exam scores). No gradients. No drop shadows: depth comes from surface contrast and hairlines.

**Type:**
- **Reading text** (lesson body and headings, questions, answer options, explanations, claim text in panels): **CMU Concrete** (Knuth's Concrete Roman, the heavier member of the Computer Modern family; web font from the `computer-modern` npm package), ~18.5px body. Chosen over Computer Modern / CMU Serif / Latin Modern because those are too thin as light text on a dark background (`lesson-fonts.html`).
- **Interface** (title bar, labels, buttons, sidebar, settings): Inter 400/500; headings at weight 400 with negative tracking.
- **Numbers, timestamps, step counts, status bar, keyboard hints:** DM Mono.
- **Math:** KaTeX (Computer Modern), unchanged.
- Instrument Serif is no longer used; the home headline's emphasized word uses Concrete italic.

**Shape:** 3px radius on buttons and inputs, 4px on cards, 6px on windows and popovers. Primary button = off-white fill with dark text.

**Copy rules:** sentence case, short plain headings, verbs on buttons ("Practice", "Grade my work"), hide empty sections instead of describing their emptiness, no explanatory filler lines.

## 6. Motion

- Hovers and color changes: ~100 to 150ms.
- Panels and sidebars: slide by width over ~260ms with `cubic-bezier(.32,.72,0,1)`; content fades in 40ms later. Panels push content rather than covering it.
- Popovers and the selection toolbar: scale from 0.97 and fade, from the control that opened them (~140 to 180ms).
- Message box: slides down and fades out when a question is waiting (~260ms).
- Graph: zoom transitions ~550 to 650ms ease-in-out; label opacity fades ~200 to 250ms.
- Button press: scale to 0.97.
- Respect `prefers-reduced-motion` (drop transforms, keep fades).

## 7. Engine changes (the only ones)

1. **Field tagging of claims.** The graph extractor already makes one model call per batch; extend its output so each proposition carries a **field path** from a fixed taxonomy. No extra call. Per **claim**, not per chat. The model picks from the list only (closed vocabulary); when the taxonomy lists a topic in two places it picks the single best home.
2. **Taxonomy data.** A snapshot of the *complete* Wikipedia [Outline of academic disciplines](https://en.wikipedia.org/wiki/Outline_of_academic_disciplines) (5 branches, ~40 disciplines, 1,000+ entries below them), produced by a script that fetches and parses the page, shipped as a data file with CC BY-SA attribution.
   - Claims are tagged at the **deepest** fitting entry (e.g. Linear algebra); the full path is stored.
   - Display: **discipline** → **subdiscipline**, where subdiscipline is the **first real layer under the discipline** (e.g. Algebra). Pure grouping layers (e.g. Pure/Applied mathematics) are skipped via a hand-kept list in the data file.
   - The list is editable in Settings. If an edit removes a claim's entry, that claim is re-tagged automatically.
3. **Where tags live.** In a **separate file** next to the graph files, keyed by proposition ID, so the engine's graph format and version stay untouched.
4. **Backfill.** Claims without a tag are classified once by a background job.
5. **LaTeX in claims.** The extractor writes any math in a claim as `$…$` LaTeX.
6. **Prediction question phrasing.** Teacher prompt instruction: prediction questions open with "Why do you think…" / "What do you think…" and carry no label.
7. **Dictation engine.** Remove Deepgram. Add on-device **Whisper** (whisper.cpp or equivalent) in the Electron main process, with a first-run model download and progress. Default model Large v3 Turbo; smaller models selectable. Keep the existing spoken-math-to-LaTeX step (`components/transcript-math.ts`) on its output. (The Claude API has no speech-to-text; checked.)
8. **App identity and updater** (section 3): new name, app ID and data path; updater off.

Everything else in the engine is untouched. In particular the three model tiers (Strong / Cheap / Vision) and per-agent overrides stay as they are; only their presentation changes (section 8.7).

## 8. Screens (project 1)

### 8.1 Shell (every screen) — `lesson.html`
- **Title bar:** sidebar toggle (icon, ⌘\), breadcrumb with `/` separators, screen-specific controls on the right, ⌘K hint. Plugin `top-bar` buttons go on the right side.
- **Collapsible sidebar** (closed by default on the lesson screen): New lesson, Practice, Knowledge graph; then lessons and practice sessions, each with a relative time ("now", "1d", "Oct 8"); right-click a session to rename or delete it. A **Plugins** section at the bottom holds plugin `sidebar` buttons (e.g. Flashcards); plugin pages open in the main area like any screen. No status dots. No session folders.
- **Status bar** (26px, bottom, DM Mono, right-aligned): model, effort, context used ("83.7k of 1M"), session cost. Clicking the model opens the session model picker. **Background work** (diagrams, research, PDF reading, graph building) appears only as one line at the left ("Making a diagram for step 4") while running; clicking it lists running jobs. The original's sidebar agent panel is removed.
- **First run:** a minimal setup screen until the three model tiers are set (the engine requires them).

### 8.2 Lesson — `lesson.html`, `lesson-message-box.html`
- **Focus layout:** one reading column (~680px).
- **Path:** a thin segmented progress bar in the title bar ("4/9"); clicking it opens a numbered list of steps (checkmarks on finished steps, current step highlighted). The plan DAG is shown in topological order. Replaces the Mermaid mini-graph.
- **Question card:**
  - No label; prediction questions phrase themselves ("Why do you think a bigger minibatch makes each step more reliable?").
  - Answers are outlined rows with numbered badges; keys 1 to 9 pick (not while typing in a text field); the selected row gets an off-white border and filled badge. "I don't know" stays as the last option.
  - Confidence: three-way segmented control **Guess / Fairly sure / Certain**, sent to the engine as **Guess = just above chance for that question** (e.g. 35 with 4 options, 60 with 2), **Fairly sure = 70**, **Certain = 90**. The engine's confidence prompt reads values at or below chance as "I think my answer is wrong", so Guess must stay above chance.
  - "Why? (optional)" single-line thinking field that grows when typed in.
  - Enter submits.
- **After submitting** (`question-answered.html`): the card locks and the app grades it instantly, using the correct answer and explanation the teacher wrote with the question (`src/core/question-core.ts`).
  - Correct option: green border, green filled number badge, ✓.
  - Your wrong pick: red border and number, ×. Other options fade. No "Your answer" label: you know what you picked.
  - Under the options: **Correct** (green) or **Incorrect** (red), "You said Fairly sure", then the explanation in reading type, then your "Why?" note quoted back if you wrote one.
  - The teacher's reply then streams in below the card (it sees your pick, confidence and note, and repairs or moves on); the message box returns in its "Teacher is writing" state.
  - Written-answer (recall) questions: show your answer and the reference answer, with "The teacher is checking your answer" until the teacher's reply gives the verdict.
- **Message box** (three states):
  - *Nothing waiting:* a one-line box pinned below the reading column, with a paperclip for files and folders (drag-in works too) and a send button that lights up when there is content. It grows up to ~6 lines. Enter sends, Shift+Enter adds a line.
  - *Teacher is writing:* lesson text streams in with a text cursor (no dots). The placeholder becomes "Steer this turn" (it steers the running turn) and **Stop** (Esc) replaces send.
  - *Question waiting:* the box slides away; Enter belongs to the question card.
- **Selection toolbar:** selecting lesson text shows **Ask** and **Cite**.
  - **Ask** opens the side-question panel on the right with the passage quoted: a brief answer from the helper model, which doesn't interrupt or redirect the lesson (the teacher sees the exchange as background on its next turn). The panel slides in and closes with × or Esc; it replaces the floating/resizable/dockable window. Behavior and storage are unchanged.
  - **Cite** inserts the passage as a removable quote block into the message box (or the "Why?" field), sent to the main teacher with your message.
- **Find in session:** ⌘F.
- **Show the agent's thinking:** ⌘T toggle.
- **Dictation:** ⌘D in any text field.

### 8.3 Home — `home.html` (option C)
- Left: headline "What do you want to *understand?*" (Concrete italic on the last word), a start box with Learn / Practice switch, Attach and Dictate, Start ↵. Below it, **Continue**: rows with the lesson name, "Step 4 of 9" or "Waiting for your answer" or "12 of 20 answered", and time.
- Right: a small live preview of the knowledge graph ("What you know"), opening the full graph on click.

### 8.4 Knowledge graph — `knowledge-graph.html`
- **Force-directed layout** (d3-force or equivalent), clustered by subdiscipline.
- **Semantic zoom, three levels:** disciplines only → subdisciplines → individual claims. Click a name to zoom into it; the breadcrumb shows Knowledge graph / Mathematics / Algebra and each level is clickable.
- **Labels** are an HTML layer over the graph (not SVG `foreignObject`, which renders unreliably in WebKit), at constant screen size, rendered with KaTeX, on a dark chip. **Greedy collision avoidance:** labels are placed in priority order (selected claim, then by chain distance; otherwise most-connected first), each trying 8 positions around its point, rejecting any that overlap a placed label, any point, or the viewport edge; labels with no free spot are hidden (the selected claim is always shown). Discipline and subdiscipline names sit **above** their cluster, are placed first, never stack, and act as obstacles for claim labels.
- **Hover/select:** the claim and its chain stay visible; opacity falls off by hop distance (1, ~0.8, ~0.6, ~0.4, floor ~0.28); unrelated claims drop to ~0.07 and lose their labels. The selected point becomes a larger hollow ring. Arrows and joint-premise junctions appear only on the lit chain.
- **Claim panel (right; ×, Esc, or click background):** field path ("Mathematics / Algebra"), the claim, **Follows from** (premises that jointly imply it are grouped by a thin left rule, no "and"), **Leads to**, **Source**, buttons **Practice** and **Open lesson**, and a menu with **Delete claim**. Rows from another subdiscipline show that subdiscipline's name. Empty sections are hidden.
- **Fields panel (left; sidebar icon in the title bar or ⌘⇧F):** branch headings, disciplines and subdisciplines with claim counts. A subdiscipline view shows its claims (LaTeX), **Builds on** and **Used by** (other subdisciplines with link counts), **Lessons**, and **Practice** / **Make a quiz**. Selecting it spotlights those claims in the graph.
- Plugin `graph` buttons go in this screen's title bar.
- The chains view and source folders are dropped.
- Must stay usable at hundreds to low thousands of claims.

### 8.5 Command palette (⌘K) — `palette-and-settings.html`
Opens over the current screen with a dimmed backdrop. Groups: Actions (including **Export session as Markdown**), Go to, Lessons (with progress; this replaces separate session search), Practice (with scores), Fields, Plugins (plugin commands). ↑↓ move, ↵ run, Esc close. No match → Enter starts a lesson on the typed text.

### 8.6 Settings (⌘,) — `palette-and-settings.html`
One page per area, one level deep:
- **Models** — see 8.7.
- **Providers and keys** — Anthropic, Claude Code, OpenAI, ChatGPT and web subscription connections, custom endpoint, web search.
- **Dictation** — Whisper model with download state, language, spoken math to LaTeX, shortcut.
- **Usage** — week and month totals, per-session table (replaces cost meters elsewhere).
- **Knowledge graph** — auto-build, field list (edit), import notes, sources list with delete.
- **Plugins** — included and user-installed, toggle and Settings for each, open folder, reload, one-line trust warning. "Rich code blocks" is shown as **Diagrams**.
- **Prompts** — each agent's editable prompt.
- **Data** — location, export.
- **Shortcuts** — rebindable.

### 8.7 Models page (corrects the mockup)
The mockup's four "jobs" are replaced by the engine's three tiers under plain names, each with a "Used for…" line:
- **Main** (engine: Strong) — teaching, probing, side questions.
- **Light** (engine: Cheap) — research, demos, graph building.
- **Vision** (engine: Vision) — diagrams, reading PDFs; grading joins it in project 2.

Per-agent overrides stay reachable through an "Override for one agent" row. No engine change.

## 9. Practice screens (designed now, built in project 2) — `practice.html`

- **Create:** Quiz / Exam switch → **Topics** (free-text chips; Enter or comma adds; suggestions from the graph: subdisciplines with counts, lesson steps, claims, or "Not in your graph yet, add as written"; pre-filled from where practice was started) → **Scope** (optional; upload notes, slides or readings; switch "Only ask about what these cover, using their notation", on by default) → **Question types** (required multiselect, no descriptions: Multiple choice, Select all that apply, Short answer, Free response; plugin types such as Code appear here when enabled; Generate disabled if none) → **Style** (optional; a past exam to copy) → **Instructions** (optional) → Problems / Total points / Time limit (exam) or Problems (quiz) → Generate. No "advanced settings" collapse, no "how you'll answer" choice.
- **Work:** typeset PDF on the left (Download PDF, Download .tex); on the right, your work (GoodNotes export or scan, **Replace** to re-upload and re-grade), a drop zone, Grade my work, progress ("Reading page 3 of 4"). A quiet "Answer in the app instead" link offers problem-by-problem answering. Exam timer in the title bar.
- **Results:** score and question list; per question: your work cropped from the scan, **Where it went wrong**, a numbered **Solution** in LaTeX with the missed step marked, **Tests these claims** (links into the graph), **Review these claims**, **Ask about this question**; plus **Review what I missed** and **Retake similar**. Per-question scores use green for full marks and red for zero. The knowledge graph is not colored by right/wrong.
- Quiz ≈ 5 problems, untimed; exam has more problems, point values and an optional timer.

## 10. What happens to existing features

| Feature | Outcome |
|---|---|
| Teaching (probe → plan → teach) | Kept; new UI |
| Message box, steering, Stop, attachments, Cite | Kept (8.2) |
| Side questions (Ask) | Kept; right slide-in panel |
| Rename / delete sessions | Kept (right-click) |
| Find in session (⌘F) | Kept |
| Show agent thinking (⌘T) | Kept as a toggle |
| Export session as Markdown | Kept as a ⌘K command |
| Delete claims and sources | Kept (claim panel; Settings → Knowledge graph) |
| Notes import | Kept (Settings → Knowledge graph) |
| ChatGPT and web subscription connections | Kept (Providers and keys) |
| First-run setup | Kept, minimal |
| Plugin system | Kept in full; host UI re-implemented in the new style |
| Editable prompts | Kept |
| Session search (⌘⇧F) | Dropped; ⌘K covers it (⌘⇧F now toggles the Fields panel) |
| Session folders | Dropped for now |
| Graph chains view | Dropped |
| Note source folders, graph filter by folder | Dropped for now |
| Background agents panel | Dropped; status-bar line |
| Cost meters on screens | Session cost in the status bar; history in Settings → Usage |
| Original conversational practice mode | Hidden until project 2 replaces it with quizzes and exams |
| Theme files | Dropped; dark Warp theme only |
| Deepgram dictation | Replaced by on-device Whisper |
| In-app updater | Turned off |

## 11. Left to the builder

- Component library and styling mechanism (keep what the repo uses, e.g. Tailwind/shadcn, re-skinned with the tokens above, or CSS variables directly).
- Graph rendering technology and label-placement data structures, given the scale target.
- How the new presentation layer consumes `session-core.ts` and the record/view projections.
- Exact keyboard map beyond the shortcuts named here.
- Whisper integration details (binding, model storage, chunking).
- Order of work, as long as the teaching flow becomes usable early.
