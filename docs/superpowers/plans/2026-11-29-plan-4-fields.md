# Plan 4: Fields Taxonomy — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every claim carries a field from Wikipedia's Outline of academic disciplines. The graph clusters, zooms and lists by discipline → subdiscipline, and the field list is editable.

**Architecture:**
- A script parses the outline's wikitext into `src/core/fields/disciplines.json`. A browser-safe core module (`src/core/fields.ts`) flattens, displays and serializes it.
- Tags live in `field-tags.json` next to the graph ledgers, keyed by proposition ID. The graph format is untouched.
- The extractor's submit call gains an optional `field` (an entry number from a list in its prompt). The merger reports resolved IDs through a callback, and the server writes tags for new claims.
- A background backfill classifies untagged claims in batches with the Light model.
- The graph view swaps lesson grouping for field grouping; the renderer is unchanged.

**Tech Stack:** as before; TypeBox for the new submit schema; the existing `runSubmitAgent`.

**Spec:** design §7.1–7.5, §8.4 (Fields panel).

## Global Constraints

- **Closed vocabulary:** the model picks an entry number from the list and never invents a field. An unknown number is dropped, and the claim stays untagged until backfill.
- **Tagging depth:** claims are tagged at the deepest fitting entry, and the full path is stored.
- **Display:** branch heading → discipline → subdiscipline. The discipline is the first entry under the branch that is not on the grouping-layer list. The subdiscipline is the next such entry below it.
- **Attribution:** "Outline of academic disciplines", Wikipedia, CC BY-SA 4.0, with the revision ID stored in the data file and shown in Settings.
- **Engine changes:** no change to graph ledgers, chains or the `GraphSnapshot` contract.

## Review Focus

1. **A claim linked by the auditor to an existing node:** the existing tag stays. The first tag wins; a re-encounter never re-tags.
2. **Editing the list to remove an entry:** claims tagged at or under it lose their tag and are re-tagged by the next backfill. Claims elsewhere are untouched.
3. **A malformed edited list** (empty, tabs mixed with spaces, an indent jump of more than one level): Save is refused with a line number, and nothing is written.
4. **Backfill while an extraction runs:** they never write the tag file concurrently. Both go through one serialized writer.
5. **Graph with tags for deleted claims:** stale tags are ignored on read and pruned on the next write.

---

### Task 1: Outline parser, fetch script, data file
- `scripts/lib/wiki-outline.ts`: `parseOutline(wikitext: string): FieldNode[]`, where `type FieldNode = { name: string; children?: FieldNode[] }`.
  - Sections `== Branch ==` … `===== x =====` nest by level. Bullets nest under the latest heading by star count.
  - `[[A|B]]` becomes B, `[[A]]` becomes A, and surrounding text is kept (`[[Orchestra]]l conducting` → "Orchestral conducting").
  - Dropped: `(… outline …)` parentheticals, refs, templates, HTML comments, empty names, and the trailing sections See also, Notes, Further reading, External links.
  - Duplicate siblings merge.
- `scripts/fetch-disciplines.ts` fetches the wikitext through the MediaWiki parse API with a generic User-Agent and writes the JSON: `{ source, license, revision, fetchedAt, groupingLayers, tree }`.
- `groupingLayers` is hand-kept: Physical Science, Life science, Space sciences, Pure mathematics, Applied mathematics, Interdisciplinary studies.
- Test `tests/wiki-outline.test.ts` on a fixture excerpt.

### Task 2: Core fields module
`src/core/fields.ts`, exported from the core barrel:
- `FieldNode`, `FieldTaxonomy`, and `DEFAULT_TAXONOMY` (the JSON).
- `flattenFields(tree): { id: number; path: string[] }[]`, numbered in DFS order from 1.
- `displayFieldPath(path, grouping): { branch: string; discipline: string; subdiscipline: string | null }`.
- `fieldPromptList(tree): string`: one line per entry, `<indent><id> <name>`, two-space indent.
- `outlineText(tree)` / `parseOutlineText(text): { tree } | { error: string; line: number }`, for the editor (two-space indentation).
- `pathKey(path)`.
- Tests `tests/fields.test.ts`.

### Task 3: Tag store, list override, API
- `src/store/field-tags.ts`: `readFieldTags(): Record<string, string[]>` and `writeFieldTags(tags)`, atomic, in the graph directory as `field-tags.json` (`{ version: 1, tags }`).
- `src/server/fields.ts`:
  - `currentTaxonomy()` returns the override at `<data>/fields-list.json` or the default.
  - `fieldsView()` returns `{ tags, tree, groupingLayers, attribution }` with stale tags filtered against live node IDs.
  - `setFieldList(text)` validates, writes the override, drops tags whose path is no longer an entry, and kicks the backfill. `resetFieldList()` does the same back to the default.
  - `tagClaims(entries: Record<nodeId, path>, { overwrite: false })` is serialized through one promise tail.
- Routes:
  - `GET /api/graph/fields`
  - `PUT /api/graph/fields/list` (body `{ text }`, 400 `{ error, line }`)
  - `DELETE /api/graph/fields/list` (reset)
- Tests `tests/field-tags-server.test.ts` (temp data dir): stale filter; removing an entry drops only its tags; first tag wins.

### Task 4: Extractor tagging and LaTeX
- Add `field: Type.Optional(Type.String(...))` to the proposition schema: "The number of the deepest entry in THE FIELD LIST that this idea belongs to".
- Append `THE FIELD LIST` (from `fieldPromptList(currentTaxonomy().tree)`) to both extractor prompts.
- Add one line to `EXTRACTION_CORE.knowledge`: "Write any mathematics in names and statements as LaTeX between single dollar signs, e.g. $\nabla f$."
- Add `MergeSource.onResolved?: (mapping: ReadonlyMap<string, string>) => void` to `mergeFindings`. The pipeline passes a callback that maps each proposition's `field` number to a path and calls `tagClaims` without overwrite.
- Tests: the schema accepts an absent field; the merge callback receives local → node mapping; an unknown number writes nothing.

### Task 5: Backfill
- `src/server/field-backfill.ts`: `runFieldBackfill(): Promise<number>`, single-flight.
  - Untagged live claims go in batches of 40 to `runSubmitAgent` (role `extractor`, tool `submit_fields`, schema `{ tags: [{ id, field }] }`). The prompt holds the list plus the claims as `id: name — statement`.
  - It writes tags through `tagClaims`.
  - It is kicked after each extraction merge, after list edits, and once when the first `/api/graph/fields` read finds untagged claims.
- Tests with a stub engine: batches, unknown IDs ignored, single-flight.

### Task 6: Graph view by field
- `components/graph/use-field-tags.ts` fetches `/api/graph/fields` and refetches on `lh:graph-revision` and on `activity-changed` (debounced).
- `GraphScreen` builds the model with `groupOf = tag ? [discipline, subdiscipline?] : ["Unsorted"]`. Panel title "Fields"; `branchOf` feeds the tree's branch headings, in Wikipedia's branch order. Two zoom levels plus claims.
- Home preview uses the same grouping.
- Test: tree with branch headings; a two-level breadcrumb.

### Task 7: Field list editor
- Settings → Knowledge graph gets a **Fields** group:
  - a row "Field list" with hint "Wikipedia's Outline of academic disciplines, revision N" and an Edit button;
  - a row "Reset to Wikipedia's list".
- Edit opens a `HostDialog` with a monospace textarea (the outline text), Save and Cancel. An error shows "Line N: …".
- Tests: save sends text; an error line shows; reset calls DELETE.

### Task 8: Verify
Typecheck, lint, full tests, screenshots, decisions log, commit.
