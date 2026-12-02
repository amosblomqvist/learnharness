import type { Usage } from "@earendil-works/pi-ai";
import type { PiEngine } from "./models.ts";
import { runSubagent } from "./subagents/pi-run.ts";
import { memoryCommitTool, memoryReadTool, type MemoryWriteContext } from "./tools/memory.ts";
import { renderMemoryIndex, type MemoryCommitDetails, type MemoryOpResult } from "../core/memory.ts";

/**
 * THE MEMORY MANAGER (personal memory): one learner instruction, carried
 * out against the learner's memory. Settings → Memory's instruction box
 * runs it: "I switched major to CS", "merge Probability into Statistics",
 * "what do you have about my goals?".
 *
 * One instruction, one run, no conversation: it cannot ask a follow-up, so
 * a vague instruction ends with a reply saying what it needs. It runs in
 * the foreground on the strong slot and is the learner's own request, so
 * it is not background worker work and takes no worker-admission permit.
 */

export const MEMORY_MANAGER_INSTRUCTIONS = `You manage a learner's long-term memory for a tutoring app. The learner is giving you one instruction about their memory. Carry it out, then reply in one or two sentences, in the learner's language, saying what you changed.

- You see the Profile and the topic index below. Read the topics the instruction concerns with \`memory_read\` before changing them; you need their entry ids. Apply changes with \`memory_commit\`.
- Do exactly what was asked. Don't reorganize or rewrite beyond the instruction.
- If the instruction is a question about the memory, read what you need, answer it, and change nothing.
- If it is too vague to act on safely, change nothing and say what you need to know. You cannot ask follow-up questions; the learner will send a new instruction.
- New facts the learner states about themselves are entries: one fact each, at most 600 characters, in the right topic (identity and background in Profile).
- Topics belong to the current project and the Profile to every project: cross-subject facts and general learning preferences go in the Profile, subject-specific notes in this project's topics.
- The learner's instruction outranks everything already in memory, including entries marked [user].`;

/** A hard stop for a run that keeps calling tools; an instruction needs a few reads and one or two commits. */
const MANAGER_MAX_TURNS = 8;

export interface MemoryManagerRun {
	instruction: string;
	engine: PiEngine;
	/** The memory writer, in the project Settings → Memory shows. The manager fixes its actor. */
	memory: Omit<MemoryWriteContext, "actor" | "chatId" | "refuse">;
	signal?: AbortSignal;
	/** Money channel: one call per model request. */
	onUsage?: (usage: Usage) => void;
}

export interface MemoryManagerResult {
	/** The manager's closing reply to the learner. */
	reply: string;
	/** Every operation it submitted, in order, applied or rejected. */
	results: MemoryOpResult[];
}

export function memoryManagerPrompt(index: string, instruction: string): string {
	return `Current memory (the Profile and the topic index):\n\n${index}\n\nThe learner's instruction:\n\n${instruction}`;
}

export async function runMemoryManager(run: MemoryManagerRun): Promise<MemoryManagerResult> {
	const writer: MemoryWriteContext = { ...run.memory, actor: "manager" };
	const results: MemoryOpResult[] = [];
	const commit = memoryCommitTool(writer);
	const tools = [
		memoryReadTool(writer, { ids: true }),
		{
			...commit,
			// Collect what was applied across however many commits the run makes.
			execute: async (...args: Parameters<typeof commit.execute>) => {
				const result = await commit.execute(...args);
				results.push(...((result.details as MemoryCommitDetails | undefined)?.results ?? []));
				return result;
			},
		},
	];
	const { text } = await runSubagent(tools, {
		role: "memoryManager",
		engine: run.engine,
		systemPrompt: MEMORY_MANAGER_INSTRUCTIONS,
		prompt: memoryManagerPrompt(renderMemoryIndex(run.memory.memoryStore.read(), run.memory.projectId(), { ids: true }), run.instruction),
		abortSignal: run.signal,
		maxTurns: MANAGER_MAX_TURNS,
		bypassWorkerRequestAdmission: true,
		onUsage: run.onUsage,
	});
	return { reply: text.trim(), results };
}
