/**
 * THE TEACHING ASSISTANT'S CHECK, the pure half: what one teacher turn
 * showed the learner, which reported render failures belong to it, what the
 * assistant model is given to read, the note that goes back to the teacher,
 * and where a check's card sits in the transcript.
 *
 * The assistant runs after a prober, teacher or practice turn settles
 * (server/assistant-check.ts). Rendering happens only in the browser, so a
 * failed diagram or formula reaches the server as a RenderFailure the client
 * posts; it is matched to a turn by its source text.
 *
 * Client-safe: no node imports. Not part of the core barrel.
 */

import type { AssistantMessage, ToolResultMessage } from "@earendil-works/pi-ai";
import type { AssistantCheck, AssistantFinding, ChatKind } from "./contracts/chat.ts";
import { citationsToReadableText } from "./citations.ts";
import { memoryTokens } from "./memory.ts";
import {
	failedOutputCallIds,
	nativeInputCause,
	recapTextBlocks,
	sendToUserText,
	SEND_TO_USER_TOOL,
	type LhMarkerMessage,
	type LhMessage,
} from "./native-messages.ts";
import type { LhViewMessage } from "./view.ts";

// ─── render failures ─────────────────────────────────────────────────────────

/** One block the learner's app could not render. `code-block`: a plugin code
 *  block (tikz, smiles, abc). `mermaid`: the built-in diagram. `math`: a
 *  KaTeX formula. */
export interface RenderFailure {
	kind: "code-block" | "mermaid" | "math";
	/** The fence language of a code block. */
	language?: string;
	/** The block's source as the teacher wrote it. */
	source: string;
	/** The error the learner was shown. */
	error: string;
	/** The message the block is in, as the reporting view knows it. A hint
	 *  only: a view still streaming has not learned the saved id yet. */
	messageId?: string;
}

export const RENDER_FAILURE_KINDS = ["code-block", "mermaid", "math"] as const;
/** What one report may carry; anything larger is refused by the route. */
export const RENDER_FAILURE_MAX_PER_REPORT = 20;
export const RENDER_FAILURE_MAX_SOURCE_CHARS = 20_000;
export const RENDER_FAILURE_MAX_ERROR_CHARS = 2_000;
export const RENDER_FAILURE_MAX_LANGUAGE_CHARS = 40;
export const RENDER_FAILURE_MAX_MESSAGE_ID_CHARS = 200;

/** Whitespace differs between what the model wrote and what the renderer
 *  was handed (trailing newlines, re-indented fences): compare without it. */
function squash(text: string): string {
	return text.replace(/\s+/g, "");
}

/** A stable fingerprint of the failing block (not of the error text: the
 *  same block failing again is the same failure). FNV-1a, client-safe. */
export function renderFailureKey(failure: Pick<RenderFailure, "kind" | "language" | "source">): string {
	const text = squash(failure.source);
	let hash = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) {
		hash ^= text.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193);
	}
	return `${failure.kind}:${failure.language ?? ""}:${text.length}:${(hash >>> 0).toString(16)}`;
}

/** A report body's `failures`, validated. Null when the shape is wrong. */
export function parseRenderFailures(value: unknown): RenderFailure[] | null {
	if (!Array.isArray(value) || value.length === 0 || value.length > RENDER_FAILURE_MAX_PER_REPORT) return null;
	const out: RenderFailure[] = [];
	for (const item of value) {
		if (!item || typeof item !== "object") return null;
		const { kind, language, source, error, messageId } = item as Record<string, unknown>;
		if (typeof kind !== "string" || !(RENDER_FAILURE_KINDS as readonly string[]).includes(kind)) return null;
		if (typeof source !== "string" || !source.trim() || source.length > RENDER_FAILURE_MAX_SOURCE_CHARS) return null;
		if (typeof error !== "string" || !error.trim() || error.length > RENDER_FAILURE_MAX_ERROR_CHARS) return null;
		if (language !== undefined && (typeof language !== "string" || language.length > RENDER_FAILURE_MAX_LANGUAGE_CHARS || !/^[\w+#.-]*$/.test(language))) return null;
		if (messageId !== undefined && (typeof messageId !== "string" || messageId.length > RENDER_FAILURE_MAX_MESSAGE_ID_CHARS)) return null;
		out.push({ kind: kind as RenderFailure["kind"], ...(language ? { language } : {}), source, error, ...(messageId ? { messageId } : {}) });
	}
	return out;
}

// ─── what a turn showed the learner ──────────────────────────────────────────

function stringsIn(value: unknown, out: string[]): void {
	if (typeof value === "string") out.push(value);
	else if (Array.isArray(value)) for (const item of value) stringsIn(item, out);
	else if (value && typeof value === "object") for (const item of Object.values(value)) stringsIn(item, out);
}

/** The teacher's text the learner's app renders from these messages: prose,
 *  send_to_user messages, and every string in a tool call's arguments (a
 *  question's text and options are rendered too). Failed output calls and
 *  recaps folded into thinking are not shown, so they are left out. */
export function learnerVisibleTexts(messages: readonly LhMessage[]): string[] {
	const failed = failedOutputCallIds(messages);
	const recap = recapTextBlocks(messages, failed);
	const out: string[] = [];
	for (const message of messages) {
		if (message.role !== "assistant") continue;
		if (message.stopReason === "error" || message.stopReason === "aborted") continue;
		const recapIndexes = recap.get(message.id);
		for (const [index, block] of message.content.entries()) {
			if (block.type === "text") {
				if (!recapIndexes?.has(index) && block.text.trim()) out.push(block.text);
			} else if (block.type === "toolCall") {
				if (failed.has(block.id)) continue;
				if (block.name === SEND_TO_USER_TOOL) {
					const prose = sendToUserText(block);
					if (prose) out.push(prose);
				} else stringsIn(block.arguments, out);
			}
		}
	}
	return out;
}

/** Whether these messages put anything in front of the learner. */
export function hasLearnerVisibleOutput(messages: readonly LhMessage[]): boolean {
	return learnerVisibleTexts(messages).some((text) => text.trim().length > 0);
}

/** The reported failures whose source is in what these messages showed. */
export function matchRenderFailures<T extends Pick<RenderFailure, "source">>(failures: readonly T[], messages: readonly LhMessage[]): T[] {
	if (failures.length === 0) return [];
	const corpus = learnerVisibleTexts(messages).map(squash);
	return failures.filter((failure) => {
		const needle = squash(failure.source);
		return needle.length > 0 && corpus.some((text) => text.includes(needle));
	});
}

/** One reported failure placed in the record: the message whose output
 *  holds the block, and the key that names this occurrence. The same block
 *  reported again (a reload) lands on the same occurrence; the same source
 *  written again in a later message is a new one. */
export interface LocatedRenderFailure {
	failure: RenderFailure;
	messageId: string;
	/** `<fingerprint>@<messageId>`: what a check records as handled. */
	key: string;
}

/** Place reported failures in `messages` (in record order). The report's
 *  own `messageId` wins when that message really shows the block; otherwise
 *  the latest message that shows it. A failure no message shows is dropped,
 *  and two reports of one occurrence collapse into one. */
export function locateRenderFailures(failures: readonly RenderFailure[], messages: readonly LhMessage[]): LocatedRenderFailure[] {
	if (failures.length === 0) return [];
	const shown = messages.filter((message) => message.role === "assistant").map((message) => ({ id: message.id, texts: learnerVisibleTexts([message]).map(squash) }));
	const out = new Map<string, LocatedRenderFailure>();
	for (const failure of failures) {
		const needle = squash(failure.source);
		if (!needle) continue;
		const holders = shown.filter((message) => message.texts.some((text) => text.includes(needle)));
		const holder = holders.find((message) => message.id === failure.messageId) ?? holders[holders.length - 1];
		if (!holder) continue;
		const key = `${renderFailureKey(failure)}@${holder.id}`;
		if (!out.has(key)) out.set(key, { failure, messageId: holder.id, key });
	}
	return [...out.values()];
}

/** A turn that ended in a provider error or an abort is not checked. */
export function turnEndedBadly(turn: readonly LhMessage[]): boolean {
	const assistants = turn.filter((message): message is LhMessage & AssistantMessage => message.role === "assistant");
	const last = assistants[assistants.length - 1];
	return !last || last.stopReason === "error" || last.stopReason === "aborted";
}

/** The last assistant message of a turn: where its card shows and what its
 *  usage entry points at. Null when the turn has none. */
export function checkAnchorOf(turn: readonly LhMessage[]): string | null {
	for (let i = turn.length - 1; i >= 0; i--) if (turn[i]!.role === "assistant") return turn[i]!.id;
	return null;
}

/** Index of the learner's last input (a message, an answer, a practice
 *  submission), or -1. Automatic markers and tool traffic are not input. */
function lastLearnerIndex(messages: readonly LhMessage[]): number {
	for (let i = messages.length - 1; i >= 0; i--) {
		if (nativeInputCause(messages[i] as never, messages.slice(0, i) as never) === "learner") return i;
	}
	return -1;
}

/** Everything the agent has produced since the learner last spoke. A render
 *  failure reported late is acted on only when it is in here. */
export function messagesSinceLearner(messages: readonly LhMessage[]): LhMessage[] {
	return messages.slice(lastLearnerIndex(messages) + 1);
}

/** Automatic repairs in a row before the assistant stops asking the teacher. */
export const ASSISTANT_REPAIR_LIMIT = 2;

/** How many assistant-check notes reached the teacher since the learner last
 *  spoke: the count the repair limit applies to. Derived from the record, so
 *  any learner input resets it. */
export function assistantRepairCount(messages: readonly LhMessage[]): number {
	return messagesSinceLearner(messages).filter((message) => message.role === "custom" && message.customType === "assistant-check").length;
}

// ─── the assistant model's input ─────────────────────────────────────────────

/** The earlier conversation is context only: about this many tokens of its end. */
export const ASSISTANT_CONTEXT_BUDGET_TOKENS = 8000;
const EARLIER_TOOL_ARGS_MAX_CHARS = 1000;
const TURN_TOOL_ARGS_MAX_CHARS = 6000;
const TURN_TOOL_RESULT_MAX_CHARS = 2000;
const EARLIER_RESULT_MAX_CHARS = 600;
const OMITTED_LINE = "[… earlier conversation omitted …]";

function clip(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max)}…` : text;
}

function json(value: unknown, max: number): string {
	let text: string;
	try { text = JSON.stringify(value) ?? ""; } catch { text = ""; }
	return clip(text, max);
}

function textOf(content: unknown): string {
	if (typeof content === "string") return citationsToReadableText(content);
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const block of content as Array<string | { type?: string; text?: unknown }>) {
		if (typeof block === "string") parts.push(citationsToReadableText(block));
		else if (block?.type === "text" && typeof block.text === "string") parts.push(citationsToReadableText(block.text));
	}
	return parts.join("\n");
}

/** One message as a labeled block, or null when it adds nothing. `checked`
 *  messages keep their tool results and long arguments; earlier ones are context. */
function segment(message: LhMessage, checked: boolean, failed: ReadonlySet<string>, recap: ReadonlySet<number> | undefined): string | null {
	if (message.role === "user") {
		const text = textOf(message.content).trim();
		return text ? `[LEARNER] ${text}` : null;
	}
	if (message.role === "custom") {
		const marker = message as LhMarkerMessage;
		if (marker.customType === "practice-thinking" || marker.customType === "plugin-problem-submission") {
			const text = textOf(marker.content).trim();
			return text ? `[LEARNER] ${text}` : null;
		}
		if (marker.customType === "subagent-steer" || marker.customType === "subagent-abort" || marker.customType === "assistant-check") {
			return marker.content.trim() ? `[SYSTEM NOTE TO THE TEACHER] ${clip(marker.content.trim(), checked ? TURN_TOOL_RESULT_MAX_CHARS : EARLIER_RESULT_MAX_CHARS)}` : null;
		}
		return null;
	}
	if (message.role === "toolResult") {
		const result = message as ToolResultMessage;
		const text = textOf(result.content).trim();
		if (!text) return null;
		return `(result of ${result.toolName}${result.isError ? ", an error" : ""}: ${clip(text, checked ? TURN_TOOL_RESULT_MAX_CHARS : EARLIER_RESULT_MAX_CHARS)})`;
	}
	if (message.role === "assistant") {
		if (message.stopReason === "error" || message.stopReason === "aborted") return null;
		const blocks: string[] = [];
		for (const [index, block] of message.content.entries()) {
			if (block.type === "text") {
				if (!recap?.has(index) && block.text.trim()) blocks.push(block.text.trim());
			} else if (block.type === "toolCall") {
				if (failed.has(block.id)) continue;
				if (block.name === SEND_TO_USER_TOOL) {
					const prose = sendToUserText(block);
					if (prose) blocks.push(prose.trim());
				} else {
					const args = json(block.arguments, checked ? TURN_TOOL_ARGS_MAX_CHARS : EARLIER_TOOL_ARGS_MAX_CHARS);
					blocks.push(args && args !== "{}" ? `(tool call ${block.name}: ${args})` : `(tool call ${block.name})`);
				}
			}
			// thinking is the teacher's private scratch
		}
		return blocks.length > 0 ? `[TEACHER] ${blocks.join("\n")}` : null;
	}
	return null;
}

/** The longest suffix of `text` that fits `tokens`. */
function clipEndToTokens(text: string, tokens: number): string {
	let low = 0;
	let high = text.length;
	while (low < high) {
		const mid = Math.ceil((low + high) / 2);
		if (memoryTokens(text.slice(text.length - mid)) <= tokens) low = mid; else high = mid - 1;
	}
	return text.slice(text.length - low);
}

/** The session as the assistant reads it: the checked turn whole, and the
 *  end of what came before it within `budgetTokens`. */
export function serializeForAssistant(
	messages: readonly LhMessage[],
	checkedIds: ReadonlySet<string>,
	opts: { budgetTokens?: number } = {},
): { earlier: string; turn: string } {
	const budget = opts.budgetTokens ?? ASSISTANT_CONTEXT_BUDGET_TOKENS;
	const failed = failedOutputCallIds(messages);
	const recap = recapTextBlocks(messages, failed);
	const first = messages.findIndex((message) => checkedIds.has(message.id));
	const before: string[] = [];
	const turn: string[] = [];
	for (const [index, message] of messages.entries()) {
		const checked = checkedIds.has(message.id);
		if (!checked && first !== -1 && index > first) continue; // later than the checked turn
		const text = segment(message, checked, failed, recap.get(message.id));
		if (text) (checked ? turn : before).push(text);
	}
	const kept: string[] = [];
	let used = 0;
	let cut = false;
	for (let i = before.length - 1; i >= 0; i--) {
		const tokens = memoryTokens(before[i]!);
		if (used + tokens <= budget) { kept.unshift(before[i]!); used += tokens; continue; }
		const room = budget - used;
		if (room > 0) kept.unshift(`…${clipEndToTokens(before[i]!, room)}`);
		cut = true;
		break;
	}
	return { earlier: [...(cut ? [OMITTED_LINE] : []), ...kept].join("\n\n"), turn: turn.join("\n\n") };
}

const KIND_LINE: Record<ChatKind, string> = {
	teach: "teaching session",
	practice: "practice session",
	intake: "interview about the learner's background and goals",
};

function failureLabel(failure: RenderFailure): string {
	if (failure.kind === "math") return "A formula";
	if (failure.kind === "mermaid") return "The `mermaid` diagram";
	return failure.language ? `The \`${failure.language}\` block` : "A code block";
}

function indent(text: string): string {
	return text.split("\n").map((line) => `   ${line}`).join("\n");
}

/** The user prompt of one check. `renderOnly`: a failure reported after the
 *  turn was already checked, so only the failures are in scope. */
export function assistantCheckPrompt(input: {
	kind: ChatKind | undefined;
	earlier: string;
	turn: string;
	failures: readonly RenderFailure[];
	renderOnly?: boolean;
}): string {
	const failures = input.failures.length === 0 ? "None recorded." : input.failures.map((failure, index) =>
		`${index + 1}. ${failureLabel(failure)} failed to render.\n   Error shown to the learner: ${failure.error}\n   Source:\n${indent(failure.source)}`).join("\n\n");
	return [
		`Session kind: ${KIND_LINE[input.kind ?? "teach"]}`,
		`Earlier conversation (context only):\n\n${input.earlier || "(none)"}`,
		`The teacher's latest turn (check this):\n\n${input.turn || "(nothing shown)"}`,
		`Render failures recorded for this turn:\n\n${failures}`,
		...(input.renderOnly ? ["Scope of this check: the render failures listed above only. The rest of the turn has already been checked; report nothing else."] : []),
	].join("\n\n---\n\n");
}

// ─── the note to the teacher ─────────────────────────────────────────────────

export const ASSISTANT_STEER_INTRO = "Teaching assistant check: part of what you just sent did not display correctly for the learner. Fix it in this turn. Send the corrected part again (only that part, not the whole message), tell the learner in one line that it replaces the broken one, then continue where you left off.";
export const ASSISTANT_STEER_PRACTICE_RULE = "Send it as plain text. Do not call conclude or problem for this; the current problem stays open.";

/** The messages a card's buttons send as the learner. */
export const ASSISTANT_REDO_NOW_TEXT = "Part of your last message did not display correctly. Please fix it before I answer.";
export const ASSISTANT_SEND_INTRO = "The teaching assistant flagged the following in your earlier message. Check each point and correct it if it is right:";

/** What "Send to teacher" sends for these findings. */
export function assistantSendText(findings: readonly AssistantFinding[]): string {
	return `${ASSISTANT_SEND_INTRO}\n\n${findings.map((finding, index) => `${index + 1}. ${finding.summary}\n${finding.detail}`).join("\n\n")}`;
}

/** The split the two outcomes work from: `render` findings pair with the
 *  reported failures in order (the prompt lists them numbered and asks for
 *  one each); a failure the assistant said nothing about still gets a finding. */
export function splitFindings(failures: readonly RenderFailure[], findings: readonly AssistantFinding[]): {
	repairable: AssistantFinding[];
	content: AssistantFinding[];
	/** The assistant's finding for each failure, by failure index (undefined: none). */
	diagnoses: Array<AssistantFinding | undefined>;
	/** Render findings beyond the reported failures, and presentation findings. */
	extra: AssistantFinding[];
} {
	const render = findings.filter((finding) => finding.category === "render");
	const diagnoses = failures.map((_, index) => render[index]);
	const extra = [...render.slice(failures.length), ...findings.filter((finding) => finding.category === "presentation")];
	const repairable: AssistantFinding[] = [
		...failures.map((failure, index): AssistantFinding => diagnoses[index] ?? {
			category: "render",
			summary: `${failureLabel(failure)} failed to render.`,
			detail: failure.error,
		}),
		...extra,
	];
	return { repairable, content: findings.filter((finding) => finding.category === "content"), diagnoses, extra };
}

/** The model-facing text of the note. */
export function assistantSteerText(input: {
	kind: ChatKind | undefined;
	failures: readonly RenderFailure[];
	diagnoses: ReadonlyArray<AssistantFinding | undefined>;
	extra: readonly AssistantFinding[];
}): string {
	const items: string[] = [];
	for (const [index, failure] of input.failures.entries()) {
		const diagnosis = input.diagnoses[index];
		items.push([
			`${failureLabel(failure)} failed to render. The learner saw this error and the raw source instead of the ${failure.kind === "math" ? "formula" : "figure"}:`,
			indent(failure.error),
			...(diagnosis ? [indent(`Likely cause and fix (from the teaching assistant): ${diagnosis.detail}`)] : []),
			"   Source that failed:",
			indent(failure.source),
		].join("\n"));
	}
	for (const finding of input.extra) items.push(`(${finding.category}) ${finding.summary}\n${indent(finding.detail)}`);
	const intro = input.kind === "practice" ? `${ASSISTANT_STEER_INTRO} ${ASSISTANT_STEER_PRACTICE_RULE}` : ASSISTANT_STEER_INTRO;
	return `${intro}\n\n${items.map((item, index) => `${index + 1}. ${item}`).join("\n\n")}`;
}

export function assistantSteerId(checkId: string): string {
	return `steer_${checkId}`;
}

/** The marker the wake pipeline delivers. Never rendered: the check's card
 *  shows the learner what was found. No jobId in the details (it is not a job). */
export function buildAssistantCheckSteer(chatId: string, checkId: string, content: string, failureKeys: readonly string[] = []): LhMarkerMessage {
	return {
		id: assistantSteerId(checkId),
		role: "custom",
		customType: "assistant-check",
		content,
		display: false,
		details: { chatId, checkId, failureKeys: [...failureKeys] },
		timestamp: Date.now(),
	};
}

/** Whether a check's note has reached the transcript. */
export function assistantRepairDelivered(check: Pick<AssistantCheck, "repair">, messages: readonly LhMessage[]): boolean {
	return !!check.repair && messages.some((message) => message.id === check.repair!.steerId);
}

// ─── the card ────────────────────────────────────────────────────────────────

/** A saved check as the client reads it (GET /api/chats/:id/assistant-checks). */
export type AssistantCheckView = Omit<AssistantCheck, "repair" | "failureKeys"> & {
	/** `queued`: the note waits for the teacher's next turn. `delivered`: it is in the transcript. */
	repair?: "queued" | "delivered";
};

// ─── where a card shows ──────────────────────────────────────────────────────

/** Per assistant view message, the part index a check's card renders before
 *  (parts.length: after the last part): right after the step its anchor
 *  message produced. A dismissed check, or one whose anchor is not in the
 *  view, has no place. */
export function assistantCheckAnchors<T extends Pick<AssistantCheck, "messageId" | "dismissedAt">>(view: readonly LhViewMessage[], checks: readonly T[]): Map<string, Map<number, T[]>> {
	const out = new Map<string, Map<number, T[]>>();
	const shown = checks.filter((check) => !check.dismissedAt);
	if (shown.length === 0) return out;
	for (const message of view) {
		if (message.role !== "assistant") continue;
		for (const check of shown) {
			const start = message.parts.findIndex((part) => part.type === "step-start" && part.sourceMessageId === check.messageId);
			if (start === -1) continue;
			let end = message.parts.length;
			for (let i = start + 1; i < message.parts.length; i++) {
				if (message.parts[i]!.type === "step-start") { end = i; break; }
			}
			let places = out.get(message.id);
			if (!places) out.set(message.id, places = new Map());
			const list = places.get(end) ?? [];
			list.push(check);
			places.set(end, list);
		}
	}
	return out;
}
