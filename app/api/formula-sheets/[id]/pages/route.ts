import { formulaSheetStore, renderFormulaPdfPages } from "@/src/server";

const MAX_IMAGE_BYTES = 16 * 1024 * 1024;

export interface ImportedFileSummary {
	filename: string;
	kind: "pdf" | "image";
	addedCount: number;
	totalPages?: number;
	selectedPages?: number[];
	detectionReason?: string;
	error?: string;
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const existing = formulaSheetStore.getSheet(id);
	if (!existing) return Response.json({ error: "Not found" }, { status: 404 });

	const contentType = req.headers.get("content-type") ?? "";
	try {
		let sheet = existing;
		let totalPdfPages: number | undefined;
		let addedCount = 0;
		const results: ImportedFileSummary[] = [];

		if (contentType.includes("multipart/form-data")) {
			const form = await req.formData();
			const pageSpec = String(form.get("pageSpec") ?? "");
			const files = form.getAll("files").filter((v): v is File => v instanceof File);
			if (files.length === 0) {
				const single = form.get("file");
				if (single instanceof File) files.push(single);
			}
			if (files.length === 0) {
				return Response.json({ error: "No image or PDF file uploaded." }, { status: 400 });
			}

			for (const file of files) {
				const bytes = new Uint8Array(await file.arrayBuffer());
				const isPdf = file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
				if (isPdf) {
					try {
						const rendered = await renderFormulaPdfPages(bytes, pageSpec, req.signal);
						totalPdfPages = rendered.totalPages;
						let fileAdded = 0;
						for (const p of rendered.pages) {
							const res = formulaSheetStore.addPageImage(id, {
								bytes: p.png,
								mimeType: "image/png",
								label: `${file.name} · P.${p.page}`,
								sourcePage: p.page,
							});
							if (res) {
								sheet = res.sheet;
								addedCount++;
								fileAdded++;
							}
						}
						results.push({
							filename: file.name,
							kind: "pdf",
							addedCount: fileAdded,
							totalPages: rendered.totalPages,
							selectedPages: rendered.selectedPages,
							detectionReason: rendered.detectionReason,
						});
					} catch (fileErr) {
						results.push({
							filename: file.name,
							kind: "pdf",
							addedCount: 0,
							error: fileErr instanceof Error ? fileErr.message : "Failed to parse PDF",
						});
					}
				} else {
					if (bytes.byteLength === 0 || bytes.byteLength > MAX_IMAGE_BYTES) {
						results.push({
							filename: file.name,
							kind: "image",
							addedCount: 0,
							error: `Image "${file.name}" is empty or exceeds 16 MiB.`,
						});
						continue;
					}
					const res = formulaSheetStore.addPageImage(id, {
						bytes,
						mimeType: file.type || "image/png",
						label: file.name || undefined,
					});
					if (res) {
						sheet = res.sheet;
						addedCount++;
						results.push({
							filename: file.name,
							kind: "image",
							addedCount: 1,
						});
					}
				}
			}
		} else {
			const body = (await req.json().catch(() => null)) as {
				images?: Array<{ dataBase64?: unknown; mimeType?: unknown; label?: unknown; sourcePage?: unknown }>;
				pdfBase64?: unknown;
				pdfName?: unknown;
				pageSpec?: unknown;
			} | null;
			if (!body || typeof body !== "object") {
				return Response.json({ error: "Invalid request body" }, { status: 400 });
			}
			if (typeof body.pdfBase64 === "string" && body.pdfBase64) {
				const pdfBytes = new Uint8Array(Buffer.from(body.pdfBase64, "base64"));
				const rendered = await renderFormulaPdfPages(pdfBytes, typeof body.pageSpec === "string" ? body.pageSpec : "", req.signal);
				totalPdfPages = rendered.totalPages;
				const pdfLabel = typeof body.pdfName === "string" && body.pdfName.trim() ? body.pdfName.trim() : "PDF";
				let fileAdded = 0;
				for (const p of rendered.pages) {
					const res = formulaSheetStore.addPageImage(id, {
						bytes: p.png,
						mimeType: "image/png",
						label: `${pdfLabel} · P.${p.page}`,
						sourcePage: p.page,
					});
					if (res) {
						sheet = res.sheet;
						addedCount++;
						fileAdded++;
					}
				}
				results.push({
					filename: pdfLabel,
					kind: "pdf",
					addedCount: fileAdded,
					totalPages: rendered.totalPages,
					selectedPages: rendered.selectedPages,
					detectionReason: rendered.detectionReason,
				});
			}
			if (Array.isArray(body.images)) {
				for (const img of body.images) {
					if (!img || typeof img.dataBase64 !== "string" || !img.dataBase64) continue;
					const bytes = Buffer.from(img.dataBase64, "base64");
					if (bytes.byteLength === 0 || bytes.byteLength > MAX_IMAGE_BYTES) continue;
					const res = formulaSheetStore.addPageImage(id, {
						bytes,
						mimeType: typeof img.mimeType === "string" ? img.mimeType : "image/png",
						label: typeof img.label === "string" ? img.label : undefined,
						sourcePage: typeof img.sourcePage === "number" ? img.sourcePage : undefined,
					});
					if (res) {
						sheet = res.sheet;
						addedCount++;
					}
				}
			}
		}

		if (addedCount === 0 && results.length > 0 && results.every((r) => r.error)) {
			return Response.json({ error: results.map((r) => `${r.filename}: ${r.error}`).join("; "), results }, { status: 400 });
		}

		return Response.json({ sheet, addedCount, results, ...(totalPdfPages ? { totalPdfPages } : {}) });
	} catch (error) {
		return Response.json(
			{ error: error instanceof Error ? error.message : "Failed to import formula pages" },
			{ status: 400 },
		);
	}
}
