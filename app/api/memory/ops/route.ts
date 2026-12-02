/**
 * POST /api/memory/ops — the learner's own edits to memory.
 *
 *   Body: { operations: MemoryOp[] (core/memory.ts), projectId? }, applied
 *   in order as actor "user" in the project's view (the Profile and the
 *   project's topics; new topics belong to the project): entries the
 *   learner adds or changes are marked theirs. An absent projectId means
 *   the current project.
 *   → 200 { results, memory }: one result per operation (applied, or
 *     rejected with the reason) and the project's refreshed MemoryView.
 *   → 400 for a body that is not a list of operations, or a projectId that
 *     is not a registered project.
 */

import { applyUserMemoryOps, memoryView, requestedMemoryProject } from "@/src/server";
import type { MemoryOp } from "@/src/core";

export const dynamic = "force-dynamic";

const MAX_OPERATIONS = 100;

export async function POST(req: Request) {
	const body = (await req.json().catch(() => null)) as { operations?: unknown; projectId?: unknown } | null;
	const operations = body?.operations;
	if (!Array.isArray(operations) || operations.length === 0 || operations.length > MAX_OPERATIONS
		|| operations.some((op) => typeof op !== "object" || op === null || typeof (op as { op?: unknown }).op !== "string")) {
		return Response.json({ error: `operations must be a list of 1 to ${MAX_OPERATIONS} memory operations` }, { status: 400 });
	}
	const projectId = requestedMemoryProject(body?.projectId);
	if (projectId === null) return Response.json({ error: "projectId must name an existing project" }, { status: 400 });
	try {
		// Field-level problems are per-operation rejections from the reducer, not a 400.
		const results = applyUserMemoryOps(projectId, operations as MemoryOp[]);
		return Response.json({ results, memory: memoryView(projectId) });
	} catch (err) {
		return Response.json({ error: err instanceof Error ? err.message : "Could not update memory." }, { status: 500 });
	}
}
