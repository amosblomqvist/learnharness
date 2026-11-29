# Plan 3: Knowledge Graph View — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the old graph view at `/graph` with the design's knowledge graph. It has a force layout clustered by group, a canvas for points and lines, an HTML label layer with greedy collision avoidance, a hop-distance fade, semantic zoom with breadcrumbs, a claim panel, and a group panel (⌘⇧F). Home also gets a small live preview.

**Architecture:** Pure modules do the work, and React wires them together:
- `graph-model` builds claims, arguments, groups and adjacency from `GraphSnapshot`.
- `graph-layout` builds the d3-force simulation with group anchors.
- `label-placement` does greedy placement over a spatial grid.
- `graph-stage` holds one canvas, d3-zoom, and an absolutely positioned label layer.

Groups are a path (`string[]`) per claim. In plan 3 the path is the lesson that produced the claim, so there are two zoom levels: groups, then claims. Plan 4 swaps in `[discipline, subdiscipline]` and gets three levels with no renderer change.

**Tech Stack:** d3-force, d3-zoom, d3-selection (already dependencies), KaTeX (already used), Canvas 2D.

**Spec:** `docs/superpowers/specs/2026-11-29-interface-overhaul-design.md` §5, §6, §8.3, §8.4, §10; mockup `knowledge-graph.html`.

## Global Constraints

Plan 1's Global Constraints apply (tokens, fonts, radii, motion, copy, no decorative dots, `components/` → `@/src/core` only). Specific to this plan:
- Fade by hop distance is `[1, 0.82, 0.58, 0.4, 0.28]`, with the floor at index 4. Unrelated claims are drawn at `0.07` and lose their labels.
- Zoom transitions take 600ms ease-in-out cubic. Label opacity transitions take 220ms.
- The selected point is a hollow ring with radius 7 and a 2.5px ink stroke. Other points are radius 4.5.
- Arrows and junction dots draw only on the lit chain.
- Labels are an HTML layer, not SVG `foreignObject`. They render with KaTeX for `$…$`, sit on a dark chip (`rgba(43,38,34,.9)`, 3px radius), and keep a constant screen size.
- Group names sit above their cluster. They are placed first, never stack, and act as obstacles for claim labels.
- The view must stay usable at 2,000 claims. Label placement only considers on-screen points and caps placed claim labels at 160.

## Review Focus

1. **Empty graph** (no claims): `/graph` shows the title bar and one quiet line, "Nothing here yet. Claims appear as you learn." It must not show a blank canvas or throw. Test in Task 5.
2. **A claim with no lesson provenance** (imported notes only): it is grouped under its notes file name. "Open lesson" is hidden and Source shows the file path. Test in Tasks 1 and 4.
3. **Deleting the selected claim:** the panel closes, the claim disappears after the refetch, and focus returns to the stage. Test in Task 4.
4. **Esc order:** the delete dialog closes first, then the claim panel, then the group panel spotlight. Esc never reaches abort-turn. Test in Task 5.
5. **Cycles in chains** (A→B→A, which the engine allows across sessions): `hops` and upstream/downstream walks terminate. Test in Task 1.

---

### Task 1: Graph model

**Files:** Create `components/graph/graph-model.ts`. Test `tests/graph-model.test.ts`.

**Interfaces:**
- `type Claim = { id: string; name: string; statement: string; group: string[]; sessions: string[]; files: string[] }`
- `type Arg = { id: string; premises: string[]; conclusion: string }`
- `type GraphModel = { claims: Claim[]; byId: Map<string, Claim>; args: Arg[]; premisesOf: Map<string, Arg[]>; conclusionsOf: Map<string, Arg[]>; groups: GroupNode[]; sessions: Record<string, string>; fileSources: Record<string, string> }`
- `type GroupNode = { key: string; path: string[]; name: string; depth: number; members: string[] }` (key = path joined with `\u0000`)
- `buildGraphModel(snap: GraphSnapshot, groupOf?: (claim) => string[]): GraphModel`. The default `groupOf` uses the title of the claim's first session (the provenance order). If the claim has no session, it uses the basename of its first file source. Otherwise it is `"Unsorted"`.
- `lineage(model, id): { up: Set<string>; down: Set<string> }`. Both walks are transitive and cycle-safe.
- `hops(model, id): Map<string, number>`. BFS over premise and conclusion neighbours, restricted to `up ∪ down ∪ {id}`.
- `litArgs(model, id, hopMap): Map<string, number>`. Gives each argument on the chain its distance: an upstream argument uses the max hop of its premises, and a downstream argument uses the hop of its conclusion.
- `fadeFor(n: number | undefined): number`
- `degree(model, id): number`

- [ ] Tests: grouping by first session title; the notes-only claim gets the file basename; lineage and hops on a 5-claim chain with a joint premise; a cycle terminates; `fadeFor(undefined) === 0.07` and `fadeFor(9) === 0.28`.
- [ ] Implement, pass, commit.

### Task 2: Label placement

**Files:** Create `components/graph/label-placement.ts`. Test `tests/label-placement.test.ts`.

**Interfaces:**
- `type Rect = [x0: number, y0: number, x1: number, y1: number]`
- `placeGroupLabels(groups: { key: string; w: number; h: number; cx: number; top: number; opacity: number }[], view: { w: number; h: number }): { key: string; x: number; y: number; opacity: number; rect: Rect | null }[]`. Each label sits centred at `cx`, 14px above `top`. Groups are taken in the given order, and one that overlaps an already placed group gets opacity 0.
- `placeClaimLabels(items: { id: string; x: number; y: number; w: number; h: number; priority: number; force?: boolean }[], obstacles: Rect[], points: { x: number; y: number }[], view: { w: number; h: number }, cap = 160): Map<string, { x: number; y: number }>`
  - Items are sorted by ascending priority.
  - Each tries 8 candidates (right, left, above, below, then the four corners) at gap 10 (13 if `force`).
  - A candidate is rejected if it leaves the viewport, overlaps a placed rect or an obstacle, or overlaps any point's 14px box. Use a uniform grid with 64px cells for points and placed rects.
  - A `force` item that finds no spot takes the first candidate.

- [ ] Tests: two items at the same point get different sides; an item boxed in by points is omitted; a forced item is always present; group labels never overlap (the second gets opacity 0); the cap holds.
- [ ] Implement, pass, commit.

### Task 3: Layout and stage

**Files:**
- Create `components/graph/graph-layout.ts`:
  - `groupAnchors(groups: { key: string; size: number }[], w: number, h: number): Map<string, { x: number; y: number }>`. Sunflower spiral ordered by size, spacing scaled by `sqrt(size)`, deterministic.
  - `createLayout(model, anchors)` returns a d3 `Simulation`. Settings:
    - link distance 60, or 30 to junctions
    - charge −280 for claims, −20 for junctions
    - forceX and forceY toward the claim's leaf-group anchor at strength 0.12
    - collide 26
    - junction nodes per multi-premise argument
- Create `components/graph/graph-stage.tsx`, `GraphStage` with these props:
  - `model`, `selected: string | null`, `spotlight: Set<string> | null`
  - `onHover(id|null)`, `onSelect(id|null)`, `onLevelChange(level, path)`
  - an `apiRef` exposing `flyToGroup(path)`, `flyToClaim(id)` and `fit()`
  - Implementation:
    - Canvas at DPR. Draw order is edges, junctions (lit only), points, then the selection ring.
    - The rAF loop runs only while the simulation is hot or a transition is running.
    - d3-zoom scale extent is [0.2, 4].
    - Level comes from `k` relative to the fit scale: `k/fit < 1.6` gives level 1 (group names). Higher gives the claim level. With depth-2 paths, the middle level is at `< 2.6`.
  - The label layer is one absolutely positioned div per claim, with KaTeX rendered once. Sizes are measured once after fonts are ready. Placement runs per frame via Task 2 and is written with `transform`.
  - Hover with nothing selected lights the hovered claim. Click selects; a background click calls `onSelect(null)`. The pick radius is 10px using the grid.
  - Points can be dragged and pinned while dragging (`fx`/`fy`).
- Test `tests/graph-layout.test.ts`: anchors are deterministic and non-overlapping for 12 groups; the simulation has one junction per multi-premise argument.

- [ ] Tests, implement, pass. Visual check with fixture data on the dev server. Commit.

### Task 4: Claim panel

**Files:** Create `components/graph/claim-panel.tsx`, `ClaimPanel({ model, id, onOpen(id), onClose, onDeleted })`. Test `tests/render-claim-panel.test.tsx`.

**Content, in order:**
- Group path in 12px mute: `group.join(" / ")`.
- The claim statement in the reading font, 20px, with KaTeX.
- **Follows from:** one row per single-premise argument. Multi-premise arguments are a group with a thin left rule (`border-l border-jlt-faint pl-2`) and no "and".
- **Leads to:** one row per argument conclusion.
- **Source:** session titles as links to `/chat/<id>`, and file paths as plain text.
- Buttons: **Practice** (primary) and **Open lesson** (secondary, only when there is a session).
  - Practice starts a practice session through `SessionStarter.start({ title: "Practice: <name>", kind: "practice", graphContext: { propositions: [{ id, name, statement }] } })`, with the same setup guards as home (unconfigured opens setup).
  - Open lesson goes to the most recent session.
- A `⋯` menu with **Delete claim**, which reuses `DeleteNodeDialog`. On success it calls `onDeleted`.
- Rows from another group show that group's last segment in 11.5px faint under the text. Empty sections are hidden.
- The panel is 340px wide, slides in with `.jlt-slide-in`, and has a × button (aria-label "Close"). Esc and a background click close it; Esc goes through the layer system via `HostDialog`-free `useInteractionLayer` (as `side-thread.tsx` does).

- [ ] Tests: sections render and hide; the joint group has the rule and no "and"; Open lesson is hidden for notes-only claims; the foreign-group tag shows.
- [ ] Implement, pass, commit.

### Task 5: Graph screen, group panel, breadcrumb, find

**Files:** Rewrite `components/graph-screen.tsx`. Create `components/graph/group-panel.tsx`. Modify `src/core/keyboard.ts` to add the action `toggle-fields-panel` (`mod+shift+f`, scope graph, label "Toggle fields panel").

**Title bar:**
- SidebarToggle, then the panel icon button (aria-label "Fields panel", pressed state).
- Breadcrumb "Knowledge graph / <group…>". Each segment is clickable; the root fits the view.
- Spacer, then plugin `graph` placement buttons (the existing `PluginChromeButtons` with `GRAPH_CONTEXT`).
- A find field "Find a claim" (⌘F focuses it). Up to 8 matches show in a `.lh-pop` list; Enter or click selects and flies to the claim.

**Group panel** (left, 280px, slides, toggled by the button or ⌘⇧F, open by default, state in `localStorage` key `jlt:graph-fields-open`, try/catch):
- Tree view: groups with counts (DM Mono). Depth-1 rows are bold-ish ink; depth-2 rows are indented.
- Group view:
  - "← All" back link, then the parent path eyebrow, the title, and "N claims from M lessons".
  - Buttons Practice (starts a practice session with up to 12 of the group's claims) and Make a quiz (disabled with title "Coming with quizzes").
  - Claims list (KaTeX). **Builds on** and **Used by**: other groups with link counts. Lessons as links.
- Selecting a group spotlights its claims: they get opacity 1 and the others 0.07.

**Status bar:** 26px, right-aligned DM Mono faint: "N groups", "N claims".

**Empty graph:** one line "Nothing here yet. Claims appear as you learn." in mute, centred.

**Data:** fetch `/api/graph` on mount, and refetch on the activity feed's graph revision change (the existing `useActivity().feed.graphRevision`) and after a delete.

- Test `tests/render-graph-screen.test.tsx` (linkedom; stage canvas stubbed): the empty state line; the breadcrumb root; ⌘⇧F toggles the panel; Esc closes the claim panel before clearing a spotlight.
- [ ] Tests, implement, pass. Screenshots with fixture data. Commit.

### Task 6: Home preview

**Files:** Modify `components/home-knowledge.tsx` to `HomeKnowledge()`:
- A 300px-tall card titled "What you know" with "Open graph ↗".
- Inside is a non-interactive `GraphStage` (prop `preview`): no labels except group names, no zoom, fit on settle, pointer-events off. Clicking the card goes to `/graph`.
- Below it, DM Mono faint counts: "N claims", "N links".
- Hidden (only the heading row) when there are no claims.

- [ ] Update `tests/render-home.test.tsx` pins. Pass. Commit.

### Task 7: Settings Knowledge graph page

**Files:** Modify the `graph` page in `components/settings/settings-dialog.tsx` to render a new `components/settings/graph-page.tsx`:
- The existing `GraphSection` rows for the engine settings that still apply (extraction model/limits). Drop the old canvas render-tuning rows, which have no effect on the new view.
- An **Import notes** row using `NotesImportControl` and `useNotesImport`, with errors and notices below.
- A **Sources** list: each imported file with its claim count and a Delete button. Delete opens `DeleteSourceDialog` and uses the existing sources API via `useSourceDirectory`.

- [ ] Test `tests/settings-graph-page.test.tsx`: the import control renders; the sources list renders rows from a fixture; Delete opens the dialog.
- [ ] Implement, pass, commit.

### Task 8: Remove the old view, verify

- Delete `components/graph-view.tsx`, `graph-canvas.ts`, `graph-folder-filter.tsx`, `graph-context-card.tsx`, `chain-table.tsx`, `source-folder-tree.tsx` and `minimal-home.tsx` if nothing else imports them, along with their tests. Keep the engine (`src/`) untouched.
- [ ] `npm run typecheck`, `npm run lint`, full `npm test` (only the two Claude-CLI environment failures allowed).
- [ ] Screenshots: graph overview, group zoom, selected claim with panel, group panel view, home preview. Fix mismatches.
- [ ] Log decisions, commit.
