import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute } from "../tool-execute.ts";
import {
	applyMemoryOps,
	describeMemoryResults,
	memoryOpsInputSchema,
	memoryReadInputSchema,
	readMemory,
	type MemoryActor,
	type MemoryCommitDetails,
	type MemoryLimits,
	type MemoryOp,
	type MemoryOpResult,
} from "../../core/memory.ts";
import type { MemoryStore } from "../../core/ports.ts";
import { projectIdOf } from "../../core/contracts/projects.ts";

/**
 * THE MEMORY TOOLS (personal memory): two-level reading for every agent
 * that uses the learner's memory. A session's system prompt carries the
 * Profile and a one-line index of the topics; this tool reads a topic's
 * entries on demand, so memory can grow far past what fits in a prompt.
 *
 * Reads are LIVE (the store's current state), not the session's snapshot:
 * a topic renamed or deleted since the snapshot answers with the current
 * index instead of failing. Reads and writes see one project's view: the
 * shared Profile and that project's topics.
 */

/** What the memory tools close over. The agent layer never imports a store. */
export interface MemoryToolContext {
	memoryStore: MemoryStore;
	/** The project whose view the tools work in, asked on every call: a
	 *  session's project is its record's, which a move can change. */
	projectId: () => string;
}

/** A session's project as the memory tools ask for it: its record's at each
 *  call, so a session moved to another project reads and writes the new
 *  one. `fallback` (the record a turn started from) answers once the record
 *  is gone; with neither, the default project. */
export function sessionProject(
	chats: { getChat(id: string): { projectId?: string } | null },
	chatId: string,
	fallback?: { projectId?: string },
): () => string {
	return () => projectIdOf(chats.getChat(chatId) ?? fallback);
}

/**
 * memory_read. Tutoring agents get the plain view; the agents that WRITE
 * memory (intake, manager, worker) get ids and the learner-written mark,
 * which their operations need.
 */
export function memoryReadTool(ctx: MemoryToolContext, options: { ids?: boolean } = {}): AgentTool<any> {
	const ids = options.ids === true;
	return {
		name: "memory_read",
		label: "memory_read",
		description:
			"Read the learner's memory: notes carried over from earlier sessions. " +
			"With no arguments it returns the Profile and the topic index (one line per topic: name, description, entry count). " +
			"With `topic` (a topic name or id from the index) it returns that topic's entries. " +
			(ids
				? "Entries and topics are shown with their ids; entries marked [user] were written or edited by the learner."
				: "Read the topics that bear on what this session is about; skip the rest."),
		parameters: memoryReadInputSchema,
		execute: serverExecute("memory_read", memoryReadInputSchema, async ({ topic }): Promise<string> =>
			readMemory(ctx.memoryStore.read(), ctx.projectId(), topic, { ids })),
	};
}

/** What a memory WRITER closes over, beyond the store. */
export interface MemoryWriteContext extends MemoryToolContext {
	/** Who is writing: recorded on new entries, and decides what may be changed. */
	actor: MemoryActor;
	/** The session the writer works in, recorded on new entries. */
	chatId?: string;
	/** The size limits, read fresh per call (capacity is a live setting). */
	limits: () => MemoryLimits;
	/** A reason to refuse the whole call right now, or null. */
	refuse?: () => string | null;
	/** Test seam. */
	now?: () => string;
}

/** Read, apply and write in one synchronous step, so two writers in one
 *  server process never lose each other's changes. Shared by memory_commit
 *  and the worker's structured submission. */
export function commitMemoryOps(ctx: MemoryWriteContext, operations: readonly MemoryOp[]): { text: string; results: MemoryOpResult[]; changed: boolean } {
	const outcome = applyMemoryOps(ctx.memoryStore.read(), operations, {
		actor: ctx.actor,
		projectId: ctx.projectId(),
		limits: ctx.limits(),
		now: (ctx.now ?? (() => new Date().toISOString()))(),
		...(ctx.chatId ? { chatId: ctx.chatId } : {}),
	});
	if (outcome.changed) ctx.memoryStore.write(outcome.state);
	return { text: describeMemoryResults(outcome.results), results: outcome.results, changed: outcome.changed };
}

/**
 * memory_commit: apply a batch of operations. Each one is applied or
 * rejected on its own; the result lists both, so the model can fix the
 * rejected ones and commit again.
 */
export function memoryCommitTool(ctx: MemoryWriteContext): AgentTool<any> {
	return {
		name: "memory_commit",
		label: "memory_commit",
		description:
			"Write to the learner's memory. `operations` are applied in order: create_topic, update_topic, delete_topic, " +
			"add_entry, update_entry (new text and/or a topic to move it to), delete_entry. " +
			"Refer to existing topics and entries by the ids memory_read reports; a topic may also be named, including one " +
			"created earlier in the same call. The Profile topic is `profile`. " +
			"Each operation is applied or rejected on its own, and the result says which and why: fix the rejected ones and call again. " +
			"Memory has size limits (per entry, per topic, for the Profile and overall); a rejection for size tells you which one.",
		parameters: memoryOpsInputSchema,
		executionMode: "sequential",
		execute: serverExecute("memory_commit", memoryOpsInputSchema, async ({ operations }) => {
			const refusal = ctx.refuse?.() ?? null;
			if (refusal) return { text: refusal, details: { ok: false, results: [], error: refusal } satisfies MemoryCommitDetails };
			const { text, results } = commitMemoryOps(ctx, operations);
			return { text, details: { ok: true, results } satisfies MemoryCommitDetails };
		}),
	};
}
