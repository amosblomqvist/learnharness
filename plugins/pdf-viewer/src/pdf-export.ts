import type { Annotation } from "@anaralabs/lector";
import { PDFDocument, PDFName, PDFString, rgb } from "pdf-lib";
import { PDF_HIGHLIGHT_COLORS } from "./annotations-storage.ts";

function parseColorRgb(color: string, fallbackHex: string): [number, number, number] {
	const rgba = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(color);
	if (rgba) {
		return [
			Math.min(255, Number(rgba[1])) / 255,
			Math.min(255, Number(rgba[2])) / 255,
			Math.min(255, Number(rgba[3])) / 255,
		];
	}
	const hex = /^#?([0-9a-f]{6})$/i.exec(color.trim()) ?? /^#?([0-9a-f]{6})$/i.exec(fallbackHex.trim());
	if (hex) {
		const raw = hex[1]!;
		return [
			Number.parseInt(raw.slice(0, 2), 16) / 255,
			Number.parseInt(raw.slice(2, 4), 16) / 255,
			Number.parseInt(raw.slice(4, 6), 16) / 255,
		];
	}
	return [250 / 255, 204 / 255, 21 / 255];
}

function swatchHexFor(annotation: Annotation): string {
	const colorId = annotation.metadata?.colorId;
	const preset =
		(typeof colorId === "string" ? PDF_HIGHLIGHT_COLORS.find((c) => c.id === colorId) : undefined) ??
		PDF_HIGHLIGHT_COLORS.find((c) => c.color === annotation.color);
	return preset?.swatch ?? "#facc15";
}

/**
 * Embeds Lector highlight rectangles and study-note comments into a copy of
 * the PDF bytes as standard PDF Highlight annotations + visual overlays so
 * every viewer (Chrome, Edge, Preview, Acrobat) renders both highlights and notes.
 */
export async function buildAnnotatedPdfBytes(
	bytes: Uint8Array,
	annotations: readonly Annotation[],
): Promise<Uint8Array> {
	if (annotations.length === 0) return bytes.slice();

	const pdfDoc = await PDFDocument.load(bytes, { ignoreEncryption: true });
	const pages = pdfDoc.getPages();

	for (const annotation of annotations) {
		const [r, g, b] = parseColorRgb(annotation.color, swatchHexFor(annotation));
		const comment = annotation.comment?.trim() ?? "";

		// Group highlight rects by 1-based page number
		const byPage = new Map<number, Annotation["highlights"]>();
		for (const rect of annotation.highlights) {
			const pageNum = rect.pageNumber || annotation.pageNumber;
			const list = byPage.get(pageNum) ?? [];
			list.push(rect);
			byPage.set(pageNum, list);
		}

		for (const [pageNumber, rects] of byPage.entries()) {
			const page = pages[pageNumber - 1];
			if (!page || rects.length === 0) continue;
			const { height: pageHeight } = page.getSize();

			let minX = Number.POSITIVE_INFINITY;
			let minY = Number.POSITIVE_INFINITY;
			let maxX = Number.NEGATIVE_INFINITY;
			let maxY = Number.NEGATIVE_INFINITY;
			const quadPoints: number[] = [];

			for (const rect of rects) {
				// Lector rects are stored in unscaled PDF points from top-left origin.
				const x1 = rect.left;
				const x2 = rect.left + rect.width;
				const y2 = pageHeight - rect.top;
				const y1 = y2 - rect.height;

				minX = Math.min(minX, x1);
				minY = Math.min(minY, y1);
				maxX = Math.max(maxX, x2);
				maxY = Math.max(maxY, y2);

				// Visual translucent highlight overlay so every reader displays it consistently
				page.drawRectangle({
					x: x1,
					y: y1,
					width: rect.width,
					height: rect.height,
					color: rgb(r, g, b),
					opacity: 0.32,
				});

				// PDF QuadPoints order: top-left, top-right, bottom-left, bottom-right
				quadPoints.push(x1, y2, x2, y2, x1, y1, x2, y1);
			}

			// Attach standard PDF /Highlight annotation (carrying comment text if present)
			if (Number.isFinite(minX) && Number.isFinite(minY)) {
				const annotRef = pdfDoc.context.register(
					pdfDoc.context.obj({
						Type: PDFName.of("Annot"),
						Subtype: PDFName.of("Highlight"),
						Rect: [minX, minY, maxX, maxY],
						QuadPoints: quadPoints,
						C: [r, g, b],
						CA: 0.35,
						F: 4, // Print flag
						...(comment ? { Contents: PDFString.of(comment) } : {}),
					}),
				);
				page.node.addAnnot(annotRef);
			}
		}
	}

	return pdfDoc.save();
}

export function triggerPdfDownload(bytes: Uint8Array, fileName: string) {
	const safeCopy = new Uint8Array(bytes.byteLength);
	safeCopy.set(bytes);
	const blob = new Blob([safeCopy], { type: "application/pdf" });
	const url = URL.createObjectURL(blob);
	const link = document.createElement("a");
	link.href = url;
	link.download = fileName;
	document.body.appendChild(link);
	link.click();
	link.remove();
	window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function annotatedFileName(fileName: string): string {
	return /\.pdf$/i.test(fileName)
		? fileName.replace(/\.pdf$/i, " (annotated).pdf")
		: `${fileName} (annotated).pdf`;
}
