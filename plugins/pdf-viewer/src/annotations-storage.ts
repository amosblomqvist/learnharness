import type { Annotation } from "@anaralabs/lector";

export interface PdfHighlightColorPreset {
	id: string;
	label: string;
	color: string;
	borderColor: string;
	swatch: string;
}

export const PDF_HIGHLIGHT_COLORS: readonly PdfHighlightColorPreset[] = [
	{
		id: "yellow",
		label: "Yellow",
		color: "rgba(250, 204, 21, 0.36)",
		borderColor: "rgba(250, 204, 21, 0.82)",
		swatch: "#facc15",
	},
	{
		id: "blue",
		label: "Blue",
		color: "rgba(37, 99, 235, 0.30)",
		borderColor: "rgba(37, 99, 235, 0.78)",
		swatch: "#2563eb",
	},
	{
		id: "green",
		label: "Green",
		color: "rgba(34, 197, 94, 0.30)",
		borderColor: "rgba(34, 197, 94, 0.78)",
		swatch: "#22c55e",
	},
	{
		id: "purple",
		label: "Purple",
		color: "rgba(168, 85, 247, 0.30)",
		borderColor: "rgba(168, 85, 247, 0.78)",
		swatch: "#a855f7",
	},
	{
		id: "orange",
		label: "Orange",
		color: "rgba(249, 115, 22, 0.32)",
		borderColor: "rgba(249, 115, 22, 0.80)",
		swatch: "#f97316",
	},
	{
		id: "red",
		label: "Red",
		color: "rgba(239, 68, 68, 0.30)",
		borderColor: "rgba(239, 68, 68, 0.78)",
		swatch: "#ef4444",
	},
];

const STORAGE_PREFIX = "lh:pdf-annotations:v1:";

export function pdfAnnotationsStorageKey(pdfPath: string): string {
	const normalized = /^[a-z]:[\\/]/i.test(pdfPath)
		? pdfPath.replace(/\\/g, "/").toLowerCase()
		: pdfPath;
	return `${STORAGE_PREFIX}${normalized}`;
}

interface StoredAnnotation {
	id: string;
	pageNumber: number;
	highlights: Annotation["highlights"];
	color: string;
	borderColor: string;
	comment?: string;
	createdAt: string;
	updatedAt: string;
	metadata?: Record<string, unknown>;
}

export function serializePdfAnnotations(annotations: readonly Annotation[]): string {
	const payload: StoredAnnotation[] = annotations.map((a) => ({
		id: a.id,
		pageNumber: a.pageNumber,
		highlights: a.highlights,
		color: a.color,
		borderColor: a.borderColor,
		...(a.comment !== undefined ? { comment: a.comment } : {}),
		createdAt: a.createdAt instanceof Date ? a.createdAt.toISOString() : String(a.createdAt),
		updatedAt: a.updatedAt instanceof Date ? a.updatedAt.toISOString() : String(a.updatedAt),
		...(a.metadata ? { metadata: a.metadata } : {}),
	}));
	return JSON.stringify(payload);
}

export function deserializePdfAnnotations(raw: string | null): Annotation[] {
	if (!raw) return [];
	try {
		const parsed = JSON.parse(raw) as unknown;
		if (!Array.isArray(parsed)) return [];
		const out: Annotation[] = [];
		for (const item of parsed) {
			if (!item || typeof item !== "object") continue;
			const rec = item as Partial<StoredAnnotation>;
			if (
				typeof rec.id !== "string" ||
				typeof rec.pageNumber !== "number" ||
				!Array.isArray(rec.highlights) ||
				typeof rec.color !== "string" ||
				typeof rec.borderColor !== "string"
			) {
				continue;
			}
			out.push({
				id: rec.id,
				pageNumber: rec.pageNumber,
				highlights: rec.highlights,
				color: rec.color,
				borderColor: rec.borderColor,
				...(typeof rec.comment === "string" ? { comment: rec.comment } : {}),
				createdAt: new Date(rec.createdAt ?? Date.now()),
				updatedAt: new Date(rec.updatedAt ?? Date.now()),
				...(rec.metadata && typeof rec.metadata === "object" ? { metadata: rec.metadata } : {}),
			});
		}
		return out;
	} catch {
		return [];
	}
}

export function loadPdfAnnotations(pdfPath: string): Annotation[] {
	if (typeof window === "undefined") return [];
	try {
		return deserializePdfAnnotations(window.localStorage.getItem(pdfAnnotationsStorageKey(pdfPath)));
	} catch {
		return [];
	}
}

export function savePdfAnnotations(pdfPath: string, annotations: readonly Annotation[]): void {
	if (typeof window === "undefined") return;
	try {
		const key = pdfAnnotationsStorageKey(pdfPath);
		if (annotations.length === 0) {
			window.localStorage.removeItem(key);
		} else {
			window.localStorage.setItem(key, serializePdfAnnotations(annotations));
		}
	} catch {
		/* ignore storage quota / privacy mode failures */
	}
}
