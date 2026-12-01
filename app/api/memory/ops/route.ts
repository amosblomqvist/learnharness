/**
 * POST /api/memory/ops — the learner's own edits to memory.
 *
 *   Body: { operations: MemoryOp[] } (core/memory.ts), applied in order as
 *   actor "user": entries the learner adds or changes are marked theirs.
 *   → 200 { results, memory }: one result per operation (applied, or
 *     rejected with the reason) and the refreshed MemoryView.
 *   → 400 for a body that is not a list of operations.
 */

import { applyUserMemoryOps, memoryView } from "@/src/server";
import type { MemoryOp } from "@/src/core";

export const dynamic = "force-dynamic";

const MAX_OPERATIONS = 100;

export async function POST(req: Request) {
	const body = (await req.json().catch(() => null)) as { operations?: unknown } | null;
	const operations = body?.operations;
	if (!Array.isArray(operations) || operations.length === 0 || operations.length > MAX_OPERATIONS
		|| operations.some((op) => typeof op !== "object" || op === null || typeof (op as { op?: unknown }).op !== "string")) {
		return Response.json({ error: `operations must be a list of 1 to ${MAX_OPERATIONS} memory operations` }, { status: 400 });
	}
	try {
		// Field-level problems are per-operation rejections from the reducer, not a 400.
		const results = applyUserMemoryOps(operations as MemoryOp[]);
		return Response.json({ results, memory: memoryView() });
	} catch (err) {
		return Response.json({ error: err instanceof Error ? err.message : "Could not update memory." }, { status: 500 });
	}
}
