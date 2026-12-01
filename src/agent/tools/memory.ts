import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute } from "../tool-execute.ts";
import { memoryReadInputSchema, readMemory } from "../../core/memory.ts";
import type { MemoryStore } from "../../core/ports.ts";

/**
 * THE MEMORY TOOLS (personal memory): two-level reading for every agent
 * that uses the learner's memory. A session's system prompt carries the
 * Profile and a one-line index of the topics; this tool reads a topic's
 * entries on demand, so memory can grow far past what fits in a prompt.
 *
 * Reads are LIVE (the store's current state), not the session's snapshot:
 * a topic renamed or deleted since the snapshot answers with the current
 * index instead of failing.
 */

/** What the memory tools close over. The agent layer never imports a store. */
export interface MemoryToolContext {
	memoryStore: MemoryStore;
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
			readMemory(ctx.memoryStore.read(), topic, { ids })),
	};
}
