import type { TextSelector } from "./citations.ts";

export type VisualRenderer = "svg" | "html" | "matplotlib" | "manim";
export interface VisualOutput {
	renderer: VisualRenderer;
	format: "svg" | "html" | "png" | "mp4";
	/** UTF-8 for SVG/HTML; base64 for PNG/MP4. */
	content: string;
	source: string;
}
export interface SelectionVisual {
	version: 1;
	id: string;
	chatId: string;
	messageId: string;
	selector: TextSelector;
	/** Exact description of a validated tutor-authored suggestion tag. */
	suggestion?: string;
	createdAt: string;
	status: "running" | "complete" | "error" | "cancelled";
	open: boolean;
	activity: string;
	error?: string;
	model?: string;
	usage?: { input: number; output: number; cacheRead: number; cacheWrite: number; cost: number };
	output?: VisualOutput;
}
export type SelectionVisualSummary = Omit<SelectionVisual, "output"> & { format?: VisualOutput["format"]; renderer?: VisualRenderer };
export function summarizeSelectionVisual({ output, ...record }: SelectionVisual): SelectionVisualSummary {
	return { ...record, ...(output ? { format: output.format, renderer: output.renderer } : {}) };
}
export const visualIdValid = (value: unknown): value is string => typeof value === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(value);
export function parseVisualSelection(value: unknown): { messageId: string; selector: TextSelector } {
	const raw = value as { messageId?: unknown; selector?: Partial<TextSelector> } | null;
	const s = raw?.selector;
	if (!visualIdValid(raw?.messageId) || !s || typeof s.text !== "string" || !s.text.trim() || s.text.length > 8000 ||
		typeof s.prefix !== "string" || s.prefix.length > 128 || typeof s.suffix !== "string" || s.suffix.length > 128 ||
		!Number.isSafeInteger(s.start) || !Number.isSafeInteger(s.end) || s.start! < 0 || s.end! <= s.start!) throw new Error("Select up to 8,000 characters of settled tutor text.");
	return { messageId: raw.messageId, selector: { text: s.text, start: s.start!, end: s.end!, prefix: s.prefix, suffix: s.suffix } };
}
