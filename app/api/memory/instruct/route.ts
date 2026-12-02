/**
 * POST /api/memory/instruct — one instruction to the memory manager
 * ("I switched major to CS", "merge Probability into Statistics").
 *
 *   Body: { instruction: string, projectId? }: the manager works in the
 *   project's view (the Profile and the project's topics). An absent
 *   projectId means the current project.
 *   → 200 { reply, results }: the manager's closing sentence and every
 *     operation it submitted, applied or rejected.
 *   → 400 bad input · 404 a projectId that is not a registered project · 409 an instruction is already running (in any
 *     project) · 503 the strong model is not configured or its key is
 *     missing · 502 the run failed.
 *
 * One instruction, one run: there is no conversation to continue.
 */

import { memoryManager, requestedMemoryProject } from "@/src/server";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
	const body = (await req.json().catch(() => null)) as { instruction?: unknown; projectId?: unknown } | null;
	const projectId = requestedMemoryProject(body?.projectId);
	if (projectId === null) return Response.json({ error: "No such project" }, { status: 404 });
	return memoryManager.instruct(body?.instruction, projectId, req.signal);
}
