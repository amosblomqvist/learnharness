import { graphView, projectFromQuery } from "@/src/server";

/**
 * The home graph view's data endpoint (W4; vision §1 "Home page") — thin
 * transport: the server entry (src/server/graph.ts) returns nodes, edges,
 * session provenance, and per-session understanding observations. One
 * project's graph: ?projectId= (absent: the current project).
 */

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
	const project = projectFromQuery(request);
	if (!project.ok) return Response.json({ error: project.error }, { status: project.status });
	return Response.json(graphView(project.projectId));
}
