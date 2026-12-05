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
 * restart. Reading it restarts the build, up to MAX_ATTEMPTS, then fails it.
 */
import type { AgentEvent } from "@earendil-works/pi-agent-core";
import type { WidgetId, WidgetRecord } from "../core/contracts.ts";
import { emit } from "../core/events.ts";
import type { ChatStore } from "../core/ports.ts";
import { messageWidgetFences } from "../core/widget-fences.ts";
import { parseWidgetSpec, widgetId } from "../core/widgets.ts";
import type { WidgetBuilderInput, WidgetBuildResult } from "../agent/subagents/widget-builder.ts";

/** Builds running at once across all chats; the rest wait in FIFO order. */
export const MAX_CONCURRENT_BUILDS = 2;
/** Runtime repairs per widget before it fails for good (kind "runtime"). */
export const MAX_REPAIRS = 3;
/** Builds of one widget started by restart recovery before it fails. */
export const MAX_ATTEMPTS = 3;
/** Longest runtime error text accepted from the iframe. */
export const MAX_REPAIR_ERROR_LENGTH = 2000;

export interface WidgetServiceDeps {
	chatStore: Pick<ChatStore, "getWidget" | "putWidget">;
	build: (chatId: string, input: WidgetBuilderInput) => Promise<WidgetBuildResult>;
}

export type WidgetRepairResult =
	| { ok: true; widget: WidgetRecord }
	| { ok: false; status: 404 | 409; error: string };

export interface WidgetService {
	/** Feed one agent event of a teacher/practice turn (cheap; never blocks). */
	observe(chatId: string, event: AgentEvent): void;
	/** The record, after restarting an orphaned build. */
	get(chatId: string, id: WidgetId): WidgetRecord | null;
	/** Fresh build from the stored spec text (no-op while one is in flight). */
	retry(chatId: string, id: WidgetId): WidgetRecord | null;
	/** Rebuild a ready widget with its runtime error (no-op while in flight). */
	repair(chatId: string, id: WidgetId, error: string): WidgetRepairResult;
	/** Resolves when every queued and running build has finished (tests). */
	idle(): Promise<void>;
}

interface BuildJob {
	chatId: string;
	record: WidgetRecord & { status: "building" };
	repair?: { previousHtml: string; error: string; repairs: number };
}

const now = () => new Date().toISOString();

export function createWidgetService(deps: WidgetServiceDeps): WidgetService {
	const { chatStore } = deps;
	const inFlight = new Map<WidgetId, Promise<void>>();
	const queue: Array<() => void> = [];
	let running = 0;
	/** Fence ids already handled per streamed message, so updates re-hash nothing. */
	const seen = new Map<string, Set<string>>();
	const scans = new Set<Promise<void>>();

	function put(chatId: string, record: WidgetRecord): WidgetRecord {
		if (chatStore.putWidget(chatId, record)) emit("widget-changed", { chatId, widgetId: record.id });
		return record;
	}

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

	async function runBuild({ chatId, record, repair }: BuildJob): Promise<void> {
		await slot();
		let result: WidgetBuildResult;
		try {
			const parsed = parseWidgetSpec(record.specText);
			result = parsed.ok
				? await deps.build(chatId, { spec: parsed.spec, ...(repair ? { repair: { previousHtml: repair.previousHtml, error: repair.error } } : {}) })
				: { ok: false, error: parsed.error };
		} catch (err) {
			result = { ok: false, error: err instanceof Error ? err.message : String(err) };
		} finally {
			release();
		}
		const base = { id: record.id, specText: record.specText };
		put(chatId, result.ok
			? { ...base, status: "ready", html: result.html, builtAt: now(), repairs: repair?.repairs ?? 0 }
			: { ...base, status: "failed", kind: "build", error: result.error, failedAt: now() });
	}

	/** Write `building` and run the build; the caller checked nothing is in flight. */
	function start(chatId: string, job: Omit<BuildJob, "chatId" | "record"> & { id: WidgetId; specText: string; attempt: number }): WidgetRecord {
		const record: BuildJob["record"] = { id: job.id, specText: job.specText, status: "building", attempt: job.attempt, startedAt: now() };
		put(chatId, record);
		const promise = runBuild({ chatId, record, ...(job.repair ? { repair: job.repair } : {}) })
			.catch((err) => console.error(`[widget ${job.id}] build bookkeeping failed:`, err))
			.finally(() => inFlight.delete(job.id));
		inFlight.set(job.id, promise);
		return record;
	}

	function admit(chatId: string, id: WidgetId, specText: string): void {
		if (inFlight.has(id) || chatStore.getWidget(chatId, id)) return;
		const parsed = parseWidgetSpec(specText);
		if (!parsed.ok) {
			put(chatId, { id, specText, status: "failed", kind: "invalid_spec", error: parsed.error, failedAt: now() });
			return;
		}
		start(chatId, { id, specText, attempt: 1 });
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
			admit(chatId, id, fence.specText);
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
			const record = chatStore.getWidget(chatId, id);
			if (record?.status !== "building" || inFlight.has(id)) return record;
			if (record.attempt >= MAX_ATTEMPTS) {
				return put(chatId, { id, specText: record.specText, status: "failed", kind: "build", error: "The build was interrupted too many times.", failedAt: now() });
			}
			return start(chatId, { id, specText: record.specText, attempt: record.attempt + 1 });
		},

		retry(chatId, id) {
			const record = chatStore.getWidget(chatId, id);
			if (!record || inFlight.has(id)) return record;
			const parsed = parseWidgetSpec(record.specText);
			if (!parsed.ok) return put(chatId, { id, specText: record.specText, status: "failed", kind: "invalid_spec", error: parsed.error, failedAt: now() });
			return start(chatId, { id, specText: record.specText, attempt: 1 });
		},

		repair(chatId, id, error) {
			const record = chatStore.getWidget(chatId, id);
			if (!record) return { ok: false, status: 404, error: "Unknown widget" };
			if (inFlight.has(id)) return { ok: true, widget: record };
			if (record.status !== "ready") return { ok: false, status: 409, error: `A ${record.status} widget cannot be repaired; retry it instead` };
			if (record.repairs >= MAX_REPAIRS) {
				return { ok: true, widget: put(chatId, { id, specText: record.specText, status: "failed", kind: "runtime", error, failedAt: now() }) };
			}
			return {
				ok: true,
				widget: start(chatId, { id, specText: record.specText, attempt: 1, repair: { previousHtml: record.html, error, repairs: record.repairs + 1 } }),
			};
		},

		async idle() {
			while (scans.size > 0 || inFlight.size > 0) await Promise.all([...scans, ...inFlight.values()]);
		},
	};
}
