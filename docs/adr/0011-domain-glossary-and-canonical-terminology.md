# ADR 0011: Domain Glossary and Canonical Terminology

- **Status:** Accepted
- **Date:** 2026-12-13
- **Issue:** https://github.com/rinopatrick/learnharness/issues/17

## Context

Core LearnHarness concepts evolved across dated "owner ruling" code comments, [docs/architecture.md](../architecture.md), and [docs/teaching-methodology.md](../teaching-methodology.md) without a single written glossary, leaving several overloaded terms (`session` / `chat` / `conversation`, `thinking`, `node`, `side question` / `side chat` / `side thread`, `coverage`, `slot`, `role`) and five stale comments whose phrasing diverged from the current implementation.

[docs/agents/domain.md](../agents/domain.md) specifies a **single-context** domain documentation layout centered on a root `GLOSSARY.md`.

## Decision

Create [`GLOSSARY.md`](../../GLOSSARY.md) at the repository root in one focused fork-only PR (`Closes #17`):

1. **Disambiguate overloaded terms canonically:**
   - **Session** over loose "chat" or "conversation" (`ChatRecord` / `chatId` kept as persistence and route identifiers).
   - **Thinking** split into **Thinking level** (`ThinkingLevel` effort budget), **Model reasoning** (*Agent's thinking*), and **Learner thinking** (`THINKING_LABEL = "Your thinking"`).
   - **Plan node** (`PlanNode` in `PlanTree`) separated from **Proposition** (`GraphNode` `n_…` in `graph/nodes.jsonl`).
   - **Side question** (foreground tool-less clarification exchange, not an application turn) and **Side thread** (`SideChatThread`), explicitly avoiding "side turn".
2. **Cover all Issue #17 core terms plus active architecture and fork concepts:**
   - Document `session`, `session kind`, `application turn`, `engine`, `marker`, `compaction`, `citation`, `probe`, `plan`, `plan node`, `teach`, `check`, `question`, `practice`, `problem`, `thinking level`, `model reasoning`, `learner thinking`, `side question`, `side thread`, `job`, `steer` (`job steer` vs `composer steer`), `wake`, `proposition`, `chain`, `extraction`, `coverage`, `source`, `slot`, `role`, `plugin`, plus fork additions (`study routine`, `pinned figure`, `storage quarantine`).
   - Pair every definition with canonical code/doc references and explicit **Avoid** synonyms.
3. **Document known doc/code contradictions without editing upstream source comments:**
   - Record all five identified contradictions (plan/graph coupling, plan-status outcome vs. call derivation, `follows`/`supports`/bridging edges vs. chains-primary extraction, legacy AI SDK `UIMessage`/`addToolOutput` comments vs. native Pi `LhMessage[]`, and `"sideQuestion"` residing in `BACKGROUND_MODEL_ROLES` while running foreground on `"strong"`) directly in `GLOSSARY.md` rather than altering upstream files.

## Upstream Candidacy vs Fork-Only

Per [ADR 0003](./0003-fork-sync-and-upstream-workflow.md):

| Item | Classification | Rationale |
| --- | --- | --- |
| `GLOSSARY.md` | **Fork-only** | Fork domain vocabulary index per `docs/agents/domain.md`; leaves upstream code comments intact to avoid merge conflicts. |
| `docs/adr/0011-domain-glossary-and-canonical-terminology.md` | **Fork-only** | Fork ADR documentation. |
