/**
 * Inline widgets, server side (plan D3/D4/D8): watch a turn's assistant
 * messages for closed ```widget-spec fences, build each one once in the
 * background, and keep the chat record's WidgetRecord current.
 *
 * Delivery is notify → fetch: every record write emits `widget-changed`
 * {chatId, widgetId} on the events channel (GET /api/events); views fetch
 * GET /api/chats/:id/widgets/:widgetId. Builds outlive the turn stream.
 *
 * Dedupe: one in-flight entry per widget id (queued or running) plus the
 * stored record — a fence seen on every stream update builds once. The
 * service is a globalThis singleton (chat-handler.ts) so every Next route
 * entry shares the in-flight map.
 *
 * Recovery: a `building` record with no in-flight entry was orphaned by a
 * restart. Reads never write; `recover` (run when the chat page is opened)
 * restarts it, up to MAX_ATTEMPTS, then fails it.
 *
 * Limits (core/widgets.ts and below) bound spec/html/error sizes, widgets per
 * message, queued builds, retries per widget and build wall-clock time.
 */
import type { AgentEvent } from "@earendil-works/pi-agent-core";
import type { WidgetId, WidgetRecord } from "../core/contracts.ts";
import { emit } from "../core/events.ts";
import type { ChatStore } from "../core/ports.ts";
import { messageWidgetFences } from "../core/widget-fences.ts";
import {
	MAX_WIDGET_ERROR_LENGTH,
	MAX_WIDGET_HTML_BYTES,
	MAX_WIDGET_RETRIES,
	MAX_WIDGETS_PER_MESSAGE,
	parseWidgetSpec,
	utf8Bytes,
	widgetId,
} from "../core/widgets.ts";
import type { WidgetBuilderInput, WidgetBuildResult } from "../agent/subagents/widget-builder.ts";

/** Builds running at once across all chats; the rest wait in FIFO order. */
export const MAX_CONCURRENT_BUILDS = 2;
/** Runtime repairs per widget before it fails for good (kind "runtime"). */
export const MAX_REPAIRS = 3;
/** Builds of one widget started by restart recovery before it fails. */
export const MAX_ATTEMPTS = 3;
/** Builds waiting for a slot; further ones fail as busy. */
export const MAX_QUEUED_BUILDS = 20;
/** Wall-clock limit of one build, from the moment it gets a slot. */
export const BUILD_TIMEOUT_MS = 5 * 60_000;

export interface WidgetServiceDeps {
	chatStore: Pick<ChatStore, "getWidget" | "putWidget" | "listWidgets">;
	build: (chatId: string, input: WidgetBuilderInput, abortSignal: AbortSignal) => Promise<WidgetBuildResult>;
	/** Test seam; production uses BUILD_TIMEOUT_MS. */
	buildTimeoutMs?: number;
}

export type WidgetActionResult =
	| { ok: true; widget: WidgetRecord }
	| { ok: false; status: 404 | 409 | 429; error: string };

export interface WidgetService {
	/** Feed one agent event of a teacher/practice turn (cheap; never blocks). */
	observe(chatId: string, event: AgentEvent): void;
	/** The stored record (read-only). */
	get(chatId: string, id: WidgetId): WidgetRecord | null;
	/** Restart the chat's orphaned builds. Writes: callers hold an admitted
	 * write and skip archived chats. */
	recover(chatId: string): void;
	/** Fresh build of a failed widget from its stored spec text; a building
	 * one comes back as is. */
	retry(chatId: string, id: WidgetId): WidgetActionResult;
	/** Rebuild a ready widget with its runtime error (no-op while in flight;
	 * a full queue refuses and keeps the ready widget). */
	repair(chatId: string, id: WidgetId, error: string): WidgetActionResult;
	/** Resolves when every queued and running build has finished (tests). */
	idle(): Promise<void>;
}

/** The fields every state of one widget keeps. */
type WidgetIdentity = Pick<WidgetRecord, "id" | "specText" | "retries">;

interface BuildJob {
	chatId: string;
	widget: WidgetIdentity;
	repair?: { previousHtml: string; error: string; repairs: number };
}

const now = () => new Date().toISOString();

const identity = ({ id, specText, retries }: WidgetIdentity): WidgetIdentity => ({ id, specText, ...(retries ? { retries } : {}) });

export function createWidgetService(deps: WidgetServiceDeps): WidgetService {
	const { chatStore } = deps;
	const inFlight = new Map<WidgetId, Promise<void>>();
	const queue: Array<() => void> = [];
	let running = 0;
	/** Fence ids already handled per streamed message, so updates re-hash nothing. */
	const seen = new Map<string, Set<string>>();
	const scans = new Set<Promise<void>>();

	function put(chatId: string, record: WidgetRecord): WidgetRecord {
		const stored = record.status === "failed" ? { ...record, error: record.error.slice(0, MAX_WIDGET_ERROR_LENGTH) } : record;
		if (chatStore.putWidget(chatId, stored)) emit("widget-changed", { chatId, widgetId: stored.id });
		return stored;
	}

	function fail(chatId: string, widget: WidgetIdentity, kind: "invalid_spec" | "build" | "runtime", error: string): WidgetRecord {
		return put(chatId, { ...identity(widget), status: "failed", kind, error, failedAt: now() });
	}

	const busy = () => running >= MAX_CONCURRENT_BUILDS && queue.length >= MAX_QUEUED_BUILDS;

	async function slot(): Promise<void> {
		if (running < MAX_CONCURRENT_BUILDS) {
			running++;
			return;
		}
		await new Promise<void>((resolve) => queue.push(resolve));
	}

	function release(): void {
		const next = queue.shift();
		if (next) next();
		else running--;
	}

	/** One builder call, abandoned (and aborted) at the time limit even if the
	 * builder ignores the signal, so its slot is always released. */
	async function buildWithTimeout(chatId: string, input: WidgetBuilderInput): Promise<WidgetBuildResult> {
		const controller = new AbortController();
		const timeoutMs = deps.buildTimeoutMs ?? BUILD_TIMEOUT_MS;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const timeout = new Promise<never>((_, reject) => {
			timer = setTimeout(() => {
				reject(new Error(`the build took longer than ${timeoutMs / 60_000} minutes`));
				controller.abort();
			}, timeoutMs);
		});
		try {
			return await Promise.race([deps.build(chatId, input, controller.signal), timeout]);
		} finally {
			clearTimeout(timer);
		}
	}

	async function runBuild({ chatId, widget, repair }: BuildJob): Promise<void> {
		await slot();
		let result: WidgetBuildResult;
		try {
			const parsed = parseWidgetSpec(widget.specText);
			result = parsed.ok
				? await buildWithTimeout(chatId, { spec: parsed.spec, ...(repair ? { repair: { previousHtml: repair.previousHtml, error: repair.error } } : {}) })
				: { ok: false, error: parsed.error };
		} catch (err) {
			result = { ok: false, error: err instanceof Error ? err.message : String(err) };
		} finally {
			release();
		}
		if (result.ok && utf8Bytes(result.html) > MAX_WIDGET_HTML_BYTES) {
			result = { ok: false, error: `the widget is larger than ${MAX_WIDGET_HTML_BYTES / 1024} KB` };
		}
		if (result.ok) put(chatId, { ...widget, status: "ready", html: result.html, builtAt: now(), repairs: repair?.repairs ?? 0 });
		else fail(chatId, widget, "build", result.error);
	}

	/** Write `building` and run the build (or fail it when the queue is full);
	 * the caller checked nothing is in flight. */
	function start(chatId: string, widget: WidgetIdentity, attempt: number, repair?: BuildJob["repair"]): WidgetRecord {
		if (busy()) return fail(chatId, widget, "build", "builder busy, retry later");
		const base = identity(widget);
		const record = put(chatId, { ...base, status: "building", attempt, startedAt: now() });
		const promise = runBuild({ chatId, widget: base, ...(repair ? { repair } : {}) })
			.catch((err) => console.error(`[widget ${base.id}] build bookkeeping failed:`, err))
			.finally(() => inFlight.delete(base.id));
		inFlight.set(base.id, promise);
		return record;
	}

	function admit(chatId: string, id: WidgetId, specText: string, index: number): void {
		if (inFlight.has(id) || chatStore.getWidget(chatId, id)) return;
		if (index >= MAX_WIDGETS_PER_MESSAGE) {
			fail(chatId, { id, specText }, "invalid_spec", "too many widgets in one reply");
			return;
		}
		const parsed = parseWidgetSpec(specText);
		if (!parsed.ok) {
			fail(chatId, { id, specText }, "invalid_spec", parsed.error);
			return;
		}
		start(chatId, { id, specText }, 1);
	}

	async function scan(chatId: string, message: { timestamp: number; content: unknown }): Promise<void> {
		const key = `${chatId}\u0000${message.timestamp}`;
		const handled = seen.get(key) ?? new Set<string>();
		seen.set(key, handled);
		for (const fence of messageWidgetFences(message.content)) {
			if (!fence.closed) continue;
			const fenceKey = `${fence.index}\u0000${fence.specText}`;
			if (handled.has(fenceKey)) continue;
			handled.add(fenceKey);
			const id = await widgetId({ chatId, messageTimestamp: message.timestamp, index: fence.index, specText: fence.specText });
			admit(chatId, id, fence.specText, fence.index);
		}
	}

	/** Re-scan only when a fence could have closed: a delta with a backtick,
	 * a finished text or tool-call block, or the message end. */
	function mayCloseFence(event: AgentEvent): boolean {
		if (event.type === "message_end") return true;
		if (event.type !== "message_update") return false;
		const update = event.assistantMessageEvent;
		switch (update.type) {
			case "text_delta":
			case "toolcall_delta":
				return update.delta.includes("`");
			case "text_end":
			case "toolcall_end":
				return true;
			default:
				return false;
		}
	}

	return {
		observe(chatId, event) {
			if (!mayCloseFence(event)) return;
			const message = (event as { message: { role?: string; timestamp?: unknown; content?: unknown } }).message;
			if (message.role !== "assistant" || typeof message.timestamp !== "number") return;
			const timestamp = message.timestamp;
			const pending = scan(chatId, { timestamp, content: message.content })
				.catch((err) => console.error(`[chat ${chatId}] widget detection failed:`, err))
				.finally(() => {
					scans.delete(pending);
					if (event.type === "message_end") seen.delete(`${chatId}\u0000${timestamp}`);
				});
			scans.add(pending);
		},

		get(chatId, id) {
			return chatStore.getWidget(chatId, id);
		},

		recover(chatId) {
			for (const record of chatStore.listWidgets(chatId)) {
				if (record.status !== "building" || inFlight.has(record.id)) continue;
				if (record.attempt >= MAX_ATTEMPTS) fail(chatId, record, "build", "The build was interrupted too many times.");
				else start(chatId, record, record.attempt + 1);
			}
		},

		retry(chatId, id) {
			const record = chatStore.getWidget(chatId, id);
			if (!record) return { ok: false, status: 404, error: "Unknown widget" };
			// An invalid spec is final: its stored text cannot change.
			if (inFlight.has(id) || record.status === "building" || (record.status === "failed" && record.kind === "invalid_spec")) {
				return { ok: true, widget: record };
			}
			if (record.status === "ready") return { ok: false, status: 409, error: "This widget is already built" };
			const retries = record.retries ?? 0;
			if (retries >= MAX_WIDGET_RETRIES) return { ok: false, status: 429, error: `This widget has used all ${MAX_WIDGET_RETRIES} retries` };
			// A refusal for a full queue does not spend a retry.
			return { ok: true, widget: start(chatId, { ...record, retries: busy() ? retries : retries + 1 }, 1) };
		},

		repair(chatId, id, error) {
			const record = chatStore.getWidget(chatId, id);
			if (!record) return { ok: false, status: 404, error: "Unknown widget" };
			if (inFlight.has(id)) return { ok: true, widget: record };
			if (record.status !== "ready") return { ok: false, status: 409, error: `A ${record.status} widget cannot be repaired; retry it instead` };
			const bounded = error.slice(0, MAX_WIDGET_ERROR_LENGTH);
			if (record.repairs >= MAX_REPAIRS) return { ok: true, widget: fail(chatId, record, "runtime", bounded) };
			// start() would replace the working widget with a failed record.
			if (busy()) return { ok: false, status: 429, error: "builder busy, retry later" };
			return { ok: true, widget: start(chatId, record, 1, { previousHtml: record.html, error: bounded, repairs: record.repairs + 1 }) };
		},

		async idle() {
			while (scans.size > 0 || inFlight.size > 0) await Promise.all([...scans, ...inFlight.values()]);
		},
	};
}
