# Reference Shorts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make shorts faster to generate by giving the script writer and the scene coder the one finished, checked reference short most like the new one, so they write less and rewrite less.

**Architecture:** Four hand-written reference shorts live in `src/agent/video/references/shorts/<topic>/`. Each folder holds `meta.json` (title and tags), `script.json` (the writer's `submit_script` arguments), `durations.json` (real Kokoro timings) and `scene.py` (the scene code without the header). Before a short's script is written, a quick call on the cheap model tags the short from a fixed tag list. The reference whose tags match best is saved on the record, and only that reference is added to the writer's and coder's system prompts. Full videos are unchanged.

**Tech Stack:** TypeScript (tsx, node:test), Manim CE + `video_utils` (Python), Kokoro TTS, ffmpeg.

**Spec:** No separate spec doc. The design was settled in conversation on 2026-12-02; the decisions are listed under Global Constraints.

## Why (measured baseline, 9 finished shorts in `data/videos/`)

| step | range | note |
|---|---|---|
| script (writer + clarity loop) | 153–283 s | 15–35 model calls |
| code (coder + layout rounds) | 190–674 s | 12k–147k coder output tokens; tools themselves take seconds (validate 3–5 s, screenshots 1.3 s, `-qh` render 8.7 s) |
| narration | 11–16 s (Kokoro), 34–113 s (clone) | |
| render + join + captions | ~20–50 s | |

The only finished short on the current beat API (`vid_mx6o52kp`) had the fastest code step (190 s, 12k output tokens).

## Global Constraints

- References come from a **curated set in the repo**, never from the user's videos, and are **written by hand** against the current beat API (`BeatScene`/`BeatMovingScene`, `self.beat`, `self.flow`, `self.end_segment`, `place`, `LEGEND[...]`, `CText`). No `until()`, `sync()`, `fill()`, `seg_dur`, `cue_t`, or timing via `self.wait()`.
- **Shorts only.** `writerSystem("full")` and `coderSystem("full")` must not change. A full video is never tagged.
- **At most one reference per short**, chosen by tags. Both the writer and the coder get it.
- **Tags:** each reference has several tags in `meta.json`. The vocabulary is the **fixed list** made of every tag on any reference, and the tagger may only pick from it.
- **Tagger:** one call on the **cheap** model slot (the `extractor` role), run before the writer. It returns 1–4 tags, most important first.
- **Matching:** a reference's score is the number of the short's tags it carries. The highest score above 0 wins. On a tie, the winner is the reference that matches the short's earliest-listed tag. **No match, no cheap model set, or a failed tagger call → no reference**, and the short is made exactly as today.
- **Saved on the record, with no UI:** `VideoRecord.reference?: { tags: string[]; topic: string | null }`. When it is present, the short has been tagged, so retries, "ask for changes" and the coder reuse it and never tag again. A failed tagger call saves `{ tags: [], topic: null }`. The tagger's usage goes to `usage.tagger` and `models.tagger`.
- Topics, titles, tags and the visual each one shows:

  | folder | title | tags | visual |
  |---|---|---|---|
  | `derivative-slope` | The derivative is the slope | curve, function, slope, calculus, rate-of-change, graph-plot | axes, a plotted function, a dot that `flow`s along it, a tangent line, the formula linked from the picture, a camera zoom (`BeatMovingScene`) |
  | `determinant-area` | The determinant is an area | vectors, matrix, grid, linear-algebra, transformation, geometry | a grid with two basis arrows, a matrix transform, the unit square stretching, its area becoming the determinant |
  | `dijkstra` | Dijkstra's shortest path | graph-network, nodes, algorithm, steps, shortest-path, optimization | a small weighted graph, distances updating inside the nodes, the current step highlighted |
  | `bayes-rare-disease` | Bayes and the rare disease | probability, counting, statistics, table, conditional, proportions | 1,000 dots (or a count table) filtered to the positive tests, then the boxed probability |

- Every reference must pass `validateScript(..., kind "short")`, get **0 issues** from `validate_scenes.py`, render cleanly at `-qh`, and be **watched and approved by the owner** before it is committed. Timings come from the default voice, Kokoro `af_heart`, through the app's own `generateNarration`.
- What each agent sees: the writer sees the reference script as the **exact `submit_script` JSON**. The coder sees the reference script exactly as `coderPrompt` renders it, followed by its scene code.
- Tagger input: the short's `concept` (if any), each source's label, and the start of the gathered source text, capped at 4,000 characters in total.
- Prompt wording (owner to approve with this plan):
  - Writer, inserted before the final `# Most important` section:
    `# A reference short` / `A finished short on a similar kind of idea that passed every check. Match its shape, pacing and quality: one takeaway, a hook question, two or three build steps, then the answer at the end. Never reuse its topic, numbers, wording or legend.` followed by `## <title>` and a ```json block.
  - Coder, appended at the end:
    `# A reference short` / `A finished short with a similar kind of visual. It shows the script as you receive it, then scene code that passed validate() with 0 issues. Write yours the same way: plan the layout zones first, write the whole file once, then validate and fix with edit_scene_file. Reuse its idioms, never its content.` followed by `## <title>`, the rendered prompt, and a ```python block.
  - Tagger system prompt: `Pick the tags that describe the main visual and kind of idea of this short video, most important first: 1 to 4 tags, only from this list. If none fit, submit an empty list.` followed by the list.

## Review Focus

1. **A full video gets tagged or gets a reference.** Expected: neither. Pinned in Task 6's prompt test and Task 7's pipeline guard.
2. **A tie between references.** Expected: the earliest-listed tag decides. Pinned in Task 6's matching test.
3. **The tagger returns a tag that isn't on the list** (a model slip). Expected: that tag is dropped before matching, never an error. Pinned in Task 6's matching test.
4. **A retry or "ask for changes" after a tagged run.** Expected: the saved reference is reused and the tagger is not called again. Pinned in Task 7's test.
5. **A reference drifts from the API** (a helper renamed in `beats.py`). Expected: re-running `scripts/video-reference.ts <topic> --validate` reports 0 issues. Task 6's validity test checks the class names, cues and banned helpers statically.

---

### Task 1: Authoring script for references

**Files:**
- Create: `scripts/video-reference.ts`

**Interfaces:**
- Consumes: `generateNarration`, `renderScene`, `joinVideo`, `addCaptions` (`src/server/video-media.ts`); `sceneHeader` (`src/agent/video/coder.ts`); `projectPaths` (`src/store/videos.ts`); `toolsRoot`, `runSandboxed` (`src/server/video-sandbox.ts`); `videoPython()`.
- Produces: the CLI `npx tsx scripts/video-reference.ts <topic> [--narrate] [--validate] [--render]`. It works in a temporary project under `os.tmpdir()`:
  - `--narrate`: writes `durations.json` back into the reference folder.
  - `--validate`: writes the header plus `scene.py` to the project's scene file, runs `validate_scenes.py`, and prints its report. It exits 1 unless the report says `TOTAL: 0 issues`.
  - `--render`: renders `-qh`, joins and captions the video, and prints the path of the captioned MP4.

- [ ] **Step 1:** Write the script. Settings are `{ kind: "short", minutes: 1, voice: "af_heart", sources: [], review: false }`. The slug is the topic with `-` replaced by `_`.
- [ ] **Step 2:** Smoke-test it on a throwaway copy of `vid_mx6o52kp`'s script and scene with `--narrate --validate`. Expected: a `durations.json` is written and the validator report is printed.
- [ ] **Step 3:** Commit: `chore(videos): script to narrate, validate and render reference shorts`.

### Task 1b: Shorts have no thinking pause and no prediction question (owner decision, 2026-12-02, after watching reference 1)

Owner: "It should be continuous", meaning the 3 s thinking pause goes from **all shorts**, and the prediction question goes with it: a short's steps lead straight into the answer. Full videos are unchanged.

**Files:** `src/core/videos.ts` (`validateScript`, `shortRewriteTarget`), `src/agent/video/writer.ts` (`writerPrompt`), `src/agent/video/prompts/writer.md` and `coder.md` (shorts sections), `docs/videos.md`. Tests: `tests/videos-core.test.ts`, `tests/video-writer.test.ts`.

- [ ] **Step 1:** Change the tests. A short with a `{PAUSE}` is rejected with `a short has no {PAUSE} and no prediction question`. `shortRewriteTarget(120) === 114` (57 s of speech, no pause). The short `writerPrompt` doesn't match `/pause/i`.
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement: the validator, `shortRewriteTarget` without `PAUSE_SECONDS`, the prompt line, and the prompt and doc text (shorts: no `{PAUSE}`, no prediction, the steps lead into the answer).
- [ ] **Step 4:** Run `npm test`. Expected: all tests pass.

### Task 1c: Comprehensibility rules in the prompts (owner decision, 2026-12-02, after the axes review)

Owner-approved wording, for full videos and shorts alike: draw to scale; equal axis units when slope, angle or shape matters; numbered axes wherever a value is read off them; every spoken number checkable on screen; readable on a phone (coder.md, plus the matching reviewer checks). One name per thing and clear references (writer.md narration, plus the clarity editor). Nothing unexplained on screen, and the same words on screen as in the voice (writer.md picture section, coder.md, reviewer).

**Files:** `src/agent/video/prompts/coder.md`, `src/agent/video/prompts/writer.md`, `src/agent/video/clarity.ts`, `src/agent/video/reviewer.ts`. Test: `tests/video-comprehension-prompts.test.ts` (one test).

### Tasks 2–5: One reference short each (`derivative-slope`, `determinant-area`, `dijkstra`, `bayes-rare-disease`)

Each task has the same steps.

**Files:**
- Create: `src/agent/video/references/shorts/<topic>/meta.json` (`{ "title": ..., "tags": [...] }`, as in the table above), `script.json`, `durations.json`, `scene.py`

- [ ] **Step 1:** Write `meta.json` and `script.json`, following every shorts rule in `src/agent/video/prompts/writer.md`: about 125 words and never more than 135, one takeaway, one `{PAUSE}`, legend colours from `LEGEND_COLORS`, one beat per cue, and a `check` that is the real output of the Python that checks the numbers.
- [ ] **Step 2:** Run `--narrate`. Expected: the scene lasts 48–60 s. If it doesn't, adjust the words and narrate again.
- [ ] **Step 3:** Write `scene.py` (no header) following `coder.md`, with the visual given in the table.
- [ ] **Step 4:** Run `--validate`. Expected: `TOTAL: 0 issues`.
- [ ] **Step 5:** Run `--render` and give the owner the MP4 path. **Stop until the owner approves.** Fix and re-run Steps 4–5 on any feedback.
- [ ] **Step 6:** Commit: `feat(videos): <topic> reference short`.

### Task 6: Reference loading, matching and prompts

**Files:**
- Create: `src/agent/video/references.ts`
- Modify: `src/agent/video/writer.ts` (`WriterInput`, `writerSystem`, `writeScript`), `src/agent/video/coder.ts` (`coderSystem`, `codeScenes` input)
- Test: `tests/video-references.test.ts`

**Interfaces:**
- Produces (in `references.ts`):
  - `type ShortReference = { topic: string; title: string; tags: string[]; script: VideoScript; raw: unknown; durations: unknown; scene: string }`. Here `raw` is `script.json` as written, and `script` is that JSON in the app's `VideoScript` form.
  - `shortReferences(): ShortReference[]`, read from `src/agent/video/references/shorts/*/` and sorted by topic.
  - `referenceTags(refs = shortReferences()): string[]`: the vocabulary, without duplicates, sorted.
  - `matchReference(tags: string[], refs = shortReferences()): ShortReference | null`: drops tags that aren't in the vocabulary, then scores and breaks ties as described under Global Constraints.
  - `writerReferenceBlock(ref: ShortReference): string` and `coderReferenceBlock(ref: ShortReference): string`, using the wording under Global Constraints.
- Changes: `writerSystem(kind, reference?: ShortReference)` and `coderSystem(kind, reference?: ShortReference)` add the block only when `kind === "short"` and a reference is given. `WriterInput.reference?` and `codeScenes({ ..., reference? })` pass it through.

- [ ] **Step 1: Write the failing tests** in `tests/video-references.test.ts`:

```ts
test("every reference short is a valid short with code for each scene and timing for each cue", () => {
	const refs = shortReferences();
	assert.deepEqual(refs.map((r) => r.topic), ["bayes-rare-disease", "derivative-slope", "determinant-area", "dijkstra"]);
	for (const r of refs) {
		assert.ok(r.tags.length >= 3, r.topic);
		assert.equal(validateScript(r.script, { kind: "short", minutes: 1, voice: "af_heart", sources: [], review: false } as VideoSettings, new Set()), null, r.topic);
		for (const sc of r.script.scenes) {
			assert.match(r.scene, new RegExp(`^class ${sc.name}\\(Beat(Moving|ThreeD)?Scene\\):`, "m"), r.topic);
			for (const sg of sc.segments) for (const cue of segmentCues(sg.text).filter((c) => c !== PAUSE_CUE))
				assert.equal(typeof (r.durations as any)[sc.name].segments[sg.key].cues[cue], "number", `${r.topic} ${sg.key} ${cue}`);
		}
		assert.doesNotMatch(r.scene, /\b(until|sync|fill|seg_dur|cue_t)\(/, r.topic);
	}
});

test("matchReference: most shared tags wins, the earlier tag breaks a tie, unknown tags are dropped, no match is null", () => {
	const ref = (topic: string, tags: string[]) => ({ topic, tags }) as ShortReference;
	const refs = [ref("a", ["curve", "slope"]), ref("b", ["graph-network", "steps"]), ref("c", ["curve", "steps"])];
	assert.equal(matchReference(["curve", "slope"], refs)?.topic, "a");          // 2 beats 1
	assert.equal(matchReference(["steps", "curve"], refs)?.topic, "c");          // c matches both
	assert.equal(matchReference(["slope", "graph-network"], refs)?.topic, "a");  // 1–1 tie: "slope" is listed first
	assert.equal(matchReference(["made-up", "graph-network"], refs)?.topic, "b");
	assert.equal(matchReference(["made-up"], refs), null);
	assert.equal(matchReference([], refs), null);
});

test("only a short with a reference gets it in its prompts", () => {
	const ref = shortReferences()[0]!;
	assert.match(writerSystem("short", ref), /# A reference short[\s\S]*# Most important/);
	assert.match(coderSystem("short", ref), /# A reference short/);
	assert.equal(writerSystem("short"), writerSystem("short", undefined));
	assert.doesNotMatch(writerSystem("short"), /reference short/);
	assert.doesNotMatch(writerSystem("full", ref), /reference short/);
	assert.doesNotMatch(coderSystem("full", ref), /reference short/);
});
```

- [ ] **Step 2:** Run `npx tsx --test tests/video-references.test.ts`. Expected: FAIL, because `references.ts` doesn't exist yet.
- [ ] **Step 3:** Implement `references.ts` and the prompt and parameter changes.
- [ ] **Step 4:** Run `npm test`. Expected: all tests pass.
- [ ] **Step 5:** Commit: `feat(videos): match a reference short by tags and add it to the prompts`.

### Task 7: Tagger and pipeline wiring

**Files:**
- Create: `src/agent/video/tagger.ts`
- Modify: `src/core/videos.ts` (`VideoRecord.reference`, `usage.tagger`, `models.tagger`), `src/server/videos.ts` (`videoDeps.tag`, `Role` gains `"extractor"`, and the `script` and `code` steps, including the render-repair `code` call)
- Test: `tests/videos-server.test.ts` (it already stubs `videoDeps`)

**Interfaces:**
- Consumes: `referenceTags`, `matchReference`, `shortReferences` (Task 6); `runSubmitAgent` (as in `clarity.ts`).
- Produces: `tagShort(o: { settings: VideoSettings; sources: GatheredSources; tags: string[]; engine: PiEngine; signal?: AbortSignal; onStep?: (u: Usage, model: string) => void }): Promise<string[]>`. It uses `runSubmitAgent` with tool `submit_tags`, parameters `{ tags: string[] }`, and `maxTurns: 3`.
- Pipeline: at the start of the `script` step, when `record.kind === "short"` and `record.reference` is absent, call `videoDeps.tag` with `videoDeps.engine("extractor")`. With no engine, or when the call throws (and wasn't aborted), save `{ tags: [], topic: null }`. Otherwise save `{ tags, topic: matchReference(tags)?.topic ?? null }`. Then the writer, every rewrite, and every coder run get `shortReferences().find((r) => r.topic === record.reference?.topic)`.

- [ ] **Step 1: Write the failing test.** Drive a short through the `script` step twice: once fresh, then via `reviseScript`. Stub `videoDeps.tag` to return `["curve"]` and count its calls, and stub `videoDeps.write` to record the `reference` it receives. Assert:

```ts
assert.equal(tagCalls, 1);
assert.deepEqual(getVideo(id)!.reference, { tags: ["curve"], topic: "derivative-slope" });
assert.deepEqual(writerRefs.map((r) => r?.topic), ["derivative-slope", "derivative-slope"]);
```

- [ ] **Step 2:** Run the test. Expected: FAIL, because `reference` is undefined.
- [ ] **Step 3:** Implement `tagger.ts` and the pipeline wiring.
- [ ] **Step 4:** Run `npm test`. Expected: all tests pass.
- [ ] **Step 5:** Commit: `feat(videos): tag each short and build it from the matching reference`.

### Task 8: Measure

- [ ] **Step 1:** In the app, make 2 new shorts on topics the owner picks, neither close to the four references, with review off and voice `af_heart`. Make at least one of them on a topic that should match a reference.
- [ ] **Step 2:** From each `video.json`, report `reference`, the `script` and `code` step times, and the writer's and coder's output tokens, next to the baseline table.
- [ ] **Step 3:** Read both scene files and scripts for copied topics, numbers or legend entries, and report what you find. The owner decides whether to keep the change.
