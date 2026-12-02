/**
 * GET /api/activity — the dock's one poll: every running background
 * process, every view (chat, home, everywhere). Composition only — the
 * feed lives in server/observability.ts; costs are projected server-side
 * through Pi's catalog and public calculator. See that module's header for why /api/jobs stays
 * chat-scoped and untouched.
 *
 * ?projectId= picks whose graphRevision the payload carries (absent: the
 * current project); the processes are every project's.
 */
import { activityFeed, projectFromQuery } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
	const project = projectFromQuery(request);
	if (!project.ok) return Response.json({ error: project.error }, { status: project.status });
	return Response.json(activityFeed(project.projectId));
}
