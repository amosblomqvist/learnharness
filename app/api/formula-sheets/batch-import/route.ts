import type { FormulaSheet } from "@/src/core";
import { formulaSheetStore, renderFormulaPdfPages } from "@/src/server";

const MAX_IMAGE_BYTES = 16 * 1024 * 1024;

function titleFromFilename(filename: string): string {
	return filename.replace(/\.[^.]+$/, "").trim() || "Exam Formula Sheet";
}

export interface BatchImportResultItem {
	filename: string;
	sheetId?: string;
	sheetTitle?: string;
	addedPages: number;
	totalPages?: number;
	selectedPages?: number[];
	detectionReason?: string;
	error?: string;
}

/**
 * Batch import multiple exam PDFs and/or screenshots at once with automatic
 * formula-sheet page detection.
 */
export async function POST(req: Request) {
	const contentType = req.headers.get("content-type") ?? "";
	if (!contentType.includes("multipart/form-data")) {
		return Response.json({ error: "Expected multipart/form-data upload" }, { status: 400 });
	}

	try {
		const form = await req.formData();
		const mode = String(form.get("mode") ?? "per-file") === "merge" ? "merge" : "per-file";
		const pageSpec = String(form.get("pageSpec") ?? "");
		const mergedTitle = String(form.get("title") ?? "").trim();
		const course = String(form.get("course") ?? "").trim();
		const files = form.getAll("files").filter((v): v is File => v instanceof File);

		if (files.length === 0) {
			return Response.json({ error: "Please select at least one PDF or image file." }, { status: 400 });
		}

		const createdSheets: FormulaSheet[] = [];
		const results: BatchImportResultItem[] = [];

		if (mode === "merge") {
			let sheet = formulaSheetStore.createSheet({
				title: mergedTitle || (files.length === 1 ? titleFromFilename(files[0]!.name) : `${titleFromFilename(files[0]!.name)} (+${files.length - 1} more)`),
				course: course || undefined,
				markdown: "",
			});

			for (const file of files) {
				const bytes = new Uint8Array(await file.arrayBuffer());
				const isPdf = file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
				if (isPdf) {
					try {
						const rendered = await renderFormulaPdfPages(bytes, pageSpec, req.signal);
						let added = 0;
						for (const p of rendered.pages) {
							const res = formulaSheetStore.addPageImage(sheet.id, {
								bytes: p.png,
								mimeType: "image/png",
								label: `${file.name} · P.${p.page}`,
								sourcePage: p.page,
							});
							if (res) {
								sheet = res.sheet;
								added++;
							}
						}
						results.push({
							filename: file.name,
							sheetId: sheet.id,
							sheetTitle: sheet.title,
							addedPages: added,
							totalPages: rendered.totalPages,
							selectedPages: rendered.selectedPages,
							detectionReason: rendered.detectionReason,
						});
					} catch (e) {
						results.push({
							filename: file.name,
							sheetId: sheet.id,
							addedPages: 0,
							error: e instanceof Error ? e.message : "Failed to parse PDF",
						});
					}
				} else {
					if (bytes.byteLength === 0 || bytes.byteLength > MAX_IMAGE_BYTES) {
						results.push({ filename: file.name, addedPages: 0, error: "Image empty or exceeds 16 MiB" });
						continue;
					}
					const res = formulaSheetStore.addPageImage(sheet.id, {
						bytes,
						mimeType: file.type || "image/png",
						label: file.name || undefined,
					});
					if (res) {
						sheet = res.sheet;
						results.push({ filename: file.name, sheetId: sheet.id, sheetTitle: sheet.title, addedPages: 1 });
					}
				}
			}

			if (sheet.pages.length === 0) {
				formulaSheetStore.deleteSheet(sheet.id);
				return Response.json({ error: "No valid formula pages could be imported.", results }, { status: 400 });
			}
			createdSheets.push(sheet);
			return Response.json({ sheets: createdSheets, results }, { status: 201 });
		}

		let imageGroupSheet: FormulaSheet | null = null;
		for (const file of files) {
			const bytes = new Uint8Array(await file.arrayBuffer());
			const isPdf = file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
			if (isPdf) {
				try {
					const rendered = await renderFormulaPdfPages(bytes, pageSpec, req.signal);
					if (rendered.pages.length === 0) {
						results.push({
							filename: file.name,
							addedPages: 0,
							totalPages: rendered.totalPages,
							selectedPages: [],
							detectionReason: `${rendered.detectionReason} (skipped)`,
						});
						continue;
					}
					let sheet = formulaSheetStore.createSheet({
						title: titleFromFilename(file.name),
						course: course || undefined,
						markdown: "",
					});
					let added = 0;
					for (const p of rendered.pages) {
						const res = formulaSheetStore.addPageImage(sheet.id, {
							bytes: p.png,
							mimeType: "image/png",
							label: `${file.name} · P.${p.page}`,
							sourcePage: p.page,
						});
						if (res) {
							sheet = res.sheet;
							added++;
						}
					}
					createdSheets.push(sheet);
					results.push({
						filename: file.name,
						sheetId: sheet.id,
						sheetTitle: sheet.title,
						addedPages: added,
						totalPages: rendered.totalPages,
						selectedPages: rendered.selectedPages,
						detectionReason: rendered.detectionReason,
					});
				} catch (e) {
					results.push({
						filename: file.name,
						addedPages: 0,
						error: e instanceof Error ? e.message : "Failed to parse PDF",
					});
				}
			} else {
				if (bytes.byteLength === 0 || bytes.byteLength > MAX_IMAGE_BYTES) {
					results.push({ filename: file.name, addedPages: 0, error: "Image empty or exceeds 16 MiB" });
					continue;
				}
				if (!imageGroupSheet) {
					imageGroupSheet = formulaSheetStore.createSheet({
						title: titleFromFilename(file.name),
						course: course || undefined,
						markdown: "",
					});
				}
				const res = formulaSheetStore.addPageImage(imageGroupSheet.id, {
					bytes,
					mimeType: file.type || "image/png",
					label: file.name || undefined,
				});
				if (res) {
					imageGroupSheet = res.sheet;
					results.push({
						filename: file.name,
						sheetId: imageGroupSheet.id,
						sheetTitle: imageGroupSheet.title,
						addedPages: 1,
					});
				}
			}
		}
		if (imageGroupSheet) createdSheets.push(imageGroupSheet);

		if (createdSheets.length === 0) {
			return Response.json(
				{ error: results.map((r) => `${r.filename}: ${r.error ?? "import failed"}`).join("; "), results },
				{ status: 400 },
			);
		}
		return Response.json({ sheets: createdSheets, results }, { status: 201 });
	} catch (error) {
		return Response.json(
			{ error: error instanceof Error ? error.message : "Batch import failed" },
			{ status: 400 },
		);
	}
}
