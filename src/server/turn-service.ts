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

export class TurnPersistenceError extends Error {
	constructor(cause: unknown) {
		super("The reply could not be saved.", { cause });
		this.name = "TurnPersistenceError";
	}
}

// Persists even when aborted: the partial transcript, including an unanswered question call, is what
// makes resume work. pi messages have no id, so ids are minted here.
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
			// The "question posed" placeholder never persists; the real answer arrives later as the result.
			// Errored question calls do persist, as the model's retry context.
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

// runExtraction ignores a call while one runs, so two quickly passed steps would lose the second;
// the queue runs them in turn. globalThis: Next dev gives each route its own module copy.
interface LhPlanExtractionGlobal {
	__lhPlanExtraction?: { queues: Map<string, Promise<void>>; lastLearnerChat?: string };
}
function planExtraction(): NonNullable<LhPlanExtractionGlobal["__lhPlanExtraction"]> {
	const g = globalThis as typeof globalThis & LhPlanExtractionGlobal;
	return (g.__lhPlanExtraction ??= { queues: new Map() });
}

// `pick` (null = every uncovered slot) is evaluated when the run starts.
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
		// Without a model or key the messages stay uncovered for a later run.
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

export function triggerStepExtraction(deps: ExtractionDeps, extraction: ExtractionPipeline, chatId: string, nodeId: string): void {
	enqueueExtraction(deps, extraction, chatId, (messages) => stepSlots(messages, nodeId));
}

export function triggerLessonEndExtraction(deps: ExtractionDeps, extraction: ExtractionPipeline, chatId: string): void {
	enqueueExtraction(deps, extraction, chatId, () => null);
}

// Only the turn that first passes the goal (at or after `turnStart`) ends the lesson; later
// turns never re-fire it. Already-covered steps are no-ops.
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

// After a restart the previous chat is the most recently active other session.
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
