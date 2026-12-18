import { formulaSheetStore } from "@/src/server";

export async function GET(req: Request) {
	const url = new URL(req.url);
	if (url.searchParams.get("full") === "1") {
		return Response.json({ sheets: formulaSheetStore.listSheets() });
	}
	return Response.json({ sheets: formulaSheetStore.listSummaries() });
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
