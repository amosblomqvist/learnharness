import type { ImageSnapshot, ShowImageDetails } from "./contracts/chat.ts";
import type { SubagentArtifactData, VisualResult } from "./contracts/jobs.ts";
import type { LhViewMessage } from "./view.ts";

export type SessionFigure =
	| {
			id: string;
			index: number;
			kind: "visual";
			label: string;
			svg: string;
			messageId?: string;
			snapshotId?: string;
			inverted: boolean;
			invertible: boolean;
	  }
	| {
			id: string;
			index: number;
			kind: "image";
			label: string;
			snapshotId: string;
			mimeType: "image/png" | "image/jpeg";
			path: string;
			width: number;
			height: number;
	  }
	| {
			id: string;
			index: number;
			kind: "mermaid";
			label: string;
			chart: string;
	  }
	| {
			id: string;
			index: number;
			kind: "learner-image";
			label: string;
			data: string;
			mimeType: string;
	  };

type UnindexedSessionFigure =
	| Omit<Extract<SessionFigure, { kind: "visual" }>, "index">
	| Omit<Extract<SessionFigure, { kind: "image" }>, "index">
	| Omit<Extract<SessionFigure, { kind: "mermaid" }>, "index">
	| Omit<Extract<SessionFigure, { kind: "learner-image" }>, "index">;

const MAX_LABEL_CHARS = 48;
const SHA256_RE = /^[a-f0-9]{64}$/;
const MERMAID_FENCE_RE = /```mermaid[ \t]*\r?\n([\s\S]*?)```/g;
const SVG_TITLE_RE = /<title\b[^>]*>([\s\S]*?)<\/title>/i;
const FIGURE_REF_RE = /\b(?:figure|fig\.?|gambar|diagram)\s*#?\s*(\d+)\b/i;

function truncateLabel(raw: string): string {
	const normalized = raw.replace(/\s+/g, " ").trim();
	if (normalized.length <= MAX_LABEL_CHARS) return normalized;
	return `${normalized.slice(0, MAX_LABEL_CHARS - 1).trimEnd()}…`;
}

function baseName(filePath: string): string {
	return filePath.split(/[\\/]/).pop() || "Figure";
}

function visualLabel(result: VisualResult): string {
	if (result.image?.path) {
		const name = truncateLabel(baseName(result.image.path));
		return result.image.page !== undefined ? `${name} · p.${result.image.page}` : name;
	}
	const titleMatch = SVG_TITLE_RE.exec(result.svg);
	const title = titleMatch?.[1] ? truncateLabel(titleMatch[1]) : "";
	return title || "Figure";
}

function isShowImageDetails(value: unknown): value is ShowImageDetails {
	const v = value as Partial<ShowImageDetails> | null | undefined;
	return (
		typeof v?.snapshotId === "string" &&
		SHA256_RE.test(v.snapshotId) &&
		(v.mimeType === "image/png" || v.mimeType === "image/jpeg") &&
		typeof v.path === "string" &&
		typeof v.width === "number" &&
		Number.isFinite(v.width) &&
		v.width > 0 &&
		typeof v.height === "number" &&
		Number.isFinite(v.height) &&
		v.height > 0
	);
}

/** Extract all displayable figures, diagrams, and images from a projected transcript. */
export function extractSessionFigures(messages: readonly LhViewMessage[]): SessionFigure[] {
	const collected: UnindexedSessionFigure[] = [];

	messages.forEach((message, mi) => {
		const msgKey = message.id || String(mi);
		message.parts.forEach((part, pi) => {
			if (part.type === "data-subagent-artifact") {
				const data = part.data as SubagentArtifactData | undefined;
				if (data?.kind !== "visual") return;
				const result = data.result as VisualResult | undefined;
				if (!result || typeof result.svg !== "string" || result.svg.trim().length === 0) return;
				const invertible = result.image === undefined;
				const inverted = invertible && Boolean(data.ui?.inverted);
				collected.push({
					id: `visual:${msgKey}:${pi}`,
					kind: "visual",
					label: visualLabel(result),
					svg: result.svg,
					...(message.id ? { messageId: message.id } : {}),
					...(result.image?.snapshotId ? { snapshotId: result.image.snapshotId } : {}),
					invertible,
					inverted,
				});
				return;
			}

			if (part.type === "tool-show_image" && part.state === "output-available") {
				if (!isShowImageDetails(part.output)) return;
				const output = part.output;
				const caption = typeof output.caption === "string" ? truncateLabel(output.caption) : "";
				collected.push({
					id: `image:${part.toolCallId || `${msgKey}:${pi}`}`,
					kind: "image",
					label: caption || truncateLabel(baseName(output.path)),
					snapshotId: output.snapshotId,
					mimeType: output.mimeType,
					path: output.path,
					width: output.width,
					height: output.height,
				});
				return;
			}

			if (message.role === "assistant" && part.type === "text" && typeof part.text === "string") {
				MERMAID_FENCE_RE.lastIndex = 0;
				let match: RegExpExecArray | null;
				let blockIdx = 0;
				while ((match = MERMAID_FENCE_RE.exec(part.text)) !== null) {
					const chart = (match[1] ?? "").trim();
					if (!chart) continue;
					collected.push({
						id: `mermaid:${msgKey}:${pi}:${blockIdx++}`,
						kind: "mermaid",
						label: "Diagram",
						chart,
					});
				}
				return;
			}

			if (message.role === "user" && part.type === "image") {
				if (
					typeof part.data !== "string" ||
					part.data.length === 0 ||
					typeof part.mimeType !== "string" ||
					!part.mimeType.startsWith("image/")
				) {
					return;
				}
				collected.push({
					id: `learner-image:${msgKey}:${pi}`,
					kind: "learner-image",
					label: "Uploaded image",
					data: part.data,
					mimeType: part.mimeType,
				});
			}
		});
	});

	return collected.map((figure, i) => ({ ...figure, index: i + 1 }));
}

/** Resolve an explicit 1-based figure reference in a question (e.g. "Figure 1", "Gambar 2"). */
export function referencedFigureForQuestion(
	figures: readonly SessionFigure[],
	questionText?: string,
	details?: string,
): SessionFigure | null {
	if (figures.length === 0) return null;
	const combined = `${questionText ?? ""}\n${details ?? ""}`;
	const match = FIGURE_REF_RE.exec(combined);
	if (!match?.[1]) return null;
	const num = Number.parseInt(match[1], 10);
	if (!Number.isInteger(num) || num < 1 || num > figures.length) return null;
	return figures[num - 1] ?? null;
}

/** Pick the active figure: explicit manual pin, else question reference, else latest. */
export function resolveSessionFigureSelection(
	figures: readonly SessionFigure[],
	opts: { manualId: string | null; referencedId: string | null },
): SessionFigure | null {
	if (figures.length === 0) return null;
	if (opts.manualId) {
		const manual = figures.find((f) => f.id === opts.manualId);
		if (manual) return manual;
	}
	if (opts.referencedId) {
		const referenced = figures.find((f) => f.id === opts.referencedId);
		if (referenced) return referenced;
	}
	return figures[figures.length - 1] ?? null;
}

/** Wrap a stored raster image as a standalone SVG document for the fullscreen viewer. */
export function imageSvgDocument(image: ImageSnapshot): string {
	const { width, height } = image;
	return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><image href="data:${image.mimeType};base64,${image.data}" width="${width}" height="${height}"/></svg>`;
}

/** Cycle forward or backward through extracted session figures. */
export function stepSessionFigureId(
	figures: readonly SessionFigure[],
	currentId: string | null,
	delta: -1 | 1,
): string | null {
	if (figures.length === 0) return null;
	const idx = currentId ? figures.findIndex((f) => f.id === currentId) : -1;
	const nextIdx =
		idx === -1
			? delta > 0
				? 0
				: figures.length - 1
			: (idx + delta + figures.length) % figures.length;
	return figures[nextIdx]?.id ?? null;
}
