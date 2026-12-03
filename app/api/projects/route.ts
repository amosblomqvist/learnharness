import { createProject, listProjects, ProjectError } from "@/src/server";

export const dynamic = "force-dynamic";

/**
 * GET /api/projects — every project (the default first) with its session
 * count, and the current project: {current, projects}.
 * POST /api/projects {name, instructions?} — create a project (201
 * {project}); it does not become current.
 */
export async function GET() {
	return Response.json(listProjects());
}

export async function POST(request: Request) {
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ error: "Invalid JSON body", code: "bad_request" }, { status: 400 });
	}
	try {
		return Response.json({ project: createProject(body) }, { status: 201 });
	} catch (error) {
		if (error instanceof ProjectError) return Response.json({ error: error.message, code: error.code }, { status: error.status });
		throw error;
	}
}
