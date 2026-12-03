// The extractor sees only teacher prose (text blocks and send_to_user); everything else is invisible to coverage.
// "Uncovered" is derived at read time by diffing transcript fingerprints against the append-only ledger.

import { createHash } from "node:crypto";

import type { CoverageEntry } from "./contracts/graph.ts";
import type { PlanTree } from "./contracts/plan.ts";
import { normalizeQuizType } from "./question-core.ts";
import { failedOutputCallIds, userFacingTextOf, type LhMessage } from "./native-messages.ts";

export type { CoverageEntry };

/** Shared by the extractor's prompt and messageFingerprint, so "covered" is exactly what the extractor saw.
 *  `mid` is hashed, so the same prose in two messages is two slots. */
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

// chars/4 rounded up: the app-wide token estimate.
export function viewTokens(lines: string[]): number {
	return Math.ceil(lines.join("\n").length / 4);
}

// Changes exactly when the message's teacher prose changes; nothing else can re-open it.
export function messageFingerprint(message: LhMessage, failedOutputCalls?: ReadonlySet<string>): string {
	const h = createHash("sha256");
	h.update(JSON.stringify([(message as { role?: string }).role, messageViewLines(message, message.id, failedOutputCalls)]));
	return h.digest("hex");
}

export interface CoverageSlot {
	message: LhMessage;
	fp: string;
	tokens: number;
}

export function coverageSlots(messages: ReadonlyArray<LhMessage>): CoverageSlot[] {
	const failedOutputCalls = failedOutputCallIds(messages);
	return messages.map((message) => ({
		message,
		fp: messageFingerprint(message, failedOutputCalls),
		tokens: viewTokens(messageViewLines(message, message.id, failedOutputCalls)),
	}));
}

export function coveredSet(entries: ReadonlyArray<CoverageEntry>, chatId: string): Set<string> {
	const out = new Set<string>();
	for (const e of entries) if (e.chatId === chatId) out.add(e.fp);
	return out;
}

/** `uncovered` holds indexes into `slots`. Messages with no view lines are neither covered nor uncovered. */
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
		if (slot.tokens === 0) continue;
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

// Greedy fill, oldest first. A message is never split; one larger than the budget runs alone rather than being dropped.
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

/** A step-tagged quiz answered correctly, or an answered explain check followed by a successful pass_step
 *  (explain answers carry no verdict; the teacher grades them in prose). */
export interface PassedCheck {
	nodeId: string;
	/** The answer's position, where the step's prose ends. */
	index: number;
	/** Where the pass was recorded: the answer, or the pass_step result. */
	at: number;
}

// Predict questions come before the step's teaching, so they never pass a step.
function checkNodeId(block: { name: string; arguments?: unknown }): string | undefined {
	const args = block.arguments as { nodeId?: unknown; type?: unknown } | undefined;
	if (typeof args?.nodeId !== "string" || !args.nodeId || normalizeQuizType(args.type) === "predict") return undefined;
	return args.nodeId;
}

/** nodeId → index of its latest answered explain check: pass_step's precondition and attribution anchor. */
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
	const quizzes = new Map<string, string>();
	const passes = new Map<string, string>();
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

function planPresentationIndex(messages: ReadonlyArray<LhMessage>): number {
	return messages.findIndex(
		(m) => m.role === "toolResult" && m.toolName === "plan_init" && !m.isError && (m.details as { ok?: unknown } | undefined)?.ok === true,
	);
}

// Each passed check owns the prose since the previous passed check (or the plan presentation) up to its answer.
// Wrong answers close nothing, so re-teaching after a miss joins the segment the eventual pass closes.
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

export function stepSlots(messages: ReadonlyArray<LhMessage>, nodeId: string): CoverageSlot[] {
	return stepSegments(messages, coverageSlots(messages)).get(nodeId) ?? [];
}

/** Where the last unpassed sink was first passed; -1 while the goal is unreached. */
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

/** A step is in the graph once it is passed and every prose slot attributed to it is covered. */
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
