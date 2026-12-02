/**
 * /api/memory — the learner's personal memory, as Settings → Memory reads
 * it, in one project's view: the shared Profile and that project's topics.
 *
 *   GET    ?projectId= → 200 MemoryView: the Profile and the project's topic
 *            rows (no entries), the whole memory's size against the limits,
 *            and what the memory agents have spent.
 *   DELETE { projectId } → 200 MemoryView after deleting the project's
 *            topics and their entries. The Profile stays.
 *
 * An absent projectId means the current project; one that is not a
 * registered project is a 404 (as on the graph routes). DELETE takes no body, or a JSON object: anything else is a
 * 400 rather than a clear of the current project. A memory file this build
 * cannot read answers 500 with the reason; it is never treated as empty.
 */

import { memoryView, removeProjectMemory, requestedMemoryProject } from "@/src/server";

export const dynamic = "force-dynamic";

const unreadable = (err: unknown) =>
	Response.json({ error: err instanceof Error ? err.message : "Could not read memory." }, { status: 500 });
const badProject = () => Response.json({ error: "No such project" }, { status: 404 });

export async function GET(req: Request) {
	const projectId = requestedMemoryProject(new URL(req.url).searchParams.get("projectId"));
	if (projectId === null) return badProject();
	try {
		return Response.json(memoryView(projectId));
	} catch (err) {
		return unreadable(err);
	}
}

/** A DELETE body: {} when there is none, the object when it is one, null
 *  for anything else (unparseable, an array, a bare value). */
async function deleteBody(req: Request): Promise<{ projectId?: unknown } | null> {
	const raw = await req.text().catch(() => null);
	if (raw === null) return null;
	if (!raw.trim()) return {};
	try {
		const body: unknown = JSON.parse(raw);
		return typeof body === "object" && body !== null && !Array.isArray(body) ? body : null;
	} catch {
		return null;
	}
}

export async function DELETE(req: Request) {
	// This request deletes: a body it cannot read is refused, never taken
	// for "no project named" (which would clear the current project).
	const body = await deleteBody(req);
	if (body === null) return Response.json({ error: "The body must be a JSON object or empty." }, { status: 400 });
	const projectId = requestedMemoryProject(body.projectId);
	if (projectId === null) return badProject();
	try {
		removeProjectMemory(projectId);
		return Response.json(memoryView(projectId));
	} catch (err) {
		return unreadable(err);
	}
}
