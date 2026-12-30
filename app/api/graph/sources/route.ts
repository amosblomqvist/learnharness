import { deleteSources, FolderDeletionPendingError, readOrganizationAction, serverLocale, serverTranslateFor, sourceDirectory, SourceDeletionError, SourceOrganizationInputError } from "@/src/server";
import { emit } from "@/src/core";

export const dynamic = "force-dynamic";

export async function GET() {
	try { return Response.json(sourceDirectory.read()); }
	catch { return Response.json({ error: "Could not read source organization." }, { status: 500 }); }
}

export async function DELETE(request: Request) {
	const t = serverTranslateFor(serverLocale());
	try { return Response.json(await deleteSources(await readOrganizationAction(request, t), t)); }
	catch (error) {
		if (error instanceof SourceDeletionError) return Response.json({ error: error.message, code: error.code, ...(error.report ? { report: error.report } : {}) }, { status: error.status });
		if (error instanceof SourceOrganizationInputError) return Response.json({ error: error.message }, { status: 400 });
		return Response.json({ error: t("sourceDeletionErrors.sourceDeleteFallback") }, { status: 500 });
	} finally {
		emit("sources-changed", {}); emit("chats-changed", {}); emit("activity-changed", {});
	}
}

export async function POST(request: Request) {
	const t = serverTranslateFor(serverLocale());
	try { return Response.json(sourceDirectory.change(await readOrganizationAction(request, t), t)); }
	catch (error) {
		if (error instanceof FolderDeletionPendingError) return Response.json({ error: error.message, code: error.code }, { status: error.status });
		const input = error instanceof SourceOrganizationInputError;
		return Response.json({ error: input ? error.message : t("sourceOrganizationErrors.saveFailedOrg") }, { status: input ? 400 : 500 });
	}
}
