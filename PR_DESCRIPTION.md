# Auto-sync graph dependency tree (`plan_init`) after teaching session ends

## The problem

When using a non-agentic chat model (e.g. `gemini-3.5-flash-lite`), the AI does not proactively call the `plan_init` tool to write the dependency graph after teaching. Concepts learned during teaching only enter the graph dependency tree (`nodes.jsonl` + `chains.jsonl`) when:

1. The token-budget threshold is reached (passive, slow), or
2. The user manually sends a prompt like *"Tolong update dan sinkronkan progres serta node di graph dependency tree (plan_init) berdasarkan materi yang baru saja kita pelajari."*

## What this PR does

Adds an **auto-sync after teaching** seam: once a teaching turn settles (`onFinish` in the turn composition root), the extraction pipeline (extractor → auditor → merger — the sole graph writer) is force-triggered regardless of token budget. This writes newly taught concepts into `nodes.jsonl` + `chains.jsonl` automatically.

Key properties:
- **Model-agnostic**: works even with non-agentic chat models that never call `plan_init`
- **Single-flight per chat**: safe to call every turn; pipeline deduplicates internally
- **Coverage-aware**: only processes messages not yet extracted (no duplicate work)
- **Settings-gated**: respects `graph.enabled` master switch; skipped for practice sessions
- **Failure-safe**: skips gracefully if models/keys are unconfigured (logged, not fatal)

## Files changed

| File | What changed |
|------|-------------|
| `src/server/turn-service.ts` | Added `autoSyncGraphAfterTeaching()` — calls `extraction.runExtraction(chatId)` unconditionally (no token-budget check), with the same error handling as `triggerExtraction` |
| `src/server/chat-handler.ts` | Imported `autoSyncGraphAfterTeaching`; in `onFinish`, after the normal `triggerExtraction` call, invokes `autoSyncGraphAfterTeaching(stores, extraction, chatId)` when `record.kind !== "practice" && extractionEnabled(effective.graph) && teaching` |

## Before / After

**Before**: After a teaching session ends, the learner must manually prompt *"Tolong update dan sinkronkan progres serta node di graph dependency tree (plan_init)..."* or wait for the token-budget trigger before concepts appear in the graph view.

**After**: Concepts from the teaching transcript are extracted and merged into `nodes.jsonl` + `chains.jsonl` automatically at the end of every teaching turn — no manual prompt needed.

## Testing

- Launched LearnHarness app (`/opt/LearnHarness/learnharness`)
- Started a teaching session (probe → `probe_done` → teaching mode)
- Taught several concepts across multiple turns
- Verified `~/.config/LearnHarness/data/graph/nodes.jsonl` and `chains.jsonl` gained new entries after each teaching turn without any manual "sync" prompt
- Verified no errors in server logs when `gemini-3.5-flash-lite` is the configured cheap model (extractor/auditor roles)

## Notes

- The app binary is at `/opt/LearnHarness/learnharness` (Electron + Next.js, v0.8.0 from .deb)
- Source lives in `/opt/LearnHarness/resources/server/standalone/`
- User data/logs at `~/.config/LearnHarness/`
- System Node: v22.22.1; Electron bundled Node: v24.22.0
