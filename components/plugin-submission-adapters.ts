import type { AnswerRequest, ChatInput, PluginSubmission, PluginSubmissionImages, QuestionData } from "../src/core/index.ts";
import type { ImageContent } from "@earendil-works/pi-ai";
import { MAX_IMPORT_BODY_BYTES } from "@/lib/notes-import-limits";
import { clientTranslate } from "@/components/i18n";

export type CaptureClipboardSubmission = () => { files: readonly File[]; hide(): void; restore(): void; accepted(): void };

/** A refusal keeps both attempts' work, in the order it was entered. */
export const restoreSubmittedText = (sent: string, newer: string) => sent && newer ? `${sent}\n\n${newer}` : sent || newer;
export interface BuiltinSubmissionCapture {
	question: QuestionData;
	capture(): AnswerRequest;
	isCurrent(): boolean;
	captureImages?: CaptureClipboardSubmission;
}
export type PrepareBuiltinSubmission = (capture: BuiltinSubmissionCapture) => void;
export type RestoreClearedThinking = (settled: () => void) => void;
export type PrepareThinkingSubmission = (capture: () => string, clear: (captured: string) => RestoreClearedThinking | void, captureImages?: CaptureClipboardSubmission) => void;
export type PreparePluginProblemSubmission = (capture: () => Extract<ChatInput, { type: "plugin-problem-submission" }>, isCurrent: () => boolean, onAccepted: () => void) => Promise<boolean>;
export type PreparePluginQuestionSubmission = (capture: () => Extract<ChatInput, { type: "plugin-question-answer" }>, isCurrent: () => boolean) => Promise<boolean>;
export function submissionImages(input: Extract<PluginSubmission, { type: "answer" | "plugin-question-answer" }>, channels: readonly string[]): PluginSubmissionImages | undefined {
	const answer = input.type === "answer" ? input.answer.images : input.answerImages;
	const images = { ...(answer.length ? { answer } : {}), ...(channels.includes("thinking") && input.thinking.images.length ? { thinking: input.thinking.images } : {}), ...(channels.includes("readingThinking") && input.readingThinking.images.length ? { readingThinking: input.readingThinking.images } : {}) };
	return Object.keys(images).length ? images : undefined;
}

/** Capture raw learner channels before asynchronous file encoding. The
 * select-question editor is the thinking channel, not the graded answer. */
export async function builtinClipboardSubmission(question: QuestionData, raw: AnswerRequest, readingThinking: string, files: readonly File[], signal: AbortSignal): Promise<PluginSubmission> {
	const images = await encodeClipboardImages(files, signal);
	return { type: "answer", answer: {
		...(raw.dontKnow !== undefined ? { dontKnow: raw.dontKnow } : {}), ...(raw.values !== undefined ? { values: raw.values } : {}),
		...(raw.other !== undefined ? { other: raw.other } : {}), ...(raw.text !== undefined ? { text: raw.text } : {}),
		...(raw.confidence !== undefined ? { confidence: raw.confidence } : {}), images: question.mode === "text" ? images : [],
	}, thinking: { text: raw.thinking ?? "", images: question.mode === "text" ? [] : images }, readingThinking: { text: readingThinking, images: [] } };
}

/** The existing proxy bounds the encoded JSON request, not just each File.
 * Check the final clipboard-bearing payload without changing plugin-only sends. */
export function assertClipboardSubmissionFits(chatId: string, input: ChatInput): void {
	if (new Blob([JSON.stringify({ chatId, input })]).size > MAX_IMPORT_BODY_BYTES)
		throw new Error(clientTranslate("pluginChromeMeta.submissionTooLarge"));
}

export async function encodeClipboardImages(files: readonly File[], signal: AbortSignal): Promise<ImageContent[]> {
	const images: ImageContent[] = [];
	for (const file of files) {
		signal.throwIfAborted();
		const data = await new Promise<string>((resolve, reject) => {
			const reader = new FileReader();
			const abort = () => reader.abort();
			reader.onloadend = () => {
				signal.removeEventListener("abort", abort);
				if (signal.aborted) return reject(signal.reason);
				const url = reader.result;
				const separator = typeof url === "string" ? url.indexOf(",") : -1;
				if (typeof url !== "string" || separator < 0) return reject(new Error(clientTranslate("pluginChromeMeta.pastedImageUnreadable")));
				resolve(url.slice(separator + 1));
			};
			signal.addEventListener("abort", abort, { once: true });
			try { reader.readAsDataURL(file); }
			catch (error) { signal.removeEventListener("abort", abort); reject(error); }
		});
		images.push({ type: "image", mimeType: file.type, data });
	}
	return images;
}
