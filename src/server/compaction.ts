/**
 * THE COMPACTION SERVICE (owner round 14, 2026-10-05): the trigger
 * plumbing around core/compaction's pure cuts and markers.
 *
 * TOPOLOGY (why this is simple): question and problem poses TERMINATE
 * their runs, so the "user is thinking" pause is always a BETWEEN-RUNS
 * window. Compaction therefore never touches a live run:
 *
 *   - SETTLE KICK — a turn settles (onFinish, after persist) and the
 *     projected context is over threshold: the summary starts NOW, in
 *     the background, while the learner reads/answers — usually done
 *     long before the next input arrives.
 *   - TURN-START GATE — every turn (client POST or wake) awaits any
 *     in-flight compaction for its chat BEFORE appends or beginTurn;
 *     if the record is STILL over threshold (cold sessions, kicks that
 *     lost their engine), compaction runs synchronously inside the
 *     request. Structurally gated: nothing model-facing for the chat
 *     interleaves with a running compaction (owner ruling — minimal
 *     surface for anything to go wrong).
 *   - OVERFLOW RECOVERY — a run that dies on context length needs no
 *     special path: the next turn's gate compacts and the fresh run
 *     starts small.
 *
 * The summary is written by the session's OWN conversation model (owner
 * ruling) via the zero-tool one-shot sub-agent seam; its usage lands in
 * the chat's append-only turns log (the money channel) keyed by the
 * marker's id.
 */

import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Usage } from "@earendil-works/pi-ai";
import {
	activeCompactionOf,
	activeProblemOccurrenceOf,
	nativeInputCause,
	pluginQuestionCallsOf,
	questionCallsOf,
	buildCompactionPrompt,
	compactionCutIndex,
	COMPACTION_RESERVE_TOKENS,
	CONTEXT_ESTIMATE_CHARS_PER_TOKEN,
	estimateContextTokens,
	estimateMessageTokens,
	estimateTokens,
	newCompactionMarker,
	planTreeToText,
	serializeForSummary,
	toLlmMessages,
	type CompactionDetails,
	type ContextUsageModel,
	type ChatRecord,
	type LhMessage,
	type LhMarkerMessage,
} from "../core/index.ts";
import { emit } from "../core/events.ts";
import type { ChatStore } from "../core/ports.ts";
import type { PiEngine } from "../agent/models.ts";
import { runSubagent } from "../agent/subagents/pi-run.ts";
import { ANTIGRAVITY_PROVIDER } from "../core/contracts/antigravity.ts";
import type { TurnUsage } from "../core/contracts.ts";
import { ANTIGRAVITY_MAX_PROMPT_BYTES, antigravityPromptBytes, assertAntigravityPromptFits } from "../agent/antigravity/prompt-budget.ts";
import { sideContextWindow } from "./side-context-budget.ts";
import { isTurnRunning } from "./turn-liveness.ts";

/** The summarizer's system prompt — server-owned operational framing,
 *  not model-facing doctrine (buildCompactionPrompt carries the shape). */
const SUMMARIZER_SYSTEM_PROMPT =
	"You are the session-compaction summarizer for a tutoring agent. You receive the transcript span to summarize and write exactly the summary the instructions demand — nothing else, no preamble, no meta-commentary.";

/** The one-shot summary call: zero tools, one turn, text out. The engine
 *  is the chat's own conversation engine (owner ruling: the session's
 *  model writes its own summary). Injectable for tests. */
export type Summarizer = (prompt: string, engine: PiEngine) => Promise<{ summary: string; usage: Usage }>;

/** The production summarizer over the sub-agent seam. */
async function subagentSummarizer(prompt: string, engine: PiEngine): Promise<{ summary: string; usage: Usage }> {
	let usage: Usage = {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 0,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
	const { text, newMessages } = await runSubagent([], {
		// The engine override is always present (the chat's own conversation
		// engine — owner ruling), so the role label never resolves an
		// engine; "researcher" is the least-wrong existing ModelRole label
		// for a one-shot text job (the cast documents the dead path).
		role: "researcher" as never,
		prompt,
		engine,
		systemPrompt: SUMMARIZER_SYSTEM_PROMPT,
		// Operational work for the foreground conversation, not a worker task.
		bypassWorkerRequestAdmission: true,
		onUsage: (u) => {
			usage = u;
		},
	});
	// A provider-declared incomplete response is not a usable checkpoint,
	// even when it contains nonempty text. Match Pi's compaction failure
	// semantics: leave the existing history and prior summary untouched.
	if (newMessages.some((message) => message.role === "assistant" && message.stopReason === "length")) {
		throw new Error("Compaction summary hit the output limit and is incomplete");
	}
	return { summary: text, usage };
}

/** Everything the service needs from its host (chat-handler wires the
 *  production versions; tests inject). */
export interface CompactionDeps {
	/** Eligibility only for NEW runs; structural waits still apply. */
	canStart?: () => boolean;
	chatStore: ChatStore;
	/** The chat's conversation engine — also the summarizer's unless summaryEngine is set. */
	engine: PiEngine;
	/** A different summarizer (Antigravity sessions summarize with a chosen model). */
	summaryEngine?: PiEngine;
	/** provider:id of the summarizer (usage + marker provenance). */
	modelId: string;
	/** The session kind (summarizer wording: tutor vs practice). */
	kind: "teach" | "practice" | "probe";
	/** The effective trigger threshold, RESOLVED by the caller:
	 *  min(settings threshold, contextWindow − reserve) — the owner's
	 *  effective-trigger ruling. The catalog window lookup is the
	 *  caller's (chat-handler has the model id at hand). */
	thresholdTokens: number;
	/** Opt-in reasoning accounting; absent/false uses the original heuristic. */
	includeReasoning?: boolean;
	/** The composed system prompt's token estimate (chars/4) — the
	 *  projection the provider actually receives starts with it. */
	systemPromptTokens: number;
	/** Trigger against a prospective request without recording/summarizing
	 * its new cargo. The cut and summary still use only saved history. */
	projectMessages?: (record: ChatRecord) => readonly LhMessage[];
	/** Injectable summarizer (tests); default = the sub-agent one-shot. */
	summarize?: Summarizer;
}

// ─── the registry (module-global on globalThis, jobs.ts's pattern) ─────────

interface CompactionState {
	inFlight: Map<string, Promise<void>>;
}
const g = globalThis as typeof globalThis & { __lhCompaction?: CompactionState };
function state(): CompactionState {
	return (g.__lhCompaction ??= { inFlight: new Map() });
}

/** Is a compaction running for this chat? (The client status event's
 *  server-side twin — tests and the SSE emitter read it.) */
export function compactionInFlight(chatId: string): boolean {
	return state().inFlight.has(chatId);
}

/** Await any in-flight compaction for the chat — the structural gate
 *  every model interaction for the chat passes through. */
export async function awaitCompaction(chatId: string): Promise<void> {
	const running = state().inFlight.get(chatId);
	if (running) await running;
}

// ─── the effective threshold (owner ruling: min(setting, window − reserve)) ─

/** Resolve the effective trigger. Unknown window → the setting alone
 *  (honest: no fake window — the catalog-index precedent). */
export function effectiveThresholdTokens(settingTokens: number | undefined, contextWindowTokens: number | undefined): number {
	const setting = settingTokens ?? 150_000;
	if (contextWindowTokens === undefined) return setting;
	return Math.min(setting, Math.max(contextWindowTokens - COMPACTION_RESERVE_TOKENS, 1));
}

/** Antigravity can resume or split its ACP requests independently of model tokens. */
export function compactionThresholdForModel(
	settingTokens: number | undefined,
	model: Pick<PiEngine["model"], "provider" | "id">,
	messages: readonly LhMessage[],
	catalogWindow: number | undefined,
): number {
	if (model.provider !== ANTIGRAVITY_PROVIDER) return effectiveThresholdTokens(settingTokens, catalogWindow);
	const window = sideContextWindow(messages, model, catalogWindow, false);
	const threshold = effectiveThresholdTokens(settingTokens ?? (window === undefined ? undefined : Math.floor(window * 0.9)), window);
	return model.id === "gemini-4-neon" ? Math.min(threshold, 512_000 - COMPACTION_RESERVE_TOKENS) : threshold;
}

// ─── the estimate over the ACTIVE projection ────────────────────────────────

/** The projected context estimate: what the next LLM call would carry.
 *  THE TRIGGER LAW (pi's, verified 2026-10-05): anchor on the last
 *  assistant message's provider-reported usage — it already counted
 *  the system prompt, tool declarations, and the provider's own
 *  tokenizer — and chars/4-estimate ONLY messages appended after it.
 *  estimateContextTokens refuses anchors that predate a compaction
 *  marker (that usage described context the next request will NOT
 *  carry), so the fallback path runs the plain heuristic over the
 *  CUT-HONORED projection (never the dropped span) plus the additive
 *  prompt term the anchor would have covered. Supplying a model opts into
 *  reasoning-aware estimates; the service supplies it only when enabled. */
export function projectedContextTokens(
	messages: readonly LhMessage[],
	systemPromptTokens: number,
	model?: PiEngine["model"],
	targetModel?: ContextUsageModel,
): number {
	const est = estimateContextTokens(messages, model, targetModel);
	if (est.lastUsageIndex !== null) return est.tokens;
	return estimateTokens(toLlmMessages(messages as readonly AgentMessage[]) as unknown as readonly LhMessage[], model) + systemPromptTokens;
}

// ─── the compaction run ─────────────────────────────────────────────────────

const ANTIGRAVITY_MAX_SUMMARY_BYTES = 32_000;

/** In-memory guard against paying again for a known oversized draft on
 * the same history, landing budget and summarizer. Transient errors retry. */
const oversizedTargetSummary = new Map<string, string>();

class TargetSummaryTooLarge extends Error {}

function isAntigravityModelSwitch(messages: readonly LhMessage[], target: ContextUsageModel): boolean {
	if (target.provider !== ANTIGRAVITY_PROVIDER) return false;
	// A compaction marker invalidates the usage, not the identity of the
	// last conversation turn. Synthetic acknowledgements are not model turns.
	const last = messages.findLast((message) => message.role === "assistant" &&
		message.provider !== "synthetic" && message.stopReason !== "error" && message.stopReason !== "aborted");
	return last?.role === "assistant" && !!last.provider && !!last.model &&
		(last.provider !== target.provider || last.model !== target.id || last.api !== target.api);
}

/** Preserve the latest learner input and the calls needed for an open task. */
function latestInputStart(messages: readonly LhMessage[]): number {
	const learner = messages.findLastIndex((message, index) => nativeInputCause(message, messages.slice(0, index)) === "learner");
	const input = messages[learner];
	if (!input) return 0;
	const pendingIds = new Set([
		...questionCallsOf(messages).map((question) => question.messageId),
		...pluginQuestionCallsOf(messages).filter((call) => call.status === "answerable" || call.status === "unreadable")
			.map((call) => call.occurrence.messageId),
	]);
	const earliest = messages.findIndex((message, index) => pendingIds.has(message.id) ||
		(input.role === "toolResult" && index < learner && message.role === "assistant" &&
			message.content.some((block) => block.type === "toolCall" && block.id === input.toolCallId)));
	return earliest < 0 ? learner : Math.min(learner, earliest);
}

/** Valid starts of whole learner turns, excluding cuts through an older
 * call/result pair, the latest learner input, or unresolved work. */
function switchCutCandidates(messages: readonly LhMessage[], preferred: number, prevKept: number, latestInput: number): number[] {
	const activeProblem = activeProblemOccurrenceOf(messages);
	const problemStart = activeProblem ? messages.findIndex((message) => message.id === activeProblem.messageId) : -1;
	const last = Math.min(latestInput, problemStart < 0 ? messages.length : problemStart);
	const calls = new Map<string, number>();
	const crossing = new Int32Array(messages.length + 1);
	for (const [index, message] of messages.entries()) {
		if (message.role === "assistant") {
			for (const block of message.content) {
				if (block.type === "toolCall") calls.set(block.id, index);
			}
		} else if (message.role === "toolResult") {
			const start = calls.get(message.toolCallId);
			if (start !== undefined) {
				crossing[start + 1]!++;
				crossing[index + 1]!--;
			}
		}
	}
	const candidates: number[] = [];
	let crossed = 0;
	for (let index = 0; index <= last; index++) {
		crossed += crossing[index]!;
		const message = messages[index];
		if (crossed !== 0 || !message || index <= Math.max(0, prevKept)) continue;
		if (message.role === "user" || (message.role === "custom" && nativeInputCause(message, []) === "learner")) {
			candidates.push(index);
		}
	}
	// Start at the normal keep-recent target (rounded to a whole turn),
	// then drop more whole history only if the new model needs it.
	const preferredIndex = candidates.findLastIndex((index) => index <= preferred);
	return candidates.slice(Math.max(0, preferredIndex));
}

function constrainSummaryCharacters(text: string, limit: number | undefined): string {
	return limit === undefined ? text : `Keep the summary within ${limit} characters, including the required sections and verbatim plan tree.\n\n${text}`;
}

function shortenSummaryDraft(summary: string, limit: number, unit: "characters" | "UTF-8 bytes"): string {
	const length = unit === "characters" ? summary.length : Buffer.byteLength(summary, "utf8");
	return `Revise the draft summary below. It is ${length} ${unit} and must fit within ${limit} ${unit}. Preserve every required section and reproduce the plan tree verbatim. Use concise wording and remove repetition while preserving learning evidence, exact identifiers, and pending work.\n\n[DRAFT SUMMARY]\n${summary}`;
}

function antigravitySummaryInput(message: LhMessage): LhMessage {
	// Historical images remain in the stored transcript. Represent them in
	// the text-only summary, which never needs their base64 encoding.
	if (message.role === "user" && typeof message.content !== "string") {
		return { ...message, content: message.content.map((block) =>
			block.type === "text" ? block.text : "[Image attachment]").join("\n") };
	}
	if (message.role === "toolResult") {
		return { ...message, content: message.content.map((block) =>
			block.type === "text" ? block : { type: "text", text: "[Image attachment]" }) };
	}
	return message;
}

async function summarizeAntigravity(
	spanText: string,
	buildPrompt: (span: string) => string,
	summarize: (prompt: string) => ReturnType<Summarizer>,
	maxSummaryCharacters?: number,
): Promise<string> {
	const source = Buffer.from(spanText, "utf8");
	const maxSummaryBytes = ANTIGRAVITY_MAX_SUMMARY_BYTES;
	const instruction = constrainSummaryCharacters(`Merge this transcript section with the prior summary when present. Keep the cumulative summary within ${maxSummaryBytes} UTF-8 bytes.`, maxSummaryCharacters);
	const fits = (draft: string) => Buffer.byteLength(draft, "utf8") <= maxSummaryBytes &&
		(maxSummaryCharacters === undefined || draft.length <= maxSummaryCharacters);
	let revised = false;
	let summary = "";
	let start = 0;
	do {
		const prefix = summary ? `${instruction}\n\n[PRIOR SUMMARY]\n${summary}\n\n[NEXT TRANSCRIPT SECTION]\n` : `${instruction}\n\n`;
		const promptStart = buildPrompt(prefix);
		const capacity = ANTIGRAVITY_MAX_PROMPT_BYTES - antigravityPromptBytes([{ type: "text", text: promptStart }]);
		let end = Math.min(start + capacity, source.length);
		// UTF-8 continuation bytes cannot start the next section.
		while (end > start && end < source.length && (source[end]! & 0xc0) === 0x80) end--;
		if (capacity < 0 || (start < source.length && end <= start)) {
			throw new Error("The Antigravity compaction prompt leaves no room for transcript text.");
		}
		const prompt = promptStart + source.toString("utf8", start, end);
		assertAntigravityPromptFits([{ type: "text", text: prompt }]);
		summary = (await summarize(prompt)).summary.trim();
		if (!fits(summary) && (maxSummaryCharacters === undefined || !revised)) {
			const revision = buildPrompt(constrainSummaryCharacters(shortenSummaryDraft(summary, maxSummaryBytes, "UTF-8 bytes"), maxSummaryCharacters));
			const revisionBlocks = [{ type: "text" as const, text: revision }];
			if (maxSummaryCharacters !== undefined && antigravityPromptBytes(revisionBlocks) > ANTIGRAVITY_MAX_PROMPT_BYTES) {
				throw new TargetSummaryTooLarge("The oversized summary cannot be sent back for revision");
			}
			assertAntigravityPromptFits(revisionBlocks);
			summary = (await summarize(revision)).summary.trim();
			revised = true;
		}
		if (!fits(summary) && maxSummaryCharacters !== undefined) throw new TargetSummaryTooLarge("Revised Antigravity summary exceeds the target budget");
		if (!summary || !fits(summary)) {
			throw new Error("Antigravity returned an empty or oversized compaction summary.");
		}
		start = end;
	} while (start < source.length);
	return summary;
}

/** One summary of a transcript span with the compaction prompt, chunked when
 *  the summarizer is Antigravity. The Antigravity cold-start replay uses it
 *  for the history it offloads; nothing is persisted here. */
export async function summarizeTranscriptSpan(
	messages: readonly LhMessage[],
	input: { engine: PiEngine; planTreeText: string | null; kind: "teach" | "practice" | "probe"; summarize?: Summarizer },
): Promise<{ summary: string; usages: Usage[] }> {
	const antigravitySummary = input.engine.model.provider === ANTIGRAVITY_PROVIDER;
	const spanText = serializeForSummary(antigravitySummary ? messages.map(antigravitySummaryInput) : messages);
	const buildPrompt = (text: string) => buildCompactionPrompt({ spanText: text, planTreeText: input.planTreeText, kind: input.kind });
	const summarize = input.summarize ?? subagentSummarizer;
	const usages: Usage[] = [];
	const summarizeChunk = async (prompt: string) => {
		const result = await summarize(prompt, input.engine);
		usages.push(result.usage);
		return result;
	};
	const summary = antigravitySummary
		? await summarizeAntigravity(spanText, buildPrompt, summarizeChunk)
		: (await summarizeChunk(buildPrompt(spanText))).summary.trim();
	return { summary, usages };
}

/** Run one compaction for the chat (the registry mutex is HELD by the
 *  caller — ensureCompacted). Reads the record fresh, cuts, summarizes,
 *  inserts the marker after the summarized messages, records usage,
 *  notifies. Never throws upward past the registry cleanup. */
async function compact(deps: CompactionDeps, chatId: string): Promise<void> {
	// The actual start seam, shared by preflight, background, and manual
	// callers. An earlier request check is insufficient: a competing answer
	// may claim ownership while ensureCompacted awaits the structural gate.
	// There is no await between this check and starting the summary; an
	// already-running compaction is still awaited by every preflight.
	if (isTurnRunning(chatId)) return;
	const record = deps.chatStore.getChat(chatId);
	if (!record) return;
	const messages = record.messages;
	const target = deps.engine.model;
	const model = deps.includeReasoning ? target : undefined;
	const projection = deps.projectMessages?.(record) ?? messages;
	const tokensBefore = projectedContextTokens(projection, deps.systemPromptTokens, model, target);
	if (tokensBefore <= deps.thresholdTokens) return; // settled beneath while we waited

	const antigravity = deps.engine.model.provider === ANTIGRAVITY_PROVIDER;
	const summaryEngine = deps.summaryEngine ?? deps.engine;
	const antigravitySummary = summaryEngine.model.provider === ANTIGRAVITY_PROVIDER;
	const requestedCut = compactionCutIndex(messages, undefined, model);

	// The previous compaction's kept boundary (chained compactions
	// summarize the old summary + what rode after it).
	const previous = activeCompactionOf(messages);
	const prevKept = previous ? messages.findIndex((m) => m.id === previous.details.firstKeptMessageId) : -1;
	const planTreeText = planTreeToText(record.tree, messages);
	const switched = isAntigravityModelSwitch(messages, target);
	const latestInput = antigravity ? latestInputStart(messages) : messages.length;
	let cut = Math.min(requestedCut, latestInput);
	let maxSummaryCharacters: number | undefined;
	const detailsAt = (boundary: number): CompactionDetails => ({
		firstKeptMessageId: messages[boundary]!.id,
		tokensBefore,
		model: deps.modelId,
		at: new Date().toISOString(),
	});
	const withSummaryTokens = (base: readonly LhMessage[], marker: LhMarkerMessage): number =>
		projectedContextTokens([...base, marker], deps.systemPromptTokens, model, target);
	if (switched) {
		for (const boundary of switchCutCandidates(messages, cut, prevKept, latestInput)) {
			// Project the real compaction header and retained whole turns plus
			// the prospective input. The trigger already reserves capacity;
			// do not impose a second, independent reserve on a small model.
			const blank = newCompactionMarker("", detailsAt(boundary));
			const overhead = withSummaryTokens(projection, blank) - estimateMessageTokens(blank);
			// Match the existing text estimate (one token per four chars).
			const available = (deps.thresholdTokens - overhead) * CONTEXT_ESTIMATE_CHARS_PER_TOKEN - blank.content.length;
			if (available > (planTreeText?.length ?? 0)) {
				cut = boundary;
				maxSummaryCharacters = available;
				break;
			}
		}
		if (maxSummaryCharacters === undefined) {
			console.info(`[chat ${chatId}] compaction skipped — protected learner input and tool work leave no summary room under the new model's threshold`);
			return;
		}
	}
	if (cut <= 0 || cut >= messages.length) return; // no history can be dropped
	// ANTI-CHURN GUARD: when the cut cannot advance past the previous
	// kept boundary, the span is empty (or repeats it) — the kept tail
	// alone carries the projection and re-summarizing the same span
	// cannot shrink it. Reachable only when the threshold sits below
	// kept-tail + summary (a hand-edited record below the settings
	// floor); skipping keeps the loop honest instead of churning.
	if (previous && prevKept !== -1 && cut <= prevKept) {
		console.info(
			`[chat ${chatId}] compaction skipped — the kept tail alone exceeds the threshold (raise it or shrink the tail)`,
		);
		return;
	}

	// The span: from the PREVIOUS kept boundary through the cut.
	let spanStart = 0;
	let priorSummary: string | null = null;
	if (previous && prevKept > 0) {
		spanStart = prevKept;
		priorSummary = previous.content;
	}
	const span = messages.slice(spanStart, cut);
	// The separately supplied prior summary replaces all summary markers
	// in this span. Without a resolved prior boundary, retain the existing
	// legacy fallback rather than silently discarding summary-only context.
	const summaryMessages = priorSummary
		? span.filter((m) => m.role !== "custom" || m.customType !== "compaction")
		: span;
	let attempt: string | undefined;
	let announced = false;
	try {
		const spanText = serializeForSummary(antigravitySummary ? summaryMessages.map(antigravitySummaryInput) : summaryMessages);
		const fullSpan = priorSummary ? `[SYSTEM NOTE — prior compaction summary, still authoritative where not superseded]\n${priorSummary}\n\n${spanText}` : spanText;
		const buildPrompt = (text: string) => buildCompactionPrompt({ spanText: text, planTreeText, kind: deps.kind });
		attempt = switched ? createHash("sha256")
			.update(JSON.stringify([target.provider, target.id, target.api, deps.modelId, messages[cut]!.id, maxSummaryCharacters]))
			.update(buildPrompt(fullSpan))
			.digest("hex") : undefined;
		if (attempt !== undefined && oversizedTargetSummary.get(chatId) === attempt) {
			console.info(`[chat ${chatId}] compaction skipped — this summary already exceeded the unchanged target budget`);
			return;
		}
		oversizedTargetSummary.delete(chatId);
		emit("compaction-changed", { chatId, running: true });
		announced = true;
		const summarize = deps.summarize ?? subagentSummarizer;
		const usages: Usage[] = [];
		const summarizeChunk = async (prompt: string) => {
			const result = await summarize(prompt, summaryEngine);
			usages.push(result.usage);
			return result;
		};
		let trimmed = antigravitySummary
			? await summarizeAntigravity(fullSpan, buildPrompt, summarizeChunk, maxSummaryCharacters)
			: (await summarizeChunk(constrainSummaryCharacters(buildPrompt(fullSpan), maxSummaryCharacters))).summary.trim();
		if (!antigravitySummary && maxSummaryCharacters !== undefined && trimmed.length > maxSummaryCharacters) {
			trimmed = (await summarizeChunk(buildPrompt(shortenSummaryDraft(trimmed, maxSummaryCharacters, "characters")))).summary.trim();
			if (trimmed.length > maxSummaryCharacters) throw new TargetSummaryTooLarge("Revised compaction summary exceeds the target budget");
		}
		if (!trimmed) {
			if (switched) console.info(`[chat ${chatId}] compaction skipped — the model-switch summary was empty`);
			return;
		}

		const details = detailsAt(cut);
		const marker = newCompactionMarker(trimmed, details);
		// Re-read: the learner may skip or toggle while the summary runs.
		// The marker goes where the summarized chat ended, so the result
		// matches compacting first and acting after (#518).
		const current = deps.chatStore.getChat(chatId);
		if (!current) throw new Error(`Chat not found: ${chatId}`);
		if (switched && (!isDeepStrictEqual(current.messages.slice(0, messages.length), messages) ||
			withSummaryTokens(deps.projectMessages?.(current) ?? current.messages, marker) > deps.thresholdTokens)) {
			console.info(`[chat ${chatId}] compaction skipped — the updated transcript and summary no longer fit the new model's threshold`);
			return;
		}
		const end = messages.length;
		const next = [...current.messages.slice(0, end), marker, ...current.messages.slice(end)];
		const turnUsage: TurnUsage = {
			id: crypto.randomUUID(),
			messageId: marker.id,
			at: details.at,
			model: deps.modelId,
			steps: usages.map((usage) => ({
				inputTokens: usage.input,
				outputTokens: usage.output,
				cacheReadTokens: usage.cacheRead,
				cacheWriteTokens: usage.cacheWrite,
				cacheWrite1hTokens: usage.cacheWrite1h ?? 0,
				reasoningTokens: usage.reasoning ?? 0,
			})),
		};
		if (antigravity) deps.chatStore.saveMessages(chatId, next, turnUsage);
		else {
			deps.chatStore.saveMessages(chatId, next);
			deps.chatStore.appendTurnUsage(chatId, turnUsage);
		}
		// Notify-then-fetch: the record gained the marker (the client's
		// dividers appear) and the status event ends the send gate.
		emit("record-changed", { chatId });
	} catch (err) {
		// A failed compaction leaves the record untouched — the next
		// turn-start gate retries (the same self-healing law as the
		// extraction trigger).
		if (err instanceof TargetSummaryTooLarge && attempt !== undefined) oversizedTargetSummary.set(chatId, attempt);
		console.error(`[chat ${chatId}] compaction failed:`, err);
	} finally {
		if (announced) emit("compaction-changed", { chatId, running: false });
	}
}

/**
 * The gate + trigger in one: await any in-flight compaction, then — if
 * the record is STILL over threshold — run one synchronously (the
 * caller's request waits; the owner's structural-gate ruling). Idempotent
 * under concurrency through the registry mutex.
 */
export async function ensureCompacted(deps: CompactionDeps, chatId: string): Promise<void> {
	// Skipped under tests, the extraction-trigger precedent: scripted
	// chats are fixtures — the service itself is tested directly with an
	// injected summarizer.
	if (process.env.NODE_ENV === "test" && !deps.summarize) return;
	await awaitCompaction(chatId);
	// Another fresh preflight may have started a summary after our initial
	// structural check. Join it BEFORE any eligibility/threshold early exit:
	// those checks govern new runs, never permission to bypass a live one.
	const concurrent = state().inFlight.get(chatId);
	if (concurrent) {
		await concurrent;
		return;
	}
	if (deps.canStart?.() === false) return;
	const record = deps.chatStore.getChat(chatId);
	if (!record) return;
	const model = deps.includeReasoning ? deps.engine.model : undefined;
	if (projectedContextTokens(deps.projectMessages?.(record) ?? record.messages, deps.systemPromptTokens, model, deps.engine.model) <= deps.thresholdTokens) return;
	const admitted = state().inFlight.get(chatId);
	if (admitted) {
		await admitted;
		return;
	}
	const run = compact(deps, chatId);
	state().inFlight.set(chatId, run);
	try {
		await run;
	} finally {
		if (state().inFlight.get(chatId) === run) state().inFlight.delete(chatId);
	}
}

/**
 * The settle kick (fire-and-forget): the turn settled, the learner is
 * about to read/answer — if the projection is over threshold, the
 * summary starts NOW and finishes inside the pause. Wired at
 * chat-handler's onFinish tail; engineless or over-threshold-nothing
 * are silent no-ops. The next turn's ensureCompacted gate picks up
 * whatever this leaves running.
 */
export function kickCompaction(buildDeps: () => CompactionDeps | null, chatId: string): void {
	if (state().inFlight.has(chatId)) return;
	const deps = buildDeps();
	if (!deps || deps.canStart?.() === false) return;
	const record = deps.chatStore.getChat(chatId);
	if (!record) return;
	if (projectedContextTokens(record.messages, deps.systemPromptTokens, deps.includeReasoning ? deps.engine.model : undefined, deps.engine.model) <= deps.thresholdTokens) return;
	const run = compact(deps, chatId);
	state().inFlight.set(chatId, run);
	void run.finally(() => {
		if (state().inFlight.get(chatId) === run) state().inFlight.delete(chatId);
	});
}
