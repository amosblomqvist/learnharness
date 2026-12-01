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
 * A plan check the learner PASSED. Two kinds:
 *  - a teach `quiz` call tagged with a plan `nodeId` whose recorded answer
 *    (newAnswerResult's `details`, graded by buildAnswer) has
 *    `correct: true`;
 *  - an answered `explain` check the TEACHER judged passed: explain answers
 *    carry no verdict (the model grades them in prose), so the teacher
 *    calls `pass_step {nodeId}` (agent/tools/pass-step.ts); a successful
 *    pass_step passes that step's latest answered explain check — the pass
 *    sits at the ANSWER, so the teacher's reaction prose is not the step's.
 * A `predict` question precedes the step's teaching, so it never passes a
 * step; untyped (older) calls read as checks, the reveal law's default.
 * `index` is the answer message's position (where the step's prose ends);
 * `at` is where the pass was recorded (the answer, or the pass_step
 * result). The list is in index order.
 */
export interface PassedCheck {
	nodeId: string;
	index: number;
	at: number;
}

/** The step-tagged check call (quiz/explain, not predict) → its nodeId. */
function checkNodeId(block: { name: string; arguments?: unknown }): string | undefined {
	const args = block.arguments as { nodeId?: unknown; type?: unknown } | undefined;
	if (typeof args?.nodeId !== "string" || !args.nodeId || normalizeQuizType(args.type) === "predict") return undefined;
	return args.nodeId;
}

/** nodeId → index of its latest answered (not skipped/dismissed) explain
 *  check. pass_step's precondition and its attribution anchor. */
export function answeredExplainChecks(messages: ReadonlyArray<LhMessage>): Map<string, number> {
	const calls = new Map<string, string>();
	const out = new Map<string, number>();
	for (const [index, message] of messages.entries()) {
		if (message.role === "assistant") {
			for (const block of message.content) {
				const nodeId = block.type === "toolCall" && block.name === "explain" ? checkNodeId(block) : undefined;
				if (block.type === "toolCall" && nodeId) calls.set(block.id, nodeId);
			}
		} else if (message.role === "toolResult" && message.toolName === "explain" && !message.isError) {
			const nodeId = calls.get(message.toolCallId);
			const details = message.details as { skipped?: unknown; dismissed?: unknown } | null | undefined;
			if (nodeId && details && details.skipped !== true && details.dismissed !== true) out.set(nodeId, index);
		}
	}
	return out;
}

export function passedChecks(messages: ReadonlyArray<LhMessage>): PassedCheck[] {
	const quizzes = new Map<string, string>(); // quiz call id → nodeId
	const passes = new Map<string, string>(); // pass_step call id → nodeId
	const explained = new Map<string, number>(); // nodeId → latest answered explain index so far
	const explainCalls = new Map<string, string>();
	const out: PassedCheck[] = [];
	for (const [index, message] of messages.entries()) {
		if (message.role === "assistant") {
			for (const block of message.content) {
				if (block.type !== "toolCall") continue;
				if (block.name === "pass_step") {
					const nodeId = (block.arguments as { nodeId?: unknown } | undefined)?.nodeId;
					if (typeof nodeId === "string") passes.set(block.id, nodeId);
					continue;
				}
				const nodeId = block.name === "quiz" || block.name === "explain" ? checkNodeId(block) : undefined;
				if (nodeId) (block.name === "quiz" ? quizzes : explainCalls).set(block.id, nodeId);
			}
		} else if (message.role === "toolResult" && !message.isError) {
			const details = message.details as { correct?: unknown; ok?: unknown; skipped?: unknown; dismissed?: unknown } | null | undefined;
			if (message.toolName === "quiz") {
				const nodeId = quizzes.get(message.toolCallId);
				if (nodeId && details?.correct === true) out.push({ nodeId, index, at: index });
			} else if (message.toolName === "explain") {
				const nodeId = explainCalls.get(message.toolCallId);
				if (nodeId && details && details.skipped !== true && details.dismissed !== true) explained.set(nodeId, index);
			} else if (message.toolName === "pass_step" && details?.ok === true) {
				const nodeId = passes.get(message.toolCallId);
				const at = nodeId === undefined ? undefined : explained.get(nodeId);
				if (nodeId !== undefined && at !== undefined) out.push({ nodeId, index: at, at: index });
			}
		}
	}
	return out.sort((x, y) => x.index - y.index);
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

/** The lesson's goal is reached when every sink of the plan (a node no
 *  edge leaves — the goal sits at the sink) has a passed check. */
/** The transcript index at which the goal was FIRST reached (the pass that
 *  completed the last unpassed sink); -1 while it is not. */
export function goalPassedAt(tree: PlanTree | undefined, messages: ReadonlyArray<LhMessage>): number {
	if (!tree) return -1;
	const leaves = new Set(tree.edges.map((edge) => edge.from));
	const open = new Set(tree.nodes.filter((node) => !leaves.has(node.id)).map((node) => node.id));
	if (open.size === 0) return -1;
	for (const check of passedChecks(messages).sort((x, y) => x.at - y.at)) {
		open.delete(check.nodeId);
		if (open.size === 0) return check.at;
	}
	return -1;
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
