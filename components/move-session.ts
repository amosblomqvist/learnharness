/**
 * Move to project: POST /api/chats/<id>/move. The server refuses while a
 * turn, a background job or the session's extraction runs (409), and while
 * its memory update winds down (503); both clear on their own, and the
 * server's line says so — it is shown as it is.
 */

export type MoveOutcome =
	| { ok: true; moved: boolean; graphRevision: number }
	/** `status` is the HTTP status of a refusal (absent for a network failure). */
	| { ok: false; error: string; status?: number };

export async function moveSessionToProject(chatId: string, projectId: string, fetchLike: typeof fetch = fetch): Promise<MoveOutcome> {
	try {
		const res = await fetchLike(`/api/chats/${encodeURIComponent(chatId)}/move`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ projectId }),
		});
		const body = (await res.json().catch(() => ({}))) as { error?: unknown; moved?: unknown; graphRevision?: unknown };
		if (!res.ok) return { ok: false, error: typeof body.error === "string" ? body.error : `Could not move the session (${res.status}).`, status: res.status };
		return { ok: true, moved: body.moved !== false, graphRevision: typeof body.graphRevision === "number" ? body.graphRevision : 0 };
	} catch {
		return { ok: false, error: "Could not move the session — network error." };
	}
}

/** The projects a session can move to: every one but its own. */
export function moveTargets<P extends { id: string }>(projects: readonly P[], sessionProjectId: string): P[] {
	return projects.filter((p) => p.id !== sessionProjectId);
}
