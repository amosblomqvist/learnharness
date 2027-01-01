/**
 * Generated session names: what the naming model reads, and which replies
 * are usable as a name.
 */
import { citationsToReadableText } from "./citations.ts";
import type { ChatRecord } from "./contracts/chat.ts";
import { TITLE_MAX_CHARS } from "./contracts/graph.ts";
import { failedOutputCallIds, userFacingTextOf, type GraphContextPick, type LhMessage } from "./native-messages.ts";
import { QUESTION_TOOLS } from "./pending.ts";

const MAX_CONTEXT = 8_000;
const MAX_MESSAGE = 2_000;
const MAX_TOPICS = 1_000;
/** Kept free for the tutor's messages, which often name the subject. */
const TUTOR_SHARE = 2_000;
const CUT = "\n[...]\n";

export const SESSION_NAME_PROMPT =
	"Name this learning session so the learner can recognize it in a list weeks later. Reply with the name only. " +
	"Name the subject being learned, not the request or the teaching method. " +
	"Use the learner's language, sentence case and 2 to 5 words. " +
	"Keep the detail that tells it apart from similar topics. " +
	'No quotes, no ending punctuation, and no filler such as "Learning" or "Introduction to". ' +
	"Don't copy and shorten the message.";

/** Regenerate has the whole session and its current name to work from. */
export const REGENERATE_NAME_PROMPT =
	`${SESSION_NAME_PROMPT}\n\n` +
	"Rename this session, now called CURRENT NAME. Name the main subject of the LEARNER messages: " +
	"the broader subject when related topics built up, or the latest subject when the learner clearly moved to a different one. " +
	"Side questions and single examples belong to the main subject. " +
	"Use the TUTOR messages and topic lists to decode vague messages. " +
	"Carry over whatever in CURRENT NAME is still accurate.";

/** Keep the start and end of a long text. */
function shorten(text: string, limit: number): string {
	if (text.length <= limit) return text;
	const head = Math.ceil((limit - CUT.length) * 0.7);
	return `${text.slice(0, head)}${CUT}${text.slice(text.length - (limit - CUT.length - head))}`.toWellFormed();
}

/** The questions and problems a reply posed. It can consist of only that call. */
function posedTexts(message: Extract<LhMessage, { role: "assistant" }>): string[] {
	return message.content.flatMap((block) => {
		if (block.type !== "toolCall") return [];
		const input = block.arguments as { question?: unknown; statement?: unknown } | undefined;
		const text = block.name === "problem" ? input?.statement
			: (QUESTION_TOOLS as readonly string[]).includes(block.name) ? input?.question : undefined;
		return typeof text === "string" && text.trim() ? [text] : [];
	});
}

/** What the tutor said in one message; empty for failed or stopped replies. */
export function tutorTextOf(message: LhMessage, failedOutputs?: ReadonlySet<string>): string {
	if (message.role !== "assistant" || message.stopReason === "error" || message.stopReason === "aborted") return "";
	return [...userFacingTextOf(message.content, failedOutputs), ...posedTexts(message)].join("\n").trim();
}

function learnerTextOf(message: LhMessage): string {
	return message.role === "user" ? citationsToReadableText(userFacingTextOf(message.content).join("\n")).trim() : "";
}

/** The session as naming input, within a fixed size: map picks and plan
 * topics, the first learner message, later learner messages, then the
 * tutor's, newest first. Null when nothing says what the session is about. */
export function sessionNameContext(record: Pick<ChatRecord, "messages" | "tree">): string | null {
	const failedOutputs = failedOutputCallIds(record.messages);
	const learner: { index: number; text: string }[] = [];
	const tutor: { index: number; text: string }[] = [];
	const picks: string[] = [];
	record.messages.forEach((message, index) => {
		if (message.role === "custom" && message.customType === "graph-context") {
			const { propositions } = message.details as { propositions?: GraphContextPick[] };
			picks.push(...(propositions ?? []).map((pick) => pick.name));
		}
		const said = learnerTextOf(message);
		if (said) learner.push({ index, text: said });
		const reply = tutorTextOf(message, failedOutputs);
		if (reply) tutor.push({ index, text: reply });
	});

	const topics = [
		...(picks.length ? [`TOPICS PICKED FROM THE KNOWLEDGE MAP:\n${shorten(picks.join("\n"), MAX_TOPICS)}`] : []),
		...(record.tree?.nodes.length ? [`LESSON PLAN TOPICS:\n${shorten(record.tree.nodes.map((node) => node.title).join("\n"), MAX_TOPICS)}`] : []),
	];
	if (!topics.length && !learner.length && !tutor.length) return null;

	let left = MAX_CONTEXT - topics.join("\n\n").length;
	const chosen: { index: number; text: string }[] = [];
	const add = (label: string, entry: { index: number; text: string }, reserve: number) => {
		const limit = Math.min(MAX_MESSAGE, left - reserve) - label.length - 4;
		if (limit <= CUT.length) return;
		const text = `${label}:\n${shorten(entry.text, limit)}`;
		chosen.push({ index: entry.index, text });
		left -= text.length + 2;
	};
	const [first, ...later] = learner;
	if (first) add("LEARNER", first, 0);
	for (const entry of later.toReversed()) add("LEARNER", entry, TUTOR_SHARE);
	for (const entry of tutor.toReversed()) add("TUTOR", entry, 0);
	return [...topics, ...chosen.sort((a, b) => a.index - b.index).map((entry) => entry.text)].join("\n\n");
}

/** The model's reply as a name, or null when it is not a single short line. */
export function parseSessionName(reply: string): string | null {
	const lines = reply.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
	if (lines.length !== 1) return null;
	const name = lines[0]!
		.replace(/^(?:title|name|session name)\s*:\s*/i, "")
		.replace(/^(\*\*|["'`“‘«「])(.+?)(\*\*|["'`”’»」])$/u, "$2")
		.replace(/[.。]+$/u, "")
		.replace(/\s+/g, " ")
		.trim();
	return name && name.length <= TITLE_MAX_CHARS ? name : null;
}
