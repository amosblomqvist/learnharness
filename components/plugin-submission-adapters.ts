import type { AnswerRequest, ChatInput, PluginSubmission, PluginSubmissionImages, QuestionData } from "../src/core/index.ts";
import type { ImageContent } from "@earendil-works/pi-ai";

export type CaptureClipboardSubmission = () => { files: readonly File[]; accepted(): void };
export interface BuiltinSubmissionCapture {
	question: QuestionData;
	capture(): AnswerRequest;
	isCurrent(): boolean;
	captureImages?: CaptureClipboardSubmission;
}
export type PrepareBuiltinSubmission = (capture: BuiltinSubmissionCapture) => void;
export type PrepareThinkingSubmission = (capture: () => string, onAccepted: (captured: string) => void, captureImages?: CaptureClipboardSubmission) => void;
export type PreparePluginProblemSubmission = (capture: () => Extract<ChatInput, { type: "plugin-problem-submission" }>, isCurrent: () => boolean, onAccepted: () => void) => Promise<boolean>;
export type PreparePluginQuestionSubmission = (capture: () => Extract<ChatInput, { type: "plugin-question-answer" }>, isCurrent: () => boolean) => Promise<boolean>;
export function submissionImages(input: Extract<PluginSubmission, { type: "answer" | "plugin-question-answer" }>, channels: readonly string[]): PluginSubmissionImages | undefined {
	const answer = input.type === "answer" ? input.answer.images : input.answerImages;
	const images = { ...(answer.length ? { answer } : {}), ...(channels.includes("thinking") && input.thinking.images.length ? { thinking: input.thinking.images } : {}), ...(channels.includes("readingThinking") && input.readingThinking.images.length ? { readingThinking: input.readingThinking.images } : {}) };
	return Object.keys(images).length ? images : undefined;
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
				if (typeof url !== "string" || separator < 0) return reject(new Error("Could not read the pasted image. Your input has been kept."));
				resolve(url.slice(separator + 1));
			};
			reader.readAsDataURL(file);
			signal.addEventListener("abort", abort, { once: true });
		});
		images.push({ type: "image", mimeType: file.type, data });
	}
	return images;
}
