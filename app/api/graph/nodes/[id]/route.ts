import { deleteGraphNode } from "@/src/server";

// Removes the node even if other sessions reference it. Refused (409) while
// any extraction runs, since a running extraction could re-reference it.
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const outcome = deleteGraphNode(id);
	if (!outcome.ok) {
		return Response.json({ error: outcome.error, code: outcome.code }, { status: outcome.status });
	}
	return Response.json({ stats: outcome.stats, graphRevision: outcome.graphRevision });
}