import { ProjectError, setCurrentProject } from "@/src/server";

export const dynamic = "force-dynamic";

/**
 * PUT /api/projects/current {projectId} — switch the project the app shows,
 * for every window and the next launch: {current}.
 */
export async function PUT(request: Request) {
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ error: "Invalid JSON body", code: "bad_request" }, { status: 400 });
	}
	try {
		return Response.json({ current: setCurrentProject(body) });
	} catch (error) {
		if (error instanceof ProjectError) return Response.json({ error: error.message, code: error.code }, { status: error.status });
		throw error;
	}
}
