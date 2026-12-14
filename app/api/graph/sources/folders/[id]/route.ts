import { deleteFolderWithSessions, readOrganizationAction, serverLocale, serverTranslateFor, SourceDeletionError, SourceOrganizationInputError } from "@/src/server";
import { emit, type ChatDeleteMode } from "@/src/core";

export const dynamic = "force-dynamic";

/**
 * DELETE /api/graph/sources/folders/[id]?mode=preserve|purge —
 * the sidebar's folder Delete: the folder, its subfolders and every session
 * inside; imported notes inside move to the folder's parent. The mode is
 * required, as is the scope the user reviewed (JSON body). A stale scope
 * returns 409 and requires a fresh confirmation; no records are deleted.
 */
export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
	const t = serverTranslateFor(serverLocale());
	const { id } = await params;
	const mode = new URL(request.url).searchParams.get("mode") as ChatDeleteMode;
	try { return Response.json({ ok: true, ...(await deleteFolderWithSessions(id, mode, await readOrganizationAction(request, t), t)) }); }
	catch (error) {
		if (error instanceof SourceDeletionError) return Response.json({ error: error.message, code: error.code, ...(error.report ? { report: error.report } : {}) }, { status: error.status });
		if (error instanceof SourceOrganizationInputError) return Response.json({ error: error.message, code: "bad_folder_scope" }, { status: 400 });
		return Response.json({ error: t("sourceDeletionErrors.folderDeleteFallback"), code: "error" }, { status: 500 });
	} finally {
		emit("sources-changed", {}); emit("chats-changed", {}); emit("activity-changed", {});
	}
}
