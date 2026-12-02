import { deleteSources, projectFromQuery, readOrganizationAction, resolveProjectId, sourceDirectoryFor, SourceDeletionError, SourceOrganizationInputError } from "@/src/server";
import { emit } from "@/src/core";

export const dynamic = "force-dynamic";

// One project's sources and folders: ?projectId= on GET and DELETE, a
// projectId field in the POST action body (absent: the current project).

export async function GET(request: Request) {
	const project = projectFromQuery(request);
	if (!project.ok) return Response.json({ error: project.error }, { status: project.status });
	try { return Response.json(sourceDirectoryFor(project.projectId).read()); }
	catch { return Response.json({ error: "Could not read source organization." }, { status: 500 }); }
}

export async function DELETE(request: Request) {
	const project = projectFromQuery(request);
	if (!project.ok) return Response.json({ error: project.error, code: "project_not_found" }, { status: project.status });
	try { return Response.json(deleteSources(project.projectId, await readOrganizationAction(request))); }
	catch (error) {
		if (error instanceof SourceDeletionError) return Response.json({ error: error.message, code: error.code }, { status: error.status });
		if (error instanceof SourceOrganizationInputError) return Response.json({ error: error.message }, { status: 400 });
		return Response.json({ error: "Could not finish source deletion. Some entries may already have been removed; refresh or retry." }, { status: 500 });
	} finally {
		emit("sources-changed", {}); emit("chats-changed", {}); emit("activity-changed", {});
	}
}

export async function POST(request: Request) {
	try {
		const action = await readOrganizationAction(request);
		const project = resolveProjectId((action as { projectId?: unknown } | null)?.projectId);
		if (!project.ok) return Response.json({ error: project.error }, { status: project.status });
		return Response.json(sourceDirectoryFor(project.projectId).change(action));
	}
	catch (error) {
		const input = error instanceof SourceOrganizationInputError;
		return Response.json({ error: input ? error.message : "Could not save source organization." }, { status: input ? 400 : 500 });
	}
}
