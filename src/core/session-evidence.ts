import type { AssistantMessage, ToolCall, ToolResultMessage } from "@earendil-works/pi-ai";
import type { ChatRecord } from "./contracts/chat.ts";
import { healEncodedArguments } from "./argument-heal.ts";
import { ANTIGRAVITY_PROVIDER, antigravityPoseErrorId } from "./contracts/antigravity.ts";
import {
	nativePoseBlocked, pluginQuestionResultMatches, PRACTICE_CONCLUDE_TOOL, PRACTICE_PROBLEM_TOOL,
	SEND_TO_USER_TOOL, sendToUserText, type LhMessage,
} from "./native-messages.ts";
import { QUESTION_TOOLS, toolQuestionKind } from "./pending.ts";
import { readPluginProblemSnapshot, readPluginProblemSubmission, type PluginProblemSnapshot } from "./plugin-problems.ts";
import { readPluginQuestionAnswer, readPluginQuestionCancellation, readPluginQuestionMessageAnnotation, type PluginQuestionAnnotationRead } from "./plugin-questions.ts";
import { displayedOptionLetter, normalizeOptions, normalizeQuizType, type OptionOrder } from "./question-core.ts";
import { parseQuestionInput } from "./tool-parts.ts";

type SourcePosition = { messageId: string; messageIndex: number; partIndex: number; atMs: number | null };
type EvidenceKind = "learner_text" | "tutor_text" | "question" | "answer" | "problem" | "work" | "outcome";
interface Choice { label: string; index?: number; letter?: string }
export interface SessionEvidenceEvent extends SourcePosition {
	kind: EvidenceKind;
	text?: string;
	context?: string;
	tool?: string;
	callId?: string;
	nodeId?: string;
	questionType?: string;
	pose?: SourcePosition;
	/** Saved problem targets, from the accepted plugin snapshot or native arguments. */
	targets?: string[];
	options?: Choice[];
	choices?: Choice[];
	otherText?: string;
	thinking?: string;
	readingThinking?: string;
	correct?: boolean;
	dontKnow?: boolean;
	dismissed?: boolean;
	confidence?: number;
	revealText?: string;
	outcome?: string;
	rung?: string;
	missClass?: string;
}
export interface SideEvidenceMessage {
	threadId: string;
	messageIndex: number;
	messageId: string;
	atMs: number | null;
	role: "user" | "assistant";
	text: string;
	anchorMessageId?: string;
	anchorPartId?: string;
	anchorBlockIndex?: number;
}
export interface SessionEvidence {
	events: SessionEvidenceEvent[];
	sideMessages: SideEvidenceMessage[];
}

export interface SessionQueryCoverage { sessions: number; skipped: number; complete: boolean }
type ResultCell = string | number | null | { textPrefix: string; omittedBytes: number } | { hexPrefix: string; omittedBytes: number } | { integer: string } | { real: string };
export interface SessionQueryResult {
	columns: string[];
	rows: ResultCell[][];
	truncated: { rows: boolean; cells: boolean; bytes: boolean };
	coverage: SessionQueryCoverage;
}
export type QuerySavedSessions = (sql: string, signal?: AbortSignal) => Promise<SessionQueryResult>;

export interface SessionGrepInput {
	pattern: string;
	literal?: boolean;
	ignoreCase?: boolean;
	session_id?: string;
	limit?: number;
	context?: number;
}

type GrepRow = { session_id: string; message_index: number } & (
	| { table: "events"; part_index: number; kind: EvidenceKind }
	| { table: "side_messages"; thread_id: string; role: SideEvidenceMessage["role"] }
);
type GrepField =
	| { field: "text" | "context" | "other_text" | "thinking" | "reading_thinking" | "reveal_text" }
	| { field: "options_json" | "choices_json"; entry_index: number };
export type SessionGrepHit = GrepRow & GrepField & {
	title: string;
	snippet: string;
	/** Character offset for plain fields, one-based like SQLite substr(). */
	offset?: number;
	/** Only needed when an embedded NUL interferes with SQLite text slicing. */
	byte_offset?: number;
	context?: (GrepRow & { relative: number } & (GrepField & { snippet: string } | { field?: never }))[];
};
export interface SessionGrepResult {
	hits: SessionGrepHit[];
	truncated: { hits: boolean; excerpts: boolean; bytes: boolean };
	coverage: SessionQueryCoverage & { scanFinished: boolean };
}
export interface SessionMemory {
	query: QuerySavedSessions;
	grep: (input: SessionGrepInput, signal?: AbortSignal) => Promise<SessionGrepResult>;
}

type Assistant = LhMessage & AssistantMessage;
type Result = LhMessage & ToolResultMessage;
interface CallOccurrence {
	owner: Assistant;
	block: ToolCall;
	position: SourcePosition;
	annotation: PluginQuestionAnnotationRead;
	result?: Result;
	resultIndex?: number;
	batchResult?: boolean;
}
interface ActiveProblem {
	pose: CallOccurrence;
	solution?: string;
	plugin?: PluginProblemSnapshot;
}
const questionTools = new Set<string>(QUESTION_TOOLS);
const obj = (value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const text = (value: unknown) => typeof value === "string" && value.trim() ? value : undefined;
const string = (value: unknown) => typeof value === "string" ? value : undefined;
const bool = (value: unknown) => typeof value === "boolean" ? value : undefined;
const int = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) ? value : undefined;

/** Protect existing transcript readers from malformed records, not from
 * missing optional evidence. Reject a bad structural row instead of shifting
 * the native positions or quietly assigning it to the wrong occurrence. */
function nativeShape(message: unknown): boolean {
	const m = obj(message);
	if (!m || !text(m.id)) return false;
	switch (m.role) {
		case "assistant": return Array.isArray(m.content) && m.content.every(part => {
			const b = obj(part);
			return b && typeof b.type === "string" && (b.type !== "toolCall" || (text(b.name) && text(b.id)));
		});
		case "user": return typeof m.content === "string" || Array.isArray(m.content);
		case "toolResult": return Boolean(text(m.toolName) && text(m.toolCallId));
		case "custom": return typeof m.customType === "string";
		default: return false;
	}
}

function position(message: LhMessage, messageIndex: number, partIndex = 0): SourcePosition {
	return { messageId: message.id, messageIndex, partIndex, atMs: int(message.timestamp) ?? null };
}

/** A successful practice call can retain the model's JSON-encoded scalar
 * even though the tool boundary decoded it before validation. */
function acceptedPracticeValue(raw: unknown): string | undefined {
	const value = text(raw);
	if (!value) return undefined;
	try {
		const decoded: unknown = JSON.parse(value);
		return decoded === null ? undefined : typeof decoded === "string" ? decoded : value;
	} catch { return value; }
}

function toolMetadata(call: CallOccurrence) {
	return { tool: call.block.name, callId: call.block.id };
}

/** Native tool IDs can recur. Resolve ordinary results to the preceding
 * physical occurrence, never an overwritten owner in a newer generation.
 * Plugin questions carry stronger host-written occurrence authority. */
function occurrences(messages: readonly LhMessage[]) {
	const byOwner = new Map<string, Map<number, CallOccurrence>>();
	const latest = new Map<string, CallOccurrence | null>();
	let latestAssistant: string | undefined;
	for (const [index, m] of messages.entries()) {
		if (m.role === "assistant") {
			latestAssistant = m.id;
			const calls = new Map<number, CallOccurrence>();
			byOwner.set(m.id, calls);
			const ids = new Set<string>();
			for (const [part, block] of m.content.entries()) {
				if (block.type !== "toolCall") continue;
				const call: CallOccurrence = { owner: m, block, position: position(m, index, part), annotation: readPluginQuestionMessageAnnotation(m, part) };
				calls.set(part, call);
				if (ids.has(block.id)) latest.set(block.id, null); // ambiguous sibling IDs
				else { ids.add(block.id); latest.set(block.id, call); }
			}
		} else if (m.role === "toolResult") {
			const cancellation = obj(m.details)?.kind === "plugin-question-cancelled" ? readPluginQuestionCancellation(m.details) : null;
			const exact = m.lhQuestionOccurrence ?? cancellation?.occurrence;
			const candidate = exact ? byOwner.get(exact.messageId)?.get(exact.contentIndex) : latest.get(m.toolCallId);
			if (!candidate || candidate.result || candidate.block.name !== m.toolName || candidate.block.id !== m.toolCallId) continue;
			if (candidate.annotation.status !== "absent" && !pluginQuestionResultMatches(m, {
				messageId: candidate.owner.id, contentIndex: candidate.position.partIndex, toolCallId: candidate.block.id, toolName: candidate.block.name,
			}, candidate.annotation)) continue;
			if (exact && candidate.annotation.status === "absent") continue;
			candidate.result = m;
			candidate.resultIndex = index;
			candidate.batchResult = candidate.owner.id === latestAssistant;
		}
	}
	return byOwner;
}

function renderedOptions(value: unknown, order?: OptionOrder): Choice[] | undefined {
	if (!Array.isArray(value)) return;
	const result: Choice[] = [];
	for (const saved of value) {
		if (typeof saved === "string") { if (text(saved)) result.push({ label: saved }); continue; }
		const option = obj(saved);
		const label = text(option?.label);
		if (!label) continue;
		const index = int(option?.index);
		const letter = text(option?.letter) ?? (index !== undefined ? displayedOptionLetter(order, index) : undefined);
		result.push({ label, index, letter });
	}
	return result.length ? result : undefined;
}

function questionEvidence(call: CallOccurrence): { pose: SessionEvidenceEvent; answer?: SessionEvidenceEvent } | undefined {
	const { annotation, block, result, resultIndex } = call;
	if (annotation.status === "posed") {
		const snapshot = annotation.snapshot;
		const input = snapshot.input;
		const pose: SessionEvidenceEvent = { ...call.position, ...toolMetadata(call), kind: "question", text: input.question,
			nodeId: "nodeId" in input ? input.nodeId : undefined, questionType: "type" in input ? input.type : undefined };
		if (!result || resultIndex === undefined) return { pose };
		const answer = readPluginQuestionAnswer(result.details, snapshot);
		const dismissed = readPluginQuestionCancellation(result.details, snapshot)?.reason === "dismissed";
		// Host cancellations (e.g. incompatible plugin contract) are not
		// learner skips and do not supply a past attempt.
		return { pose, ...(answer || dismissed ? { answer: {
			...position(result, resultIndex), ...toolMetadata(call), kind: "answer", pose: call.position,
			thinking: text(answer?.thinking), readingThinking: text(answer?.readingThinking), dismissed: dismissed ? true : undefined,
		} } : {}) };
	}
	if (annotation.status !== "absent" || !questionTools.has(block.name) || result?.isError) return;
	const expected = toolQuestionKind(block.name);
	const candidate = obj(result?.details);
	const saved = candidate && text(candidate.questionText) && (candidate.kind === undefined || candidate.kind === expected) ? candidate : undefined;
	const args = obj(block.arguments);
	const input = parseQuestionInput(block.name, args);
	const question = input?.question ?? text(saved?.questionText);
	if (!question) return;
	const options = input && "options" in input && input.options?.length ? normalizeOptions(input.options).map(option => ({ label: option.label })) : undefined;
	const pose: SessionEvidenceEvent = { ...call.position, ...toolMetadata(call), kind: "question", text: question, context: text(input?.details),
		nodeId: text(args?.nodeId), questionType: normalizeQuizType(input && "type" in input ? input.type : saved?.questionType), options };
	if (!result || resultIndex === undefined || !saved) return { pose };
	const answer: SessionEvidenceEvent = { ...position(result, resultIndex), ...toolMetadata(call), kind: "answer", pose: call.position };
	if (saved.dismissed === true) return { pose, answer: { ...answer, dismissed: true } };
	const mapping = obj(saved.optionOrder);
	const order = mapping && Object.values(mapping).every(value => int(value) !== undefined) ? mapping as OptionOrder : undefined;
	const fields = {
		text: text(saved.text), choices: renderedOptions(saved.answers, order), otherText: text(saved.other),
		thinking: text(saved.thinking ?? saved.note), readingThinking: text(saved.readingThinking),
		dontKnow: bool(saved.dontKnow), correct: expected === "quiz" && saved.dontKnow !== true ? bool(saved.correct) : undefined,
		dismissed: bool(saved.dismissed), confidence: expected === "quiz" && saved.dontKnow !== true ? int(saved.confidence) : undefined,
	};
	// A saved acknowledgement/null or question-only envelope does not expose
	// the commitment. A learner answer can be a choice, image, reasoning,
	// explicitly not knowing, or older free-text evidence.
	const recorded = !!(fields.text || fields.choices || fields.otherText || fields.thinking || fields.readingThinking ||
		fields.dontKnow || fields.correct !== undefined || text(saved.answeredAt));
	if (!recorded) return { pose };
	const revealText = expected === "quiz" ? text(input && "explanation" in input ? input.explanation : saved.explanation)
		: expected === "explain" ? text(input && "correctAnswer" in input ? input.correctAnswer : saved.committed) : undefined;
	return { pose, answer: { ...answer, ...fields, options: renderedOptions(saved.options, order), revealText } };
}

function cleanCall(call: CallOccurrence, nativeErrors: ReadonlyMap<string, { event: LhMessage; index: number }>): boolean {
	const { owner, block, result, position } = call;
	if (owner.stopReason === "aborted" || owner.stopReason === "error" || owner.stopReason === "pending" ||
		(owner.stopReason === "length" && !result) || block.argumentsError) return false;
	if (owner.provider !== ANTIGRAVITY_PROVIDER) return true;
	const terminal = nativeErrors.get(antigravityPoseErrorId(owner.id));
	return !terminal || terminal.index <= position.messageIndex || !nativePoseBlocked(owner, [terminal.event]);
}

function sideEvidence(record: ChatRecord): SideEvidenceMessage[] | null {
	const out: SideEvidenceMessage[] = [];
	if (record.sideChats === undefined) return out;
	if (!Array.isArray(record.sideChats)) return null;
	const ids = new Set<string>();
	for (const thread of record.sideChats) {
		if (!thread || !text(thread.id) || !Array.isArray(thread.messages) || ids.has(thread.id)) return null;
		ids.add(thread.id);
		for (const [messageIndex, entry] of thread.messages.entries()) {
			if (!entry || !text(entry.id) || typeof entry.text !== "string" || (entry.role !== "user" && entry.role !== "assistant")) return null;
			if (entry.pending) continue;
			const at = typeof entry.at === "string" ? Date.parse(entry.at) : NaN;
			out.push({ threadId: thread.id, messageIndex, messageId: entry.id, atMs: Number.isFinite(at) ? at : null, role: entry.role, text: entry.text,
				anchorMessageId: text(thread.anchor?.messageId), anchorPartId: text(thread.anchor?.partId), anchorBlockIndex: int(thread.anchor?.blockIndex) });
		}
	}
	return out;
}

/** Project only original learner-facing evidence in this saved file. Do not
 * use compacted provider replay, inherited history, or model/tool internals. */
export function projectSessionEvidence(record: ChatRecord): SessionEvidence | null {
	const messages = record.messages;
	const identities = new Set(messages.map(m => m?.id));
	if (identities.size !== messages.length || !messages.every(nativeShape)) return null;
	const sideMessages = sideEvidence(record);
	if (!sideMessages) return null;
	const byOwner = occurrences(messages);
	const nativeErrors = new Map<string, { event: LhMessage; index: number }>();
	for (const [index, event] of messages.entries()) {
		if (event.role === "assistant" && event.provider === ANTIGRAVITY_PROVIDER && event.stopReason === "error") nativeErrors.set(event.id, { event, index });
	}
	const events: SessionEvidenceEvent[] = [];
	const resultEvents = new Map<number, SessionEvidenceEvent>();
	let active: ActiveProblem | undefined;
	for (const [index, m] of messages.entries()) {
		if (m.role === "user") {
			const content = typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content;
			for (const [part, block] of content.entries()) {
				if (block?.type === "text" && text(block.text)) events.push({ ...position(m, index, part), kind: "learner_text", text: block.text });
			}
		} else if (m.role === "assistant") {
			for (const [part, block] of m.content.entries()) {
				if (block.type === "text" && text(block.text)) {
					events.push({ ...position(m, index, part), kind: "tutor_text", text: block.text });
					continue;
				}
				const call = byOwner.get(m.id)?.get(part);
				if (!call || !cleanCall(call, nativeErrors)) continue;
				if (call.block.name === SEND_TO_USER_TOOL) {
					const prose = sendToUserText(call.block);
					if (prose && !call.result?.isError) events.push({ ...call.position, ...toolMetadata(call), kind: "tutor_text", text: prose });
					continue;
				}
				const question = questionEvidence(call);
				if (question) {
					events.push(question.pose);
					if (question.answer && call.resultIndex !== undefined) resultEvents.set(call.resultIndex, question.answer);
					continue;
				}
				if (!call.batchResult || !call.result || call.resultIndex === undefined || call.result.isError !== false || call.annotation.status !== "absent") continue;
				// Use authored call order for the practice fold, even if results
				// within the batch were saved in a different order. A later
				// pose's commitment must not become this conclude's reveal.
				if (call.block.name === PRACTICE_CONCLUDE_TOOL) {
					const args = obj(call.block.arguments);
					const outcome = acceptedPracticeValue(args?.outcome);
					// The original dismiss marker already records the skip; the later
					// host-synthesized call is replay context, not a second outcome.
					if (outcome === "dismissed" && m.provider === "synthetic" && m.model === "synthetic-conclude") continue;
					resultEvents.set(call.resultIndex, { ...position(call.result, call.resultIndex), ...toolMetadata(call), kind: "outcome", pose: active?.pose.position, outcome,
						...(outcome === "dismissed" ? { dismissed: true } : { text: text(args?.verdict), rung: acceptedPracticeValue(args?.rung), missClass: text(args?.missClass),
							revealText: active?.solution ?? text(args?.solutionReveal) }) });
					active = undefined;
					continue;
				}
				const savedProblem = obj(call.result.details)?.pluginProblem;
				const snapshot = call.block.name !== PRACTICE_PROBLEM_TOOL && savedProblem ? readPluginProblemSnapshot(savedProblem) : null;
				const plugin = snapshot?.protocolVersion === 1 ? snapshot : undefined;
				const input = plugin?.input ?? (call.block.name === PRACTICE_PROBLEM_TOOL ? obj(call.block.arguments) : undefined);
				const statement = text(input?.statement);
				if (!statement) continue;
				active = { pose: call, solution: text(input?.modelSolution), plugin };
				// Pi saves raw arguments even when validation healed a JSON-encoded list.
				const { target } = healEncodedArguments(input, { properties: { target: { type: "array" } } }) as { target?: unknown };
				events.push({ ...call.position, ...toolMetadata(call), kind: "problem", text: statement,
					...(Array.isArray(target) && target.every(id => typeof id === "string") ? { targets: target } : {}) });
			}
		} else if (m.role === "toolResult") {
			const row = resultEvents.get(index);
			if (row) events.push(row);
		} else if (m.role === "custom") {
			const details = obj(m.details);
			if (m.customType === "practice-thinking" && text(details?.text)) {
				const pose = active?.pose.block.id === details?.problemCallId ? active?.pose : undefined;
				events.push({ ...position(m, index), kind: "work", text: string(details?.text), pose: pose?.position });
			} else if (m.customType === "plugin-problem-submission" && active?.plugin) {
				const plugin = active.plugin;
				const saved = readPluginProblemSubmission(m.details);
				if (saved?.problemId === plugin.problemId && saved.pluginId === plugin.pluginId && saved.typeId === plugin.typeId && saved.contractVersion === plugin.contractVersion && text(saved.thinking)) {
					events.push({ ...position(m, index), kind: "work", text: saved.thinking, pose: active.pose.position });
				}
			} else if (m.customType === "problem-dismissed" && text(details?.problemCallId)) {
				const pose = active?.pose.block.id === details?.problemCallId ? active?.pose : undefined;
				events.push({ ...position(m, index), kind: "outcome", outcome: "dismissed", dismissed: true, pose: pose?.position });
				if (pose) active = undefined;
			}
		}
	}
	return { events, sideMessages };
}