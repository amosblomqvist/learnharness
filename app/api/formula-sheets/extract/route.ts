import fs from "node:fs";
import { extractFormulaMarkdownFromImages, formulaSheetStore } from "@/src/server";

export async function POST(req: Request) {
	const body = (await req.json().catch(() => null)) as {
		sheetId?: unknown;
		pageIds?: unknown;
		courseHint?: unknown;
		images?: Array<{ dataBase64?: unknown; mimeType?: unknown; label?: unknown }>;
	} | null;
	if (!body || typeof body !== "object") {
		return Response.json({ error: "Invalid JSON body" }, { status: 400 });
	}

	try {
		const images: Array<{ dataBase64: string; mimeType: string; label?: string }> = [];
		let courseHint = typeof body.courseHint === "string" ? body.courseHint : undefined;

		if (typeof body.sheetId === "string" && body.sheetId) {
			const sheet = formulaSheetStore.getSheet(body.sheetId);
			if (!sheet) return Response.json({ error: "Formula sheet not found" }, { status: 404 });
			if (!courseHint) courseHint = sheet.course || sheet.title;
			const filterIds = Array.isArray(body.pageIds)
				? new Set(body.pageIds.filter((v): v is string => typeof v === "string"))
				: null;
			for (const page of sheet.pages) {
				if (filterIds && !filterIds.has(page.id)) continue;
				const found = formulaSheetStore.getPageImage(sheet.id, page.id);
				if (!found) continue;
				const bytes = fs.readFileSync(found.filePath);
				images.push({
					dataBase64: bytes.toString("base64"),
					mimeType: found.page.mimeType,
					label: page.label,
				});
			}
		} else if (Array.isArray(body.images)) {
			for (const img of body.images) {
				if (!img || typeof img.dataBase64 !== "string" || !img.dataBase64) continue;
				images.push({
					dataBase64: img.dataBase64,
					mimeType: typeof img.mimeType === "string" ? img.mimeType : "image/png",
					label: typeof img.label === "string" ? img.label : undefined,
				});
			}
		}

		if (images.length === 0) {
			return Response.json({ error: "This sheet has no original page images yet. Upload a PDF or screenshot first." }, { status: 400 });
		}

		const result = await extractFormulaMarkdownFromImages({
			images,
			courseHint,
			signal: req.signal,
		});
		return Response.json(result);
	} catch (error) {
		return Response.json(
			{ error: error instanceof Error ? error.message : "Formula extraction failed" },
			{ status: 500 },
		);
	}
}
