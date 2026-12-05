/**
 * Inline widgets — the spec boundary and the widget identity. Pure and shared
 * by server and client (record shapes: contracts/chat.ts).
 */
import { z } from "zod";
import type { WidgetId } from "./contracts/chat.ts";

/** Size and count limits, enforced where data enters (UTF-8 bytes). */
export const MAX_WIDGET_SPEC_BYTES = 16 * 1024;
export const MAX_WIDGET_HTML_BYTES = 512 * 1024;
/** Longest error string stored or sent to the builder. */
export const MAX_WIDGET_ERROR_LENGTH = 2000;
/** Widget fences built per assistant message; later ones fail. */
export const MAX_WIDGETS_PER_MESSAGE = 6;
/** Learner retries per widget. */
export const MAX_WIDGET_RETRIES = 5;

export function utf8Bytes(text: string): number {
	return new TextEncoder().encode(text).length;
}

/** The JSON inside a ```widget-spec fence. Unknown keys are dropped. */
const widgetSpecSchema = z.object({
	title: z.string().trim().min(1),
	description: z.string().trim().min(1),
	type: z.enum(["graph_stepper", "diagram", "chart", "simulation", "other"]).optional(),
	steps: z.array(z.object({ title: z.string(), explanation: z.string().optional(), state: z.unknown().optional() })).optional(),
	controls: z.array(z.string()).optional(),
	interactions: z.array(z.string()).optional(),
});

export type WidgetSpec = z.infer<typeof widgetSpecSchema>;

export type WidgetSpecResult = { ok: true; spec: WidgetSpec } | { ok: false; error: string };

export function parseWidgetSpec(text: string): WidgetSpecResult {
	if (utf8Bytes(text) > MAX_WIDGET_SPEC_BYTES) return { ok: false, error: `Widget spec is larger than ${MAX_WIDGET_SPEC_BYTES / 1024} KB` };
	let json: unknown;
	try {
		json = JSON.parse(text);
	} catch (error) {
		return { ok: false, error: `Invalid JSON: ${error instanceof Error ? error.message : String(error)}` };
	}
	const parsed = widgetSpecSchema.safeParse(json);
	if (parsed.success) return { ok: true, spec: parsed.data };
	const issues = parsed.error.issues.map((issue) => `${issue.path.join(".") || "spec"}: ${issue.message}`);
	return { ok: false, error: `Invalid widget spec: ${issues.join("; ")}` };
}

export function isWidgetId(value: string): value is WidgetId {
	return /^[a-f0-9]{64}$/.test(value);
}

/** Stable identity of one widget fence, equal on server and client, during
 * the stream and after persist. `messageTimestamp` is the assistant message's
 * pi `timestamp`: streaming messages have no record id yet (persistTurn stamps
 * it later). `index` is the message-wide ordinal of messageWidgetFences.
 * Needs WebCrypto (Node, or a browser secure context such as localhost). */
export async function widgetId(source: { chatId: string; messageTimestamp: number; index: number; specText: string }): Promise<WidgetId> {
	const input = [source.chatId, source.messageTimestamp, source.index, source.specText.trim()].join("\u0000");
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
	const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
	if (!isWidgetId(hex)) throw new Error("SHA-256 produced an unexpected digest");
	return hex;
}
