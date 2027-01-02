import { randomUUID } from "node:crypto";
import type { AgentEvent, AgentMessage, AgentTool } from "@earendil-works/pi-agent-core";
import { createAppAgent } from "../app-agent.ts";
import type { AssistantMessage, Message, Tool, ToolResultMessage, Usage } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai";
import { processImage, type ModelImageResizeOptions, type ProcessImageResult } from "../image-processing/index.ts";
import { Type } from "typebox";
import { APP_IDENTITY, piEngineFor, type PiEngine, type ThinkingLevel } from "../models.ts";
import { ANTIGRAVITY_PROVIDER } from "../antigravity/constants.ts";
import { closeLiveAcpSession, commitLiveAcpSession, type RunAcpBinary } from "../antigravity/acp-agent.ts";
import { providerEventObserver, type ProviderEventObserver } from "../provider-events.ts";
import { backgroundCaptureStream, createBackgroundCapture, type BackgroundCapture } from "../background-capture.ts";
import { acquireNativeWorkerRequest, createWorkerRequestScope } from "../worker-request-admission.ts";
import { guardSavedWorkStream, savedWorkAvailable, savedWorkRevoked } from "../saved-work-consumption.ts";
import type { VisualResult } from "../../core/contracts.ts";
import type { LearnerImage } from "../tools/learner-image.ts";
import type { PdfFigureImage, PdfFigureSource } from "../tools/pdf-figure.ts";
import { embedLearnerImage, LEARNER_IMAGE_HREF } from "../../core/learner-image-svg.ts";
import { annotationPlacementProblem } from "./annotation-svg.ts";
import { getHeadless, type HeadlessApi } from "./headless.ts";

/**
 * The visual-maker sub-agent (vision §2.5): authors ONE precise SVG from a
 * brief, renders it to a PNG with the same rasterizer the transcript
 * will use, LOOKS at the
 * result, and iterates until correct — a direct port of the vault POC's
 * svg-maker doctrine ("the one rule that matters: verify by looking").
 *
 * LOOP SHAPE (decided in the W6 brief): hand-rolled with generateText + a
 * messages array, because the loop must feed an IMAGE back to the model after
 * each render. write_svg / render_svg are declared WITHOUT execute — when the
 * model calls them generateText stops with the tool calls, and this loop
 * appends the tool results itself, followed by a user message containing the
 * rendered PNG as a file part ("Here is the current render"). ToolLoopAgent's
 * execute-tool plumbing can't express that image-in-the-loop shape cleanly.
 *
 * Doctrine enforcement in code: if the model tries to finish while the
 * current SVG has never been rendered (or changed since its last render), the
 * loop renders it anyway, shows the image, and asks the model to look before
 * finishing. Nothing is delivered without having been looked at.
 *
 * Failure semantics mirror the demo-builder: { svg: "", notes: "FAILED: …" }.
 *
 * IMAGE MODE (issue #363): with a learner image the maker annotates it
 * instead. The model sees the picture and places it with a placeholder
 * href (LEARNER_IMAGE_HREF); the loop embeds bytes only for rendering.
 * Delivered SVGs retain the placeholder and a session snapshot reference.
 * The maker receives native image content, never base64 in SVG text/edits.
 *
 * PDF MODE: with a PDF page the maker first sees the whole page, crops the
 * figure the brief names with crop_page (re-rendered from the PDF, then
 * shown back), and annotates the crop exactly as in image mode.
 */

export interface VisualMakerInput {
	brief: string;
	/** The learner image to annotate, already bounded for storage. */
	image?: LearnerImage;
	/** A page of the learner's PDF to crop a figure from and annotate. */
	pdf?: PdfFigureSource;
}

/** The placeholder href the model gives the learner's picture. */
export { LEARNER_IMAGE_HREF };

export interface VisualMakerOptions {
	/** Test seam: scripted engine; production uses the visualMaker role. */
	engine?: PiEngine;
	headless?: HeadlessApi;
	/** Optional assistant-turn cap; omitted = no turn-count limit. */
	maxIterations?: number;
	/** Live activity-line callback (updates the job record). */
	onActivity?: (line: string) => void;
	/** Kills the run mid-model-call (2026-09 real-kill abort semantics). */
	abortSignal?: AbortSignal;
	/** Money channel: one call per loop iteration (streamSimple), folded
	 * into JobRecord.usage. */
	onUsage?: (usage: Usage) => void;
	/** Debug: raw provider-event recording key (LH_PROVIDER_EVENTS=1). */
	chatId?: string;
	/** Test seam for Antigravity ACP visual-maker runs. */
	runAcp?: RunAcpBinary;
}

const INSTRUCTIONS = `You are a visual maker — a diagram author + renderer for precise, spatial figures. You
receive a brief describing ONE idea that needs exact placement (coordinate geometry, number lines,
vectors, function plots, physical layouts — things auto-layout diagrams cannot express), and you return
ONE clean, correct SVG. You never see the lesson; the brief is everything you know.

You do NOT decide what idea to show — the teacher already decided. Your job is faithful, precise
composition, and above everything CORRECTNESS: the picture must not assert anything false. A right-angle
mark on the wrong corner, a vector pointing the wrong way, a point plotted at the wrong coordinate is a
failure even if it renders cleanly.

Your three tools:
- write_svg({ svg }) — write the complete <svg>…</svg> source (overwrites the previous version).
- edit_svg({ old_text, new_text }) — a surgical exact-match replacement in the current SVG:
  old_text must appear EXACTLY ONCE; it is replaced by new_text. Call write_svg first. For anything
  beyond a one-spot fix (new elements, restructured layout), write_svg the whole document again.
- render_svg({}) — rasterize the current SVG to a PNG. The render arrives as an image in the
  message right after the tool result.

THE ONE RULE THAT MATTERS MOST: verify by looking. You are done only when you have LOOKED at the
rendered PNG and confirmed it is true to the brief. Rendering success only proves the SVG parsed; it
says nothing about whether the geometry is right or the picture is readable. When you look:

- Is every coordinate, angle, direction, and proportion actually correct? Re-derive the geometry if unsure.
- Are labels placed clearly, not overlapping lines or each other?
- Is anything clipped by the viewBox, too small to read, or cramped?
- Would a learner instantly read the intended idea from this picture alone?

Workflow: plan the coordinate space (viewBox + margins, nothing touching the edges) → write_svg →
render_svg → LOOK critically → fix (edit_svg for one-spot fixes, write_svg otherwise) and re-render
until correct and clean. Never finish without having looked at a render of your FINAL SVG.

SVG requirements:
- A complete <svg> with explicit width/height AND a matching viewBox.
- White background (<rect> or style), dark strokes, sans-serif labels at generous sizes.
- One idea, fewest elements — sparse and large beats busy and tiny.
- Draw only what the brief specifies; never invent data, values, or shapes to fill space.
- Plain, clean styling: at most one accent color. An explanatory diagram, not art.

Your FINAL message: 1-2 sentences of notes for the teacher (what the figure shows, any caveats) —
NEVER the SVG source itself. If you genuinely cannot make a correct picture of the brief, say exactly
that in your final message and why.`;

const IMAGE_INSTRUCTIONS = `ANNOTATING THE LEARNER'S IMAGE — this brief comes with one of the learner's own pictures. Your
figure is that picture with marks on it, not a new drawing:

- Place it EXACTLY ONCE, at its natural size, before your marks so they sit on top:
  <image href="${LEARNER_IMAGE_HREF}" x="…" y="…" width="W" height="H"/> — W×H is given with the image.
  The loop substitutes the real picture; never draw or describe its content yourself.
- Use static SVG marks and inline attributes only: no scripts, animation, foreignObject, style blocks,
  external resources, or escaped resource syntax. Local #fragment references are allowed.
- Annotate in the picture's own pixel coordinates (shifted by your x/y if you add margins for labels).
- Every mark must land on the exact feature it names — an arrow at the wrong part is a false statement.
  Locate the feature in the picture first, then check each mark against the render.
- Marks must read against any background: thick strokes in one or two high-contrast colors, and labels
  with a white halo (stroke="white" paint-order="stroke") or set in a margin with a leader line.
- Never hide what the brief is about under a label or a fill.
- If a feature the brief names is not in the picture, never guess where it is: leave it unmarked and say
  so in your notes.`;

const PDF_INSTRUCTIONS = `FINDING THE FIGURE ON A PDF PAGE — the picture you were given is one whole page of the learner's PDF
(often a lecture slide), and the brief names one figure on it:

- Find that figure on the page first. Then call crop_page with a box, in the page image's pixels, that
  holds the whole figure (with its labels, axes, and legend) plus a small margin, and leaves out the slide
  title, footer, logos, and unrelated text unless the brief needs them.
- Look at the crop that comes back. If any of the figure is cut off, or the box holds too much, call
  crop_page again with a corrected box, always measured on the original page image.
- The crop is the picture you annotate: place it at the W×H given with the crop. Cropping again replaces
  it and discards any SVG you wrote, so settle the crop before you draw.
- If the figure fills the page, skip crop_page and annotate the whole page.
- If the figure the brief names is not on this page, write no SVG: finish with notes saying so and what
  the page shows instead.`;

/** The wire declarations (pi-ai Tool, TypeBox parameters): this loop owns
 *  execution itself — write/edit dispatch inline below, render feeds the
 *  image-in-the-loop message — so the declarations carry no execute. */
export function createVisualTools(mode: { pdf?: boolean } = {}): Record<string, Tool> {
	return {
		...(mode.pdf
			? {
					crop_page: {
						name: "crop_page",
						description:
							"Crop the PDF page to the figure. x, y, width and height are a box in the pixels of the page image you were shown " +
							"(origin top-left). The crop is re-rendered sharp from the PDF and becomes the picture you annotate. " +
							"If you request multiple crops in one reply, only the last successful crop is shown and used. " +
							"A successful crop discards any SVG written so far.",
						parameters: Type.Object({
							x: Type.Number({ description: "Left edge, in page-image pixels." }),
							y: Type.Number({ description: "Top edge, in page-image pixels." }),
							width: Type.Number({ description: "Box width, in page-image pixels." }),
							height: Type.Number({ description: "Box height, in page-image pixels." }),
						}),
					},
				}
			: {}),
		write_svg: {
			name: "write_svg",
			description: "Write the complete SVG source for the figure (overwrites any previous version).",
			parameters: Type.Object({
				svg: Type.String({ description: 'Complete <svg xmlns="…">…</svg> markup.' }),
			}),
		},
		edit_svg: {
			name: "edit_svg",
			description:
				"Replace one exact spot in the current SVG: old_text must appear EXACTLY ONCE and is replaced by new_text. Call write_svg first. For larger changes, write_svg the whole document.",
			parameters: Type.Object({
				old_text: Type.String({ description: "The exact text to replace — must match exactly once in the current SVG." }),
				new_text: Type.String({ description: "The replacement text." }),
			}),
		},
		render_svg: {
			name: "render_svg",
			description: "Render the current SVG to a PNG and show it to you for inspection. No arguments.",
			parameters: Type.Object({}),
		},
	};
}

const LOOK_MESSAGE =
	"Here is the current render of your SVG — inspect it critically (geometry, labels, clipping, readability):";
const cropLookMessage = (width: number, height: number) =>
	`Here is your crop (${width}×${height} px) — check it holds the whole figure the brief names, with nothing cut off:`;
const UNLOOKED_FINISH_MESSAGE =
	"You finished without looking at a render of your final SVG. Above is its render. If it is correct and clean, reply with just your notes; otherwise call write_svg with fixes and render again.";

const DEFAULT_PREVIEW_MAX_WIDTH = 2000;
const DEFAULT_PREVIEW_MAX_HEIGHT = 2000;
const DEFAULT_PREVIEW_MAX_BYTES = 4.5 * 1024 * 1024;

/** Already-normalized learner snapshots skip base64 decoding + Photon when they already fit the model's limits. */
async function previewLearnerImage(
	image: LearnerImage | PdfFigureImage,
	resizeOptions?: ModelImageResizeOptions,
): Promise<ProcessImageResult> {
	const maxWidth = resizeOptions?.maxWidth ?? DEFAULT_PREVIEW_MAX_WIDTH;
	const maxHeight = resizeOptions?.maxHeight ?? DEFAULT_PREVIEW_MAX_HEIGHT;
	const maxBytes = resizeOptions?.maxBytes ?? DEFAULT_PREVIEW_MAX_BYTES;
	if (
		(image.mimeType === "image/png" || image.mimeType === "image/jpeg") &&
		image.width > 0 &&
		image.height > 0 &&
		image.width <= maxWidth &&
		image.height <= maxHeight &&
		image.data.length > 0 &&
		image.data.length < maxBytes
	) {
		return { ok: true, data: image.data, mimeType: image.mimeType, hints: [] };
	}
	return processImage(Buffer.from(image.data, "base64"), image.mimeType, { resizeOptions });
}

export async function runVisualMaker(input: VisualMakerInput, opts: VisualMakerOptions = {}): Promise<VisualResult> {
	const headless = opts.headless ?? getHeadless();
	const brief = input.brief.trim() || "(no brief)";
	const pdf = input.pdf;
	const maxIterations = opts.maxIterations;

	const reason = headless.unavailableReason();
	if (reason) {
		return { svg: "", notes: `FAILED: ${reason}` };
	}

	const tools = createVisualTools({ pdf: Boolean(pdf) });
	const toolDeclarations = Object.values(tools);
	const engine = opts.engine ?? piEngineFor("visualMaker");
	// BYOK (owner, 2026-09-22): the level rides the injected engine — no
	// factory pin to consult (engine.level is the resolved/clamped value).
	const reasoning = engine.level;
	const sessionId = randomUUID();
	const capture = createBackgroundCapture({ role: "visualMaker", runId: sessionId, sourceId: opts.chatId });
	/** The picture being annotated; in PDF mode crop_page replaces it. */
	let learnerImage: LearnerImage | PdfFigureImage | undefined = input.image ?? pdf?.pageImage;
	const systemPrompt = pdf
		? `${INSTRUCTIONS}\n\n${IMAGE_INSTRUCTIONS}\n\n${PDF_INSTRUCTIONS}`
		: learnerImage
			? `${INSTRUCTIONS}\n\n${IMAGE_INSTRUCTIONS}`
			: INSTRUCTIONS;
	const prompt = [
		pdf
			? "Brief for ONE annotated figure from the learner's PDF (from the teacher, verbatim — it is everything you know):"
			: learnerImage
				? "Brief for ONE annotated image (from the teacher, verbatim — it is everything you know):"
				: "Brief for ONE precise figure (from the teacher, verbatim — it is everything you know):",
		brief,
		"",
		...(pdf && learnerImage
			? [
					`Page ${pdf.page} of the learner's PDF follows: ${learnerImage.width}×${learnerImage.height} px. Find the figure the brief names, then crop_page to it — or, if it fills the page, place the whole page with <image href="${LEARNER_IMAGE_HREF}" … width="${learnerImage.width}" height="${learnerImage.height}"/>.`,
				]
			: learnerImage
				? [
						`The learner's image follows: ${learnerImage.width}×${learnerImage.height} px. Place it with <image href="${LEARNER_IMAGE_HREF}" … width="${learnerImage.width}" height="${learnerImage.height}"/>.`,
					]
				: []),
		"Author the SVG, render it, look at it, iterate until correct, then finish with your notes.",
	].join("\n");

	let messages: Message[] = [{ role: "user", content: prompt, timestamp: Date.now() }];
	if (learnerImage) {
		const shown = await previewLearnerImage(learnerImage, engine.model.inputLimits?.images?.resize);
		if (!shown.ok) return { svg: "", notes: `FAILED: showing the learner's image to the maker failed — ${shown.message}` };
		messages = [
			{
				role: "user",
				content: [
					{ type: "text", text: [prompt, ...shown.hints].join("\n") },
					{ type: "image", data: shown.data, mimeType: shown.mimeType },
				],
				timestamp: Date.now(),
			},
		];
	}
	/** Render-only embedding; persisted SVGs keep the small placeholder. */
	const embed = (svg: string): string => learnerImage ? embedLearnerImage(svg, learnerImage) : svg;
	const render = (svg: string) => headless.renderSvg(embed(svg), learnerImage ? { nativeOnly: true } : undefined);
	/** Image mode: the problem with an SVG that doesn't place the picture
	 *  exactly once (null = fine, and always fine without an image). */
	const placementProblem = (svg: string): string | null => {
		if (!learnerImage) return null;
		return annotationPlacementProblem(svg, learnerImage.width, learnerImage.height);
	};
	let currentSvg: string | null = null;
	/** The svg shown in the most recent render (null = never rendered). */
	let renderedSvg: string | null = null;
	let finalText = "";
	let captureError: unknown;
	const assertCurrent = engine.assertDispatch;
	const requests = createWorkerRequestScope(engine.streamFn, opts.abortSignal, assertCurrent);
	const streamEngine = { ...engine, streamFn: guardSavedWorkStream(backgroundCaptureStream(requests.streamFn, capture, assertCurrent), assertCurrent) };

	// A single task-owned tool executor enforces placement, exact edits,
	// crop replacement and render verification for both frontends. Each
	// frontend decides only where the resulting preview is carried.
	type Preview = Extract<ProcessImageResult, { ok: true }>;
	type Crop = { image: Preview; width: number; height: number; discardedSvg: boolean };
	type ToolOutcome = { kind: "text"; text: string } | { kind: "render"; image: Preview } | ({ kind: "crop" } & Crop);
	const textResult = (text: string): ToolOutcome => ({ kind: "text", text });
	const cropText = (crop: Crop, inline: boolean) =>
		`Cropped: ${crop.width}×${crop.height} px — ${inline ? "it" : "the crop follows in the next message. It"} is now the picture you annotate: place it with <image href="${LEARNER_IMAGE_HREF}" … width="${crop.width}" height="${crop.height}"/>.`
		+ (crop.discardedSvg ? " Your earlier SVG was discarded; write_svg again." : "");
	const previewBlocks = (text: string, image: Preview) => [
		{ type: "text" as const, text: [text, ...image.hints].join("\n") },
		{ type: "image" as const, data: image.data, mimeType: image.mimeType },
	];
	const executeTool = async (name: string, args: Record<string, unknown>): Promise<ToolOutcome> => {
		assertCurrent?.();
		if (name === "write_svg") {
			const svg = args.svg;
			if (typeof svg !== "string" || !svg.includes("<svg")) return textResult("ERROR: expected a complete <svg>…</svg> document in the `svg` field.");
			const problem = placementProblem(svg);
			if (problem) return textResult(`ERROR: ${problem}.`);
			currentSvg = svg;
			opts.onActivity?.(`write_svg: ${(svg.length / 1024).toFixed(1)} KB`);
			return textResult(`Saved (${svg.length} bytes). Call render_svg to look at it.`);
		}
		if (name === "edit_svg") {
			if (!currentSvg) return textResult("ERROR: nothing to edit — call write_svg first.");
			if (typeof args.old_text !== "string" || typeof args.new_text !== "string" || !args.old_text) return textResult("ERROR: expected old_text (non-empty) and new_text strings.");
			const occurrences = currentSvg.split(args.old_text).length - 1;
			if (occurrences === 0) return textResult(`ERROR: old_text not found. Closest line for reference:\n${snippetAround(currentSvg, args.old_text)}`);
			if (occurrences > 1) return textResult(`ERROR: old_text appears ${occurrences} times — it must match EXACTLY ONCE. Include more surrounding context to make it unique.`);
			const edited = currentSvg.replace(args.old_text, args.new_text);
			const problem = placementProblem(edited);
			if (problem) return textResult(`ERROR: edit not applied — ${problem}.`);
			currentSvg = edited;
			opts.onActivity?.("edit_svg: applied");
			return textResult("OK — replaced 1 occurrence. Call render_svg to look at the edited SVG.");
		}
		if (name === "render_svg") {
			if (!currentSvg) return textResult("ERROR: nothing to render — call write_svg first.");
			try {
				const png = await render(currentSvg);
				assertCurrent?.();
				const image = await processImage(png, "image/png", { resizeOptions: engine.model.inputLimits?.images?.resize });
				opts.abortSignal?.throwIfAborted();
				assertCurrent?.();
				if (!image.ok) throw new Error(image.message);
				renderedSvg = currentSvg;
				opts.onActivity?.("render_svg: inspecting render");
				return { kind: "render", image };
			} catch (err) {
				assertCurrent?.();
				const msg = err instanceof Error ? err.message : String(err);
				opts.onActivity?.("render_svg: render error");
				return textResult(`RENDER ERROR (the SVG may be malformed): ${msg}. Fix it with write_svg and render again.`);
			}
		}
		if (name === "crop_page" && pdf) {
			const { x, y, width, height } = args;
			if (typeof x !== "number" || typeof y !== "number" || typeof width !== "number" || typeof height !== "number") {
				return textResult("ERROR: expected numbers x, y, width and height (page-image pixels).");
			}
			try {
				const cropped = await pdf.crop({ x, y, width, height }, opts.abortSignal, assertCurrent);
				assertCurrent?.();
				const shown = await previewLearnerImage(cropped, engine.model.inputLimits?.images?.resize);
				opts.abortSignal?.throwIfAborted();
				assertCurrent?.();
				if (!shown.ok) throw new Error(shown.message);
				const discardedSvg = currentSvg !== null;
				learnerImage = cropped;
				currentSvg = null;
				renderedSvg = null;
				opts.onActivity?.(`crop_page: ${cropped.width}×${cropped.height} px`);
				return { kind: "crop", image: shown, width: cropped.width, height: cropped.height, discardedSvg };
			} catch (err) {
				opts.abortSignal?.throwIfAborted();
				assertCurrent?.();
				const msg = err instanceof Error ? err.message : String(err);
				return textResult(`ERROR: crop failed — ${msg}.`);
			}
		}
		const known = pdf ? "write_svg, edit_svg, render_svg, or crop_page" : "write_svg, edit_svg, or render_svg";
		return textResult(`ERROR: unknown tool "${name}". Use ${known}.`);
	};

	try {
		if (engine.model.provider === ANTIGRAVITY_PROVIDER) {
			const assertNativeCurrent = () => {
				opts.abortSignal?.throwIfAborted();
				engine.acpAuthoritySignal?.throwIfAborted();
				assertCurrent?.();
			};
			assertNativeCurrent();
			const acpSessionKey = `visual-maker:${sessionId}`;
			const labels = { write_svg: "Write SVG", edit_svg: "Edit SVG", render_svg: "Render SVG", ...(pdf ? { crop_page: "Crop Page" } : {}) };
			const agentTools: AgentTool<any, any>[] = Object.entries(labels).map(([name, label]) => ({
				...tools[name]!, label,
				execute: async (_id, args: Record<string, unknown>) => {
					const outcome = await executeTool(name, args ?? {});
					opts.abortSignal?.throwIfAborted();
					assertCurrent?.();
					if (outcome.kind === "text") return { content: [{ type: "text", text: outcome.text }], details: null, isError: outcome.text.startsWith("ERROR:") || outcome.text.startsWith("RENDER ERROR") };
					const text = outcome.kind === "render" ? LOOK_MESSAGE : [cropText(outcome, true), cropLookMessage(outcome.width, outcome.height)].join("\n");
					return { content: previewBlocks(text, outcome.image), details: null };
				},
			}));
			let turns = 0;
			const agent = createAppAgent({
				identity: APP_IDENTITY,
				sessionId,
				initialState: {
					systemPrompt,
					model: engine.model,
					thinkingLevel: reasoning,
					tools: agentTools,
					messages: messages as AgentMessage[],
				},
				streamFn: streamEngine.streamFn,
				...(opts.chatId ? { onProviderStreamEvent: providerEventObserver(opts.chatId, "job:visualMaker") } : {}),
				prepareRequest: (request) => {
					opts.abortSignal?.throwIfAborted();
					assertCurrent?.();
					capture?.begin(request.model, request.context, request.thinkingLevel);
				},
				finishTurn: () => {
					turns++;
					if (maxIterations !== undefined && turns >= maxIterations) return { action: "end" };
				},
			}, {
				chatId: acpSessionKey,
				authority: assertCurrent ? { assertCurrent, signal: engine.acpAuthoritySignal } : undefined,
				acquireRequest: acquireNativeWorkerRequest,
				onUsage: (usage) => opts.onUsage?.(usage),
				runAcp: opts.runAcp,
			});
			const onAbort = () => agent.abort();
			opts.abortSignal?.addEventListener("abort", onAbort, { once: true });
			let errorMessage: string | undefined;
			let aborted = false;
			agent.subscribe((event: AgentEvent) => {
				if (event.type !== "message_end") return;
				const role = (event.message as { role?: string }).role;
				if (role === "assistant") {
					const m = event.message as AssistantMessage;
					capture?.reply(m);
					if (m.stopReason === "aborted") aborted = true;
					else if (m.stopReason === "error") errorMessage = m.errorMessage ?? "the model call failed";
				} else if (role === "toolResult") {
					capture?.toolResult(event.message as ToolResultMessage);
				}
			});
			try {
				await agent.continue();
				assertNativeCurrent();
				if (aborted) {
					const err = new Error("aborted");
					err.name = "AbortError";
					throw err;
				}
				if (errorMessage !== undefined) throw new Error(errorMessage);
				const maxNudges = maxIterations === undefined ? 3 : Math.max(0, maxIterations - 1);
				for (let nudge = 0; currentSvg && renderedSvg !== currentSvg && nudge < maxNudges &&
					(maxIterations === undefined || turns < maxIterations); nudge++) {
					if (!commitLiveAcpSession(acpSessionKey, agent.state.messages)) throw new Error("Antigravity visual maker's native continuation is not synchronized");
					let png: Buffer;
					try {
						png = await render(currentSvg);
					} catch (err) {
						assertNativeCurrent();
						const msg = err instanceof Error ? err.message : String(err);
						return { svg: "", notes: `FAILED: rendering the final SVG failed — ${msg}` };
					}
					assertNativeCurrent();
					const image = await processImage(png, "image/png", { resizeOptions: engine.model.inputLimits?.images?.resize });
					assertNativeCurrent();
					if (!image.ok) return { svg: "", notes: `FAILED: inspecting the final SVG failed — ${image.message}` };
					renderedSvg = currentSvg;
					opts.onActivity?.("render_svg: inspecting final render");
					assertNativeCurrent();
					await agent.prompt({
						role: "user",
						content: [
							{ type: "text", text: [UNLOOKED_FINISH_MESSAGE, ...image.hints].join("\n") },
							{ type: "image", data: image.data, mimeType: image.mimeType },
						],
						timestamp: Date.now(),
					});
					assertNativeCurrent();
					if (aborted) {
						const err = new Error("aborted");
						err.name = "AbortError";
						throw err;
					}
					if (errorMessage !== undefined) throw new Error(errorMessage);
				}
				const assistants = agent.state.messages.filter((m) => (m as { role?: string }).role === "assistant") as AssistantMessage[];
				const last = assistants[assistants.length - 1];
				finalText = last
					? last.content
						.filter((c): c is { type: "text"; text: string } => c.type === "text")
						.map((c) => c.text)
						.join("")
						.trim()
					: "";
				if (currentSvg && renderedSvg !== currentSvg) {
					return { svg: "", notes: `FAILED: iteration limit (${maxIterations ?? 4}) reached without a verified SVG.` };
				}
				return finish(currentSvg, finalText, learnerImage);
			} finally {
				opts.abortSignal?.removeEventListener("abort", onAbort);
				await closeLiveAcpSession(acpSessionKey);
				assertNativeCurrent();
			}
		}

		for (let iteration = 0; maxIterations === undefined || iteration < maxIterations; iteration++) {
			// One model call per iteration (streamSimple, no agent loop — this
			// loop owns tool execution and the image-in-the-loop injection).
			const result = await streamOnce(
				streamEngine,
				systemPrompt,
				messages,
				toolDeclarations,
				sessionId,
				reasoning,
				opts.abortSignal,
				opts.chatId ? providerEventObserver(opts.chatId, "job:visualMaker") : undefined,
				capture,
			);
			// Money channel: each iteration is one model call.
			opts.onUsage?.(result.usage);
			assertCurrent?.();
			messages = [...messages, result];

			const toolCalls = result.content.filter((c): c is Extract<typeof c, { type: "toolCall" }> => c.type === "toolCall");
			if (toolCalls.length === 0) {
				finalText = result.content
					.filter((c): c is { type: "text"; text: string } => c.type === "text")
					.map((c) => c.text)
					.join("")
					.trim();
				// Doctrine gate: never deliver an unlooked SVG. If the current SVG
				// changed since its last render (or was never rendered), show it now
				// and make the model look before accepting the finish.
				if (currentSvg && renderedSvg !== currentSvg) {
					let png: Buffer;
					try {
						png = await render(currentSvg);
					} catch (err) {
						assertCurrent?.();
						const msg = err instanceof Error ? err.message : String(err);
						return { svg: "", notes: `FAILED: rendering the final SVG failed — ${msg}` };
					}
					assertCurrent?.();
					const image = await processImage(png, "image/png", { resizeOptions: engine.model.inputLimits?.images?.resize });
					assertCurrent?.();
					opts.abortSignal?.throwIfAborted();
					if (!image.ok) return { svg: "", notes: `FAILED: inspecting the final SVG failed — ${image.message}` };
					opts.onActivity?.("render_svg: inspecting final render");
					renderedSvg = currentSvg;
					messages = [
						...messages,
						{
							role: "user",
							content: [
								{ type: "text", text: [UNLOOKED_FINISH_MESSAGE, ...image.hints].join("\n") },
								{ type: "image", data: image.data, mimeType: image.mimeType },
							],
							timestamp: Date.now(),
						},
					];
					continue;
				}
				return finish(currentSvg, finalText, learnerImage);
			}

			const toolResults: ToolResultMessage[] = [];
			let renderImage: Preview | null = null; // appended AFTER the tool results
			let cropImage: (Crop & { resultIndex: number }) | null = null;
			for (const call of toolCalls) {
				const outcome = await executeTool(call.name, (call.arguments ?? {}) as Record<string, unknown>);
				assertCurrent?.();
				if (outcome.kind === "text") toolResults.push(toolText(call.id, call.name, outcome.text));
				else if (outcome.kind === "render") {
					renderImage = outcome.image;
					toolResults.push(toolText(call.id, call.name, "Rendered — the PNG follows in the next message. Look at it."));
				} else {
					renderImage = null; // a render from earlier in this batch shows a discarded SVG
					if (cropImage) {
						const { width, height, resultIndex, discardedSvg } = cropImage;
						const prior = toolResults[resultIndex]!;
						toolResults[resultIndex] = toolText(
							prior.toolCallId, prior.toolName,
							`Cropped: ${width}×${height} px — superseded by a later successful crop in this reply. This preview is not shown; do not annotate it.`
							+ (discardedSvg ? " This crop discarded the SVG that preceded it." : ""),
						);
					}
					cropImage = { ...outcome, resultIndex: toolResults.length };
					toolResults.push(toolText(call.id, call.name, cropText(outcome, false)));
				}
			}
			// Message order: assistant tool-calls → tool results → render image.
			assertCurrent?.();
			for (const result of toolResults) capture?.toolResult(result);
			messages = [...messages, ...toolResults];
			if (cropImage) {
				messages = [
					...messages,
					{
						role: "user",
						content: previewBlocks(cropLookMessage(cropImage.width, cropImage.height), cropImage.image),
						timestamp: Date.now(),
					},
				];
			}
			if (renderImage) {
				messages = [
					...messages,
					{
						role: "user",
						content: previewBlocks(LOOK_MESSAGE, renderImage),
						timestamp: Date.now(),
					},
				];
			}
		}
	} catch (err) {
		captureError = err;
		assertCurrent?.();
		const msg = err instanceof Error ? err.message : String(err);
		return { svg: "", notes: `FAILED: the maker crashed — ${msg}` };
	} finally {
		requests.close();
		capture?.finish(savedWorkAvailable(assertCurrent) ? captureError : savedWorkRevoked());
	}

	// Iteration limit: deliver the last written SVG only if it was looked at.
	if (currentSvg && renderedSvg === currentSvg) {
		return finish(currentSvg, finalText || "Iteration limit reached — delivering the last verified SVG.", learnerImage);
	}
	return { svg: "", notes: `FAILED: iteration limit (${maxIterations}) reached without a verified SVG.` };
}

function toolText(toolCallId: string, toolName: string, value: string): ToolResultMessage {
	return {
		role: "toolResult",
		toolCallId,
		toolName,
		content: [{ type: "text", text: value }],
		isError: value.startsWith("ERROR:") || value.startsWith("RENDER ERROR"),
		timestamp: Date.now(),
	};
}

/** One raw model call (no agent loop): drain the event stream to the final
 *  AssistantMessage; provider errors and aborts throw so the loop's catch
 *  path keeps its old generateText semantics. */
async function streamOnce(
	engine: PiEngine,
	systemPrompt: string,
	messages: Message[],
	tools: Tool[],
	sessionId: string,
	reasoning: ThinkingLevel | undefined,
	abortSignal?: AbortSignal,
	onProviderStreamEvent?: ProviderEventObserver,
	capture?: BackgroundCapture,
): Promise<AssistantMessage> {
	// 0.87.1: provider-facing contexts are TranscriptContexts — the prompt
	// and tool declarations fold into a leading system message.
	// normalizeContext is the library's only Context→TranscriptContext entry.
	const stream = engine.streamFn(engine.model, normalizeContext({ systemPrompt, messages, tools }), {
		sessionId,
		reasoning: reasoning && reasoning !== "off" ? reasoning : undefined,
		signal: abortSignal,
		onProviderStreamEvent: onProviderStreamEvent as never,
	} as never);
	for await (const event of stream) {
		engine.assertDispatch?.();
		if (event.type === "done") { capture?.reply(event.message); return event.message; }
		if (event.type === "error") {
			capture?.reply(event.error);
			if (event.reason === "aborted") {
				const err = new Error("aborted");
				err.name = "AbortError";
				throw err;
			}
			throw new Error(event.error.errorMessage ?? "the model call failed");
		}
	}
	throw new Error("the model stream ended without a result");
}

/** A 3-line numbered context window around the closest fuzzy match for a
 *  failed edit — enough for the model to see what went wrong and retry
 *  (the pi svg_tools snippetAround semantics). */
function snippetAround(svg: string, target: string): string {
	const words = target.trim().split(/\s+/).filter(Boolean);
	if (words.length === 0) return "(empty old_text)";
	const lines = svg.split("\n");
	let bestAt = -1;
	let bestScore = -1;
	for (let i = 0; i < lines.length; i++) {
		const score = words.filter((w) => lines[i]!.includes(w)).length;
		if (score > bestScore) {
			bestScore = score;
			bestAt = i;
		}
	}
	if (bestAt < 0) return "(no similar line found)";
	const from = Math.max(0, bestAt - 1);
	const to = Math.min(lines.length, bestAt + 2);
	return lines
		.slice(from, to)
		.map((line, idx) => `${from + idx + 1} | ${line}`)
		.join("\n");
}

function finish(svg: string | null, finalText: string, image?: LearnerImage | PdfFigureImage): VisualResult {
	if (!svg) {
		return {
			svg: "",
			notes: `FAILED: the maker never wrote an SVG.${finalText ? ` (${finalText.slice(0, 300)})` : ""}`,
		};
	}
	if (!image) return { svg, notes: finalText || undefined };
	const fromPdf = "page" in image ? { page: image.page, ...(image.crop ? { crop: image.crop } : {}) } : {};
	return { svg, notes: finalText || undefined, image: { path: image.path, snapshotId: image.snapshotId, ...fromPdf } };
}
