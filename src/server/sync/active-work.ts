/**
 * Aggregates all in-flight write/agent/background activity checks so sync
 * restore never swaps DATA_ROOT underneath an active operation, and provides
 * the 409 Conflict HTTP guard for mutating routes.
 */

import {
	hasActiveAdmittedWrites,
	hasActiveTopicAssigns,
	hasRegisteredActiveWork,
	isRestoreBlocked,
} from "../../core/restore-gate.ts";

/**
 * Returns true if any admitted write, turn, compaction, side-chat, wake,
 * extraction, live background job, plugin worker, or plugin agent is active.
 */
export function hasActiveWork(): boolean {
	return (
		hasActiveAdmittedWrites() ||
		hasActiveTopicAssigns() ||
		hasRegisteredActiveWork()
	);
}

/**
 * Returns a 409 Conflict JSON response if a sync restore is currently blocking
 * writes, or `null` when writes may proceed.
 */
export function assertNotRestoring(): Response | null {
	if (!isRestoreBlocked()) return null;
	return Response.json(
		{ error: "Restore from sync is in progress" },
		{ status: 409 },
	);
}
