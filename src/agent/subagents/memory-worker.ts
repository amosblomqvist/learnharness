import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { PiEngine } from "../models.ts";
import { runSubagent } from "./pi-run.ts";
import { callUsageSteps } from "../../core/fallback-usage.ts";
import { commitMemoryOps, memoryReadTool, type MemoryWriteContext } from "../tools/memory.ts";
import { healToolRecord } from "../tools/heal.ts";
import { toToolResult } from "../tool-execute.ts";
import { serializeForSummary } from "../../core/compaction.ts";
import type { CallUsage, ChatRecord } from "../../core/contracts/chat.ts";
import { projectIdOf } from "../../core/contracts/projects.ts";
import {
	isMemoryEmpty,
	memoryOpsInputSchema,
	memoryTokens,
	renderMemoryIndex,
	type MemoryLimits,
	type MemoryOpsInput,
	type MemoryState,
} from "../../core/memory.ts";
import type { LhMessage } from "../../core/native-messages.ts";
import type { MemoryStore } from "../../core/ports.ts";
import { ModelsNotConfiguredError, ProviderKeyMissingError, ROLE_SLOT, type ModelSlotName, type ProviderKeyMissing } from "../../core/settings.ts";

/**
 * THE MEMORY WORKER (personal memory): after a teaching or practice turn
 * settles, read the stretch of the session it has not seen yet and decide
 * what, if anything, in the learner's memory should change.
 *
 * Per session it keeps a WATERMARK in the memory store (the last message it
 * processed). A run starts once the unprocessed stretch reaches the chunk
 * budget, takes it in batches of at most that budget (a message is never
 * split), and advances the watermark after each batch that completes. A
 * failed or aborted batch leaves the watermark where it was, so the next
 * trigger retries it.
 *
 * It sees the Profile and the topic index of the session's project, reads
 * topics on demand, and writes as actor "worker": entries the learner wrote
 * or edited are protected by the reducer, not by this module. The project is
 * read from the session's record before EVERY batch, so the batches after a
 * move land in the new project. Background work: it runs on the cheap slot
 * and takes worker-admission permits like the extractor.
 */

export const MEMORY_WORKER_INSTRUCTIONS = `You maintain a learner's long-term memory for a tutoring app. You are given the Profile, the topic index, and a new stretch of one tutoring session. Decide what, if anything, in memory should change, and submit operations with \`submit_memory_ops\`.

Memory is read by tutors at the start of future sessions. It should hold durable facts about the learner: background, goals, preferences, and observed strengths, weak spots and recurring confusions. It is not a log of what was taught; the knowledge graph records that.

- Most stretches warrant no change. Submit an empty list when nothing durable was learned.
- Before changing anything, read the topics the stretch bears on with \`memory_read\`. You need their entry ids to update or delete, and you must not add what is already recorded.
- Prefer updating an existing entry over adding a new one. Merge near-duplicates. Delete entries the transcript shows are no longer true.
- An observation needs evidence in the transcript: what the learner wrote, answered or reasoned. One slip is not a pattern; a repeated confusion, or a clearly demonstrated strength, is.
- Don't record what the tutor explained, the session's topic list, or anything true only for this session.
- One fact per entry, one or two sentences, at most 600 characters, in the language the learner uses.
- Topics belong to the current project and the Profile to every project: cross-subject facts and general learning preferences go in the Profile, subject-specific notes in this project's topics.
- Put subject-specific observations in that subject's topic, creating it if needed. Keep topics narrow, and keep each description to one line that tells a tutor whether to open it. If a write is rejected because a topic is full, split the topic or merge entries, then retry.
- Entries marked [user] were written or edited by the learner. Never change or delete them; if the transcript contradicts one, add a separate entry saying so.
- Never record credentials, contact details, health, finances or anything unrelated to learning.`;

/** A hard stop for one batch: a few reads, a submission, and room to correct rejected operations. */
const WORKER_MAX_TURNS = 8;
const SUBMIT_TOOL = "submit_memory_ops";

export interface MemoryWorkerDeps {
	chatStore: { getChat(id: string): ChatRecord | null };
	memoryStore: MemoryStore;
	limits: () => MemoryLimits;
	/** The trigger and batch budget (settings memory.updateChunkTokens). */
	getChunkTokens: () => number;
	/** Test seam: a ready engine. */
	engine?: PiEngine;
	/** The memoryWorker role's engine, resolved fresh per run; undefined = no model configured. */
	engineFor?: () => PiEngine | undefined;
	providerKeyMissing?: (provider: string, tier: ModelSlotName) => ProviderKeyMissing | null;
	now?: () => string;
}

export interface MemoryWorkerOutcome {
	/** Batches that completed (each advanced the watermark). */
	batches: number;
	/** Operations applied across them. */
	applied: number;
}

export interface MemoryWorker {
	/** Process the session's unprocessed stretch if it has reached the chunk
	 *  budget. Single-flight per session: a second call while one runs
	 *  returns the zero outcome. Throws ModelsNotConfiguredError /
	 *  ProviderKeyMissingError when the worker's model is not ready. */
	run(chatId: string): Promise<MemoryWorkerOutcome>;
	/** Cancel the session's run, if any. */
	abort(chatId: string): boolean;
	/** Resolves when the session's run, if any, has wound down. */
	settled(chatId: string): Promise<void>;
}

interface MemoryWorkerGlobal {
	__lhMemoryWorkerRuns?: Map<string, { controller: AbortController; done: Promise<unknown> }>;
}
/** Shared across module instances (Next compiles each route entry separately). */
function runs(): Map<string, { controller: AbortController; done: Promise<unknown> }> {
	const g = globalThis as typeof globalThis & MemoryWorkerGlobal;
	return (g.__lhMemoryWorkerRuns ??= new Map());
}

/** Cancel a session's memory run from anywhere (session deletion). */
export function abortMemoryUpdate(chatId: string): boolean {
	const run = runs().get(chatId);
	if (!run) return false;
	run.controller.abort();
	return true;
}

/** Resolves once a session's memory run, if any, has wound down. */
export function memoryUpdateSettled(chatId: string): Promise<void> {
	return (runs().get(chatId)?.done ?? Promise.resolve()).then(() => undefined, () => undefined);
}

const messageTokens = (message: LhMessage): number => memoryTokens(serializeForSummary([message]));

/**
 * Where the session's unprocessed stretch starts, and whether the watermark
 * has to be (re)set without processing anything:
 * - a watermark that still names a message: resume after it;
 * - a watermark naming a message that is gone: the transcript was rewritten
 *   under it, so skip to the end rather than re-read the whole session;
 * - no watermark on a session older than the memory itself: its history is
 *   not replayed, so start from the end;
 * - no watermark on a newer session: start from its first message.
 */
export function unprocessedStart(record: Pick<ChatRecord, "messages" | "createdAt">, state: MemoryState, chatId: string): { start: number; skipTo?: string } {
	const mark = state.sessions[chatId];
	const last = record.messages.at(-1)?.id;
	if (mark) {
		const index = record.messages.findIndex((message) => message.id === mark.lastMessageId);
		if (index >= 0) return { start: index + 1 };
		return { start: record.messages.length, ...(last ? { skipTo: last } : {}) };
	}
	if (record.createdAt < state.createdAt) return { start: record.messages.length, ...(last ? { skipTo: last } : {}) };
	return { start: 0 };
}

/** Greedy batches of at most `budget` tokens; a message is never split, and
 *  one larger than the budget stands alone. A final remainder under a
 *  quarter of the budget joins the batch before it instead of costing a
 *  model run of its own. */
export function memoryBatches(messages: readonly LhMessage[], budget: number): LhMessage[][] {
	const batches: { messages: LhMessage[]; tokens: number }[] = [];
	let current: LhMessage[] = [];
	let tokens = 0;
	const flush = () => {
		if (current.length > 0) batches.push({ messages: current, tokens });
		current = [];
		tokens = 0;
	};
	for (const message of messages) {
		const size = messageTokens(message);
		if (current.length > 0 && tokens + size > budget) flush();
		current.push(message);
		tokens += size;
	}
	flush();
	const last = batches.at(-1);
	if (batches.length > 1 && last && last.tokens < budget / 4) {
		batches.pop();
		batches.at(-1)!.messages.push(...last.messages);
	}
	return batches.map((batch) => batch.messages);
}

export function memoryWorkerPrompt(index: string, title: string, transcript: string): string {
	return `Current memory (the Profile and the topic index):\n\n${index}\n\nA new stretch of the session "${title}":\n\n${transcript}`;
}

export function createMemoryWorker(deps: MemoryWorkerDeps): MemoryWorker {
	const now = deps.now ?? (() => new Date().toISOString());

	function readyEngine(): PiEngine {
		const engine = deps.engine ?? deps.engineFor?.();
		const slot = ROLE_SLOT.memoryWorker;
		if (!engine) throw new ModelsNotConfiguredError([slot]);
		const refusal = deps.providerKeyMissing?.(engine.model.provider, slot);
		if (refusal) throw new ProviderKeyMissingError(refusal.provider, refusal.slots);
		return engine;
	}

	function setWatermark(chatId: string, lastMessageId: string): void {
		// Read fresh: the batch's own commits (and other writers) changed the state since.
		const state = deps.memoryStore.read();
		deps.memoryStore.write({ ...state, sessions: { ...state.sessions, [chatId]: { lastMessageId, at: now() } } });
	}

	/** One batch: a short agent loop that ends on a submission with nothing
	 *  rejected. Its index, reads and writes all stay in `projectId`. */
	async function runBatch(chatId: string, projectId: string, title: string, batch: LhMessage[], engine: PiEngine, signal: AbortSignal): Promise<number> {
		const writer: MemoryWriteContext = { memoryStore: deps.memoryStore, projectId: () => projectId, limits: deps.limits, actor: "worker", chatId, now };
		let submitted = false;
		let clean = false;
		let applied = 0;
		const submit: AgentTool<any> = {
			name: SUBMIT_TOOL,
			label: SUBMIT_TOOL,
			description:
				"Submit your changes to the learner's memory, or an empty list when nothing should change. `operations` are applied in order: " +
				"create_topic, update_topic, delete_topic, add_entry, update_entry, delete_entry. Each is applied or rejected on its own; " +
				"if any are rejected, the result says why, and you submit again with ONLY corrected versions of those (the others are already saved).",
			parameters: memoryOpsInputSchema,
			executionMode: "sequential",
			execute: async (_toolCallId, input) => {
				const { text, results } = commitMemoryOps(writer, (input as MemoryOpsInput).operations);
				submitted = true;
				applied += results.filter((result) => result.ok).length;
				clean = results.every((result) => result.ok);
				return toToolResult(text);
			},
		};
		const steps: CallUsage[] = [];
		try {
			await runSubagent(Object.values(healToolRecord({ memory_read: memoryReadTool(writer, { ids: true }), [SUBMIT_TOOL]: submit })), {
				role: "memoryWorker",
				engine,
				systemPrompt: MEMORY_WORKER_INSTRUCTIONS,
				prompt: memoryWorkerPrompt(renderMemoryIndex(deps.memoryStore.read(), projectId, { ids: true }), title, serializeForSummary(batch)),
				abortSignal: signal,
				maxTurns: WORKER_MAX_TURNS,
				chatId,
				onUsage: (usage) => steps.push(...callUsageSteps(usage, `${engine.model.provider}:${engine.model.id}`)),
				shouldStop: (_message, toolResults) => clean && toolResults.some((result) => result.toolName === SUBMIT_TOOL),
			});
		} finally {
			// Money was spent whether or not the batch completed.
			if (steps.length > 0) {
				deps.memoryStore.appendUsage({ at: now(), role: "memoryWorker", model: `${engine.model.provider}:${engine.model.id}`, chatId, steps });
			}
		}
		if (!submitted) throw new Error("the memory worker never submitted");
		return applied;
	}

	async function process(chatId: string, signal: AbortSignal): Promise<MemoryWorkerOutcome> {
		const outcome: MemoryWorkerOutcome = { batches: 0, applied: 0 };
		const record = deps.chatStore.getChat(chatId);
		if (!record || record.kind === "intake") return outcome;
		const state = deps.memoryStore.read();
		// The worker maintains a memory that exists: it does not start one.
		// Building it is the intake's job, or the learner's own first entry.
		// The whole memory counts, not just the session's project.
		if (isMemoryEmpty(state)) return outcome;
		const { start, skipTo } = unprocessedStart(record, state, chatId);
		if (skipTo !== undefined) {
			setWatermark(chatId, skipTo);
			return outcome;
		}
		const pending = record.messages.slice(start);
		const budget = deps.getChunkTokens();
		if (pending.reduce((sum, message) => sum + messageTokens(message), 0) < budget) return outcome;
		const engine = readyEngine();
		for (const batch of memoryBatches(pending, budget)) {
			signal.throwIfAborted();
			// The session can be deleted while its batches run, or moved to
			// another project: each batch writes where the session is now.
			const current = deps.chatStore.getChat(chatId);
			if (!current) break;
			outcome.applied += await runBatch(chatId, projectIdOf(current), record.title, batch, engine, signal);
			setWatermark(chatId, batch.at(-1)!.id);
			outcome.batches++;
		}
		return outcome;
	}

	return {
		run(chatId) {
			const registry = runs();
			if (registry.has(chatId)) return Promise.resolve({ batches: 0, applied: 0 });
			const controller = new AbortController();
			const done = process(chatId, controller.signal).finally(() => {
				if (registry.get(chatId)?.controller === controller) registry.delete(chatId);
			});
			registry.set(chatId, { controller, done });
			return done;
		},
		abort: abortMemoryUpdate,
		settled: memoryUpdateSettled,
	};
}
