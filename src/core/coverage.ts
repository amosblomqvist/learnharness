/**
 * Extraction coverage — the pure core. THE TEACHER'S PROSE IS THE UNIT
 * (owner ruling, 2026-09-28): the extractor sees ONLY the teacher agent's
 * prose — ordinary text blocks and explicit send_to_user messages. No
 * learner messages, thinking, other tool calls/results, or quiz blocks.
 * Everything else is INVISIBLE to coverage: it neither opens nor joins a run, so answering a quiz or editing a learner
 * message triggers nothing. "Covered" is by construction exactly "what
 * the extractor saw": the fingerprint (sha256 of a message's view lines)
 * and the extractor's prompt share ONE selection — the teacher prose.
 *
 * A per-chat append-only ledger records which messages have been
 * extracted by CONTENT FINGERPRINT; "uncovered" is DERIVED at read time
 * (fingerprint the current transcript, diff against the ledger) — never
 * dual-tracked. Runs are token-budgeted batches of the oldest uncovered
 * teacher-prose messages: greedy consecutive fill, a message is never
 * split, a single over-budget message rides alone. (The old
 * inseparability bond — call + results in one chunk — died with the
 * ruling: tool results are invisible now, so nothing needs keeping
 * together.)
 */

import { createHash } from "node:crypto";

import type { CoverageEntry } from "./contracts/graph.ts";
import { failedOutputCallIds, userFacingTextOf, type LhMessage } from "./native-messages.ts";

export type { CoverageEntry };

/**
 * The extraction-relevant lines of ONE native message — the shared seam
 * between the extractor's prompt and messageFingerprint (coverage).
 * TEACHER PROSE ONLY (owner, 2026-09-28): an assistant message yields one
 * line per learner-facing prose block; everything else (user messages,
 * tool results, markers) yields NOTHING and is invisible to coverage.
 * `mid` is the message id — part of the hash input, so the same prose in two messages
 * is two slots (per-message coverage).
 */
export function messageViewLines(
	message: LhMessage,
	mid: string,
	failedOutputCalls: ReadonlySet<string> = failedOutputCallIds([message]),
): string[] {
	const lines: string[] = [];
	if ((message as { role?: string }).role !== "assistant") return lines;
	for (const text of userFacingTextOf((message as { content: unknown }).content, failedOutputCalls)) {
		lines.push(`TEACHER [${mid}] ${text.trim()}`);
	}
	return lines;
}

/**
 * The teacher's prose blocks of a transcript, in order — the extractor's
 * prompt material. SAME selection as messageViewLines (the parity
 * doctrine survives the ruling in this one function pair), rendered
 * without the provenance prefix: plain paragraphs.
 */
export function teacherProseBlocks(messages: ReadonlyArray<LhMessage>): string[] {
	const out: string[] = [];
	const failedOutputCalls = failedOutputCallIds(messages);
	for (const message of messages) {
		if ((message as { role?: string }).role !== "assistant") continue;
		for (const text of userFacingTextOf((message as { content: unknown }).content, failedOutputCalls)) out.push(text.trim());
	}
	return out;
}

/** Tokens of a message's view — chars/4, ceil, the app-wide estimate. */
export function viewTokens(lines: string[]): number {
	return Math.ceil(lines.join("\n").length / 4);
}

/**
 * A message's coverage fingerprint: sha256 of role + its view lines (the
 * teacher prose, with the message id as the tag). Changes exactly when
 * the teacher prose of the message changes — nothing else can re-open it.
 */
export function messageFingerprint(message: LhMessage, failedOutputCalls?: ReadonlySet<string>): string {
	return fingerprintLines(message.role, messageViewLines(message, message.id, failedOutputCalls));
}

function fingerprintLines(role: string, lines: string[]): string {
	return createHash("sha256").update(JSON.stringify([role, lines])).digest("hex");
}

/** One message's coverage-relevant projection. */
export interface CoverageSlot {
	message: LhMessage;
	fp: string;
	tokens: number;
}

export interface CoverageBasis {
	totalMessages: number;
	slots: Pick<CoverageSlot, "fp" | "tokens">[];
}

/** Durable fingerprints for visible slots, without the original messages. */
export function coverageBasisOf(messages: readonly LhMessage[]): CoverageBasis {
	const failedOutputCalls = failedOutputCallIds(messages);
	const slots: CoverageBasis["slots"] = [];
	for (const message of messages) {
		const lines = messageViewLines(message, message.id, failedOutputCalls);
		if (lines.length) slots.push({ fp: fingerprintLines(message.role, lines), tokens: viewTokens(lines) });
	}
	return { totalMessages: messages.length, slots };
}

/** Fingerprint a whole transcript, in order (used by the trigger, the run,
 *  and the coverage view — one derivation everywhere). */
export function coverageSlots(messages: ReadonlyArray<LhMessage>): CoverageSlot[] {
	const failedOutputCalls = failedOutputCallIds(messages);
	return messages.map((message) => {
		const lines = messageViewLines(message, message.id, failedOutputCalls);
		return { message, fp: fingerprintLines(message.role, lines), tokens: viewTokens(lines) };
	});
}

/**
 * RAW coverage slots (plugin record kinds — owner refinement 2026-11-17 of
 * principle P3): a plugin record's extract() receives the RAW saved
 * transcript (every message, unfiltered — the plugin filters as the first
 * step of its own extraction), so "covered = exactly what the extractor
 * saw" makes the raw message the unit. fp = sha256 of (id, role, content):
 * any change to a saved message's content re-opens it; app-only metadata
 * (annotations, CLI context reports) does not. tokens = JSON(content)/4,
 * the app-wide chars/4 estimate over what the plugin receives. Every
 * message is visible (tokens ≥ 1). The native graph keeps teacher-prose
 * slots (coverageSlots, owner q51).
 */
export function rawCoverageSlots(messages: ReadonlyArray<LhMessage>): CoverageSlot[] {
	return messages.map((message) => {
		const role = (message as { role?: string }).role;
		const content = JSON.stringify((message as { content?: unknown }).content ?? null);
		const h = createHash("sha256");
		h.update(JSON.stringify([message.id, role, content]));
		return { message, fp: h.digest("hex"), tokens: Math.max(1, Math.ceil(content.length / 4)) };
	});
}

/** The covered-fingerprint set for one chat, from the ledger. */
export function coveredSet(entries: ReadonlyArray<CoverageEntry>, chatId: string): Set<string> {
	const out = new Set<string>();
	for (const e of entries) if (e.chatId === chatId) out.add(e.fp);
	return out;
}

/** The derived state: which slots are uncovered, plus the token totals.
 *  "Uncovered" needs no ledger of its own — this diff IS the coverage view.
 *  `uncovered` is INDEXES into `slots` (the batcher batches by position).
 *  Messages with NO view lines — every learner message, every tool result,
 *  markers, prose-less assistant turns — are invisible to coverage
 *  entirely: the extractor can never see them, so they are neither covered
 *  nor uncovered. */
export function coverageOf(
	messages: ReadonlyArray<LhMessage>,
	entries: ReadonlyArray<CoverageEntry>,
	chatId: string,
	/** The slot derivation: teacher prose (native graph, default) or raw. */
	slotsOf: (messages: ReadonlyArray<LhMessage>) => CoverageSlot[] = coverageSlots,
): {
	slots: CoverageSlot[];
	uncovered: number[];
	coveredTokens: number;
	uncoveredTokens: number;
	coveredCount: number;
	uncoveredCount: number;
} {
	const covered = coveredSet(entries, chatId);
	const slots = slotsOf(messages);
	const uncovered: number[] = [];
	return { slots, uncovered, ...summarizeCoverage(slots, covered, i => uncovered.push(i)) };
}

export function summarizeCoverage(
	slots: ReadonlyArray<Pick<CoverageSlot, "fp" | "tokens">>,
	covered: ReadonlySet<string>,
	onUncovered?: (index: number) => void,
) {
	let coveredCount = 0;
	let uncoveredCount = 0;
	let coveredTokens = 0;
	let uncoveredTokens = 0;
	for (let i = 0; i < slots.length; i++) {
		const slot = slots[i]!;
		if (slot.tokens === 0) continue; // invisible (including failed output calls)
		if (covered.has(slot.fp)) {
			coveredCount++;
			coveredTokens += slot.tokens;
		} else {
			uncoveredCount++;
			uncoveredTokens += slot.tokens;
			onUncovered?.(i);
		}
	}
	return { coveredTokens, uncoveredTokens, coveredCount, uncoveredCount };
}

/**
 * Batch the uncovered teacher-prose messages into token-budgeted RUNS:
 * consecutive slots, oldest first, greedy fill — a message is never split.
 * A single message larger than the budget becomes its own (over-budget)
 * run rather than being dropped. Runs are ephemeral — the durable record
 * is per-message coverage, checkpointed after each run merges.
 */
export function batchRuns(slots: ReadonlyArray<CoverageSlot>, uncovered: ReadonlyArray<number>, budget: number): CoverageSlot[][] {
	if (budget <= 0 || uncovered.length === 0) return [];
	const runs: CoverageSlot[][] = [];
	let current: CoverageSlot[] = [];
	let currentTokens = 0;
	const flush = () => {
		if (current.length > 0) runs.push(current);
		current = [];
		currentTokens = 0;
	};
	for (const i of uncovered) {
		const slot = slots[i]!;
		if (current.length > 0 && currentTokens + slot.tokens > budget) flush();
		current.push(slot);
		currentTokens += slot.tokens;
	}
	flush();
	return runs;
}

/**
 * A batch's deterministic tag: hash of its member fingerprints. This is the
 * observation-ref prefix for the run (obs:<tag>:<sourceId> in the merger):
 * re-running the SAME batch (crash recovery) produces the same refs and
 * dedupes; a re-opened (mutated) message changes the tag, so its fresh
 * understanding observations land as new events — the most-recent fold
 * sees the update. Run-local source ids ("p1"…) alone could never do this:
 * their positions shift between runs.
 */
export function batchTag(batch: ReadonlyArray<CoverageSlot>): string {
	const h = createHash("sha256");
	for (const slot of batch) h.update(slot.fp);
	return h.digest("hex").slice(0, 12);
}
