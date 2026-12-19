import { isFormulaSheetId } from "@/src/core";
import { formulaSheetStore } from "@/src/server";

export async function GET(req: Request) {
	const url = new URL(req.url);
	if (url.searchParams.get("full") === "1") {
		return Response.json({ sheets: formulaSheetStore.listSheets() });
	}
	return Response.json({ sheets: formulaSheetStore.listSummaries() });
}

export async function DELETE(req: Request) {
	const body = (await req.json().catch(() => null)) as { ids?: unknown } | null;
	if (!body || !Array.isArray(body.ids)) {
		return Response.json({ error: "ids array is required" }, { status: 400 });
	}
	const ids = [...new Set(body.ids.filter((id): id is string => isFormulaSheetId(id)))];
	if (ids.length === 0) {
		return Response.json({ error: "No valid formula sheet ids provided" }, { status: 400 });
	}
	const deletedIds = formulaSheetStore.deleteSheets(ids);
	return Response.json({ ok: true, deletedIds, deletedCount: deletedIds.length });
}

export async function PATCH(req: Request) {
	const body = (await req.json().catch(() => null)) as { ids?: unknown; course?: unknown } | null;
	if (!body || !Array.isArray(body.ids) || typeof body.course !== "string") {
		return Response.json({ error: "ids array and course string are required" }, { status: 400 });
	}
	const ids = [...new Set(body.ids.filter((id): id is string => isFormulaSheetId(id)))];
	if (ids.length === 0) {
		return Response.json({ error: "No valid formula sheet ids provided" }, { status: 400 });
	}
	const updated = formulaSheetStore.updateSheetsCourse(ids, body.course);
	return Response.json({ ok: true, updatedCount: updated.length });
}

export async function POST(req: Request) {
	const body = (await req.json().catch(() => null)) as {
		title?: unknown;
		course?: unknown;
		markdown?: unknown;
		pages?: Array<{ dataBase64?: unknown; mimeType?: unknown; label?: unknown; sourcePage?: unknown }>;
	} | null;
	if (!body || typeof body !== "object" || typeof body.title !== "string" || !body.title.trim()) {
		return Response.json({ error: "title is required" }, { status: 400 });
	}
	try {
		let sheet = formulaSheetStore.createSheet({
			title: body.title,
			course: typeof body.course === "string" ? body.course : undefined,
			markdown: typeof body.markdown === "string" ? body.markdown : "",
		});
		if (Array.isArray(body.pages)) {
			for (const p of body.pages) {
				if (!p || typeof p.dataBase64 !== "string" || !p.dataBase64) continue;
				const bytes = Buffer.from(p.dataBase64, "base64");
				if (bytes.byteLength === 0) continue;
				const added = formulaSheetStore.addPageImage(sheet.id, {
					bytes,
					mimeType: typeof p.mimeType === "string" ? p.mimeType : "image/png",
					label: typeof p.label === "string" ? p.label : undefined,
					sourcePage: typeof p.sourcePage === "number" ? p.sourcePage : undefined,
				});
				if (added) sheet = added.sheet;
			}
		}
		return Response.json({ sheet }, { status: 201 });
	} catch (error) {
		return Response.json(
			{ error: error instanceof Error ? error.message : "Failed to create formula sheet" },
			{ status: 400 },
		);
	}
}
