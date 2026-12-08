/**
 * Session → markdown — the ONE formatting engine (owner ruling 2026-09-27).
 *
 * Native messages in (LhMessage), readable markdown out: speaker
 * headers, check blocks and practice outcomes, with optional id anchors.
 * The export route opts into `learnerRecord` for recorded thinking,
 * selections, confidence and timestamps, without ids. The default
 * rendering remains unchanged for model-facing callers (side-chat).
 *
 * Coverage fingerprints hash the separate coverage line format, not
 * this presentation. Failed tool calls and model reasoning never render;
 * custom markers stay invisible except recorded learner submissions
 * (plugin problems, and practice thinking in the learner record).
 */

import { citationsToReadableText } from "./citations.ts";
import type { LhMessage } from "./native-messages.ts";
import {
	failedOutputCallIds,
	PRACTICE_CONCLUDE_TOOL,
	PRACTICE_PROBLEM_TOOL,
	problemInputForConclude,
	SEND_TO_USER_TOOL,
	userFacingTextOf,
	pluginQuestionResultMatches,
} from "./native-messages.ts";
import { readPluginQuestionMessageAnnotation, readPluginQuestionAnswer, readPluginQuestionCancellation } from "./plugin-questions.ts";
import { readPluginProblemSnapshot, readPluginProblemSubmission, pluginProblemById } from "./plugin-problems.ts";
import type { ToolResultMessage } from "@earendil-works/pi-ai";
import type { QuestionAnswerData, QuestionKind } from "./question-core.ts";
import { answeredOptionLetters } from "./answer-presentation.ts";

/** The practice join context (owner-approved, 2026-10-06 export round):
 *  practice tool RESULTS are acks — the statement, outcome, and verdict
 *  all live in the assistant's call arguments, and the model solution
 *  commits at POSE time. The markdown blocks join them the same way the
 *  view seam folds cards (clean-only: a refused pose's result is errored
 *  and renders nothing before this join is ever reached). */
export interface MarkdownContext {
	messages: ReadonlyArray<LhMessage>;
	/** toolCallId → the call part's name + arguments. */
	calls: Map<string, { name: string; args: Record<string, unknown> | undefined }>;
	failedOutputCalls?: ReadonlySet<string>;
	/** Explicit export-only projection; omitted by model-facing callers. */
	learnerRecord?: boolean;
	/** The preceding matching call per result, never a later reuse of its id. */
	answeredInputs?: ReadonlyMap<ToolResultMessage, Record<string, unknown>>;
}

function markdownContext(messages: ReadonlyArray<LhMessage>, learnerRecord?: boolean): MarkdownContext {
	const calls: MarkdownContext["calls"] = new Map();
	const answeredInputs = learnerRecord ? new Map<ToolResultMessage, Record<string, unknown>>() : undefined;
	for (const message of messages) {
		if (answeredInputs && message.role === "toolResult" && !message.isError) {
			const call = calls.get(message.toolCallId);
			if (call?.name === message.toolName && call.args) answeredInputs.set(message, call.args);
		}
		if ((message as { role?: string }).role !== "assistant") continue;
		const content = (message as { content?: unknown }).content;
		if (!Array.isArray(content)) continue;
		for (const part of content) {
			const block = part as { type?: string; id?: string; name?: string; arguments?: unknown };
			if (block.type === "toolCall" && typeof block.id === "string") {
				calls.set(block.id, {
					name: typeof block.name === "string" ? block.name : "",
					args: (block.arguments ?? undefined) as Record<string, unknown> | undefined,
				});
			}
		}
	}
	return { messages, calls, failedOutputCalls: failedOutputCallIds(messages), learnerRecord, answeredInputs };
}

/** solvedWithHints → "Solved with hints" — the outcome enum reads as prose. */
function outcomeLabel(outcome: string): string {
	const spaced = outcome.replace(/([a-z])([A-Z])/g, (_, lo: string, hi: string) => `${lo} ${hi.toLowerCase()}`);
	return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

type BodyLine = string | { learnerText: string };

/** Keep learner Markdown readable but contained: a heading or unclosed
 * fence in a learner's text cannot become a transcript-level block.
 * Expand citations BEFORE quoting, since that expansion adds newlines. */
function learnerMarkdown(text: string): string {
	return citationsToReadableText(text).split(/\r\n?|\n/).map(line => `> ${line}`).join("\n");
}

function formattedTime(value: string | number | undefined): string {
	const date = new Date(value ?? NaN);
	return Number.isFinite(date.getTime()) ? date.toISOString().replace(/Z$/, "+00:00") : "time unavailable";
}

/** Historical answers could contain strings instead of option records. */
type SavedAnswer = Partial<Omit<QuestionAnswerData, "answers">> & {
	answers?: Array<string | { label?: unknown; index?: unknown } | null>;
};

function answerLabel(answer: NonNullable<SavedAnswer["answers"]>[number]): string {
	return typeof answer === "string" ? answer : typeof answer?.label === "string" ? answer.label : "";
}

function appendThinking(body: BodyLine[], answer: SavedAnswer | undefined, learnerRecord: boolean): void {
	if (learnerRecord) {
		if (typeof answer?.readingThinking === "string" && answer.readingThinking.trim()) {
			body.push("**Reading thinking:**", { learnerText: answer.readingThinking });
		}
		const thinking = answer?.thinking ?? answer?.note;
		if (typeof thinking === "string" && thinking.trim()) body.push("**Thinking:**", { learnerText: thinking });
	} else if (typeof answer?.note === "string" && answer.note) {
		body.push(`*(his thinking: ${answer.note})*`);
	}
}

/** The snapshot's indices and array order are DISPLAY order, not authored
 * positions. Let the answered-card projection interpret saved letters
 * and verify eligibility on older rows. Never reconstruct a shuffle or
 * print internal option values. Older string answers bind by label only
 * when it uniquely identifies an offered option; otherwise retain each
 * recorded choice separately as text. */
function optionBody(answer: SavedAnswer | undefined, kind: QuestionKind, input: unknown): BodyLine[] {
	const options = Array.isArray(answer?.options) ? answer.options.filter(option => option && typeof option.index === "number" && typeof option.label === "string") : [];
	const selected = new Set<number>();
	const unbound: string[] = [];
	for (const choice of Array.isArray(answer?.answers) ? answer.answers : []) {
		const label = answerLabel(choice);
		const index = typeof choice === "object" && choice !== null ? choice.index : undefined;
		const byIndex = options.find(option => option.index === index);
		if (byIndex) selected.add(byIndex.index);
		else if (label) {
			const matches = options.filter(option => option.label === label);
			if (matches.length === 1) selected.add(matches[0]!.index);
			else unbound.push(label);
		}
	}
	const body: BodyLine[] = [];
	const letters = answeredOptionLetters({ kind, options, optionOrder: answer?.optionOrder, dismissed: answer?.dismissed }, input);
	if (options.length > 0) body.push("**Options:**", options.map(option => {
		const letter = letters.get(option.index);
		const label = option.label.replace(/\r\n?|\n/g, "\n  ");
		return `- ${letter ? `${letter}. ` : ""}${selected.has(option.index) ? "*(chosen)* " : ""}${label}`;
	}).join("\n"));
	if (unbound.length > 0) body.push("**Chosen options (recorded text):**", ...unbound.map(learnerText => ({ learnerText })));
	return body;
}

/** One tool result's learner-visible outcome, rendered as body lines. */
function toolResultBody(result: ToolResultMessage, ctx?: MarkdownContext): { heading: string; body: BodyLine[] } {
	const learnerRecord = ctx?.learnerRecord === true;
	const pluginAnswer = readPluginQuestionAnswer(result.details);
	const cancellation = readPluginQuestionCancellation(result.details);
	if (pluginAnswer || cancellation) {
		const bound = ctx?.messages.some(message => message.role === "assistant" && Array.isArray(message.content) && message.content.some((block, contentIndex) => {
			if (block.type !== "toolCall") return false;
			const annotation = readPluginQuestionMessageAnnotation(message, contentIndex);
			return annotation.status !== "absent" && pluginQuestionResultMatches(result as LhMessage, { messageId: message.id, contentIndex, toolCallId: block.id, toolName: block.name }, annotation);
		}));
		if (!bound) return { heading: "Question", body: ["Question unavailable"] };
		if (cancellation) return { heading: "Question", body: ["The question was cancelled without a learner answer."] };
		const body: BodyLine[] = [];
		const answer = typeof pluginAnswer!.answer === "string" ? pluginAnswer!.answer : JSON.stringify(pluginAnswer!.answer);
		for (const [label, text] of [["Answer", answer], ["Thinking", pluginAnswer!.thinking], ["Reading thinking", pluginAnswer!.readingThinking]] as const) {
			if (text !== undefined) {
				if (learnerRecord) body.push(`**${label}:**`, { learnerText: text });
				else body.push(`**${label}:** ${text}`);
			}
		}
		return { heading: "Learner answer", body };
	}
	const out = result.details as SavedAnswer | undefined;

	if (
		result.toolName === "quiz" ||
		result.toolName === "probe" ||
		result.toolName === "explain" ||
		result.toolName === "recall"
	) {
		const heading =
			result.toolName === "quiz"
				? "Quiz"
				: result.toolName === "probe"
					? "Probe"
					: result.toolName === "recall"
						? "Recall"
						: "Recall check"; // explain — the teach free-recall name
		const question = typeof out?.questionText === "string" && out.questionText ? out.questionText : "(no question text)";
		const body: BodyLine[] = [`**Q:** ${question}`];
		const isChoice = result.toolName === "quiz" || result.toolName === "probe";
		if (learnerRecord && isChoice) body.push(...optionBody(out, "quiz", ctx?.answeredInputs?.get(result)));
		if (out?.dismissed === true) body.push("The learner skipped this check.");
		else if (out?.dontKnow === true) body.push("The learner did not know.");
		else if (out?.correct === true) body.push("The learner answered correctly.");
		else if (out?.correct === false) body.push("The learner answered incorrectly.");
		else if (typeof out?.text === "string" && out.text.trim()) {
			const text = `The learner answered in his own words: ${out.text.trim()}`;
			body.push(learnerRecord ? { learnerText: text } : text);
		}
		if (learnerRecord && isChoice && !out?.dismissed && !out?.dontKnow && typeof out?.confidence === "number" && Number.isFinite(out.confidence)) {
			body.push(`**Confidence:** ${out.confidence}%`);
		}
		appendThinking(body, out, learnerRecord);
		return { heading, body };
	}

	const pluginProblem = readPluginProblemSnapshot((result.details as { pluginProblem?: unknown } | undefined)?.pluginProblem);
	if (pluginProblem && ctx && pluginProblemById(ctx.messages, pluginProblem.problemId)) {
		return { heading: "Problem", body: [pluginProblem.input.statement] };
	}
	if (ctx !== undefined && result.toolName === PRACTICE_PROBLEM_TOOL) {
		const statement = ctx.calls.get(result.toolCallId)?.args?.statement;
		return {
			heading: "Problem",
			body: [typeof statement === "string" && statement.trim() ? statement.trim() : "(no statement)"],
		};
	}

	if (ctx !== undefined && result.toolName === PRACTICE_CONCLUDE_TOOL) {
		const args = ctx.calls.get(result.toolCallId)?.args;
		const outcome = typeof args?.outcome === "string" && args.outcome.trim() ? args.outcome.trim() : "";
		const verdict = typeof args?.verdict === "string" && args.verdict.trim() ? args.verdict.trim() : undefined;
		if (outcome === "dismissed") return { heading: "Concluded", body: ["The learner skipped this problem."] };
		const label = outcome !== "" ? `**${outcomeLabel(outcome)}.**` : "**Concluded.**";
		const body = [verdict !== undefined ? `${label} ${verdict}` : label];
		// The reveal (owner round, 2026-10-05): the solution committed at
		// pose time — the newest cleanly-posed problem before this conclude.
		const input = problemInputForConclude(ctx.messages, result.toolCallId);
		const solution = typeof input?.modelSolution === "string" && input.modelSolution.trim() ? input.modelSolution.trim() : undefined;
		if (solution !== undefined) body.push(`> **Model solution**\n>\n> ${solution.replace(/\n/g, "\n> ")}`);
		return { heading: "Concluded", body };
	}

	if (result.toolName === "ask_user_question") {
		const question = typeof out?.questionText === "string" && out.questionText ? out.questionText : "(no question text)";
		const body: BodyLine[] = [`**Q:** ${question}`];
		if (learnerRecord) {
			body.push(...optionBody(out, "ask", ctx?.answeredInputs?.get(result)));
			if (typeof out?.text === "string" && out.text.trim()) body.push({ learnerText: `The learner answered: ${out.text.trim()}` });
			if (typeof out?.other === "string" && out.other.trim()) body.push("**Other:**", { learnerText: out.other });
			if (out?.dismissed === true) body.push("The learner skipped this question.");
		} else {
			const chosen = [
				...(Array.isArray(out?.answers) ? out.answers.map(answerLabel).filter(Boolean) : []),
				...(typeof out?.other === "string" && out.other.trim() ? [out.other.trim()] : []),
			];
			const response = typeof out?.text === "string" && out.text.trim() ? `The learner answered: ${out.text.trim()}`
				: chosen.length > 0 ? `The learner chose: ${chosen.join(", ")}` : undefined;
			if (response !== undefined) body.push(response);
			else if (out?.dismissed === true) body.push("The learner skipped this question.");
		}
		appendThinking(body, out, learnerRecord);
		return { heading: "Question", body };
	}

	// Parity with the line builder: other clean tool results are one line.
	return { heading: "Tool", body: [`*${result.toolName} result delivered*`] };
}

/**
 * ONE message as a markdown block — `null` when the message renders
 * nothing (a failed tool call, a bare marker, an empty text part set).
 * `mid` is the provenance anchor shown when `anchors` is on.
 */
export function messageMarkdown(
	message: LhMessage,
	mid: string,
	anchors = true,
	ctx?: MarkdownContext,
): string | null {
	const role = (message as { role?: string }).role;
	const learnerRecord = ctx?.learnerRecord === true;
	const anchor = (anchors ? ` · ${mid}` : "") + (learnerRecord ? ` · ${formattedTime(message.timestamp)}` : "");
	const parts: string[] = [];

	if (message.role === "custom" && message.customType === "plugin-problem-submission") {
		const submitted = readPluginProblemSubmission(message.details);
		if (submitted) parts.push(`### Learner${anchor}\n\n\`\`\`json\n${JSON.stringify({ submission: submitted.submission, thinking: submitted.thinking, ...(submitted.processing ? { processing: submitted.processing } : {}) }, null, 2)}\n\`\`\``);
	} else if (learnerRecord && message.role === "custom" && message.customType === "practice-thinking") {
		const text = (message.details as { text?: unknown } | null)?.text;
		if (typeof text === "string" && text.trim()) parts.push(`### Learner (notes on the problem)${anchor}\n\n${learnerMarkdown(text)}`);
	} else if (role === "user") {
		for (const text of userFacingTextOf((message as { content: unknown }).content)) {
			parts.push(`### Learner${anchor}\n\n${learnerRecord ? learnerMarkdown(text) : citationsToReadableText(text).trim()}`);
		}
	} else if (role === "assistant") {
		for (const text of userFacingTextOf((message as { content: unknown }).content, ctx?.failedOutputCalls ?? failedOutputCallIds([message]))) {
			parts.push(`### Teacher${anchor}\n\n${text.trim()}`);
		}
		if (message.role === "assistant" && Array.isArray(message.content)) {
			for (const [contentIndex, block] of message.content.entries()) {
				if (block.type !== "toolCall") continue;
				const annotation = readPluginQuestionMessageAnnotation(message, contentIndex);
				if (annotation.status === "posed") parts.push(`### Question${anchor}\n\n${annotation.snapshot.input.question}`);
			}
		}
	} else if (role === "toolResult") {
		const result = message as ToolResultMessage;
		if (result.isError || result.toolName === SEND_TO_USER_TOOL) return null; // retry context or output ack, not learning evidence
		const { heading, body } = toolResultBody(result, ctx);
		const rendered = learnerRecord
			? body.map(line => typeof line === "string" ? citationsToReadableText(line) : learnerMarkdown(line.learnerText)).join("\n\n")
			: citationsToReadableText(body.join("\n\n"));
		parts.push(`### ${heading}${anchor}\n\n${rendered}`);
	}

	// All other custom markers are invisible.
	return parts.length > 0 ? parts.join("\n\n") : null;
}

/**
 * A whole session (or one extraction BATCH — same engine, subset of
 * messages) as one markdown document. Blocks render in message order;
 * messages that render nothing are skipped silently. The optional title
 * mints the document header (`# <title>`).
 */
export function sessionMarkdown(
	messages: ReadonlyArray<LhMessage>,
	opts: { title?: string; anchors?: boolean; learnerRecord?: boolean; createdAt?: string } = {},
): string {
	const blocks: string[] = [];
	if (opts.title !== undefined && opts.title.length > 0) blocks.push(`# ${opts.title}`);
	if (opts.learnerRecord && opts.createdAt !== undefined) blocks.push(`**Created:** ${formattedTime(opts.createdAt)}`);
	const ctx = markdownContext(messages, opts.learnerRecord);
	for (const message of messages) {
		const block = messageMarkdown(message, (message as { id?: string }).id ?? "", opts.anchors ?? true, ctx);
		if (block !== null) blocks.push(block);
	}
	return blocks.join("\n\n");
}
