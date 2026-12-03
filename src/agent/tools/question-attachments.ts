import type { AgentTool } from "@earendil-works/pi-agent-core";
import { emit } from "../../core/events.ts";
import { readQuestionAttachments, type ResolvedQuestionAttachment } from "../../core/question-attachments.ts";
import type { ChatStore, JobStore } from "../../core/ports.ts";
import { invalidInputResult } from "../tool-execute.ts";
import { loadLearnerImage, type LearnerImage } from "./learner-image.ts";
import { loadPdfFigureSource, type PdfFigureImage, type PdfFigureSource } from "./pdf-figure.ts";

/**
 * Question attachments at the call boundary (owner design 2026-12-02).
 * Wraps a question tool's execute:
 *  1. every image/pdf/visual item is checked BEFORE the question is posed —
 *     an unreadable file, a missing page, or a visual job that is not this
 *     session's returns an invalid-input result the teacher fixes in-turn;
 *  2. once the inner execute poses the question, image and pdf snapshots
 *     land on the session (`questionAttachments[toolCallId]`), and a pdf
 *     item with `figure` starts the background crop (the whole page shows
 *     until it finishes, and stays if it fails).
 * Text and visual items need nothing stored: the client renders them from
 * the call args and the jobs feed.
 */

export interface QuestionAttachmentContext {
	chatId: string;
	chatStore: Pick<ChatStore, "saveImageSnapshot" | "updateQuestionAttachments">;
	/** Present where `visual` jobs exist; absent = visual items are refused. */
	jobStore?: Pick<JobStore, "getJob">;
	/** Background crop-only sub-model; absent = pdf items show the whole page. */
	cropFigure?: (source: PdfFigureSource, figure: string, chatId: string) => Promise<PdfFigureImage | null>;
}

type Loaded =
	| { index: number; kind: "image"; image: LearnerImage }
	| { index: number; kind: "pdf"; source: PdfFigureSource; figure?: string };

export function withQuestionAttachments<T extends AgentTool<any>>(tool: T, ctx: QuestionAttachmentContext): T {
	const inner = tool.execute;
	const execute: AgentTool<any>["execute"] = async (toolCallId, input, signal, onUpdate) => {
		const { attachments } = readQuestionAttachments(input);
		if (attachments.length === 0) return inner(toolCallId, input, signal, onUpdate);

		const loaded: Loaded[] = [];
		const problems: string[] = [];
		const release = () => Promise.all(loaded.map((item) => (item.kind === "pdf" ? item.source.close().catch(() => {}) : undefined)));
		for (const [index, item] of attachments.entries()) {
			try {
				if ("image" in item) loaded.push({ index, kind: "image", image: await loadLearnerImage(item.image, signal) });
				else if ("pdf" in item) {
					const source = await loadPdfFigureSource(item.pdf.path, item.pdf.page, signal);
					const figure = item.figure?.trim();
					loaded.push({ index, kind: "pdf", source, ...(figure ? { figure } : {}) });
				} else if ("visual" in item) {
					const job = ctx.jobStore?.getJob(item.visual);
					if (!job || job.chatId !== ctx.chatId || job.kind !== "visual") {
						problems.push(`attachments[${index}].visual: "${item.visual}" is not a visual job of this session — use the id from its "Dispatched (job …)" result.`);
					}
				}
			} catch (err) {
				signal?.throwIfAborted();
				problems.push(`attachments[${index}]: ${err instanceof Error ? err.message : String(err)}`);
			}
		}
		if (problems.length > 0) {
			await release();
			return invalidInputResult(tool.name, problems);
		}

		const result = await inner(toolCallId, input, signal, onUpdate);
		if (result.terminate !== true || loaded.length === 0) {
			await release();
			return result;
		}

		const resolved: ResolvedQuestionAttachment[] = [];
		for (const item of loaded) {
			const image = item.kind === "image" ? item.image : item.source.pageImage;
			ctx.chatStore.saveImageSnapshot(ctx.chatId, image.snapshotId, image);
			const cropping = item.kind === "pdf" && item.figure !== undefined && ctx.cropFigure !== undefined;
			resolved.push({ index: item.index, snapshotId: image.snapshotId, width: image.width, height: image.height, ...(cropping ? { crop: "running" as const } : {}) });
		}
		ctx.chatStore.updateQuestionAttachments(ctx.chatId, (records) => ({ ...records, [toolCallId]: resolved }));
		emit("question-attachments-changed", { chatId: ctx.chatId });

		for (const item of loaded) {
			if (item.kind !== "pdf") continue;
			if (item.figure === undefined || !ctx.cropFigure) {
				void item.source.close().catch(() => {});
				continue;
			}
			void cropInBackground(ctx, toolCallId, item.index, item.source, item.figure);
		}
		return result;
	};
	return { ...tool, execute };
}

async function cropInBackground(ctx: QuestionAttachmentContext, toolCallId: string, index: number, source: PdfFigureSource, figure: string): Promise<void> {
	let crop: PdfFigureImage | null = null;
	try {
		crop = await ctx.cropFigure!(source, figure, ctx.chatId);
		if (crop) ctx.chatStore.saveImageSnapshot(ctx.chatId, crop.snapshotId, crop);
	} catch (err) {
		console.error(`[question-attachments] crop failed for ${toolCallId}#${index}:`, err);
		crop = null;
	} finally {
		await source.close().catch(() => {});
	}
	try {
		ctx.chatStore.updateQuestionAttachments(ctx.chatId, (records) => {
			const items = records[toolCallId];
			if (!items) return records;
			return {
				...records,
				[toolCallId]: items.map((item) =>
					item.index !== index ? item
						: crop ? { index, snapshotId: crop.snapshotId, width: crop.width, height: crop.height, crop: "done" as const }
							: { ...item, crop: "failed" as const },
				),
			};
		});
		emit("question-attachments-changed", { chatId: ctx.chatId });
	} catch (err) {
		console.error(`[question-attachments] saving the crop for ${toolCallId}#${index} failed:`, err);
	}
}
