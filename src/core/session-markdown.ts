/**
 * Session → markdown — the ONE formatting engine (owner ruling 2026-09-27).
 *
 * Native messages in (LhMessage), readable markdown out: speaker
 * headers, check blocks and practice outcomes, with optional id anchors.
 * The export route opts into `learnerRecord` for recorded thinking,
 * selections, confidence, revealed answers and timestamps, without ids.
 * Export times use the server process's local time zone (the user's
 * machine in desktop mode), with an ISO numeric offset per instant.
 * The default rendering remains unchanged for model-facing callers (side-chat).
 *
 * Coverage fingerprints hash the separate coverage line format, not
 * this presentation. Failed tool calls and model reasoning never render;
 * custom markers stay invisible except recorded learner submissions
 * (plugin problems, and practice thinking in the learner record).
 */

import { fromMarkdown } from "mdast-util-from-markdown";
import { mathFromMarkdown } from "mdast-util-math";
import { math } from "micromark-extension-math";
import { citationsToReadableText } from "./citations.ts";
import type { ConcludeAmendment, LhMessage } from "./native-messages.ts";
import {
	concludeAmendmentsOf,
	failedOutputCallIds,
	PRACTICE_AMEND_CONCLUDE_TOOL,
	PRACTICE_CONCLUDE_TOOL,
	PRACTICE_PROBLEM_TOOL,
	problemInputForConclude,
	SEND_TO_USER_TOOL,
	userFacingTextOf,
	pluginQuestionResultMatches, selectedPracticeHistoryOf, isSelectedPracticeSubmission,
} from "./native-messages.ts";
import { readPluginQuestionMessageAnnotation, readPluginQuestionAnswer, readPluginQuestionCancellation } from "./plugin-questions.ts";
import { readPluginProblemSnapshot, readPluginProblemSubmission, pluginProblemById } from "./plugin-problems.ts";
import type { ToolResultMessage } from "@earendil-works/pi-ai";
import type { QuestionAnswerData, QuestionKind } from "./question-core.ts";
import { answeredOptionLetters, answerForPresentation } from "./answer-presentation.ts";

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
	selectedPractice?: NonNullable<ReturnType<typeof selectedPracticeHistoryOf>>;
	/** Clean amend_conclude fold keyed by target conclude call id. */
	concludeAmendments?: ReadonlyMap<string, ConcludeAmendment>;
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
	return {
		messages,
		calls,
		failedOutputCalls: failedOutputCallIds(messages),
		learnerRecord,
		answeredInputs,
		selectedPractice: selectedPracticeHistoryOf(messages) ?? undefined,
		concludeAmendments: concludeAmendmentsOf(messages),
	};
}

/** solvedWithHints → "Solved with hints" — the outcome enum reads as prose. */
function outcomeLabel(outcome: string): string {
	const spaced = outcome.replace(/([a-z])([A-Z])/g, (_, lo: string, hi: string) => `${lo} ${hi.toLowerCase()}`);
	return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

type BodyLine = string | { quotedText: string; preserveTabStops?: true };

/** Keep learner and reveal Markdown readable but contained: a heading or
 * unclosed fence in quoted text cannot become a transcript-level block.
 * Expand citations BEFORE quoting, since that expansion adds newlines. */
function quotedMarkdown(text: string, preserveTabStops = false): string {
	// A four-column prefix keeps tabs in fenced questions at their original offsets.
	const prefix = preserveTabStops ? "  > " : "> ";
	return citationsToReadableText(text).split(/\r\n?|\n/).map(line => prefix + line).join("\n");
}

function questionBody(question: unknown, learnerRecord: boolean): BodyLine[] {
	const text = typeof question === "string" && question ? question : "(no question text)";
	if (learnerRecord) {
		const firstLine = text.split(/\r\n?|\n/).find(line => /[^ \t]/.test(line)) ?? "";
		// A leading fence needs its own line. Backtick fence info cannot contain backticks.
		// Quoting confines even an unclosed fence without changing ordinary prompt layout.
		if (/^ {0,3}(?:`{3,}[^`]*$|~{3,})/.test(firstLine)) return ["**Q:**", { quotedText: text, preserveTabStops: true }];
	}
	return [`**Q:** ${text}`];
}

function formattedTime(value: string | number | undefined): string {
	const date = new Date(value ?? NaN);
	if (!Number.isFinite(date.getTime())) return "time unavailable";
	const pad = (n: number) => String(n).padStart(2, "0");
	// Ask the zone for this instant, not for today's offset: a session can
	// cross a daylight-saving transition (even repeat a local clock hour).
	const offset = -date.getTimezoneOffset();
	const sign = offset < 0 ? "-" : "+";
	const absoluteOffset = Math.abs(offset);
	return `${String(date.getFullYear()).padStart(4, "0")}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${sign}${pad(Math.floor(absoluteOffset / 60))}:${pad(absoluteOffset % 60)}`;
}

/** Historical answers could contain strings instead of option records. */
type SavedAnswer = Partial<Omit<QuestionAnswerData, "answers">> & {
	answers?: Array<string | { label?: unknown; index?: unknown; value?: unknown } | null>;
};

function answerLabel(answer: NonNullable<SavedAnswer["answers"]>[number]): string {
	return typeof answer === "string" ? answer : typeof answer?.label === "string" ? answer.label : "";
}

function appendThinking(body: BodyLine[], answer: SavedAnswer | undefined, learnerRecord: boolean): void {
	if (learnerRecord) {
		if (typeof answer?.readingThinking === "string" && answer.readingThinking.trim()) {
			body.push("**Reading thinking:**", { quotedText: answer.readingThinking });
		}
		const thinking = answer?.thinking ?? answer?.note;
		if (typeof thinking === "string" && thinking.trim()) body.push("**Thinking:**", { quotedText: thinking });
	} else if (typeof answer?.note === "string" && answer.note) {
		body.push(`*(his thinking: ${answer.note})*`);
	}
}

function savedOptions(answer: SavedAnswer | undefined): NonNullable<QuestionAnswerData["options"]> {
	return Array.isArray(answer?.options) ? answer.options.filter(option => option && typeof option.index === "number" && typeof option.label === "string") : [];
}

const optionMarkdown = { extensions: [math()], mdastExtensions: [mathFromMarkdown()] };

/** CommonMark sees a GFM table header as prose. Check its delimiter row
 * separately: a header and delimiter must offer the same number of cells. */
function startsWithTable(source: string): boolean {
	const [header, delimiter] = source.split(/\r\n?|\n/, 2);
	// A single pipe by itself is prose, not an empty table header.
	if (!header || /^[ \t]*\|[ \t]*$/.test(header) || !delimiter || !/[|:]/.test(delimiter) || /^(?: {4}| {0,3}\t)/.test(delimiter)) return false;
	const cells = (row: string) => row.replace(/^[ \t]*\|?|\|?[ \t]*$/g, "").split("|");
	const separators = cells(delimiter);
	return separators.every(cell => /^[ \t]*:?-+:?[ \t]*$/.test(cell)) &&
		cells(header.replace(/\\[\\|]/g, "x")).length === separators.length;
}

/** GFM treats this prefix as a block even when the definition text makes
 * CommonMark see a paragraph. Brackets and backslashes can be escaped. */
function startsWithFootnote(source: string): boolean {
	const name = /^\[\^((?:\\(?:[\\[\]]|(?![\\[\]]))|[^\\[\] \t\r\n])+)\]:/.exec(source)?.[1];
	return name !== undefined && name.length <= 999;
}

function markedOption(label: string, annotation: string): string {
	const first = fromMarkdown(label, optionMarkdown).children[0];
	const start = label.slice(first?.position?.start.offset ?? 0);
	// Putting a marker on a blank first line or before an opening pipe can
	// change the label's block syntax. Move the marker rather than escaping
	// label punctuation.
	const separated = /^[^\S\r\n]*(?:[\r\n]|$)/.test(label) || /^ {0,3}\|/.test(label) ||
		(first !== undefined && (first.type !== "paragraph" || startsWithFootnote(start) || startsWithTable(start))) ||
		startsWithTable(`${annotation} ${label}`);
	// CommonMark tabs advance to four-column stops. Use a whole tab stop
	// for the list prefix when indenting blocks or tabbed continuation lines.
	const indent = separated || /[\r\n][^\r\n]*\t/.test(label) ? "    " : "  ";
	const content = label.replace(/\r\n?|\n/g, `\n${indent}`);
	const bullet = `-${indent.slice(1)}`;
	return separated ? `${bullet}${annotation}\n\n${indent}${content}` : `${bullet}${annotation} ${content}`;
}

/** The snapshot's indices and array order are DISPLAY order, not authored
 * positions. Let the answered-card projection interpret saved letters
 * and verify eligibility on older rows. Never reconstruct a shuffle or
 * print internal option values. Older string answers bind by label only
 * when it uniquely identifies an offered option; otherwise retain each
 * recorded choice separately as text. */
function optionBody(answer: SavedAnswer | undefined, kind: QuestionKind, input: unknown, projected?: Pick<QuestionAnswerData, "options" | "correctIndices">): BodyLine[] {
	const options = savedOptions(answer);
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
	const correct = new Set(kind === "quiz" && !answer?.dismissed && Array.isArray(projected?.correctIndices) ? projected.correctIndices : []);
	if (options.length > 0) body.push("**Options:**", (projected?.options ?? options).map(option => {
		const letter = letters.get(option.index);
		const annotation = [letter && `${letter}.`, selected.has(option.index) && "*(chosen)*", correct.has(option.index) && "*(correct)*"].filter(Boolean).join(" ");
		return annotation ? markedOption(option.label, annotation) : `- ${option.label.replace(/\r\n?|\n/g, "\n  ")}`;
	}).join("\n"));
	if (unbound.length > 0) body.push("**Chosen options (recorded text):**", ...unbound.map(quotedText => ({ quotedText })));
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
				if (learnerRecord) body.push(`**${label}:**`, { quotedText: text });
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
		const isChoice = result.toolName === "quiz" || result.toolName === "probe";
		const input = ctx?.answeredInputs?.get(result);
		const kind = isChoice ? "quiz" : "explain";
		// The answered card's projection may recover the public Why/reference
		// answer, question and old display labels from the preceding call. Never derive
		// a key from that call or reveal a skipped/unanswered question.
		const hasAnswer = out && typeof out.questionText === "string" && (Array.isArray(out.answers) || typeof out.correct === "boolean"
			|| out.dontKnow === true || typeof out.text === "string" || typeof out.explanation === "string" || typeof out.committed === "string");
		const presented = learnerRecord && hasAnswer && !out.dismissed && (out.kind === undefined || out.kind === kind)
			? answerForPresentation({ ...out, kind, options: savedOptions(out) }, input) : undefined;
		const body = questionBody(presented?.questionText ?? out?.questionText, learnerRecord);
		if (learnerRecord && isChoice) body.push(...optionBody(out, "quiz", input, presented));
		if (out?.dismissed === true) body.push("The learner skipped this check.");
		else if (out?.dontKnow === true) body.push("The learner did not know.");
		else if (out?.correct === true) body.push("The learner answered correctly.");
		else if (out?.correct === false) body.push("The learner answered incorrectly.");
		else if (typeof out?.text === "string" && out.text.trim()) {
			const text = `The learner answered in his own words: ${out.text.trim()}`;
			body.push(learnerRecord ? { quotedText: text } : text);
		}
		if (learnerRecord && isChoice && !out?.dismissed && !out?.dontKnow && typeof out?.confidence === "number" && Number.isFinite(out.confidence)) {
			body.push(`**Confidence:** ${out.confidence}%`);
		}
		appendThinking(body, out, learnerRecord);
		if (isChoice && typeof presented?.explanation === "string" && presented.explanation.trim()) body.push("**Explanation:**", { quotedText: presented.explanation });
		if (!isChoice && typeof presented?.committed === "string" && presented.committed.trim()) body.push("**The answer:**", { quotedText: presented.committed });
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
		const originalOutcome = typeof args?.outcome === "string" && args.outcome.trim() ? args.outcome.trim() : "";
		if (originalOutcome === "dismissed") return { heading: "Concluded", body: ["The learner skipped this problem."] };
		const amendment = (ctx.concludeAmendments ?? concludeAmendmentsOf(ctx.messages)).get(result.toolCallId);
		const effective = amendment ?? args;
		const outcome = typeof effective?.outcome === "string" && effective.outcome.trim() ? effective.outcome.trim() : "";
		const verdict = typeof effective?.verdict === "string" && effective.verdict.trim() ? effective.verdict.trim() : undefined;
		const baseLabel = outcome !== "" ? outcomeLabel(outcome) : "Concluded";
		const label = amendment ? `**${baseLabel} (amended).**` : `**${baseLabel}.**`;
		const body = [verdict !== undefined ? `${label} ${verdict}` : label];
		if (amendment?.reason.trim()) body.push(`*(Amended: ${amendment.reason.trim()})*`);
		// The reveal (owner round, 2026-10-05): the solution committed at
		// pose time — the newest cleanly-posed problem before this conclude.
		const input = problemInputForConclude(ctx.messages, result.toolCallId);
		const solution = typeof input?.modelSolution === "string" && input.modelSolution.trim() ? input.modelSolution.trim() : undefined;
		if (solution !== undefined) body.push(`> **Model solution**\n>\n> ${solution.replace(/\n/g, "\n> ")}`);
		return { heading: "Concluded", body };
	}

	if (result.toolName === "ask_user_question") {
		const body = questionBody(out?.questionText, learnerRecord);
		if (learnerRecord) {
			body.push(...optionBody(out, "ask", ctx?.answeredInputs?.get(result)));
			if (typeof out?.text === "string" && out.text.trim()) body.push({ quotedText: `The learner answered: ${out.text.trim()}` });
			if (typeof out?.other === "string" && out.other.trim()) body.push("**Other:**", { quotedText: out.other });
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

	if (message.role === "custom" && message.customType === "selected-practice-dismissed") {
		if (ctx?.selectedPractice?.dismissals.has(ctx.messages.indexOf(message))) parts.push(`### Dismissed${anchor}\n\nThe learner dismissed the problem.`);
	} else if (message.role === "custom" && message.customType === "plugin-problem-submission") {
		const selected = isSelectedPracticeSubmission(message, ctx?.selectedPractice ?? null);
		const submitted = selected ? ctx?.selectedPractice?.admittedAttempts.get(ctx.messages.indexOf(message))?.data : readPluginProblemSubmission(message.details);
		if (submitted) parts.push(`### Learner${anchor}\n\n\`\`\`json\n${JSON.stringify({ submission: submitted.submission, thinking: submitted.thinking, ...(!selected && submitted.processing ? { processing: submitted.processing } : {}) }, null, 2)}\n\`\`\``);
	} else if (learnerRecord && message.role === "custom" && message.customType === "practice-thinking") {
		const text = (message.details as { text?: unknown } | null)?.text;
		if (typeof text === "string" && text.trim()) parts.push(`### Learner (notes on the problem)${anchor}\n\n${quotedMarkdown(text)}`);
	} else if (role === "user") {
		for (const text of userFacingTextOf((message as { content: unknown }).content)) {
			parts.push(`### Learner${anchor}\n\n${learnerRecord ? quotedMarkdown(text) : citationsToReadableText(text).trim()}`);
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
		if (result.isError || result.toolName === SEND_TO_USER_TOOL || result.toolName === PRACTICE_AMEND_CONCLUDE_TOOL) return null; // retry context, output ack, or folded amendment, not separate evidence
		if (message.lhPracticePose || message.lhPracticeClose) {
			const visible = ctx?.selectedPractice?.publicResults.get(ctx.messages.indexOf(message));
			return visible ? `### ${visible.kind}${anchor}\n\n${citationsToReadableText(visible.statement)}` : null;
		}
		const { heading, body } = toolResultBody(result, ctx);
		const rendered = learnerRecord
			? body.map(line => typeof line === "string" ? citationsToReadableText(line) : quotedMarkdown(line.quotedText, line.preserveTabStops)).join("\n\n")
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
