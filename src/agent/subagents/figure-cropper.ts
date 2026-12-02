import { randomUUID } from "node:crypto";
import type { Message, Tool, ToolResultMessage, Usage } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { processImage } from "../image-processing/index.ts";
import type { PiEngine } from "../models.ts";
import { backgroundCaptureStream, createBackgroundCapture } from "../background-capture.ts";
import { createWorkerRequestScope } from "../worker-request-admission.ts";
import type { PdfFigureImage, PdfFigureSource } from "../tools/pdf-figure.ts";
import { streamOnce } from "./visual-maker.ts";

/**
 * The figure cropper (question attachments, owner 2026-12-02): the crop-only
 * half of the visual maker's PDF mode. It sees one PDF page, crops it to the
 * figure the teacher named, looks at the crop, and stops — no annotations.
 * Runs on the visual maker's model role. Returns the crop (the page image
 * itself when the figure fills the page), or null when the figure is not on
 * the page or anything fails (the caller keeps the whole page then).
 */

const INSTRUCTIONS = `You crop one figure out of one page of a learner's PDF (often a lecture slide or a textbook page).
You are told which figure. You have one tool:
- crop_page({ x, y, width, height }) — a box in the pixels of the page image you were shown (origin top-left).
  The crop is re-rendered sharp from the PDF and shown back to you.

Find the named figure first. Crop to a box that holds the whole figure (with its labels, axes, legend, and
caption if it sits right under it) plus a small margin, and leaves out unrelated text, headers, and footers.
Look at the crop you get back. If anything is cut off or the box holds too much, crop again, always measured
on the ORIGINAL page image.

When the last crop is right, reply with just: DONE
If the figure fills the page, reply with just: WHOLE PAGE
If the named figure is not on this page, reply with: NOT FOUND — and one line on what the page shows.`;

const cropTool: Tool = {
	name: "crop_page",
	description:
		"Crop the PDF page to the figure. x, y, width and height are a box in the pixels of the page image you were shown " +
		"(origin top-left). The crop is shown back to you; cropping again replaces it.",
	parameters: Type.Object({
		x: Type.Number({ description: "Left edge, in page-image pixels." }),
		y: Type.Number({ description: "Top edge, in page-image pixels." }),
		width: Type.Number({ description: "Box width, in page-image pixels." }),
		height: Type.Number({ description: "Box height, in page-image pixels." }),
	}),
};

const MAX_ITERATIONS = 8;

export interface FigureCropperOptions {
	/** The visual maker's engine, injected (chat-handler resolves it). */
	engine: PiEngine;
	abortSignal?: AbortSignal;
	onUsage?: (usage: Usage) => void;
	chatId?: string;
}

export async function runFigureCropper(
	source: PdfFigureSource,
	figure: string,
	opts: FigureCropperOptions,
): Promise<PdfFigureImage | null> {
	const engine = opts.engine;
	const sessionId = randomUUID();
	const capture = createBackgroundCapture({ role: "visualMaker", runId: sessionId, sourceId: opts.chatId });
	const requests = createWorkerRequestScope(engine.streamFn, opts.abortSignal);
	const streamEngine = { ...engine, streamFn: backgroundCaptureStream(requests.streamFn, capture) };
	const resize = engine.model.inputLimits?.images?.resize;
	let captureError: unknown;
	try {
		const page = source.pageImage;
		const shown = await processImage(Buffer.from(page.data, "base64"), page.mimeType, { resizeOptions: resize });
		if (!shown.ok) return null;
		const prompt = [
			`The figure to crop: ${figure.trim() || "(unnamed)"}`,
			`Page ${source.page} follows: ${page.width}×${page.height} px.`,
			...shown.hints,
		].join("\n");
		let messages: Message[] = [
			{ role: "user", content: [{ type: "text", text: prompt }, { type: "image", data: shown.data, mimeType: shown.mimeType }], timestamp: Date.now() },
		];
		let crop: PdfFigureImage | null = null;
		for (let iteration = 0; iteration < MAX_ITERATIONS; iteration++) {
			const reply = await streamOnce(streamEngine, INSTRUCTIONS, messages, [cropTool], sessionId, engine.level, opts.abortSignal, undefined, capture);
			opts.onUsage?.(reply.usage);
			messages = [...messages, reply];
			const calls = reply.content.filter((c): c is Extract<typeof c, { type: "toolCall" }> => c.type === "toolCall");
			if (calls.length === 0) {
				const text = reply.content.filter((c): c is { type: "text"; text: string } => c.type === "text").map((c) => c.text).join("").trim().toUpperCase();
				if (text.startsWith("NOT FOUND")) return null;
				if (text.startsWith("WHOLE PAGE")) return source.pageImage;
				return crop;
			}
			const results: ToolResultMessage[] = [];
			let look: Message | null = null;
			for (const call of calls) {
				const box = call.arguments as Record<string, unknown>;
				const [x, y, width, height] = [box.x, box.y, box.width, box.height];
				if (call.name !== "crop_page" || typeof x !== "number" || typeof y !== "number" || typeof width !== "number" || typeof height !== "number") {
					results.push(toolText(call.id, call.name, "ERROR: call crop_page with numbers x, y, width and height (page-image pixels)."));
					continue;
				}
				try {
					const cropped = await source.crop({ x, y, width, height }, opts.abortSignal);
					const view = await processImage(Buffer.from(cropped.data, "base64"), cropped.mimeType, { resizeOptions: resize });
					opts.abortSignal?.throwIfAborted();
					if (!view.ok) throw new Error(view.message);
					crop = cropped;
					results.push(toolText(call.id, call.name, `Cropped: ${cropped.width}×${cropped.height} px — it follows in the next message.`));
					look = {
						role: "user",
						content: [
							{ type: "text", text: ["Here is your crop — check it holds the whole figure, with nothing cut off:", ...view.hints].join("\n") },
							{ type: "image", data: view.data, mimeType: view.mimeType },
						],
						timestamp: Date.now(),
					};
				} catch (err) {
					opts.abortSignal?.throwIfAborted();
					results.push(toolText(call.id, call.name, `ERROR: crop failed — ${err instanceof Error ? err.message : String(err)}.`));
				}
			}
			for (const result of results) capture?.toolResult(result);
			messages = [...messages, ...results, ...(look ? [look] : [])];
		}
		return crop;
	} catch (err) {
		captureError = err;
		return null;
	} finally {
		requests.close();
		capture?.finish(captureError);
	}
}

function toolText(toolCallId: string, toolName: string, text: string): ToolResultMessage {
	return { role: "toolResult", toolCallId, toolName, content: [{ type: "text", text }], isError: text.startsWith("ERROR:"), timestamp: Date.now() };
}
