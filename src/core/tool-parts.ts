// Model-authored tool input is unvalidated while streaming and in rejected calls, so consume it only through
// these parsers, which run the schema the model faced. A parse failure renders a quiet fallback, never a crash.

import { Value } from "typebox/value";
import type { TSchema } from "typebox";
import { askOptionProblems, quizInputProblems, explainInputProblems } from "./question-core.ts";
import { quizDisplayInputSchema, askInputSchema, explainDisplayInputSchema, probeDoneInputSchema, type AskToolInput, type QuizToolInput, type ExplainToolInput } from "./tool-schemas.ts";
import { healEncodedArguments } from "./argument-heal.ts";
import type { ProbeDoneInput } from "./contracts/probe.ts";

/** Mirrors pi's boundary, which converts before checking: the record keeps raw arguments, so skipping Convert
 *  would reject input the boundary accepted (a numeric correctAnswer). Convert mutates, so clone first. */
function boundaryParse<T>(schema: TSchema, input: unknown): T | undefined {
	if (typeof input !== "object" || input === null) return undefined;
	const converted = structuredClone(input);
	Value.Convert(schema, converted);
	if (!Value.Check(schema, converted)) return undefined;
	return Value.Clean(schema, converted) as T;
}

/** Lenient core of both quiz boundaries plus the shared grading refinement, so input that could never have been
 *  posed renders as a fallback. Never repairs authored text: the dock builds its answer data from this copy. */
export function parseQuizInput(input: unknown): QuizToolInput | undefined {
	// The record keeps raw arguments, so encoded values must heal here too or a posed quiz renders invisible.
	const healedInput = healEncodedArguments(input, quizDisplayInputSchema);
	const cleaned = boundaryParse<QuizToolInput>(quizDisplayInputSchema, healedInput);
	if (!cleaned) return undefined;
	if (quizInputProblems(cleaned).length > 0) return undefined;
	return cleaned;
}

/** Duplicate option values break the dock's keying, so they parse to undefined. */
export function parseAskInput(input: unknown): AskToolInput | undefined {
	const cleaned = boundaryParse<AskToolInput>(askInputSchema, healEncodedArguments(input, askInputSchema));
	if (!cleaned) return undefined;
	if (askOptionProblems(cleaned.options ?? []).length > 0) return undefined;
	return cleaned;
}

export function parseExplainInput(input: unknown): ExplainToolInput | undefined {
	const cleaned = boundaryParse<ExplainToolInput>(explainDisplayInputSchema, healEncodedArguments(input, explainDisplayInputSchema));
	if (!cleaned) return undefined;
	if (explainInputProblems(cleaned).length > 0) return undefined;
	return cleaned;
}

export function parseQuestionInput(tool: string, input: unknown): QuizToolInput | AskToolInput | ExplainToolInput | undefined {
	switch (tool) {
		case "quiz": case "probe": return parseQuizInput(input);
		case "explain": case "recall": return parseExplainInput(input);
		case "ask_user_question": return parseAskInput(input);
		default: return undefined;
	}
}

export function parseProbeDoneInput(input: unknown): ProbeDoneInput | undefined {
	return boundaryParse<ProbeDoneInput>(probeDoneInputSchema, input);
}