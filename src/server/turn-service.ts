/**
 * The chat-turn services — one named seam per turn
 * responsibility, extracted from the chat-handler so it composes instead of
 * implementing. Each takes its dependencies explicitly (storage ports, the
 * job runner) — no module here imports an adapter.
 *
 *   persistTurn        — the canonical state write (Wave B: native history;
 *                        id stamping, placeholder filtering, plan-block
 *                        emission, abort-partial persistence)
 *   trigger*Extraction — the graph write channel: the extraction pipeline
 *                        (the sole graph writer) follows the lesson plan —
 *                        a passed step check adds that step's prose; the
 *                        lesson's end adds the leftovers.
 *
 * Logs are the minimal-observability baseline: one line per failure, tagged
 * [chat <id>] — structured logging lands behind these seams later.
 */

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ToolResultMessage } from "@earendil-works/pi-ai";
import type { LhMessage } from "../core/native-messages.ts";
import { newMessageId } from "../core/native-messages.ts";
import { QUESTION_TOOLS } from "../core/pending.ts";
import { planBlocksFor } from "../core/plan-blocks.ts";
import { coveredSet, coverageOf, goalPassedAt, passedChecks, stepSlots, type CoverageSlot } from "../core/coverage.ts";
import type { ChatStore, GraphStore } from "../core/ports.ts";
import type { ExtractionPipeline } from "../agent/subagents/extraction.ts";
import { ModelsNotConfiguredError, ProviderKeyMissingError } from "../core/settings.ts";

/** Distinguish a failed canonical save from later bookkeeping failures. */
export class TurnPersistenceError extends Error {
	constructor(cause: unknown) {
		super("The reply could not be saved.", { cause });
		this.name = "TurnPersistenceError";
	}
}

/**
 * The canonical state write (Wave B, owner-approved 2026-09-26): append the
 * turn's own messages — the agent loop's native history, provider/model/
 * usage/thinkingSignature stamped by pi itself. Persists even when aborted
 * — the partial transcript (including a pending question's unanswered
 * call) is what makes resume work.
 *
 * - Id stamping: pi messages carry no id; the record's identity needs one
 *   per message (client keys, append-only adoption, the continuation
 *   seam). Minted here, at the single canonical write.
 * - Placeholder filtering: a cleanly-posed question's synthetic
 *   "question posed" result is an in-memory loop device (Wave A's
 *   terminate) — NEVER persisted (fork 1: the record ends at the
 *   unanswered call; the learner's answer arrives as the real tool
 *   result). Errored question calls DO persist — the model's retry
 *   context.
 * - Plan blocks: one frozen snapshot per successful plan_init call,
 *   idempotent (persist replays are safe).
 *
 * Returns the stamped new messages (usage provenance reads them). Throws
 * TurnPersistenceError on failure so the runner can report it before DONE.
 */
export function persistTurn(
	chatStore: ChatStore,
	chatId: string,
	baseCount: number,
	turnMessages: readonly AgentMessage[],
	isAborted: boolean,
): LhMessage[] {
	try {
		const record = chatStore.getChat(chatId);
		if (!record) throw new Error(`Chat not found: ${chatId}`);
		const stamped: LhMessage[] = [];
		for (const m of turnMessages.slice(baseCount)) {
			const message = m as LhMessage;
			// The placeholder question result: loop device, never a record fact.
			if (
				(message as { role?: string }).role === "toolResult" &&
				(QUESTION_TOOLS as readonly string[]).includes((message as ToolResultMessage).toolName) &&
				!(message as ToolResultMessage).isError
			) {
				continue;
			}
			stamped.push(message.id ? message : ({ ...message, id: newMessageId() } as LhMessage));
		}
		const tree = record.tree;
		const blocks = planBlocksFor(record.messages, stamped, tree, [
			...record.messages,
			...stamped,
		]);
		chatStore.saveMessages(chatId, [...record.messages, ...stamped, ...blocks]);
		return stamped;
	} catch (err) {
		console.error(`[chat ${chatId}] persist failed:`, err, { isAborted });
		throw new TurnPersistenceError(err);
	}
}

type ExtractionDeps = { chatStore: ChatStore; graphStore: GraphStore };

/** Per-chat FIFO of plan-triggered runs. runExtraction is single-flight per
 *  chat (a second call while one runs is a no-op), so two steps passed in
 *  quick succession would lose the second — queued, each run starts after
 *  the previous one and reads coverage fresh. globalThis for the same
 *  module-instance reason as the extraction run registries; the cache of
 *  the last chat a learner submitted to rides along. */
interface LhPlanExtractionGlobal {
	__lhPlanExtraction?: { queues: Map<string, Promise<void>>; lastLearnerChat?: string };
}
function planExtraction(): NonNullable<LhPlanExtractionGlobal["__lhPlanExtraction"]> {
	const g = globalThis as typeof globalThis & LhPlanExtractionGlobal;
	return (g.__lhPlanExtraction ??= { queues: new Map() });
}

/** Queue one run over the uncovered slots `pick` selects (null = every
 *  uncovered slot), evaluated when the run starts. Practice never adds. */
function enqueueExtraction(
	deps: ExtractionDeps,
	extraction: ExtractionPipeline,
	chatId: string,
	pick: (messages: LhMessage[]) => CoverageSlot[] | null,
): void {
	const run = async () => {
		const record = deps.chatStore.getChat(chatId);
		if (!record || record.kind === "practice") return;
		const entries = deps.graphStore.readCoverage();
		const picked = pick(record.messages);
		const covered = coveredSet(entries, chatId);
		const slots = picked ?? coverageOf(record.messages, entries, chatId).slots;
		const ids = new Set(slots.filter((slot) => slot.tokens > 0 && !covered.has(slot.fp)).map((slot) => slot.message.id));
		if (ids.size === 0) return;
		await extraction.runExtraction(chatId, { messageIds: ids });
	};
	const queues = planExtraction().queues;
	const next = (queues.get(chatId) ?? Promise.resolve()).then(run).catch((err) => {
		// BYOK (owner, 2026-09-22) + key presence (provider-key interlude,
		// 2026-09-25): an unconfigured OR keyless write channel SKIPS (the
		// coverage ledger keeps the messages uncovered — the lesson's end or
		// the manual extract button retries); only real failures log.
		if (err instanceof ModelsNotConfiguredError) {
			console.info(`[chat ${chatId}] extraction skipped — ${err.envelope.error} (missing: ${err.envelope.missing.join(", ")})`);
			return;
		}
		if (err instanceof ProviderKeyMissingError) {
			console.info(`[chat ${chatId}] extraction skipped — ${err.envelope.error} (provider: ${err.envelope.provider})`);
			return;
		}
		console.error(`[chat ${chatId}] extraction pipeline failed:`, err);
	});
	queues.set(chatId, next);
	void next.finally(() => {
		if (queues.get(chatId) === next) queues.delete(chatId);
	});
}

/** A plan step's check was passed: add that step's prose (core/coverage.ts
 *  stepSlots — the attribution rule) to the graph. Fire-and-forget. */
export function triggerStepExtraction(deps: ExtractionDeps, extraction: ExtractionPipeline, chatId: string, nodeId: string): void {
	enqueueExtraction(deps, extraction, chatId, (messages) => stepSlots(messages, nodeId));
}

/** The lesson ended: add every uncovered teacher-prose message — the
 *  teaching no passed check claimed. Fire-and-forget. */
export function triggerLessonEndExtraction(deps: ExtractionDeps, extraction: ExtractionPipeline, chatId: string): void {
	enqueueExtraction(deps, extraction, chatId, () => null);
}

/** After a turn that carried check answers: every passed step adds its
 *  prose (already-covered steps are no-ops — a step passed twice is added
 *  once; sibling answers saved without a turn are caught here too), and
 *  the turn that FIRST reaches the plan's goal ends the lesson — the goal
 *  pass sits at or after `turnStart` (the first message index this turn's
 *  answers can occupy). Later turns, e.g. a wrong answer after the goal,
 *  never re-fire the lesson end. */
export function triggerCheckExtraction(deps: ExtractionDeps, extraction: ExtractionPipeline, chatId: string, turnStart = 0): void {
	try {
		const record = deps.chatStore.getChat(chatId);
		if (!record || record.kind === "practice") return;
		for (const nodeId of new Set(passedChecks(record.messages).map((check) => check.nodeId))) {
			triggerStepExtraction(deps, extraction, chatId, nodeId);
		}
		if (goalPassedAt(record.tree, record.messages) >= turnStart) triggerLessonEndExtraction(deps, extraction, chatId);
	} catch (err) {
		console.error(`[chat ${chatId}] extraction trigger failed:`, err);
	}
}

/** A learner submission in `chatId`: when it is not the chat the learner
 *  last submitted to, they started a different lesson or practice — the
 *  previous lesson ends. The previous chat is remembered per process;
 *  after a restart it is the most recently active other session. */
export function triggerLessonSwitchExtraction(deps: ExtractionDeps, extraction: ExtractionPipeline, chatId: string): void {
	try {
		const state = planExtraction();
		const previous = state.lastLearnerChat ?? deps.chatStore.listChats().find((chat) => chat.id !== chatId)?.id;
		state.lastLearnerChat = chatId;
		if (previous && previous !== chatId) triggerLessonEndExtraction(deps, extraction, previous);
	} catch (err) {
		console.error(`[chat ${chatId}] lesson-switch extraction trigger failed:`, err);
	}
}
