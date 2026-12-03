import { deleteProject, ProjectError, projectDeletionPreview, updateProject } from "@/src/server";

export const dynamic = "force-dynamic";

function refusal(error: unknown): Response {
	if (error instanceof ProjectError) return Response.json({ error: error.message, code: error.code }, { status: error.status });
	throw error;
}

/**
 * GET /api/projects/[id] — the project with what deleting it would touch:
 * {project, sessionCount, importedNotes, memoryTopics}. Only a project with
 * no sessions can be deleted.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	try {
		return Response.json(projectDeletionPreview(id));
	} catch (error) {
		return refusal(error);
	}
}

/** PATCH /api/projects/[id] {name?, instructions?} — rename or edit the
 *  instructions (new sessions only): {project}. */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ error: "Invalid JSON body", code: "bad_request" }, { status: 400 });
	}
	try {
		return Response.json({ project: updateProject(id, body) });
	} catch (error) {
		return refusal(error);
	}
}

/**
 * DELETE /api/projects/[id] — delete an empty project with its imported
 * notes and memory topics: {ok, removed: {importedNotes, memoryTopics}}.
 * 400 for the default project, 409 while it has sessions or an import or
 * extraction runs in it.
 */
export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	try {
		return Response.json({ ok: true, removed: deleteProject(id) });
	} catch (error) {
		return refusal(error);
	}
}
