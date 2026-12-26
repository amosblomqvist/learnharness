/** Internal plugin-record planner. Native graph extraction has its own projection. */
import { createHash } from "node:crypto";
import type { CoverageEntry } from "./contracts/graph.ts";
import { copyImmutableData } from "./immutable-data.ts";
import { selectedPracticeHistoryOf, type LhMessage } from "./native-messages.ts";
import type { PluginRecordBatch, PluginRecordPracticeConclusion, PluginRecordPracticeProblem } from "./plugins.ts";

interface TranscriptSlot {
	readonly message: LhMessage;
	readonly fingerprint: string;
	readonly tokens: number;
}

export interface RecordTranscript {
	readonly messages: readonly LhMessage[];
	readonly slots: readonly TranscriptSlot[];
	readonly practiceProblems: readonly PluginRecordPracticeProblem[];
}

type PlannedBatch = Pick<PluginRecordBatch, "batchId" | "messages" | "context">;

const digest = (text: string): string => createHash("sha256").update(text).digest("hex");

// The input is decoded saved JSON, not provider events or arbitrary plugin objects.
// Sort object keys recursively; array order and exact text are evidence.
function canonicalJson(value: unknown): string {
	return JSON.stringify(value, (_key, item: unknown) => item !== null && typeof item === "object" && !Array.isArray(item)
		? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
		: item);
}

/** Saved meaning, not provider bookkeeping. Strip opaque transport signatures
 * only from native blocks, never from tool arguments, details or annotations. */
export function fingerprintRecordMessage(message: LhMessage): string {
	const { id, role, timestamp } = message;
	const content = Array.isArray(message.content) ? message.content.map(block => {
		switch (block?.type) {
			case "text": { const { textSignature: _signature, ...meaning } = block; return meaning; }
			case "thinking": { const { thinkingSignature: _signature, ...meaning } = block; return meaning; }
			case "toolCall": { const { thoughtSignature: _signature, ...meaning } = block; return meaning; }
			default: return block;
		}
	}) : message.content;
	const base = { id, role, timestamp, content };
	switch (role) {
		case "custom": return digest(canonicalJson({ ...base, customType: message.customType, display: message.display, details: message.details,
			lhPracticeAttempt: message.lhPracticeAttempt }));
		case "toolResult": return digest(canonicalJson({ ...base, toolCallId: message.toolCallId, toolName: message.toolName, isError: message.isError,
			details: message.details, lhQuestionOccurrence: message.lhQuestionOccurrence, lhPracticeTarget: message.lhPracticeTarget,
			lhPracticePose: message.lhPracticePose, lhPracticeClose: message.lhPracticeClose,
			nestedCalls: message.nestedCalls && { complete: message.nestedCalls.complete, calls: message.nestedCalls.calls.map(({ durationMs: _timing, ...call }) => call) } }));
		case "assistant": return digest(canonicalJson({ ...base, stopReason: message.stopReason, errorMessage: message.errorMessage, lhQuestions: message.lhQuestions,
			lhPracticePoseAttempts: message.lhPracticePoseAttempts, lhPracticeCloseAttempts: message.lhPracticeCloseAttempts }));
		default: return digest(canonicalJson(base));
	}
}

/** Capture the saved wire messages, unfiltered. Estimate cost from raw
 * content length/4 separately from the semantic revision. Capture is data,
 * not authority to commit after the transcript changes. */
export function captureRecordTranscript(savedMessages: readonly LhMessage[]): RecordTranscript {
	// Give the ownership helper a fresh root so even an already shallow-frozen
	// input cannot be mistaken for success if the helper falls back.
	const messages = copyImmutableData([...savedMessages]);
	if (!Object.isFrozen(messages)) throw new Error("Could not capture saved extraction transcript");
	const slots = Object.freeze(messages.map(message => Object.freeze({
		message,
		fingerprint: fingerprintRecordMessage(message),
		tokens: Math.max(1, Math.ceil(JSON.stringify(message.content ?? null).length / 4)),
	})));
	const practiceProblems = Object.freeze((selectedPracticeHistoryOf(messages)?.problems ?? []).map(({ pose, poseResultIndex, attempts, end }) => {
		const { problemId, pluginId, typeId, contractVersion, input } = pose.snapshot;
		const relation: PluginRecordPracticeProblem = copyImmutableData({
			problem: { problemId, pluginId, typeId, contractVersion, occurrence: pose.occurrence, resultMessageIndex: poseResultIndex, input },
			attempts: attempts.map(({ messageId, messageIndex }) => ({ messageId, messageIndex })),
			...(end ? { end: end.kind === "dismissed"
				? { kind: end.kind, messageId: messages[end.messageIndex]!.id, messageIndex: end.messageIndex }
				: { kind: end.kind, close: { typeId: end.close.typeId, contractVersion: end.close.contractVersion, occurrence: end.close.occurrence,
					resultMessageId: messages[end.messageIndex]!.id, resultMessageIndex: end.messageIndex, input: end.close.input } } } : {}),
		});
		if (!Object.isFrozen(relation)) throw new Error("Could not capture selected practice evidence");
		return relation;
	}));
	return Object.freeze({ messages, slots, practiceProblems });
}

/** An append can invalidate a previously exact acknowledgment (for example by
 * duplicating its message ID). Ordinary appends still leave the lease intact. */
export function recordTranscriptStillCurrent(captured: RecordTranscript, current: readonly LhMessage[], recordOwner?: string): boolean {
	if (current.length < captured.slots.length || captured.slots.some(({ message, fingerprint }, index) => {
		const next = current[index];
		return next?.id !== message.id || fingerprintRecordMessage(next) !== fingerprint;
	})) return false;
	if (current.length === captured.slots.length) return true;
	// Compare what the fold admits from the captured prefix. Evidence in the suffix is
	// ordinary progress; the prefix gaining or losing evidence isn't, because this run
	// would cover those messages without the relation a fresh capture has.
	const admitted = (messages: readonly LhMessage[]) => {
		const inPrefix = (index: number) => index < captured.slots.length;
		return JSON.stringify((selectedPracticeHistoryOf(messages)?.problems ?? [])
			.filter(({ pose, poseResultIndex }) => pose.snapshot.pluginId === recordOwner && inPrefix(poseResultIndex))
			.map(({ poseResultIndex, attempts, end }) => [poseResultIndex, attempts.map(({ messageIndex }) => messageIndex).filter(inPrefix),
				end && inPrefix(end.messageIndex) ? end.messageIndex : null]));
	};
	return admitted(captured.messages) === admitted(current);
}

const callKey = (id: string, name: string) => JSON.stringify([id, name]);

/** Map a call's message index to the farthest uncovered result it must carry.
 * An ordinary result can match a unique id/name in the most recent assistant's
 * result window (closed by a new assistant or learner message). A host-bound
 * answer/cancellation can match an older occurrence by message/position/id/name.
 * No guessing through an ambiguous or contradictory link; the context still
 * holds the evidence. Grouping doesn't decide whether a result was successful. */
function callSpans(messages: readonly LhMessage[], uncovered: ReadonlySet<number>): Map<number, number> {
	const assistants = new Map<string, number | null>();
	const calls = new Map<string, number | null>();
	const ends = new Map<number, number>();
	let latestAssistant: number | undefined;
	for (const [index, message] of messages.entries()) {
		if (message.role === "assistant") {
			assistants.set(message.id, assistants.has(message.id) ? null : index);
			latestAssistant = index;
			calls.clear();
			for (const [position, block] of message.content.entries()) {
				if (block?.type !== "toolCall") continue;
				const key = callKey(block.id, block.name);
				calls.set(key, calls.has(key) ? null : position);
			}
			continue;
		}
		if (message.role === "user") {
			latestAssistant = undefined;
			calls.clear();
		}
		if (message.role !== "toolResult" || !uncovered.has(index)) continue;
		let callIndex: number | undefined;
		if (message.lhQuestionOccurrence !== undefined) {
			const occurrence = message.lhQuestionOccurrence;
			const bound = occurrence && assistants.get(occurrence.messageId);
			if (typeof bound === "number") {
				const assistant = messages[bound];
				const block = assistant?.role === "assistant" ? assistant.content[occurrence.contentIndex] : undefined;
				if (Number.isSafeInteger(occurrence.contentIndex) && occurrence.contentIndex >= 0 && block?.type === "toolCall" &&
					block.id === occurrence.toolCallId && block.name === occurrence.toolName && block.id === message.toolCallId && block.name === message.toolName) {
					callIndex = bound;
				}
			}
		} else if (typeof calls.get(callKey(message.toolCallId, message.toolName)) === "number") {
			callIndex = latestAssistant;
		}
		if (callIndex !== undefined && uncovered.has(callIndex)) ends.set(callIndex, index);
	}
	return ends;
}

export function recordExtractionCoverage(transcript: RecordTranscript, coverage: readonly CoverageEntry[], chatId: string) {
	const covered = new Set(coverage.filter(row => row.chatId === chatId).map(row => row.fp));
	const uncovered = new Set<number>();
	const pending: number[] = [];
	let coveredTokens = 0, uncoveredTokens = 0;
	for (const [index, slot] of transcript.slots.entries()) {
		if (covered.has(slot.fingerprint)) coveredTokens += slot.tokens;
		else { uncovered.add(index); pending.push(index); uncoveredTokens += slot.tokens; }
	}

	return { uncovered, pending, coveredTokens, uncoveredTokens, coveredCount: transcript.slots.length - pending.length, uncoveredCount: pending.length };
}

/** Oldest uncovered members once each, in wire order. Merge overlapping
 * call/result spans, skipping covered positions even within a span. Treat a
 * unit as indivisible even if it exceeds the budget. No wait for future results. */
export function planRecordExtraction(transcript: RecordTranscript, coverage: readonly CoverageEntry[], chatId: string, chunkTokens: number, recordOwner?: string): {
	readonly batches: readonly PlannedBatch[];
	readonly coveredTokens: number;
	readonly uncoveredTokens: number;
	readonly coveredCount: number;
	readonly uncoveredCount: number;
} {
	if (!Number.isFinite(chunkTokens) || chunkTokens <= 0) throw new Error("Expected a positive record extraction budget");
	const { uncovered, pending, ...metrics } = recordExtractionCoverage(transcript, coverage, chatId);
	const ends = callSpans(transcript.messages, uncovered);
	const ownedCloses = new Map<number, PluginRecordPracticeConclusion>();
	const practiceProblems = Object.freeze(transcript.practiceProblems.filter(({ problem }) => problem.pluginId === recordOwner));
	for (const { problem, attempts, end } of practiceProblems) {
		if (end?.kind === "concluded") ownedCloses.set(end.close.resultMessageIndex, Object.freeze({ problem, close: end.close, attempts }));
	}
	const batches: PlannedBatch[] = [];
	let batch: number[] = [], batchTokens = 0;
	const flush = () => {
		if (!batch.length) return;
		const fingerprints = Object.freeze(batch.map(index => transcript.slots[index]!.fingerprint));
		const practiceConclusions = batch.flatMap(index => {
			const relation = ownedCloses.get(index);
			return relation ? [relation] : [];
		});
		batches.push(Object.freeze({
			batchId: digest(JSON.stringify(fingerprints)),
			messages: Object.freeze(batch.map(index => transcript.messages[index]!)),
			context: Object.freeze({ messages: transcript.messages, batchMessageIndexes: Object.freeze(batch), batchMessageFingerprints: fingerprints,
				...(practiceConclusions.length ? { practiceConclusions: Object.freeze(practiceConclusions) } : {}),
				...(practiceProblems.length ? { practiceProblems } : {}),
			}),
		}));
		batch = [];
		batchTokens = 0;
	};
	for (let cursor = 0; cursor < pending.length;) {
		const start = cursor;
		let end = pending[cursor]!, unitTokens = 0;
		do {
			const index = pending[cursor++]!;
			end = Math.max(end, ends.get(index) ?? index);
			unitTokens += transcript.slots[index]!.tokens;
		} while (cursor < pending.length && pending[cursor]! <= end);
		if (batch.length && batchTokens + unitTokens > chunkTokens) flush();
		for (let i = start; i < cursor; i++) batch.push(pending[i]!);
		batchTokens += unitTokens;
	}
	flush();
	return Object.freeze({ batches: Object.freeze(batches), ...metrics });
}
