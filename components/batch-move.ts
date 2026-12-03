/**
 * Moving several sessions to a project: one request each, in order. A session
 * the server refuses (409 busy, 503 memory update winding down, anything
 * else) is skipped and the rest still move; the outcome is one short notice.
 */
import type { MoveOutcome } from "@/components/move-session";

export type SkipReason = "busy" | "winding down" | "failed";

export interface BatchMoveResult {
	/** Ids that left their project, in request order. */
	moved: string[];
	skipped: { id: string; reason: SkipReason }[];
	/** The newest graph revision a move reported (0 when none moved). */
	graphRevision: number;
}

export function skipReason(status: number | undefined): SkipReason {
	if (status === 409) return "busy";
	if (status === 503) return "winding down";
	return "failed";
}

export async function runBatchMove(
	ids: readonly string[],
	target: string,
	move: (id: string, target: string) => Promise<MoveOutcome>,
): Promise<BatchMoveResult> {
	const result: BatchMoveResult = { moved: [], skipped: [], graphRevision: 0 };
	for (const id of ids) {
		const outcome = await move(id, target);
		if (!outcome.ok) { result.skipped.push({ id, reason: skipReason(outcome.status) }); continue; }
		// `moved: false` means it already lives there: nothing to patch.
		if (outcome.moved) {
			result.moved.push(id);
			result.graphRevision = Math.max(result.graphRevision, outcome.graphRevision);
		}
	}
	return result;
}

const sessions = (n: number) => `${n} session${n === 1 ? "" : "s"}`;

/** "Moved 3 sessions to Physics; 1 skipped (busy)." Skips are grouped by
 *  reason: "2 skipped (1 busy, 1 failed)" when they differ. */
export function batchMoveNotice(result: Pick<BatchMoveResult, "moved" | "skipped">, projectName: string): string {
	const moved = result.moved.length;
	const head = moved === 0 ? `No sessions moved to ${projectName}` : `Moved ${sessions(moved)} to ${projectName}`;
	const skipped = result.skipped.length;
	if (skipped === 0) return `${head}.`;
	const reasons = new Map<SkipReason, number>();
	for (const s of result.skipped) reasons.set(s.reason, (reasons.get(s.reason) ?? 0) + 1);
	const why = reasons.size === 1
		? `(${[...reasons.keys()][0]})`
		: `(${[...reasons].map(([reason, n]) => `${n} ${reason}`).join(", ")})`;
	return `${head}; ${skipped} skipped ${why}.`;
}
