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
	estimateContextTokens,
	estimateTokens,
	newCompactionMarker,
	planTreeToText,
	serializeForSummary,
	toLlmMessages,
	type CompactionDetails,
	type ChatRecord,
	type LhMessage,
	type LhMarkerMessage,
} from "../core/index.ts";
import { emit } from "../core/events.ts";
import type { ChatStore } from "../core/ports.ts";
import type { PiEngine } from "../agent/models.ts";
import { runSubagent } from "../agent/subagents/pi-run.ts";
import { ANTIGRAVITY_PROVIDER } from "../agent/antigravity/constants.ts";
import { ANTIGRAVITY_MAX_PROMPT_BYTES } from "../agent/antigravity/prompt-budget.ts";
import { renderAcpHistoryHandoff } from "../agent/antigravity/handoff.ts";
import { isTurnRunning } from "./turn-liveness.ts";

/** The summarizer's system prompt — server-owned operational framing,
 *  not model-facing doctrine (buildCompactionPrompt carries the shape). */
const SUMMARIZER_SYSTEM_PROMPT =
	"You are the session-compaction summarizer for a tutoring agent. You receive the transcript span to summarize and write exactly the summary the instructions demand — nothing else, no preamble, no meta-commentary.";

/** The one-shot summary call: zero tools, one turn, text out. The engine
 *  is the chat's own conversation engine (owner ruling: the session's
 *  model writes its own summary). Injectable for tests. */
export type Summarizer = (prompt: string, engine: PiEngine) => Promise<{ summary: string; usage: Usage }>;

class ManualCompactionChanged extends Error {}

class SummaryDoesNotFit extends Error {}

// The fresh native session needs room for both the summary and the retained
// lesson. Keep every cumulative summary small, and bound a single command's
// number of native requests before spending anything.
const NATIVE_SUMMARY_BYTES = 16 * 1024;
const MAX_NATIVE_SUMMARY_PARTS = 16;

async function summarizeNativeParts(
	text: string, framing: string, inputBudget: number | undefined, request: (prompt: string) => Promise<string>,
): Promise<string> {
	const limit = Math.min(ANTIGRAVITY_MAX_PROMPT_BYTES, inputBudget === undefined ? Infinity : inputBudget * 4 - SUMMARIZER_SYSTEM_PROMPT.length);
	const source = Buffer.from(text);
	const header = (prior: string) => framing + "Summarize this section together with any prior summary. Keep the cumulative summary within "
		+ NATIVE_SUMMARY_BYTES + " UTF-8 bytes.\n\n" + (prior ? "[PRIOR SUMMARY]\n" + prior + "\n\n" : "") + "[TRANSCRIPT SECTION]\n";
	const available = (prior: string) => limit - Buffer.byteLength(header(prior));
	// The first section has no preceding digest; subsequent sections reserve
	// the largest permitted digest and may lose up to three bytes at a split.
	const first = available("");
	const later = available("x") + 1 - NATIVE_SUMMARY_BYTES;
	if (first < 1 || (source.length > first && (later < 4 || source.length > first - 3 + (MAX_NATIVE_SUMMARY_PARTS - 1) * (later - 3)))) {
		throw new SummaryDoesNotFit();
	}
	let prior = "", start = 0;
	do {
		const prefix = header(prior);
		let end = Math.min(source.length, start + limit - Buffer.byteLength(prefix));
		// Split only at a UTF-8 code point boundary; do not omit a byte.
		while (end < source.length && end > start && (source[end]! & 0xc0) === 0x80) end--;
		if (start < source.length && end <= start) throw new SummaryDoesNotFit();
		prior = (await request(prefix + source.toString("utf8", start, end))).trim();
		if (!prior) throw new Error("Empty native compaction summary");
		if (Buffer.byteLength(prior) > NATIVE_SUMMARY_BYTES) throw new SummaryDoesNotFit();
		start = end;
	} while (start < source.length);
	return prior;
}

/** The production summarizer over the sub-agent seam. */
async function subagentSummarizer(prompt: string, engine: PiEngine, canRunManually?: () => boolean): Promise<{ summary: string; usage: Usage }> {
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
		...(canRunManually ? { maxTurns: 1, beforeRequest: () => {
			if (!canRunManually()) throw new ManualCompactionChanged();
		} } : {}),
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
	if (canRunManually && newMessages.some((message) => message.role === "assistant" && message.content.some((block) => block.type === "toolCall"))) {
		throw new Error("Compaction must return a text-only summary");
	}
	return { summary: text, usage };
}

/** Everything the service needs from its host (chat-handler wires the
 *  production versions; tests inject). */
export interface CompactionDeps {
	/** Eligibility only for NEW runs; structural waits still apply. */
	canStart?: () => boolean;
	/** Saved plugin session authority, distinct from turn/background readiness. */
	canUseRecord?: (record: ChatRecord) => boolean;
	chatStore: ChatStore;
	/** The chat's conversation engine — also the summarizer's. */
	engine: PiEngine;
	/** provider:id of the engine (usage + marker provenance). */
	modelId: string;
	/** The session kind (summarizer wording: tutor vs practice). */
	kind: import("../core/session-kinds.ts").ConversationPhase;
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
	inFlight: Map<string, Promise<CompactionResult>>;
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
export function projectedContextTokens(messages: readonly LhMessage[], systemPromptTokens: number, model?: PiEngine["model"]): number {
	const est = estimateContextTokens(messages, model);
	if (est.lastUsageIndex !== null) return est.tokens;
	return estimateTokens(toLlmMessages(messages as readonly AgentMessage[]) as unknown as readonly LhMessage[], model) + systemPromptTokens;
}

// ─── the compaction run ─────────────────────────────────────────────────────

type CompactionResult = "compacted" | "insufficient-history" | "insufficient-context" | "busy" | "not-found" | "failed";

/** Retain learner rounds without splitting preceding calls from their
 * results or cutting after an open question or exercise. */
function manualCutCandidates(messages: readonly LhMessage[], previousKept: number): number[] {
	const open = new Set(questionCallsOf(messages).map((question) => question.messageId));
	for (const question of pluginQuestionCallsOf(messages)) {
		if (question.status === "answerable" || question.status === "unreadable") open.add(question.occurrence.messageId);
	}
	const problem = activeProblemOccurrenceOf(messages);
	if (problem) open.add(problem.messageId);
	const firstOpen = messages.findIndex((message) => open.has(message.id));
	const calls = new Map<string, number>();
	const crossing = new Int32Array(messages.length + 1);
	const rounds = new Set<number>();
	for (const [index, message] of messages.entries()) {
		if (message.role === "assistant") {
			for (const block of message.content) if (block.type === "toolCall") calls.set(block.id, index);
		} else if (message.role === "toolResult") {
			const call = calls.get(message.toolCallId);
			if (call === undefined) continue;
			crossing[call + 1]!++;
			crossing[index + 1]!--;
			if (nativeInputCause(message, messages.slice(0, index)) === "learner") rounds.add(call);
		} else if (nativeInputCause(message, []) === "learner") {
			rounds.add(index);
		}
	}
	const candidates: number[] = [];
	let crossed = 0;
	for (let index = 0; index < (firstOpen < 0 ? messages.length : firstOpen + 1); index++) {
		crossed += crossing[index]!;
		if (index > Math.max(0, previousKept) && crossed === 0 && rounds.has(index)) candidates.push(index);
	}
	return candidates;
}

/** Run one compaction for the chat (the registry mutex is HELD by the
 *  caller — ensureCompacted). Reads the record fresh, cuts, summarizes,
 *  inserts the marker after the summarized messages, records usage,
 *  notifies. Never throws upward past the registry cleanup. */
async function compact(deps: CompactionDeps, chatId: string, announce: () => void, manual?: { inputBudget?: number }): Promise<CompactionResult> {
	// The actual start seam, shared by preflight, background, and manual
	// callers. An earlier request check is insufficient: a competing answer
	// may claim ownership while ensureCompacted awaits the structural gate.
	// There is no await between this check and starting the summary; an
	// already-running compaction is still awaited by every preflight.
	if (isTurnRunning(chatId) || deps.canStart?.() === false) return "busy";
	const record = deps.chatStore.getChat(chatId);
	if (!record) return "not-found";
	const messages = record.messages;
	const model = deps.includeReasoning ? deps.engine.model : undefined;
	// Manual compaction measures the selected model projection, not the
	// last provider usage (which can belong to a larger, previous model).
	const tokensBefore = manual
		? estimateTokens(toLlmMessages(messages) as unknown as readonly LhMessage[], model) + deps.systemPromptTokens
		: projectedContextTokens(deps.projectMessages?.(record) ?? messages, deps.systemPromptTokens, model);
	if (!manual && tokensBefore <= deps.thresholdTokens) return "insufficient-history";
	let cut = compactionCutIndex(messages, undefined, model);
	let maxSummaryCharacters: number | undefined;

	// The previous compaction's kept boundary (chained compactions
	// summarize the old summary + what rode after it).
	const previous = activeCompactionOf(messages);
	const prevKept = previous ? messages.findIndex((m) => m.id === previous.details.firstKeptMessageId) : -1;
	const detailsFor = (index: number): CompactionDetails => ({
		firstKeptMessageId: messages[index]!.id, tokensBefore, model: deps.modelId, at: new Date().toISOString(),
	});
	const manualLimit = Math.min(deps.thresholdTokens, tokensBefore - 1);
	const native = !!manual && deps.engine.model.provider === ANTIGRAVITY_PROVIDER;
	const nativeTailFits = (index: number, marker: LhMarkerMessage): boolean => !native ||
		!!renderAcpHistoryHandoff([marker, ...messages.slice(index).filter(m => m.role !== "custom" || m.customType !== "compaction")], ANTIGRAVITY_MAX_PROMPT_BYTES);
	if (manual) {
		const candidates = manualCutCandidates(messages, prevKept);
		const preferred = candidates.findLastIndex((index) => index <= cut);
		if (preferred < 0 && tokensBefore <= deps.thresholdTokens) return "insufficient-history";
		for (const index of candidates.slice(Math.max(0, preferred))) {
			const baseline = newCompactionMarker("", detailsFor(index));
			const spare = manualLimit - projectedContextTokens([...messages, baseline], deps.systemPromptTokens, model);
			if (spare > 0 && nativeTailFits(index, baseline)) {
				cut = index;
				maxSummaryCharacters = spare * 4;
				break;
			}
		}
		if (maxSummaryCharacters === undefined) return native || tokensBefore > deps.thresholdTokens ? "insufficient-context" : "insufficient-history";
	}
	if (cut <= 0 || cut >= messages.length) return "insufficient-history";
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
		return "insufficient-history";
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
	let prompt: string;
	let fullSpan: string;
	try {
		const spanText = serializeForSummary(summaryMessages);
		fullSpan = priorSummary ? `[SYSTEM NOTE — prior compaction summary, still authoritative where not superseded]\n${priorSummary}\n\n${spanText}` : spanText;

		prompt = buildCompactionPrompt({
			spanText: native ? "" : fullSpan,
			planTreeText: planTreeToText(record.tree, messages),
			kind: deps.kind,
		});
		if (maxSummaryCharacters !== undefined) prompt = "Keep the complete summary within " + maxSummaryCharacters + " characters.\n\n" + prompt;
	} catch (err) {
		console.error(`[chat ${chatId}] compaction failed:`, err);
		return "failed";
	}

	if (!native && manual?.inputBudget !== undefined && Math.ceil((SUMMARIZER_SYSTEM_PROMPT.length + prompt.length) / 4) > manual.inputBudget) {
		return "insufficient-context";
	}
	announce();
	try {
		const canUseRecord = deps.canUseRecord;
		if (canUseRecord?.(record) === false) return "busy";
		const engine = canUseRecord ? { ...deps.engine, assertDispatch() {
			const current = deps.chatStore.getChat(chatId);
			if (!current || !canUseRecord(current)) throw new DOMException("The saved session binding is no longer available.", "AbortError");
			deps.engine.assertDispatch?.();
		} } : deps.engine;
		const usages: Usage[] = [];
		const currentRequest = () => {
			if (isTurnRunning(chatId) || deps.canStart?.() === false) return false;
			if (!native) return true;
			const current = deps.chatStore.getChat(chatId);
			return !!current && isDeepStrictEqual(current.messages, messages) && isDeepStrictEqual(current.tree, record.tree);
		};
		const request = async (input: string) => {
			if (manual && !currentRequest()) throw new ManualCompactionChanged();
			if (canUseRecord) engine.assertDispatch?.();
			const { summary, usage } = deps.summarize ? await deps.summarize(input, engine)
				: await subagentSummarizer(input, engine, manual ? currentRequest : undefined);
			if (canUseRecord) engine.assertDispatch?.();
			usages.push(usage);
			return summary;
		};
		const trimmed = native ? await summarizeNativeParts(fullSpan, prompt, manual?.inputBudget, request) : (await request(prompt)).trim();
		if (!trimmed) return "failed";
		const details = detailsFor(cut);
		const marker = newCompactionMarker(trimmed, details);
		// Re-read: the learner may skip or toggle while the summary runs.
		// The marker goes where the summarized chat ended, so the result
		// matches compacting first and acting after (#518).
		const current = deps.chatStore.getChat(chatId);
		if (!current) return "not-found";
		if (deps.canUseRecord?.(current) === false) return "busy";
		if (manual) {
			if (isTurnRunning(chatId) || deps.canStart?.() === false ||
				!isDeepStrictEqual(current.messages, messages) || !isDeepStrictEqual(current.tree, record.tree)) return "busy";
			// The confirmed snapshot still matches, so its marker is appended.
			if (!nativeTailFits(cut, marker) || projectedContextTokens([...current.messages, marker], deps.systemPromptTokens, model) > manualLimit) return "insufficient-context";
		}
		const end = messages.length;
		const next = [...current.messages.slice(0, end), marker, ...current.messages.slice(end)];
		// The money channel: the summary is a real model call on the
		// session's own engine — its usage keys to the marker (provenance:
		// the transcript shows the compaction divider at the marker).
		const turn = {
			id: crypto.randomUUID(),
			messageId: marker.id,
			at: details.at,
			model: deps.modelId,
			steps: usages.map(usage => ({
				inputTokens: usage.input,
				outputTokens: usage.output,
				cacheReadTokens: usage.cacheRead,
				cacheWriteTokens: usage.cacheWrite,
				cacheWrite1hTokens: usage.cacheWrite1h ?? 0,
				reasoningTokens: usage.reasoning ?? 0,
			})),
		};
		deps.chatStore.saveMessages(chatId, next, { usage: turn });
		// Notify-then-fetch: the record gained the marker (the client's
		// dividers appear) and the status event ends the send gate.
		emit("record-changed", { chatId });
		return "compacted";
	} catch (err) {
		// A failed compaction leaves the record untouched — the next
		// turn-start gate retries (the same self-healing law as the
		// extraction trigger). Never log a late provider error from revoked work.
		if (deps.canUseRecord) {
			const current = deps.chatStore.getChat(chatId);
			if (!current || !deps.canUseRecord(current)) return "busy";
		}
		if (err instanceof ManualCompactionChanged) return "busy";
		if (err instanceof SummaryDoesNotFit) return "insufficient-context";
		console.error("[chat " + chatId + "] compaction failed:", err);
		return "failed";
	}
}

/** Install the claim before dispatching or notifying listeners. */
function startCompaction(deps: CompactionDeps, chatId: string, manual?: { inputBudget?: number }): Promise<CompactionResult> {
	const inFlight = state().inFlight;
	let announced = false;
	const run = Promise.resolve().then(() => compact(deps, chatId, () => {
		announced = true;
		emit("compaction-changed", { chatId, running: true });
	}, manual)).catch((error) => {
		console.error("[chat " + chatId + "] compaction failed:", error);
		return "failed" as const;
	}).finally(() => {
		if (inFlight.get(chatId) === run) {
			inFlight.delete(chatId);
			if (announced) emit("compaction-changed", { chatId, running: false });
		}
	});
	inFlight.set(chatId, run);
	return run;
}

export async function compactManually(deps: CompactionDeps, chatId: string, inputBudget?: number): Promise<CompactionResult> {
	if (compactionInFlight(chatId) || isTurnRunning(chatId) || deps.canStart?.() === false) return "busy";
	return startCompaction(deps, chatId, { inputBudget });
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
	// AGY owns its native history and compaction. Preserve the structural
	// wait above, but never generate a host summary or cut for this route.
	if (deps.engine.model.provider === ANTIGRAVITY_PROVIDER || deps.canStart?.() === false) return;
	const record = deps.chatStore.getChat(chatId);
	if (!record || deps.canUseRecord?.(record) === false) return;
	const model = deps.includeReasoning ? deps.engine.model : undefined;
	if (projectedContextTokens(deps.projectMessages?.(record) ?? record.messages, deps.systemPromptTokens, model) <= deps.thresholdTokens) return;
	const admitted = state().inFlight.get(chatId);
	if (admitted) {
		await admitted;
		return;
	}
	await startCompaction(deps, chatId);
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
	if (!deps || deps.engine.model.provider === ANTIGRAVITY_PROVIDER || deps.canStart?.() === false) return;
	const record = deps.chatStore.getChat(chatId);
	if (!record || deps.canUseRecord?.(record) === false) return;
	if (projectedContextTokens(record.messages, deps.systemPromptTokens, deps.includeReasoning ? deps.engine.model : undefined) <= deps.thresholdTokens) return;
	void startCompaction(deps, chatId);
}
