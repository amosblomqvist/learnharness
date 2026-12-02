/**
 * The memory snapshot a moved session carries (project-move.ts). Memory
 * topics belong to projects (core/memory.ts); the per-project snapshot
 * builder, topic count and removal live in memory.ts.
 */

import type { ChatRecord, MemorySnapshot } from "../core/contracts.ts";
import { projectMemorySnapshot } from "./memory.ts";

/** The memory snapshot a session carries once it belongs to `projectId`,
 *  built the way POST /api/chats builds one at birth: none on an intake
 *  session (it reads memory live), while memory is off, or when the new
 *  project's view is empty. A failed read leaves the session without one
 *  rather than with the old project's. */
export function restampMemorySnapshot(record: ChatRecord, projectId: string): MemorySnapshot | undefined {
	if (record.kind === "intake") return undefined;
	try {
		return projectMemorySnapshot(projectId) ?? undefined;
	} catch (err) {
		console.error(`[chat ${record.id}] memory snapshot skipped on move:`, err);
		return undefined;
	}
}
