import { moveChatToProject } from "@/src/server";

export const dynamic = "force-dynamic";

/**
 * POST /api/chats/[id]/move {projectId} — move a session to another project
 * (server/project-move.ts): the old project's graph loses its traces, its
 * folder placement goes (it arrives at the new project's top level), its
 * frozen project instructions and memory index are re-stamped, and a
 * teaching session starts re-extracting into the new project. 409 while a
 * turn, a background job or its extraction runs; 503 while its memory
 * update winds down — both retryable. Moving into its own project changes
 * nothing (moved: false).
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ error: "Invalid JSON body", code: "bad_request" }, { status: 400 });
	}
	const outcome = await moveChatToProject(id, body);
	if (!outcome.ok) {
		return Response.json(
			{ error: outcome.error, code: outcome.code, ...("jobIds" in outcome && outcome.jobIds.length ? { jobIds: outcome.jobIds } : {}) },
			{ status: outcome.status },
		);
	}
	const { ok: _ok, ...result } = outcome;
	return Response.json({ ok: true, ...result });
}
