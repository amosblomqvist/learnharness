import {
	getCacheWarmingDelayMs,
	getCacheWarmingRequestOptions,
	getPromptCacheTtlMs,
	isCacheWarmingReplayable,
	CACHE_WARMING_MAX_IDLE_AGE_MS,
	type Api,
	type AssistantMessage,
	type CacheRetention,
	type Model,
	type SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import { captureRequests, type CapturedRequest } from "../agent/keep-warm.ts";
import { piEngineForSpec, type PiEngine, type ThinkingLevel } from "../agent/models.ts";
import type { TurnUsage } from "../core/contracts/chat.ts";
import type { LhMessage } from "../core/native-messages.ts";
import { resolveConversationSpec } from "../core/settings-resolution.ts";
import { compactionInFlight } from "./compaction.ts";
import { effectiveSettings, stores } from "./stores.ts";

/**
 * PROMPT-CACHE KEEP-WARM (feedback plan §3, 2026-12-02). Anthropic's default
 * prompt cache lives five minutes; a learner who thinks longer than that
 * over a question makes the next request write the whole conversation
 * prefix again (1.25× input price) instead of reading it (0.1×). While a
 * session waits, this module replays the session's LAST conversation request
 * with a one-token output cap (Pi's getCacheWarmingRequestOptions) — a pure
 * cache read that refreshes the entry's lifetime. Verified live (2026-12-02,
 * claude-fable-5-2): the ping read the whole prefix, wrote nothing, and the
 * next real request eight minutes later still read it.
 *
 * Schedule: first ping at lastStart + 90% of the TTL (270 s for 5 min), then
 * every 270 s from each ping's start, only while fireTime ≤ turn settle +
 * 30 min. Stops at: a newer conversation request (the per-chat request
 * counter moved — a turn that is only PREPARING, e.g. plugin grading, keeps
 * the schedule), compaction (in flight, or finished since the last reply),
 * chat deleted, keep-warm switched off,
 * model / provider / retention changed (thinking level too, unless the model
 * carries effort in messages), a fallback model answering, a ping reading
 * < 90% of the expected prefix, an overdue timer (sleep/stall: never fire at
 * or past lastStart + TTL − 10 s), and errors (one retry for transient
 * transport failures; HTTP 400 disables keep-warm for that model until the
 * process restarts). A ping already in flight always finishes and is
 * recorded; only the timer is cancelled.
 *
 * Scope (plan 3.1): Anthropic first-party API keys only. Every ping is
 * recorded as a TurnUsage with kind "keep-warm". No live stats refresh.
 *
 * State lives on globalThis (the turn-liveness pattern): Next route modules
 * can be separate instances, and the capture wrapper (POST /api/chat) and the
 * timers must share one per-chat request counter.
 */

/** Never fire this close to (or past) the entry's expiry: an overdue timer
 *  after laptop sleep would otherwise WRITE the whole prefix again. */
const EXPIRY_MARGIN_MS = 10_000;
/** A ping must read at least this share of the prefix the request cached. */
const MIN_READ_SHARE = 0.9;
/** One retry after a transient transport failure (plan: about 5-10 s). */
const RETRY_DELAY_MS = 7_000;
const FINISHED = new Set<AssistantMessage["stopReason"]>(["stop", "length", "toolUse"]);

/** The session's conversation model as a turn would build it right now. */
export interface CurrentConversation {
	provider: string;
	id: string;
	/** The clamped thinking level the engine would send. */
	level: ThinkingLevel | undefined;
}

/** Everything the scheduler reads or does outside itself — injectable. */
export interface KeepWarmDeps {
	now(): number;
	setTimer(fire: () => void, ms: number): unknown;
	clearTimer(timer: unknown): void;
	/** The route is an Anthropic first-party API key (plan 3.1). */
	eligible(model: Model<Api>): boolean;
	/** models.strong.keepWarm is not switched off (absent = on). */
	enabled(): boolean;
	/** The Strong slot's raw retention preference — the same fresh source
	 *  the conversation engine reads per request. */
	retention(): CacheRetention | undefined;
	conversation(chatId: string): CurrentConversation | null;
	/** A compaction is running, or one finished since the last reply. */
	compacting(chatId: string): boolean;
	/** The record's last assistant message id (a ping's provenance);
	 *  undefined when the chat no longer exists. */
	anchorMessageId(chatId: string): string | undefined;
	record(chatId: string, usage: TurnUsage): void;
	log(line: string): void;
	retryDelayMs?: number;
}

interface Capture {
	seq: number;
	request: CapturedRequest;
	/** The Strong retention read when the request was dispatched. */
	retention: CacheRetention | undefined;
}

interface Entry {
	chatId: string;
	seq: number;
	request: CapturedRequest;
	retention: CacheRetention | undefined;
	modelKey: string;
	/** Compare thinking levels too (models without mid-conversation effort). */
	checkLevel: boolean;
	ttlMs: number;
	delayMs: number;
	expectedPrefix: number;
	lastStartAt: number;
	settledAt: number;
	messageId: string;
	timer?: unknown;
	fireAt?: number;
	inFlight: boolean;
	retried: boolean;
	pings: number;
}

export interface KeepWarmStatus {
	seq: number;
	nextFireAt?: number;
	inFlight: boolean;
	pings: number;
	expectedPrefix: number;
	lastStartAt: number;
}

export interface KeepWarmScheduler {
	/** A conversation request was dispatched: bump the chat's request counter,
	 *  remember the request, and cancel any scheduled ping (one in flight
	 *  finishes). */
	noteRequest(chatId: string, request: CapturedRequest): void;
	/** The turn settled: arm warming for the chat's latest request. A settle
	 *  with no newer request keeps whatever schedule already exists. */
	arm(chatId: string): Promise<void>;
	/** Cancel the chat's scheduled pings. */
	stop(chatId: string, reason: string): void;
	/** Test/diagnostic view of the chat's live schedule. */
	status(chatId: string): KeepWarmStatus | undefined;
	/** Requests dispatched for the chat so far (the per-chat counter). */
	requestCount(chatId: string): number;
}

function modelKey(model: Model<Api>): string {
	return `${model.provider}:${model.id}`;
}

function formatTokens(tokens: number): string {
	return tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k` : String(tokens);
}

/** Options as the engine actually sends them, for Pi's TTL/replay rules:
 *  the slot retention and the clamped level ride inside the engine. */
function effectiveOptions(capture: { request: CapturedRequest; retention: CacheRetention | undefined }): SimpleStreamOptions {
	const level = capture.request.level;
	return { ...capture.request.options, cacheRetention: capture.retention, reasoning: level === "off" ? undefined : level };
}

export function createKeepWarmScheduler(deps: KeepWarmDeps): KeepWarmScheduler {
	const counters = new Map<string, number>();
	const latest = new Map<string, Capture>();
	const armedSeq = new Map<string, number>();
	const entries = new Map<string, Entry>();
	/** Models whose ping drew an HTTP 400 — off until the process restarts. */
	const rejected = new Set<string>();
	const retryDelay = deps.retryDelayMs ?? RETRY_DELAY_MS;

	const log = (chatId: string, line: string) => deps.log(`[keep-warm ${chatId}] ${line}`);

	function clear(entry: Entry): void {
		if (entry.timer !== undefined) deps.clearTimer(entry.timer);
		entry.timer = undefined;
	}

	function end(entry: Entry, reason: string): void {
		clear(entry);
		if (entries.get(entry.chatId) !== entry) return;
		entries.delete(entry.chatId);
		log(entry.chatId, `stopped after ${entry.pings} ping${entry.pings === 1 ? "" : "s"}: ${reason}`);
	}

	function schedule(entry: Entry, at: number): void {
		clear(entry);
		const timer = deps.setTimer(() => {
			if (entry.timer !== timer) return;
			void fire(entry).catch((error) => log(entry.chatId, `ping failed unexpectedly: ${error instanceof Error ? error.message : String(error)}`));
		}, Math.max(0, at - deps.now()));
		entry.timer = timer;
		entry.fireAt = at;
	}

	/** Why the captured request may no longer be replayed, if it may not. */
	function staleReason(entry: Entry): string | undefined {
		const { chatId, request } = entry;
		if ((counters.get(chatId) ?? 0) !== entry.seq) return "a new conversation request started";
		if (deps.compacting(chatId)) return "the session is compacting";
		if (deps.anchorMessageId(chatId) === undefined) return "the session or its last reply no longer exists";
		if (!deps.enabled()) return "keep-warm was switched off";
		if (rejected.has(entry.modelKey)) return `${entry.modelKey} rejected a keep-warm ping earlier`;
		if (!deps.eligible(request.model)) return "the credential is no longer an Anthropic API key";
		const current = deps.conversation(chatId);
		if (!current || current.provider !== request.model.provider || current.id !== request.model.id) return "the session's model changed";
		if (deps.retention() !== entry.retention) return "the cache retention setting changed";
		if (entry.checkLevel && current.level !== request.level) return "the thinking level changed";
		return undefined;
	}

	async function fire(entry: Entry): Promise<void> {
		entry.timer = undefined;
		if (entries.get(entry.chatId) !== entry) return;
		const reason = staleReason(entry);
		if (reason) return end(entry, reason);
		const now = deps.now();
		if (now >= entry.lastStartAt + entry.ttlMs - EXPIRY_MARGIN_MS) return end(entry, "the timer fired too late; the cache entry has likely expired");
		if (now > entry.settledAt + CACHE_WARMING_MAX_IDLE_AGE_MS) return end(entry, "30 minutes have passed since the turn ended");
		await ping(entry);
	}

	async function ping(entry: Entry): Promise<void> {
		const { chatId, request } = entry;
		entry.inFlight = true;
		const startedAt = deps.now();
		let status: number | undefined;
		const original = request.options?.onResponse;
		const options = getCacheWarmingRequestOptions({
			...request.options,
			// The debug recorder belongs to the agent run, not to pings.
			onProviderStreamEvent: undefined,
			onResponse: async (response, model) => {
				status = response.status;
				await original?.(response, model);
			},
		} as SimpleStreamOptions, new AbortController().signal);
		let message: AssistantMessage | undefined;
		let failure: unknown;
		try {
			message = await request.streamFn(request.model, request.context, options).result();
		} catch (error) {
			failure = error;
		} finally {
			entry.inFlight = false;
		}
		entry.pings++;
		const usage = message?.usage;
		const billed = !!usage && [usage.input, usage.output, usage.cacheRead, usage.cacheWrite].some((value) => Number.isFinite(value) && value > 0);
		if (usage && billed) {
			try {
				deps.record(chatId, {
					id: crypto.randomUUID(),
					kind: "keep-warm",
					messageId: entry.messageId,
					at: new Date(deps.now()).toISOString(),
					model: entry.modelKey,
					steps: [{
						inputTokens: usage.input,
						outputTokens: usage.output,
						cacheReadTokens: usage.cacheRead,
						cacheWriteTokens: usage.cacheWrite,
						cacheWrite1hTokens: usage.cacheWrite1h ?? 0,
						reasoningTokens: usage.reasoning ?? 0,
					}],
				});
			} catch (error) {
				log(chatId, `ping usage could not be recorded: ${error instanceof Error ? error.message : String(error)}`);
			}
		}
		const ok = !!message && FINISHED.has(message.stopReason);
		log(chatId, ok
			? `ping ${entry.pings}: read ${formatTokens(usage!.cacheRead)} of ${formatTokens(entry.expectedPrefix)} cached tokens, wrote ${formatTokens(usage!.cacheWrite)}`
			: `ping ${entry.pings} failed${status !== undefined ? ` (HTTP ${status})` : ""}: ${message?.errorMessage ?? (failure instanceof Error ? failure.message : String(failure ?? "no result"))}`);
		// Stopped while in flight (a new request, settings change, …): the
		// ping finished and is recorded; nothing more to schedule.
		if (entries.get(chatId) !== entry) return;
		if (!ok) {
			if (status === 400) {
				rejected.add(entry.modelKey);
				return end(entry, `${entry.modelKey} rejected the ping (HTTP 400); keep-warm is off for it until the app restarts`);
			}
			const transient = status === undefined || status === 429 || status >= 500;
			if (transient && !billed && !entry.retried) {
				entry.retried = true;
				const at = deps.now() + retryDelay;
				if (at < entry.lastStartAt + entry.ttlMs - EXPIRY_MARGIN_MS) return schedule(entry, at);
				return end(entry, "the ping failed and there is no time left to retry before the cache expires");
			}
			return end(entry, "the ping failed");
		}
		entry.retried = false;
		if (message!.responseModel !== undefined && message!.responseModel !== request.model.id)
			return end(entry, `a fallback model (${message!.responseModel}) answered the ping`);
		if (usage!.cacheRead < MIN_READ_SHARE * entry.expectedPrefix)
			return end(entry, `the ping read only ${formatTokens(usage!.cacheRead)} of ${formatTokens(entry.expectedPrefix)} cached tokens`);
		entry.lastStartAt = startedAt;
		const next = startedAt + entry.delayMs;
		if (next > entry.settledAt + CACHE_WARMING_MAX_IDLE_AGE_MS) return end(entry, "30 minutes have passed since the turn ended");
		schedule(entry, next);
	}

	async function arm(chatId: string): Promise<void> {
		const capture = latest.get(chatId);
		if (!capture) return;
		// Each request is armed at most once: a settle without a newer request
		// (e.g. a failed plugin preparation) keeps the existing schedule.
		if ((armedSeq.get(chatId) ?? 0) >= capture.seq) return;
		armedSeq.set(chatId, capture.seq);
		// From here only an armed entry keeps the request alive.
		latest.delete(chatId);
		const { request } = capture;
		const model = request.model;
		// Ineligible routes stay silent: nothing is ever sent for them.
		if (!deps.eligible(model) || !deps.enabled()) return;
		const result = await request.result;
		if ((counters.get(chatId) ?? 0) !== capture.seq) return;
		const skip = (reason: string) => log(chatId, `not armed: ${reason}`);
		const key = modelKey(model);
		if (rejected.has(key)) return skip(`${key} rejected a keep-warm ping earlier`);
		if (!result || !FINISHED.has(result.stopReason)) return skip("the last request did not finish normally");
		// Plan 3.8: a server-side fallback model answered — its cache entry is
		// not the requested model's, and a replay would write the whole prefix.
		if (result.responseModel !== undefined && result.responseModel !== model.id) return skip(`a fallback model (${result.responseModel}) answered the last request`);
		const expectedPrefix = (result.usage?.cacheRead ?? 0) + (result.usage?.cacheWrite ?? 0);
		if (!(expectedPrefix > 0)) return skip("the last request cached nothing");
		const options = effectiveOptions(capture);
		const ttlMs = getPromptCacheTtlMs(model, options);
		const delayMs = ttlMs === undefined ? undefined : getCacheWarmingDelayMs(ttlMs);
		if (ttlMs === undefined || delayMs === undefined) return skip("prompt caching is off for this request");
		if (!isCacheWarmingReplayable(model, options)) return skip("this model's thinking budget depends on the output cap, so a replay would not match");
		const current = deps.conversation(chatId);
		if (!current || current.provider !== model.provider || current.id !== model.id) return skip("the session's model changed");
		if (deps.retention() !== capture.retention) return skip("the cache retention setting changed");
		// Plan 3.7: models that carry effort in messages keep their prefix
		// across a thinking change; the others put it in the cached request.
		const checkLevel = (model.compat as { supportsMidConvoEffort?: boolean } | undefined)?.supportsMidConvoEffort !== true;
		if (checkLevel && current.level !== request.level) return skip("the thinking level changed");
		if (deps.compacting(chatId)) return skip("the session is compacting");
		const messageId = deps.anchorMessageId(chatId);
		if (messageId === undefined) return skip("the session or its last reply no longer exists");
		const settledAt = deps.now();
		if (settledAt >= request.startedAt + ttlMs - EXPIRY_MARGIN_MS) return skip("the cache entry has already expired");
		const fireAt = request.startedAt + delayMs;
		if (fireAt > settledAt + CACHE_WARMING_MAX_IDLE_AGE_MS) return skip("the cache outlives the 30-minute keep-warm window");
		const entry: Entry = {
			chatId, seq: capture.seq, request, retention: capture.retention, modelKey: key, checkLevel,
			ttlMs, delayMs, expectedPrefix, lastStartAt: request.startedAt, settledAt, messageId,
			inFlight: false, retried: false, pings: 0,
		};
		const previous = entries.get(chatId);
		if (previous) end(previous, "superseded");
		entries.set(chatId, entry);
		log(chatId, `armed: ${key}, ${formatTokens(expectedPrefix)} cached tokens, first ping in ${Math.round(Math.max(0, fireAt - settledAt) / 1000)} s`);
		schedule(entry, fireAt);
	}

	return {
		noteRequest(chatId, request) {
			const seq = (counters.get(chatId) ?? 0) + 1;
			counters.set(chatId, seq);
			// Hold a request (its whole context) only while it may be warmed.
			if (deps.eligible(request.model) && deps.enabled()) latest.set(chatId, { seq, request, retention: deps.retention() });
			else latest.delete(chatId);
			const entry = entries.get(chatId);
			if (entry) end(entry, "a new conversation request started");
		},
		arm,
		stop(chatId, reason) {
			latest.delete(chatId);
			const entry = entries.get(chatId);
			if (entry) end(entry, reason);
		},
		status(chatId) {
			const entry = entries.get(chatId);
			return entry && {
				seq: entry.seq,
				...(entry.timer !== undefined ? { nextFireAt: entry.fireAt } : {}),
				inFlight: entry.inFlight,
				pings: entry.pings,
				expectedPrefix: entry.expectedPrefix,
				lastStartAt: entry.lastStartAt,
			};
		},
		requestCount(chatId) {
			return counters.get(chatId) ?? 0;
		},
	};
}

// ─── Production wiring ────────────────────────────────────────────────────────

/** Plan 3.1: the Anthropic first-party API with an API key — never an OAuth
 *  or bearer token (subscription quota), a custom endpoint, Claude Code, or
 *  another provider. Mirrors Pi's own env resolution at request time. */
export function anthropicApiKeyRoute(model: Model<Api>, env: Readonly<Record<string, string | undefined>> = process.env): boolean {
	if (model.provider !== "anthropic" || model.api !== "anthropic-messages") return false;
	if (!model.baseUrl.startsWith("https://api.anthropic.com")) return false;
	if (env.ANTHROPIC_OAUTH_TOKEN || env.ANTHROPIC_AUTH_TOKEN) return false;
	const key = env.ANTHROPIC_API_KEY;
	return !!key && !key.includes("sk-ant-oat");
}

function lastAssistantId(messages: readonly LhMessage[]): string | undefined {
	for (let i = messages.length - 1; i >= 0; i--) if (messages[i]!.role === "assistant") return messages[i]!.id;
	return undefined;
}

/** A compaction finished after the session's last reply: its marker is
 *  appended at the end, and the next request will not reuse the old prefix. */
function compactedSinceLastReply(messages: readonly LhMessage[]): boolean {
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i]!;
		if (message.role === "assistant") return false;
		if (message.role === "custom" && message.customType === "compaction") return true;
	}
	return false;
}

function productionDeps(): KeepWarmDeps {
	const strong = () => stores.settingsStore.readSettings()?.models?.strong;
	return {
		now: Date.now,
		setTimer: (fire, ms) => {
			const timer = setTimeout(fire, ms);
			// Pending pings never keep the process (or a test run) alive.
			timer.unref?.();
			return timer;
		},
		clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
		eligible: (model) => anthropicApiKeyRoute(model),
		enabled: () => strong()?.keepWarm !== false,
		retention: () => strong()?.cacheRetention,
		conversation: (chatId) => {
			const record = stores.chatStore.getChat(chatId);
			const spec = record && resolveConversationSpec(record.settings, effectiveSettings().models.strong);
			if (!spec) return null;
			try {
				const engine = piEngineForSpec(spec);
				return { provider: engine.model.provider, id: engine.model.id, level: engine.level };
			} catch { return null; }
		},
		compacting: (chatId) => compactionInFlight(chatId) || compactedSinceLastReply(stores.chatStore.getChat(chatId)?.messages ?? []),
		anchorMessageId: (chatId) => {
			const record = stores.chatStore.getChat(chatId);
			return record ? lastAssistantId(record.messages) : undefined;
		},
		record: (chatId, usage) => stores.chatStore.appendTurnUsage(chatId, usage),
		log: (line) => console.info(line),
	};
}

const SCHEDULER_KEY = Symbol.for("lh.cache-keep-warm");
const schedulerGlobal = globalThis as typeof globalThis & { [SCHEDULER_KEY]?: KeepWarmScheduler };

/** The process-wide scheduler (one across Next module instances). */
export function keepWarmScheduler(): KeepWarmScheduler {
	return (schedulerGlobal[SCHEDULER_KEY] ??= createKeepWarmScheduler(productionDeps()));
}

/** Tests: install a scheduler with fake time and deps (undefined restores
 *  the production one on next use). */
export function installKeepWarmScheduler(scheduler: KeepWarmScheduler | undefined): void {
	if (scheduler) schedulerGlobal[SCHEDULER_KEY] = scheduler;
	else delete schedulerGlobal[SCHEDULER_KEY];
}

/** The conversation engine with request capture for keep-warm. Only the
 *  conversation agents' engine is wrapped — never compaction or side chats. */
export function keepWarmEngine(chatId: string, engine: PiEngine): PiEngine {
	return captureRequests(engine, (request) => keepWarmScheduler().noteRequest(chatId, request));
}

/** The turn failed to settle: drop the held request, nothing is warmed. */
export function discardKeepWarm(chatId: string): void {
	keepWarmScheduler().stop(chatId, "the turn failed to settle");
}

/** The turn settled: start warming its last request (fire-and-forget). */
export function armKeepWarm(chatId: string): void {
	void keepWarmScheduler().arm(chatId).catch((error) => console.error(`[keep-warm ${chatId}] arm failed:`, error));
}
