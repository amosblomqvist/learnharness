# Domain Glossary

Canonical single-context domain vocabulary for the `rinopatrick/learnharness` fork (see [Domain Docs](docs/agents/domain.md), [Architecture](docs/architecture.md), [Teaching Methodology](docs/teaching-methodology.md), and [ADRs](docs/adr/)).

Use each canonical term below consistently in issues, PRs, ADRs, refactors, and tests. Do not drift to the listed **Avoid** synonyms. Upstream source comments containing legacy phrasing are recorded under [Known Doc/Code Contradictions](#known-doccode-contradictions) rather than edited in place.

---

## Sessions, Turns, and History

- **Session**
  A persisted learning record (`ChatRecord` in `data/chats/<id>.json`) holding native Pi history (`LhMessage[]`), model settings, optional plan tree, usage logs, image snapshots, and side threads. `ChatRecord` and `chatId` remain persistence/API identifiers.
  *Canonical:* `src/core/contracts/chat.ts` (`ChatRecord`), `docs/teaching-methodology.md`
  *Avoid:* loose "chat" or "conversation" in domain/UX writing (use `ChatRecord`/`chatId` only when naming storage types or routes).

- **Session kind**
  Whether a session runs as `"teach"` (default when `kind` is omitted) or `"practice"` (`ChatKind`). Reading records without `kind` requires no migration.
  *Canonical:* `src/core/contracts/chat.ts` (`ChatKind`)
  *Avoid:* "session type", "session mode".

- **Application turn**
  One server-owned native Pi `Agent` run constructed from saved `ChatRecord` history (`src/server/chat-handler.ts`), spanning one or more model calls and tool executions and serialized by per-session liveness (`409` on contention). Distinct from an HTTP connection, a single LLM generation, and a side question.
  *Canonical:* `docs/architecture.md`
  *Avoid:* bare "turn" when referring to an HTTP request, a single model API call, or a side-question call.

- **Engine**
  The resolved Pi `Model`, stream function, and `ThinkingLevel` triplet constructed for a turn or background request.
  *Canonical:* `docs/architecture.md`, `src/agent/models.ts`
  *Avoid:* "model" or "provider" alone when referring to the constructed runtime triplet.

- **Marker**
  An app-internal `LhMarkerMessage` (`role: "custom"`, `customType`, `content`, `display`, `details`) persisted inside `ChatRecord.messages` (`probe-handoff`, `subagent-steer`, `plan-block`, `compaction`, `side-question`, `practice-thinking`, `practice-next`, `problem-dismissed`, `graph-context`, `subagent-abort`, `plugin-problem-submission`, `side-question-told`). `toLlmMessages` flattens model-facing markers and filters UI-only markers (`plan-block`).
  *Canonical:* `src/core/native-messages.ts` (`LhMarkerMessage`, `toLlmMessages`)
  *Avoid:* "system note", "synthetic prompt".

- **Compaction**
  Context-fitting via cutoff selection and structured summarization (`src/core/compaction.ts`, `docs/compaction-accounting.md`). Preserves full history on disk, stores a `"compaction"` marker with `firstKeptMessageId` (retaining ~`20k` recent tokens), and triggers below `min(threshold, contextWindow - 16,384)`.
  *Canonical:* `src/core/compaction.ts`, `docs/compaction-accounting.md`
  *Avoid:* "truncation", "history deletion".

- **Citation**
  A learner-inserted inline W3C-style text-quote selector (`TutorCitation`, `lh-citation://v1/...`) carried in plain text/drafts and expanded into readable quotation blocks at model/document boundaries.
  *Canonical:* `src/core/citations.ts` (`TutorCitation`), `docs/architecture.md`
  *Avoid:* "footnote", loose "reference link".

---

## Pedagogy, Phases, and Assessment

- **Probe**
  The opening teaching session phase (`Phase3` `"probe"`) and prober workflow that brackets the learner's held propositions and establishes a concrete goal understanding using `probe`/`recall` and `ask_user_question`, ending with a successful `probe_done` call.
  *Canonical:* `src/core/phases.ts` (`Phase3`), `src/core/contracts/probe.ts`, `docs/teaching-methodology.md`
  *Avoid:* "quiz phase", "diagnostic test".

- **Plan**
  The second teaching session phase (`Phase3` `"plan"`, after `probe_done` and before the first node-tagged `quiz`/`explain` call) and the session-scoped Mermaid `graph TD` dependency tree (`PlanTree`) authored or rewritten via `plan_init`. It is a coarse structural map, not 1:1 with individual reasoning steps or turns.
  *Canonical:* `src/core/contracts/plan.ts` (`PlanTree`), `src/core/phases.ts`, `docs/teaching-methodology.md`
  *Avoid:* "syllabus", "chapter outline", bare "graph" (use **Knowledge graph** via **Proposition** / **Chain**).

- **Plan node**
  A coarse structural landmark (`PlanNode`) inside one session's `PlanTree`. Its rendered `PlanNodeStatus` (`"current" | "visited" | "upcoming"`) is derived strictly from tagged `quiz`/`explain` calls (`derivePlanStatuses`), never stored on disk and never determined by check grades.
  *Canonical:* `src/core/contracts/plan.ts` (`PlanNode`, `PlanNodeStatus`, `derivePlanStatuses`)
  *Avoid:* bare "node", "topic", "graph node".

- **Teach**
  The third teaching session phase (`Phase3` `"teach"`, from the first node-tagged `quiz`/`explain` call onward) where the teacher asserts/derives facts one reasoning step at a time from held propositions, pausing after every step for a check.
  *Canonical:* `src/core/phases.ts`, `docs/teaching-methodology.md`
  *Avoid:* "lecture", "explain phase".

- **Check**
  A single-step graded verification question (`quiz` or `explain`) ending each teaching reasoning step (`step -> check -> repair-or-continue`) to catch gaps immediately. Distinct from ungraded `ask_user_question` preference collection and from practice `problem` exercises.
  *Canonical:* `docs/teaching-methodology.md`, `src/core/question-core.ts`
  *Avoid:* "exam", "test", or ungraded "ask".

- **Question**
  An interactive learner prompt posed via `QUESTION_TOOLS` (`quiz`, `explain`, `probe`, `recall`, ungraded `ask_user_question`) or a bounded plugin question (`docs/plugin-question-contract.md`). Paused between agent runs until resolved as a native `ToolResultMessage`.
  *Canonical:* `src/core/pending.ts` (`QUESTION_TOOLS`), `src/core/question-core.ts`, `docs/architecture.md`
  *Avoid:* "side question", "practice problem".

- **Practice**
  Session kind `"practice"` (`ChatKind`) composing the Practitioner agent over the same turn/persistence pipeline to pose problems (`problem`) and record/reveal solutions (`conclude`). Practice outcomes are session evidence, not graph mastery, and settle without graph extraction.
  *Canonical:* `src/core/contracts/chat.ts`, `docs/architecture.md`, `src/agent/tools/practice.ts`
  *Avoid:* "drill set", "separate problem service".

- **Problem**
  A self-contained exercise posed in a practice session via `problem` (`statement`, `mode`: `"recall" | "discrimination" | "composition"`, optional `target` proposition IDs, and pre-committed `modelSolution`), concluded via `conclude`.
  *Canonical:* `src/core/practice-problems.ts`, `src/agent/tools/practice.ts`
  *Avoid:* "quiz", "check", "question".

- **Thinking level**
  The model reasoning effort setting (`ThinkingLevel`: `"off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max"`) configured per slot, role override, or session (`ChatSettings.thinkingLevel`).
  *Canonical:* `config.ts` (`ThinkingLevel`), `src/core/settings.ts`
  *Avoid:* bare "thinking", "reasoning depth".

- **Model reasoning**
  The LLM's internal reasoning trace rendered in the UI as *Agent's thinking* (`components/ai-elements/reasoning.tsx`) and billed/accounted under `reasoningTokens`.
  *Canonical:* `components/ai-elements/reasoning.tsx`, `src/core/contracts/chat.ts` (`CallUsage.reasoningTokens`)
  *Avoid:* bare "thinking", "learner thinking".

- **Learner thinking**
  The learner's own written reasoning submitted from question/practice/reading thinking inputs, flattened with `THINKING_LABEL = "Your thinking"` and `"practice-thinking"` markers.
  *Canonical:* `src/core/contracts/chat.ts` (`THINKING_LABEL`), `src/core/native-messages.ts`
  *Avoid:* bare "thinking", "chat message".

- **Side question**
  A foreground, tool-less clarification exchange served by `src/server/side-chat.ts` on the session's selected model without acquiring main-turn liveness (**not** an application turn). New raw exchanges are injected into main-session context before subsequent main turns via `side-question` markers.
  *Canonical:* `docs/architecture.md`, `src/server/side-chat.ts`
  *Avoid:* "side turn", "background job" (even though `"sideQuestion"` appears in `BACKGROUND_MODEL_ROLES` for settings overrides).

- **Side thread**
  A durable clarification conversation (`SideChatThread` in `ChatRecord.sideChats`) anchored (`SideChatAnchor`) to a paragraph-level block of a teacher explanation and its associated question, rendered in the movable floating/docked companion (`components/side-thread.tsx`).
  *Canonical:* `src/core/contracts/chat.ts` (`SideChatThread`, `SideChatAnchor`), `components/side-thread.tsx`
  *Avoid:* "sub-chat", "side window" when referring to persisted history.

---

## Background Work and Delivery

- **Job**
  A persisted background worker task and delivery obligation (`JobRecord` in `data/jobs/<id>.json`), covering builtin `JobKind` (`"research" | "demo" | "visual" | "pdf"`) and `"plugin"` workers. Computation `status` (`"running" | "done" | "error"`) is independent of `delivery.status` (`"pending" | "delivered"`).
  *Canonical:* `src/core/contracts/jobs.ts` (`JobRecord`, `JobKind`), `src/agent/subagents/runner.ts`
  *Avoid:* "application turn", "worker thread" (OS sense).

- **Steer**
  Delivery into a live `Agent` queue. Disambiguate the two paths when precision matters:
  - **Job steer** (`SteerMessage`): durable worker result/abort/failure or `probe-handoff` queued by `src/server/jobs.ts` via `agent.steer()` at turn boundaries (idempotent per `jobId`, tracked by `JobRecord.delivery`).
  - **Composer steer**: in-memory learner message queued into an active turn while the composer stays live (`docs/architecture.md`).
  *Canonical:* `src/server/jobs.ts`, `src/core/contracts/jobs.ts` (`SteerMessage`), `docs/architecture.md`
  *Avoid:* "interrupt", or conflating in-memory composer steers with durable job delivery.

- **Wake**
  A server-initiated application turn started by `src/server/jobs.ts` once an eligible session becomes idle with no pending question, carrying queued job steers or initiating the fresh teacher run from `probe-handoff` after `probe_done`.
  *Canonical:* `src/server/jobs.ts`, `src/core/contracts/probe.ts`
  *Avoid:* "poll", "side question".

---

## Knowledge Graph and Sources

- **Proposition**
  A persistent knowledge-graph node (`GraphNode` `n_…` in `graph/nodes.jsonl`) representing a single, true, self-contained, world-facing statement (`statement` is the identity anchor; `name` is a short display handle; `aliases` and `provenance` union across encounters). Does **not** record learner mastery or misconceptions.
  *Canonical:* `src/core/contracts/graph.ts` (`GraphNode`), `docs/architecture.md`
  *Avoid:* bare "node", "fact card", "understanding score".

- **Chain**
  A stored reasoning argument (`GraphChain` `arg_…` in `graph/chains.jsonl`) whose `premises` jointly entail `conclusion`, deduplicated by `(premises, conclusion)` with unioned `provenance`. Multi-premise chains project derived implication junctions on the canvas; single-premise chains project direct arrows.
  *Canonical:* `src/core/contracts/graph.ts` (`GraphChain`), `config.ts` (`LEDGER_FILES`)
  *Avoid:* "edge" as the stored ledger entity (edges are derived views).

- **Extraction**
  The post-hoc, tree-blind three-stage graph pipeline (`extractor -> identity auditor -> deterministic merger`) in `src/agent/subagents/extraction.ts` and `src/core/graph.ts` that proposes propositions/chains from uncovered teacher prose or imported notes, audits equivalence against existing propositions, and appends merged ledgers.
  *Canonical:* `src/agent/subagents/extraction.ts`, `src/core/graph.ts`, `docs/architecture.md`
  *Avoid:* "plan folding", "indexing".

- **Coverage**
  Without a qualifier, **extraction coverage**: the derived state from `graph/coverage.jsonl` (`CoverageEntry` SHA-256 content fingerprints of teacher prose blocks per message) tracking which session messages have been processed by extraction (`src/core/coverage.ts`). Distinct from pedagogical **topical coverage** (lesson breadth), which `docs/teaching-methodology.md` explicitly rejects as the goal of a session.
  *Canonical:* `src/core/coverage.ts`, `src/core/contracts/graph.ts` (`CoverageEntry`)
  *Avoid:* using "coverage" to mean learner mastery or check pass rate.

- **Source**
  An imported notes document (`NotesSource` `src_…` in `graph/sources.json`) processed through extraction with path-hashed identity and source-owned usage logs; user-editable display names and folder hierarchy live separately in `graph/source-organization.json`.
  *Canonical:* `src/core/contracts/graph.ts` (`NotesSource`), `docs/architecture.md`
  *Avoid:* "uploaded file", "chat session".

---

## Models, Roles, and Extensibility

- **Slot**
  Without a qualifier, one of the three BYOK model capability tiers (`ModelSlotName`: `"strong" | "cheap" | "vision"`) configured in `settings.json` with no factory fallback models (`src/core/settings.ts`, `src/core/contracts/models.ts`). Unrelated internal helper structs such as `CoverageSlot` (`src/core/coverage.ts`) are implementation-local types.
  *Canonical:* `src/core/settings.ts` (`MODEL_SLOTS`, `ModelSlotName`), `src/core/contracts/models.ts` (`SlotPins`)
  *Avoid:* "factory model", "role".

- **Role**
  Without a qualifier, an application `ModelRole` (`prober | teacher | researcher | demoBuilder | visualMaker | pdfReader | extractor | auditor | sideQuestion`) mapped to a capability tier via `ROLE_SLOT` (`config.ts`, `src/core/settings.ts`). Distinct from wire message `role` (`"user" | "assistant" | "custom"`).
  *Canonical:* `config.ts` (`ModelRole`), `src/core/settings.ts` (`ROLE_SLOT`, `BACKGROUND_MODEL_ROLES`)
  *Avoid:* "slot", or bare "agent" when specifying model resolution.

- **Plugin**
  An optional, disabled-by-default trusted local extension conforming to Plugin API v1 (`src/core/plugins.ts`, `docs/plugin-architecture.md`), distributed as built-in `"core"` (`core-plugins/<id>/`) or user-installed `"community"` (`plugins/<id>/`) packages sharing one host context API inside the Next Node server.
  *Canonical:* `src/core/plugins.ts`, `docs/plugin-architecture.md`, `docs/plugin-authoring.md`
  *Avoid:* "sandboxed extension", "iframe widget".

---

## Fork Additions

- **Study routine**
  Scheduled study cadence (`StudyScheduleConfig`, `src/core/study-schedule.ts`) mixing active teaching sessions, graph practice, and due flashcards with an in-app Today summary, opt-in notifications, `.ics` export, and gentle roll-forward of missed sessions.
  *Canonical:* `src/core/study-schedule.ts` (`StudyScheduleConfig`, `StudyTodayStatus`)
  *Avoid:* "cron job", "lesson plan".

- **Pinned figure**
  Presentation keeping active session figures (`SessionFigure`: `"visual" | "image" | "mermaid" | "learner-image"`, `src/core/session-figures.ts`) visible beside the question/problem dock or collapsed to a compact pill on scroll/narrow viewports.
  *Canonical:* `src/core/session-figures.ts` (`SessionFigure`)
  *Avoid:* "sticky attachment", "side thread".

- **Storage quarantine**
  Data-safety recovery handling corrupt or unreadable store files via rolling `.bak` backups, `.corrupt-<timestamp>` quarantine copies, and surfaced `StorageHealthIncident` banners (`"restored_from_backup" | "quarantined" | "unreadable" | "corrupt_lines" | "directory_error"`).
  *Canonical:* `src/core/storage-health.ts` (`StorageHealthIncident`), `docs/adr/0001-data-safety-and-storage-recovery.md`
  *Avoid:* "auto-delete recovery", "silent reset".

---

## Known Doc/Code Contradictions

The following comments in upstream-originated files contradict current architecture or implementation and remain untouched on the fork to avoid merge churn:

1. **Plan tree vs. knowledge graph coupling (`src/core/contracts/plan.ts:11`)**
   - *Stale comment:* `"One substrate with the global graph: tree nodes fold into graph nodes."`
   - *Actual behavior:* Graph extraction is post-hoc and fully decoupled from the session's `PlanTree` (`docs/architecture.md:112`, `src/core/contracts/graph.ts:8`).
2. **Plan node status derivation (`src/core/contracts/plan.ts:110`)**
   - *Stale comment:* `"statuses derive from check outcomes"`
   - *Actual behavior:* `derivePlanStatuses` (`src/core/contracts/plan.ts:49-57`) derives `"current" | "visited" | "upcoming"` strictly from node-tagged `quiz`/`explain` tool **calls**, never from check grades or outcomes (`docs/architecture.md:80`).
3. **Graph edge types and auditor bridging (`src/core/contracts/graph.ts:5-6,184-189`)**
   - *Stale comment:* Describes typed `follows` / `supports` edges and claims the auditor `"may draw BRIDGING edges from existing graph nodes"`.
   - *Actual behavior:* Chains-primary storage (`config.ts:63-64`, `docs/architecture.md:143`) stores `GraphChain` premises/conclusions and derives untyped arrows; the extractor proposes chains and the auditor only submits identity verdicts (`src/core/contracts/graph.ts:231-233`, `docs/architecture.md:129`).
4. **Legacy AI SDK persistence/answer phrasing (`config.ts:29`, `src/core/question-core.ts:8-14`)**
   - *Stale comment:* Calls `chats/*.json` `"AI SDK UIMessage transcripts"` and describes answer grading `"via addToolOutput"`.
   - *Actual behavior:* Sessions persist native Pi `LhMessage[]` records (`src/core/native-messages.ts:2-7`), and answers append directly as native `ToolResultMessage` entries; the app does not use the AI SDK's `addToolOutput` loop (`docs/architecture.md:46`).
5. **`sideQuestion` classification in settings schema (`src/core/settings.ts:57-60`)**
   - *Quirk:* `"sideQuestion"` is included inside `BACKGROUND_MODEL_ROLES` solely so `agent.models.sideQuestion` can override its model, even though side questions execute in the **foreground**, resolve from the `"strong"` slot (`ROLE_SLOT`), and are **not** background jobs or application turns (`src/server/side-chat.ts`, `docs/architecture.md:62`).
