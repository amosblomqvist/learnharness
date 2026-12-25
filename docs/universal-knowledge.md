# Shared knowledge and learner evidence

This PR pairs with [learn PR #1](https://github.com/robertstrauss/learn/pull/1). LearnHarness pins the shared `@robertstrauss/learn-knowledge` package to an exact Git commit. The Pi teaching extension and LearnHarness resolve the same store; no separate database service or live learn process is needed.

## Location and activation

Production uses `~/.learn/knowledge.sqlite` by default. Set `LEARN_HOME` before launching either application to choose another configuration directory. Its `config.json` supports `version: 1`, `database` (absolute or relative path), `learnerId` (default `default`), and the versioned policy described in the shared package's `knowledge/README.md`. Different learners should select different IDs. The graph is shared subject knowledge; evidence and assessments are learner-specific. Both applications need the same configuration and access to the same local filesystem. SQLite WAL is not cross-machine synchronization.

Each LearnHarness data profile receives a stable `knowledge-origin.json` identity. Local chat IDs are mapped to namespaced source IDs, so separate profiles cannot collide. Keep this identity file when moving a profile. Layout, application settings, source folders, chat transcripts and provider credentials remain in the application's own data profile. Shared sources written by Pi appear in graph/chains views through their source metadata. The activity feed's graph revision includes database commits, so external writes invalidate the displayed graph through the existing polling path.

## Existing data: explicit migration

Launching this version does not ingest old development sessions or silently copy existing graph files. The initial shared graph may therefore be empty. Select the data profile you actually want to import:

```sh
npm run knowledge:migrate -- --from /absolute/path/to/data/browser-profile
npm run knowledge:migrate -- --from /absolute/path/to/data/browser-profile --apply
```

The first command validates graph references and reports counts without writing shared records. It establishes the profile's stable origin identity if missing. The second imports that profile's graph, coverage, source identities, and saved learner/tutor evidence in one transaction. Repeating it does not duplicate unchanged records. Existing messages are projected through LearnHarness's canonical session-evidence reader; private native provider resume state and hidden model thoughts are excluded. Malformed data aborts the import instead of partially populating the store. No existing personal assessments are fabricated from tutor prose, scores, or source presence.

The legacy JSONL graph adapter remains available to migration-era unit fixtures, while the production composition root uses the shared adapter. No parallel production graph mirror is maintained. Source usage logs and layout are application-local presentation/accounting metadata.

## Evidence and personalized teaching

After a canonical transcript save, LearnHarness captures visible learner text, questions, answers, work and outcomes with stable provenance. Failed capture does not undo the saved answer: it is logged and retried from canonical history on the next turn/tool setup. `knowledge-capture-error.json` records the last failure for diagnosis. A store failure during turn setup is visible rather than silently claiming personalized context was available.

Prober, teacher and practice agents receive `knowledge_read`, `learning_evidence`, `record_learning_assessment` and `record_mental_link`. These tools share the learn package's schemas, validation and capability policy. LearnHarness continues to build subject propositions and chains through its existing extractor/auditor pipeline, not the learner-assessment tools. New grading uses the active conversation model and existing request/consent controls; no new automatic model worker is introduced.

Capabilities are recall, explanation, application and transfer. Proficiency requires supported independent success on distinct tasks across at least two sessions by default; delayed verification additionally requires a check at least 24 hours later. The numbers are configurable starting rules, not calibrated learning-science constants. Unknown assistance and tentative grading cannot qualify a success. Mental-model links remain attributed interpretations, distinct from accepted graph propositions. Forks/replays retain logical attempt identities so copied history cannot multiply practice evidence.

## Synchronization, correction and future history

The store uses bounded SQLite transactions for graph merges, coverage checkpoints and deletion. An identity audit records the graph revision before inference; if another process changes it before merge, the stale merge is refused and the chunk remains uncovered for retry. No database write lock is held across a model call. Graph reads use a consistent transaction snapshot.

All learner evidence and assessments have stable IDs, timestamps, evidence references, assessor metadata and explicit correction/retraction relationships. Current capability summaries are computed; outdated score snapshots are not accumulated. A later progress system can calculate metrics from the evidence and policy versions. No metrics dashboard, scheduler, automatic Git commits or history visualization ships in this base.

Use the package CLI for status, summaries, typed writes, deterministic JSON exports and validated import previews:

```sh
npx --no-install learn-knowledge status
npx --no-install learn-knowledge summary
npx --no-install learn-knowledge export > learning.json
npx --no-install learn-knowledge import learning.json
npx --no-install learn-knowledge import learning.json --apply --revision NUMBER
```

Evidence edits use new IDs with `supersedes` or explicit correction records. Full graph replacement requires `--replace-graph` on both preview and apply; it is revision-checked and referentially validated. Knowledge-only export omits learner answers and assessments but retains source labels/provenance. Deleting a conversation or its graph contributions does not automatically erase shared learner evidence: these have independent ownership and explicit correction records. A dedicated full personal-data erasure workflow is outside this base; do not mistake graph deletion for it.

The model semantics, research references and shared schema are documented in the pinned package's `knowledge/README.md`. The implementation represents observed reasoning and attributed interpretations; it does not directly measure a person's internal cognition or establish permanent mastery.
