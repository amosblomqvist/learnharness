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
import type { PlanTree } from "./contracts/plan.ts";
import { normalizeQuizType } from "./question-core.ts";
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
	const h = createHash("sha256");
	h.update(JSON.stringify([(message as { role?: string }).role, messageViewLines(message, message.id, failedOutputCalls)]));
	return h.digest("hex");
}

/** One message's coverage-relevant projection. */
export interface CoverageSlot {
	message: LhMessage;
	fp: string;
	tokens: number;
}

/** Fingerprint a whole transcript, in order (used by the trigger, the run,
 *  and the coverage view — one derivation everywhere). */
export function coverageSlots(messages: ReadonlyArray<LhMessage>): CoverageSlot[] {
	const failedOutputCalls = failedOutputCallIds(messages);
	return messages.map((message) => ({
		message,
		fp: messageFingerprint(message, failedOutputCalls),
		tokens: viewTokens(messageViewLines(message, message.id, failedOutputCalls)),
	}));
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
): {
	slots: CoverageSlot[];
	uncovered: number[];
	coveredTokens: number;
	uncoveredTokens: number;
	coveredCount: number;
	uncoveredCount: number;
} {
	const covered = coveredSet(entries, chatId);
	const slots = coverageSlots(messages);
	const uncovered: number[] = [];
	let coveredTokens = 0;
	let uncoveredTokens = 0;
	for (let i = 0; i < slots.length; i++) {
		const slot = slots[i]!;
		if (slot.tokens === 0) continue; // invisible (including failed output calls)
		if (covered.has(slot.fp)) coveredTokens += slot.tokens;
		else {
			uncovered.push(i);
			uncoveredTokens += slot.tokens;
		}
	}
	const visibleCount = slots.filter((s) => s.tokens > 0).length;
	return {
		slots,
		uncovered,
		coveredTokens,
		uncoveredTokens,
		coveredCount: visibleCount - uncovered.length,
		uncoveredCount: uncovered.length,
	};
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

// ─── plan steps (the graph follows the lesson plan, owner 2026-11-30) ───────

/**
 * A plan check the learner PASSED: a teach `quiz` call tagged with a plan
 * `nodeId` whose recorded answer (newAnswerResult's `details`, graded by
 * buildAnswer) has `correct: true`. A `predict` question precedes the
 * step's teaching, so it never passes a step; untyped (older) quiz calls
 * read as checks, the reveal law's standing default. `explain` answers
 * carry no verdict (the model grades them in prose), so they never pass a
 * step — their prose is added when the lesson ends.
 * `index` is the answer message's position in the transcript.
 */
export interface PassedCheck {
	nodeId: string;
	index: number;
}

export function passedChecks(messages: ReadonlyArray<LhMessage>): PassedCheck[] {
	const checks = new Map<string, string>(); // quiz call id → nodeId
	const out: PassedCheck[] = [];
	for (const [index, message] of messages.entries()) {
		if (message.role === "assistant") {
			for (const block of message.content) {
				if (block.type !== "toolCall" || block.name !== "quiz") continue;
				const args = block.arguments as { nodeId?: unknown; type?: unknown } | undefined;
				if (typeof args?.nodeId !== "string" || !args.nodeId || normalizeQuizType(args.type) === "predict") continue;
				checks.set(block.id, args.nodeId);
			}
		} else if (message.role === "toolResult" && message.toolName === "quiz" && !message.isError) {
			const nodeId = checks.get(message.toolCallId);
			if (nodeId && (message.details as { correct?: unknown } | undefined)?.correct === true) out.push({ nodeId, index });
		}
	}
	return out;
}

/** Index of the plan's presentation: the first successful plan_init
 *  result; -1 when the session has no plan. */
function planPresentationIndex(messages: ReadonlyArray<LhMessage>): number {
	return messages.findIndex(
		(m) => m.role === "toolResult" && m.toolName === "plan_init" && !m.isError && (m.details as { ok?: unknown } | undefined)?.ok === true,
	);
}

/**
 * THE ATTRIBUTION RULE (Task 2, graph-follows-plan): every passed check
 * closes a segment of the transcript — the teacher prose after the previous
 * passed check (of any step), or after the plan's presentation for the
 * first one, up to that check's answer. The segment belongs to the step the
 * check was about. A step passed several times owns every segment its
 * passes closed. Wrong answers close nothing: re-teaching after a miss joins
 * the segment the eventual pass closes. Prose no passed check closes (the
 * probe, the plan presentation, teaching after the last pass) is the
 * lesson-end leftover. Only visible prose slots (tokens > 0) are returned.
 */
function stepSegments(messages: ReadonlyArray<LhMessage>, slots: ReadonlyArray<CoverageSlot>): Map<string, CoverageSlot[]> {
	const out = new Map<string, CoverageSlot[]>();
	let from = planPresentationIndex(messages) + 1;
	for (const check of passedChecks(messages)) {
		const segment = slots.slice(from, check.index).filter((slot) => slot.tokens > 0);
		out.set(check.nodeId, [...(out.get(check.nodeId) ?? []), ...segment]);
		from = Math.max(from, check.index + 1);
	}
	return out;
}

/** The teacher prose slots attributed to one plan step (see stepSegments). */
export function stepSlots(messages: ReadonlyArray<LhMessage>, nodeId: string): CoverageSlot[] {
	return stepSegments(messages, coverageSlots(messages)).get(nodeId) ?? [];
}

/** The lesson's goal is reached: every sink of the plan (a node no edge
 *  leaves — the goal sits at the sink) has a passed check. */
export function goalPassed(tree: PlanTree | undefined, messages: ReadonlyArray<LhMessage>): boolean {
	if (!tree) return false;
	const leaves = new Set(tree.edges.map((edge) => edge.from));
	const sinks = tree.nodes.filter((node) => !leaves.has(node.id));
	const passed = new Set(passedChecks(messages).map((check) => check.nodeId));
	return sinks.length > 0 && sinks.every((node) => passed.has(node.id));
}

/** The plan's steps for the coverage block: a step is in the graph when
 *  its check was passed and every prose slot attributed to it is covered
 *  (its extraction completed). No plan → no steps. */
export function planSteps(
	tree: PlanTree | undefined,
	messages: ReadonlyArray<LhMessage>,
	entries: ReadonlyArray<CoverageEntry>,
	chatId: string,
): { slug: string; title: string; inGraph: boolean }[] {
	if (!tree) return [];
	const covered = coveredSet(entries, chatId);
	const segments = stepSegments(messages, coverageSlots(messages));
	return tree.nodes.map((node) => {
		const segment = segments.get(node.id);
		return { slug: node.id, title: node.title, inGraph: segment !== undefined && segment.every((slot) => covered.has(slot.fp)) };
	});
}
