# Prompt composition

The runtime composes prompts for **prober**, **teacher** and **practice** agents. The source of truth is [`listSourceSegments` / `effectivePromptSegments`](../prompt-segments.ts); [`composeInstructions`](../teacher-agent.ts) selects effective text, trims each segment, drops empty segments and joins them with `\n\n---\n\n`. Non-fragment documentation such as this README never enters the prompt.

## Composition order

| Agent | Segments, in order |
|---|---|
| Prober | [`system-prompt.md`](../system-prompt.md) → sorted `prober/` fragments → sorted `shared/` fragments |
| Teacher | the session's **teaching style** body → sorted `teacher/` fragments → sorted `shared/` fragments |
| Practice | sorted `practice/` fragments → the curated shared appendix below; **no teaching base** |
| Side questions | [`side-chat/00-base.md`](side-chat/00-base.md) → shared `10-voice.md`, `15-accuracy.md`, `40-formatting.md` → final side-only [`90-style.md`](side-chat/90-style.md); composed by [`src/agent/side-chat.ts`](../side-chat.ts), not by the segment loader |

The conversation agents (prober, teacher, practice) and side questions end their system prompt with the learner's **personal instructions** when `personal.md` exists under `PROMPTS_OVERRIDE_DIR` and is not blank. They come after session references, source documents and plugin instructions, so they are the last word. Background workers (research, PDF, visuals, extraction) do not receive them. The file is read fresh each time an agent is built.

Directory discovery accepts only filenames matching `^\d+-[\w.-]+\.md$` and sorts them lexicographically by filename. Keep numeric prefixes consistently padded when order matters. The teaching base supplies the agent's purpose/philosophy; voice, accuracy, mental-model, question, confidence, file and formatting guidance are separate shared fragments. Probing doctrine lives in `prober/`. The teacher's pedagogy lives in the teaching styles; `teacher/` keeps only what holds under every style.

## Teaching styles

A teaching style is the whole pedagogy of a Teach session: how the plan is shaped, whether questions come before or after teaching, how checks and repairs work. The probe is the same for every style; the style takes over from the teacher onwards.

Built-in styles live in `styles/<id>/`:

| Id | Name | Contents |
|---|---|---|
| `socratic` | Socratic | The original method: `05-method`, `10-planning`, `20-teaching`, `28-predictions`, `30-question-principles`. The default. |
| `guided-lesson` | Guided lesson | Explanation and example first, then a check. No predictions. |
| `worked-examples` | Worked examples | Fully worked example, then faded examples until the learner solves alone. |

Each directory holds `style.md` and, optionally, numeric fragments. `style.md` starts with frontmatter:

```text
---
name: Guided lesson
description: One line shown on the card.
icon: BookOpen
base: true
---
<optional body>
```

`icon` is one of `BookOpen`, `Brain`, `Calculator`, `Code`, `FlaskConical`, `GraduationCap`, `Lightbulb`, `Network`, `Puzzle`, `Target`. With `base: true` the style body starts with the effective `system-prompt.md` (its override still applies). The body is then the `style.md` body followed by the style's fragments in filename order. The parser is [`src/core/teaching-styles.ts`](../../core/teaching-styles.ts); built-in discovery is [`src/agent/teaching-styles.ts`](../teaching-styles.ts).

User styles are single `style.md`-format files under the data directory's `styles/` folder, created from the style cards. A session stores a copy of its style when it is created, so editing or deleting a user style only affects new sessions. Built-in styles are resolved from source on every turn.

### What every style keeps

`teacher/` holds the fixed part, composed after any style:

- [`38-session-contract.md`](teacher/38-session-contract.md): every established fact must be stated in the teacher's prose, because graph extraction reads only that prose (`messageViewLines` in [`src/core/coverage.ts`](../../core/coverage.ts)). It also states the plan and question mechanics a style relies on.
- `40-jobs`, `50-demos`, `55-images`, `56-visual-explanation`: tool mechanics.

The `shared/` fragments follow as before. A style can change the pedagogy completely; it cannot remove this part. A user style that skips the plan or the checks is allowed; the session simply shows no map, or stays in the Planning phase until the first tagged question.

When writing a style, remember that the extractor never sees question text, answers or figures. A style that leaves ideas only inside questions builds an empty graph, which is why the contract exists.

The side-question base is not an editable segment (it is not listed in Settings); its shared appendix honors enabled overrides by the same keys the other agents use.

Practice has its own base and doctrine. Its shared appendix is explicitly allowlisted in the loader: `10-voice.md`, `15-accuracy.md`, `16-mental-model.md`, `35-side-conversations.md` and `40-formatting.md`, in sorted order. Other shared fragments do **not** automatically enter practice. Adding a new shared fragment includes it in prober/teacher composition, but not practice unless the allowlist changes.

## Overrides and defaults

Source files are the default instructions. User override files mirror segment keys under [`PROMPTS_OVERRIDE_DIR`](../../../config.ts), normally `data/prompts/` (relocated by `LH_DATA_DIR`):

```text
system-prompt.md
prober/<fragment>.md
practice/<fragment>.md
shared/<fragment>.md
personal.md          (personal instructions, not a segment)
```

`teacher/` fragments are not editable segments. Teacher pedagogy is customized by creating a teaching style. A `teacher/` switch left on from an older version is ignored. Old override files stay on disk. At startup, enabled overrides of the former pedagogy fragments (`05`–`30`) are converted once into a user style named "Imported"; overrides of the mechanics fragments (`40`–`56`) are not carried over, and a warning is logged.

An override is effective only when **both** its `settings.json` → `agent.prompts[segmentPath]` switch is `true` **and** its file can be read. Absent/off switches and missing/unreadable files use source text. File presence alone does not enable anything. An enabled empty override contributes no text after trimming; it does not fall back to source.

The normal turn handler passes the resolved switch map, so composition reads source/override text fresh for each newly constructed agent. Calls that omit `promptSwitches` use the source-only compositions cached at module initialization. Editing a file does not rewrite an already-running agent's instructions. There are no factory-enabled overrides.

The available segment list always comes from current source discovery. An override for a removed source segment stops composing but is not automatically deleted from disk. Shared segments use the same key across all agents that include them. Path grammar is defined in [`src/core/prompt-segments.ts`](../../core/prompt-segments.ts); override CRUD lives in [`src/store/prompt-overrides.ts`](../../store/prompt-overrides.ts), exposed by the settings prompt routes/UI. The agent-side reader is separate so agents do not import store adapters.

## Phases and tool contracts

- Teaching sessions start with the prober. A successful `probe_done` call **and matching result** select the teacher on later turns; a bare/refused call does not. The teacher plans and teaches with its own tool registry. The displayed plan → teach boundary is the first tagged `quiz`/`explain` call, not simply `plan_init`. The probe does not depend on the style.
- Practice sessions use the practice prompt from turn one. `problem` commits a solution before posing; `conclude` reveals it. The doctrine requires a pause after conclusion until the learner explicitly moves on. This is a conversational agent, not the retired problem-set generation/grading pipeline.
- Prompt instructions are not a substitute for structural validation. For example, `plan_init` can rewrite the map, and the conclude pause is doctrine rather than a terminating execute result. Read the actual registry and schemas before describing a behavior as enforced.

See [architecture](../../../docs/architecture.md#teaching-and-practice) for runtime phases, registry differences and pause mechanics; [teaching methodology](../../../docs/teaching-methodology.md) for the method. Background workers and extraction have their own instructions in their implementation modules; this loader is not a catalog of every prompt in the application.

## Editing fragments

- Put teaching pedagogy in a style, not in `teacher/`. Add to `teacher/` only what must hold under every style.
- Put agent-specific doctrine in that agent's directory. Use `shared/` only for guidance appropriate to every agent that composes it; check practice's explicit allowlist.
- Match tool names and input fields to the actual schemas in `src/agent/tools.ts` and `src/agent/tools/`. Agents share history, not identical toolsets: prober `probe`/`recall` and teacher `quiz`/`explain` deliberately differ. Do not imply a tool is available merely because another phase uses it.
- Keep always-in-context text concise. Avoid duplicating the base, other fragments, tool schemas or runtime reference documentation.
- Verify composition/override behavior against `tests/prompt-overrides.test.ts` and the agent-flow tests when changing loader behavior. Prompt assets must remain included in standalone packaging (`scripts/build-server.mjs`).
