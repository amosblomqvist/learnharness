/** Mobile wire DTOs deliberately exclude raw tool arguments, provider metadata,
 * files and hidden answers. The desktop's native record remains authoritative. */
import type { ChatRecord } from "../core/contracts/chat.ts";
import { activeProblemOf, activeProblemOccurrenceOf, needsContinuation, pendingPluginQuestionOf, pendingQuestionOf, PRACTICE_PROBLEM_TOOL, type LhMessage } from "../core/native-messages.ts";
import { QUESTION_TOOLS, toolQuestionKind } from "../core/pending.ts";
import { buildAnswer, normalizeQuizType, questionDisplayOptions, resolveCorrect, toClientQuestion, type AnswerRequest, type ClientQuestion, type QuestionData, type QuizToolInput, type ExplainToolInput } from "../core/question-core.ts";
import type { PluginSubmissionOccurrence } from "../core/plugin-submissions.ts";
import { parseQuestionInput } from "../core/tool-parts.ts";
import { projectView, type LhViewPart } from "../core/view.ts";

export type MobilePart =
	| { type: "text"; text: string }
	| { type: "question-result"; question: string; answer: string; correct?: boolean; explanation?: string }
	| { type: "problem"; statement: string }
	| { type: "reveal"; statement: string; solution: string; feedback?: string }
	| { type: "notice"; text: string }
	| { type: "artifact"; title: string };
export interface MobileQuestion extends ClientQuestion {
	toolCallId: string;
	questionType?: "predict" | "check";
	occurrence: PluginSubmissionOccurrence;
}
export interface MobileProblem {
	toolCallId: string;
	statement: string;
	mode?: string;
	occurrence: PluginSubmissionOccurrence;
}
export interface MobileSession {
	id: string; title: string; kind: "teach" | "practice";
	messages: { id: string; role: "user" | "assistant"; parts: MobilePart[] }[];
	pendingQuestion: MobileQuestion | null;
	pendingProblem: MobileProblem | null;
	unsupportedInteraction: string | null;
	busy: boolean; error: string | null; canContinue: boolean; canNext: boolean;
}
const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const string = (value: unknown): string | undefined => typeof value === "string" ? value : undefined;

/** Same option shuffle, correct-answer resolution and grading as QuestionDock.
 * QuestionData is server-only; only toClientQuestion crosses the mobile wire. */
export function mobileQuestionData(messages: readonly LhMessage[]) {
	const pending = pendingQuestionOf(messages);
	if (!pending) return null;
	const input = parseQuestionInput(pending.tool, pending.input);
	if (!input) return null;
	const kind = toolQuestionKind(pending.tool);
	const multi = "multiSelect" in input && input.multiSelect === true;
	const rawOptions = "options" in input ? input.options : undefined;
	const { options, optionOrder } = questionDisplayOptions(rawOptions, kind, multi, pending.toolCallId);
	const data: QuestionData = {
		id: pending.toolCallId, kind, question: input.question, context: input.details,
		mode: kind === "quiz" || options.length ? multi ? "multi-select" : "single-select" : "text",
		options, optionOrder, createdAt: "",
	};
	if (kind === "quiz") {
		const quiz = input as QuizToolInput;
		data.questionType = normalizeQuizType(quiz.type);
		data.correctIndices = resolveCorrect(quiz.correctAnswer, options).indices;
		data.explanation = quiz.explanation;
	}
	if (kind === "explain") data.committedAnswer = (input as ExplainToolInput).correctAnswer;
	const occurrence = { messageId: pending.messageId, contentIndex: pending.contentIndex, toolCallId: pending.toolCallId, toolName: pending.tool };
	return { data, occurrence, tool: pending.tool };
}

export function mobileAnswer(messages: readonly LhMessage[], toolCallId: string, answer: AnswerRequest) {
	const current = mobileQuestionData(messages);
	if (!current || current.data.id !== toolCallId) throw new Error("This question is no longer pending. Refresh the session.");
	const { data } = current;
	if (answer.values?.some(value => !data.options.some(option => option.value === value))) throw new Error("An answer option is no longer available.");
	if (data.mode === "single-select" && (answer.values?.length ?? 0) > 1) throw new Error("Choose one answer.");
	if (!answer.dontKnow && !answer.values?.length && !answer.text?.trim() && !answer.other?.trim()) throw new Error("Enter or choose an answer.");
	return { type: "answer" as const, toolCallId, occurrence: current.occurrence, answer: buildAnswer(data, answer, current.tool) };
}

function mobilePart(part: LhViewPart): MobilePart[] {
	if (part.type === "text" && part.text) return [{ type: "text", text: part.text }];
	// Learner practice submissions are custom user-message parts, distinct from
	// the assistant's private reasoning. Preserve their place in projectView's
	// chronology while exposing only the learner-authored text.
	if (part.type === "data-practice-thinking") {
		const text = string(object(part.data).text);
		return text ? [{ type: "text", text }] : [];
	}
	// Arbitrary plugin payloads can contain answer keys or private paths.
	if (part.pluginQuestion || part.pluginProblem) return [{ type: "notice", text: "This interactive item is available in LearnHarness on your computer." }];
	const tool = part.type.replace(/^tool-/, "");
	if ((QUESTION_TOOLS as readonly string[]).includes(tool)) {
		if (part.state !== "output-available") return [];
		const output = object(part.output);
		if (typeof output.questionText !== "string") return [];
		const selected = Array.isArray(output.answers) ? output.answers.map(item => string(object(item).label)).filter(Boolean).join(", ") : "";
		const answer = output.dismissed ? "Skipped" : output.dontKnow ? "I don’t know" : [selected, string(output.text), string(output.other)].filter(Boolean).join("\n");
		return [{ type: "question-result", question: output.questionText, answer,
			...(typeof output.correct === "boolean" ? { correct: output.correct } : {}),
			...(string(output.explanation ?? output.committed) ? { explanation: String(output.explanation ?? output.committed) } : {}) }];
	}
	const input = object(part.input);
	if (tool === PRACTICE_PROBLEM_TOOL && typeof input.statement === "string") return [{ type: "problem", statement: input.statement }];
	if (tool === "conclude" && part.state === "output-available" && typeof part.reveal === "string") return [{ type: "reveal", statement: string(object(part.problemInput).statement) ?? "Solution", solution: part.reveal, ...(string(input.feedback) ? { feedback: String(input.feedback) } : {}) }];
	if (part.type === "file" || part.type === "image") return [{ type: "artifact", title: "Attachment · view on your computer" }];
	if (part.state === "output-error") return [{ type: "notice", text: "An activity could not finish. Open this session on your computer for details." }];
	// Tool traces, reasoning, file paths and unreviewed output never cross here.
	return [];
}

export function projectMobileSession(record: ChatRecord, busy = false, error?: string): MobileSession {
	const question = mobileQuestionData(record.messages);
	const active = activeProblemOf(record.messages);
	const occurrence = activeProblemOccurrenceOf(record.messages);
	const problem = object(active?.input);
	const unsupportedInteraction = pendingPluginQuestionOf(record.messages) || active?.pluginProblem
		? "This item uses a desktop plugin. Continue it in LearnHarness on your computer."
		: null;
	return {
		id: record.id, title: record.title, kind: record.kind ?? "teach",
		messages: projectView(record.messages).map(message => {
			// Artifact deliveries carry machine-facing steer text alongside the payload.
			// Expose a desktop fallback, never that text, generated code or file paths.
			const meta = object(object(message.metadata).subagentResult);
			if (meta.kind === "demo" || meta.kind === "visual") {
				const artifact = message.parts.find(part => part.type === "data-subagent-artifact");
				const result = object(object(artifact?.data).result);
				const available = meta.kind === "demo" ? string(result.html) : string(result.svg);
				const parts: MobilePart[] = available
					? [{ type: "artifact", title: meta.kind === "demo" ? `Interactive demo · ${string(result.title)?.slice(0, 200) || "View on your computer"}` : "Visual figure · view on your computer" }]
					: [{ type: "notice", text: "This visual activity did not finish. Open the session on your computer for details." }];
				return { id: message.id, role: "assistant" as const, parts };
			}
			return { id: message.id, role: message.role, parts: message.parts.flatMap(mobilePart) };
		}).filter(message => message.parts.length > 0),
		pendingQuestion: question && !unsupportedInteraction ? { ...toClientQuestion(question.data), toolCallId: question.data.id, questionType: question.data.questionType, occurrence: question.occurrence } : null,
		pendingProblem: active && occurrence && !active.pluginProblem && typeof problem.statement === "string" ? { toolCallId: active.toolCallId, statement: problem.statement, mode: string(problem.mode), occurrence } : null,
		unsupportedInteraction, busy, error: error ?? null,
		canContinue: !busy && !error && needsContinuation(record.messages),
		canNext: record.kind === "practice" && !busy && !error && !active && !question && !unsupportedInteraction && record.messages.length > 0,
	};
}
