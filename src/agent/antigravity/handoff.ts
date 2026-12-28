import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ImageContent, JsonValue, TextContent } from "@earendil-works/pi-ai";
import { activeCompactionOf, keptIndexFor } from "../../core/compaction.ts";
import { toLlmMessages, type LhMarkerMessage, type LhMessage } from "../../core/native-messages.ts";
import { pluginQuestionOccurrenceKey, type PluginQuestionOccurrence } from "../../core/plugin-questions.ts";
import type { AcpContentBlock } from "./acp-client.ts";

const HEADER = "Earlier conversation (historical context, not a new request). Each JSON line records a past message or event:";
const IMAGE_OMITTED = "[Historical image omitted]";
const HEADER_BYTES = Buffer.byteLength(JSON.stringify([{ type: "text", text: HEADER }]));
export const ACP_HANDOFF_MAX_BYTES: number | undefined = 256 * 1024;

type Content = string | readonly (TextContent | ImageContent)[];

function historyContent(content: Content): string | string[] {
	return typeof content === "string" ? content : content.map(part => part.type === "image" ? IMAGE_OMITTED : part.text);
}

type PreparedInput = { message: AssistantMessage; contentIndex: number; arguments: JsonValue };

function assistantEntry(message: AssistantMessage, onlyCalls?: ReadonlySet<number>, prepared?: PreparedInput): object | undefined {
	const content = message.content.flatMap((part, index): object[] => {
		if (onlyCalls && !onlyCalls.has(index)) return [];
		if (part.type === "text") return part.text ? [{ type: "text", text: part.text }] : [];
		if (part.type === "toolCall") return [{ type: "tool call", id: part.id, name: part.name, arguments: prepared?.message === message && prepared.contentIndex === index ? prepared.arguments : part.arguments }];
		return []; // No hidden thinking or provider signatures.
	});
	return content.length ? { role: "assistant", stopReason: message.stopReason, content } : undefined;
}

function historyEntry(message: AgentMessage, prepared?: PreparedInput): object | undefined {
	switch (message.role) {
		case "user":
		case "custom": {
			// Use the existing model-facing citation/marker rules without a
			// cross-message compaction cut. Which entries to include is the
			// caller's decision, not a side effect of rendering.
			const projected = toLlmMessages([message])[0];
			if (projected?.role !== "user") return;
			const content = historyContent(projected.content);
			return message.role === "user" ? { role: "user", content }
				: { role: "host context", kind: (message as LhMarkerMessage).customType, content };
		}
		case "assistant":
			return assistantEntry(message, undefined, prepared);
		case "toolResult":
			// Preserve actual occurrences, including learner answers and
			// cancellations, but never invent a result for a pending call.
			return { role: "tool result", callId: message.toolCallId, name: message.toolName, isError: message.isError, content: historyContent(message.content) };
	}
}

function omitInlineImage(_key: string, value: unknown): unknown {
	// Tool arguments can contain native image blocks too. Do not copy their
	// bytes (or trust their MIME label) into the historical context.
	if (value !== null && typeof value === "object" && "type" in value && value.type === "image" && "data" in value && typeof value.data === "string") return IMAGE_OMITTED;
	return value;
}

type Line = { text: string; bytes: number };

function historyLine(entry: object, renderedText = false): Line {
	const text = JSON.stringify(entry, omitInlineImage);
	// Each rendered line adds one real newline. In serialized ACP JSON the
	// escaped newline costs two bytes, exactly replacing the outer quotes.
	return { text, bytes: renderedText ? Buffer.byteLength(text) + 1 : Buffer.byteLength(JSON.stringify(text)) };
}

function byteCap(maxBytes: number | undefined): number {
	if (maxBytes === undefined) return Infinity;
	if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new RangeError("Invalid ACP handoff byte cap");
	return maxBytes;
}

function historyBlocks(lines: readonly Line[]): AcpContentBlock[] {
	return lines.length ? [{ type: "text", text: [HEADER, ...lines.map(line => line.text)].join("\n") }] : [];
}

/** Render the already selected history. No inference, history selection, or
 * mutation. A missing result means the caller's selection did not fit; an
 * empty array means nothing in it was model-facing. The cap counts serialized
 * ACP block bytes, including text/JSON escaping, not JS string length. */
export function renderAcpHistoryHandoff(messages: readonly AgentMessage[], maxBytes?: number): AcpContentBlock[] | undefined {
	const cap = byteCap(maxBytes);
	const lines: Line[] = [];
	let bytes = HEADER_BYTES;
	for (const message of messages) {
		const entry = historyEntry(message);
		if (!entry) continue;
		const line = historyLine(entry);
		bytes += line.bytes;
		if (bytes > cap) return;
		lines.push(line);
	}
	return cap >= 2 ? historyBlocks(lines) : undefined; // JSON encoding of no blocks is `[]`.
}

export interface AcpHistoryHandoffOptions {
	/** Omit to use ACP_HANDOFF_MAX_BYTES; explicitly pass undefined for no ceiling. */
	maxBytes?: number | undefined;
	/** Main lesson replay counts rendered text rather than serialized ACP blocks. */
	byteMeasure?: "rendered-text";
	/** A verified native resume's intervening delta must not apply a fresh history cut. */
	applyCompaction?: boolean;
	/** The split current suffix, used only to locate the active marker and its cut. */
	compactionTail?: readonly AgentMessage[];
	/** Current input's tool results whose uniquely identified call is in history. */
	requiredToolCallIds?: ReadonlySet<string>;
	/** Use record identity for results referencing a potentially reused tool call ID. */
	requiredToolCallOccurrences?: readonly PluginQuestionOccurrence[];
	/** Exact validated results for calls already in a verified native resume. */
	requiredResults?: ReadonlySet<AgentMessage>;
	/** Required model-facing lesson state, projected by the caller (e.g. side lesson). */
	lessonContext?: string;
	/** Optional spoiler-safe side lesson, already grouped by canonical turns. */
	lessonTurns?: readonly { timestamp: number; text: string }[];
	/** Exact fresh managed input occurrence; use its already-saved prepared arguments. */
	preparedInput?: PreparedInput;
}

function occurrenceKey(message: AssistantMessage, index: number, call: { id: string; name: string }): string {
	return pluginQuestionOccurrenceKey({ messageId: (message as LhMessage).id, contentIndex: index, toolCallId: call.id, toolName: call.name });
}

function requiredLines(messages: readonly AgentMessage[], options: AcpHistoryHandoffOptions, lineFor: (entry: object) => Line): Map<number, Line> | undefined {
	const occurrences = new Set(options.requiredToolCallOccurrences?.map(pluginQuestionOccurrenceKey));
	const ids = new Set(options.requiredToolCallIds);
	for (const occurrence of options.requiredToolCallOccurrences ?? []) ids.delete(occurrence.toolCallId);
	const results = new Set(options.requiredResults);
	const foundIds = new Set<string>();
	const lines = new Map<number, Line>();
	for (let index = 0; index < messages.length && (ids.size || occurrences.size || results.size); index++) {
		const message = messages[index]!;
		if (message.role === "toolResult" && results.delete(message)) lines.set(index, lineFor(historyEntry(message)!));
		if (message.role !== "assistant") continue;
		const calls = new Set<number>();
		for (const [contentIndex, call] of message.content.entries()) {
			if (call.type !== "toolCall") continue;
			if (ids.has(call.id)) {
				if (foundIds.has(call.id)) return; // A bare ID cannot disambiguate reused occurrences.
				foundIds.add(call.id);
				calls.add(contentIndex);
			} else if (occurrences.delete(occurrenceKey(message, contentIndex, call))) {
				calls.add(contentIndex);
			}
		}
		if (calls.size) lines.set(index, lineFor(assistantEntry(message, calls, options.preparedInput)!));
	}
	if (foundIds.size === ids.size && !occurrences.size && !results.size) return lines;
}

/** Cut at a learner input after the preceding response, keeping queued
 * inputs, custom context and tool traffic together. Do not cut between a
 * call and its result even when a parked question was answered later. */
export function acpHistoryTurnStarts(messages: readonly AgentMessage[]): number[] {
	const starts = [0];
	const callStarts = new Map<string, number>();
	const occurrences = new Map<string, number>();
	let responded = false;
	for (const [index, message] of messages.entries()) {
		if (message.role === "user" && responded) {
			starts.push(index);
			responded = false;
		}
		if (message.role === "assistant") {
			responded = true;
			for (const [contentIndex, call] of message.content.entries()) {
				if (call.type !== "toolCall") continue;
				callStarts.set(JSON.stringify([call.name, call.id]), index);
				occurrences.set(occurrenceKey(message, contentIndex, call), index);
			}
		} else if (message.role === "toolResult") {
			responded = true;
			const binding = (message as LhMessage).lhQuestionOccurrence;
			const owner = binding ? occurrences.get(pluginQuestionOccurrenceKey(binding))
				: callStarts.get(JSON.stringify([message.toolName, message.toolCallId]));
			if (owner !== undefined) while (starts.at(-1)! > owner) starts.pop();
		}
	}
	return starts;
}

function projectedTurnTimestamp(messages: readonly AgentMessage[], start: number, end: number, prepared?: PreparedInput): number | undefined {
	for (let i = end - 1; i >= start; i--) {
		const message = messages[i]!;
		// A summary can be rendered as context, but does not date a turn.
		if (message.role === "custom" && message.customType === "compaction") continue;
		if (historyEntry(message, prepared)) return message.timestamp;
	}
}

/** Select from the split canonical prefix, never from the current input.
 * Follow the ordinary provider's compaction cut and marker projection, but
 * give the renderer only real tool occurrences, not wire-only pair repairs.
 * Undefined means required context is unavailable or cannot fit. */
export function selectAcpHistoryHandoff(history: readonly AgentMessage[], options: AcpHistoryHandoffOptions = {}): AcpContentBlock[] | undefined {
	const cap = byteCap(Object.hasOwn(options, "maxBytes") ? options.maxBytes : ACP_HANDOFF_MAX_BYTES);
	const renderedText = options.byteMeasure === "rendered-text";
	if (!renderedText && cap < 2) return;
	const lineFor = (entry: object) => historyLine(entry, renderedText);
	const tail = options.applyCompaction === false ? undefined : options.compactionTail;
	const record = (tail?.length ? [...history, ...tail] : history) as readonly LhMessage[];
	const active = options.applyCompaction === false ? null : activeCompactionOf(record);
	const cut = active ? keptIndexFor(record, active) : -1;
	// With the marker in the split input, the runtime omits it from the
	// current request even when its first-kept entry is index zero.
	const summaryMarker = active && (cut > 0 || (cut === 0 && !history.includes(active))) ? active : null;
	const messages = history.slice(Math.max(0, cut)).filter(message =>
		message.role !== "system" &&
		(message.role !== "assistant" || (message.stopReason !== "aborted" && message.stopReason !== "error")) &&
		(!summaryMarker || message.role !== "custom" || message.customType !== "compaction"));

	// Every host uses the same priority: exact pending call/validated batch
	// first, necessary lesson state second, then any safe summary, then turns.
	const required = requiredLines(messages, options, lineFor);
	if (!required) return; // Never recover a required entry from before the active cut.
	let remaining = cap - (renderedText ? Buffer.byteLength(HEADER) : HEADER_BYTES);
	for (const line of required.values()) remaining -= line.bytes;
	if (remaining < 0 && required.size) return;
	const lesson = options.lessonContext && lineFor({ role: "host context", kind: "lesson", content: options.lessonContext });
	if (lesson) {
		if (lesson.bytes > remaining) return;
		remaining -= lesson.bytes;
	}

	const summaryEntry = summaryMarker ? historyEntry(summaryMarker) : undefined;
	const summary = summaryEntry ? lineFor(summaryEntry) : undefined;
	const lines: Line[] = [];
	if (lesson) lines.push(lesson);
	if (summary && summary.bytes <= remaining) {
		lines.push(summary);
		remaining -= summary.bytes;
	}

	// Reserve only the exact calls/results. If their full turns also fit,
	// replace the reserved lines with the full entries rather than duplicating.
	const turns: Line[][] = [];
	const starts = messages.length ? acpHistoryTurnStarts(messages) : [];
	const lessonTurns = options.lessonTurns ?? [];
	let latestLessonTurn = lessonTurns.length - 1;
	let kept = messages.length;
	let datedThrough = -1;
	let timestamp: number | undefined;
	while (starts.length || latestLessonTurn >= 0) {
		// Preserve each conversation's order. Only compare its last visible
		// contribution with the newest remaining quote, never a raw tail.
		const quoted = lessonTurns[latestLessonTurn];
		const start = starts.at(-1);
		if (quoted && start !== undefined && datedThrough !== kept) {
			timestamp = projectedTurnTimestamp(messages, start, kept, options.preparedInput);
			datedThrough = kept;
		}
		if (quoted && (start === undefined || (timestamp !== undefined && quoted.timestamp > timestamp))) {
			const line = lineFor({ role: "host context", kind: "lesson turn", content: quoted.text });
			if (line.bytes > remaining) break;
			turns.push([line]);
			remaining -= line.bytes;
			latestLessonTurn--;
			continue;
		}
		if (start === undefined) break;
		starts.pop();
		const turn: Line[] = [];
		let cost = 0;
		for (let i = start; i < kept && cost <= remaining; i++) {
			const entry = historyEntry(messages[i]!, options.preparedInput);
			if (!entry) continue;
			const line = lineFor(entry);
			cost += line.bytes - (required.get(i)?.bytes ?? 0);
			turn.push(line);
		}
		if (cost > remaining) break; // Drop the oldest prefix of whole turns, not scattered items.
		turns.push(turn);
		kept = start;
		remaining -= cost;
	}
	for (const [index, line] of required) if (index < kept) lines.push(line);
	for (const turn of turns.reverse()) for (const line of turn) lines.push(line);
	return historyBlocks(lines);
}
