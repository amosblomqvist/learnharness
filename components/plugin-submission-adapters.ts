import type { ImageContent } from "@earendil-works/pi-ai";
import type { AnswerAssist, AnswerRequest, ChatInput, PluginSubmission, PluginSubmissionImages, QuestionData } from "../src/core/index.ts";
export interface BuiltinSubmissionCapture {
	question: QuestionData;
	capture(): AnswerRequest;
	/** The images pasted into the card's answer and thinking fields. */
	captureImages?(): { answer: readonly ImageContent[]; thinking: readonly ImageContent[] };
	isCurrent(): boolean;
	/** The question helper's part of a checked answer (numeric, challenge). */
	assist?: AnswerAssist;
}
export type PrepareBuiltinSubmission = (capture: BuiltinSubmissionCapture) => void;
/** `captureImages`: the images pasted beside the thinking, read with the text. */
export type PrepareThinkingSubmission = (capture: () => string, onAccepted: (captured: string) => void, captureImages?: () => readonly ImageContent[]) => void;
export type PreparePluginProblemSubmission = (capture: () => Extract<ChatInput, { type: "plugin-problem-submission" }>, isCurrent: () => boolean, onAccepted: () => void) => Promise<boolean>;
export type PreparePluginQuestionSubmission = (capture: () => Extract<ChatInput, { type: "plugin-question-answer" }>, isCurrent: () => boolean) => Promise<boolean>;
export function submissionImages(input: Extract<PluginSubmission, { type: "answer" | "plugin-question-answer" }>, channels: readonly string[]): PluginSubmissionImages | undefined {
	const answer = input.type === "answer" ? input.answer.images : input.answerImages;
	const images = { ...(answer.length ? { answer } : {}), ...(channels.includes("thinking") && input.thinking.images.length ? { thinking: input.thinking.images } : {}), ...(channels.includes("readingThinking") && input.readingThinking.images.length ? { readingThinking: input.readingThinking.images } : {}) };
	return Object.keys(images).length ? images : undefined;
}
