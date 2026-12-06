import type { ChatRecord } from "../core/contracts/chat.ts";
import type { ChatInput, DismissInput } from "../core/input-events.ts";
import { activeProblemOf, activeProblemOccurrenceOf, pendingPluginQuestionOf } from "../core/native-messages.ts";
import { dismissedAnswer, type AnswerRequest } from "../core/question-core.ts";
import { mobileAnswer, mobileQuestionData } from "./mobile-session-view.ts";

export class MobileInputError extends Error {
	constructor(message: string, readonly status = 400) { super(message); }
}
export type MobileAction = { kind: "turn"; input: ChatInput } | { kind: "dismiss"; input: DismissInput } | { kind: "stop" };
function optionalText(value: unknown): string | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== "string" || value.length > 100_000) throw new MobileInputError("Text must be a string of at most 100,000 characters.");
	return value;
}
function sameOccurrence(raw: unknown, expected: unknown) {
	if (!raw || typeof raw !== "object" || !expected || typeof expected !== "object") throw new MobileInputError("This item is no longer active. Refresh the session.", 412);
	for (const key of ["messageId", "contentIndex", "toolCallId", "toolName"]) {
		if ((raw as Record<string, unknown>)[key] !== (expected as Record<string, unknown>)[key]) throw new MobileInputError("This item is no longer active. Refresh the session.", 412);
	}
}

/** Explicit operation whitelist; never accept client transcripts or graded answers. */
export function prepareMobileAction(record: ChatRecord, raw: unknown): MobileAction {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new MobileInputError("An input object is required.");
	const body = raw as Record<string, unknown>;
	if (body.type === "stop") return { kind: "stop" };
	const question = mobileQuestionData(record.messages);
	const problem = activeProblemOf(record.messages);
	if (pendingPluginQuestionOf(record.messages) || problem?.pluginProblem) throw new MobileInputError("Continue this plugin item on your computer.", 409);
	switch (body.type) {
		case "text": {
			if (question || problem) throw new MobileInputError("Answer the active item or dismiss it first.", 409);
			const text = optionalText(body.text)?.trim();
			if (!text) throw new MobileInputError("Enter a message.");
			return { kind: "turn", input: { type: "text", text } };
		}
		case "answer": {
			if (!question || body.toolCallId !== question.data.id) throw new MobileInputError("This question is no longer pending. Refresh the session.", 412);
			sameOccurrence(body.occurrence, question.occurrence);
			if (body.values !== undefined && (!Array.isArray(body.values) || body.values.some(value => typeof value !== "string") || new Set(body.values).size !== body.values.length)) throw new MobileInputError("Answer values must be unique strings.");
			if (body.dontKnow !== undefined && typeof body.dontKnow !== "boolean") throw new MobileInputError("Invalid don't-know choice.");
			if (body.confidence !== undefined && (typeof body.confidence !== "number" || !Number.isFinite(body.confidence) || body.confidence < 0 || body.confidence > 100)) throw new MobileInputError("Confidence must be between 0 and 100.");
			const answer: AnswerRequest = {
				values: body.values as string[] | undefined, dontKnow: body.dontKnow as boolean | undefined,
				confidence: body.confidence as number | undefined,
				text: optionalText(body.text), other: optionalText(body.other), thinking: optionalText(body.thinking), readingThinking: optionalText(body.readingThinking),
			};
			try { return { kind: "turn", input: mobileAnswer(record.messages, question.data.id, answer) }; }
			catch (error) { throw new MobileInputError(error instanceof Error ? error.message : "Invalid answer."); }
		}
		case "thinking": {
			if (!problem || body.problemCallId !== problem.toolCallId) throw new MobileInputError("This problem is no longer active. Refresh the session.", 412);
			const occurrence = activeProblemOccurrenceOf(record.messages)!;
			sameOccurrence(body.occurrence, occurrence);
			const text = optionalText(body.text)?.trim();
			if (!text) throw new MobileInputError("Enter your thinking.");
			return { kind: "turn", input: { type: "thinking", problemCallId: problem.toolCallId, text, occurrence } };
		}
		case "dismiss": {
			if (!question || body.toolCallId !== question.data.id) throw new MobileInputError("This question is no longer pending. Refresh the session.", 412);
			sameOccurrence(body.occurrence, question.occurrence);
			return { kind: "dismiss", input: { type: "dismiss", toolCallId: question.data.id, answer: dismissedAnswer(question.data.kind, question.data.question) } };
		}
		case "dismiss-problem":
			if (!problem || body.problemCallId !== problem.toolCallId) throw new MobileInputError("This problem is no longer active. Refresh the session.", 412);
			sameOccurrence(body.occurrence, activeProblemOccurrenceOf(record.messages));
			return { kind: "dismiss", input: { type: "dismiss-problem", problemCallId: problem.toolCallId } };
		case "next":
			if (record.kind !== "practice" || problem || question) throw new MobileInputError("Next is available only between practice problems.", 409);
			return { kind: "turn", input: { type: "next" } };
		case "continue": case "retry": return { kind: "turn", input: { type: body.type } };
		default: throw new MobileInputError("Unsupported mobile action.");
	}
}
