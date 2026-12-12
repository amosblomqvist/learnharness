/**
 * In-memory live progress registry & stream progress tracker for background
 * sub-agent jobs.
 *
 * Ephemeral by design (never persisted to disk):
 * - Avoids disk write churn on streaming deltas (thinking/text/toolcall).
 * - Survives Next.js dev route-bundle duplication via globalThis.
 * - Throttles high-frequency delta announcements (~900ms) while emitting
 *   stage/milestone/admission transitions immediately.
 * - Cleared on job completion, abort, or error so no entries or timers leak.
 */

import type { AssistantMessageEvent } from "@earendil-works/pi-ai";
import { emit } from "../../core/events.ts";
import type { JobProgress, JobProgressLive } from "../../core/job-progress.ts";

export type WorkerAdmissionEvent =
	| { status: "queued"; position: number }
	| { status: "admitted" };

interface LiveJobEntry {
	chatId: string;
	progress: JobProgress;
	lastEmitAt: number;
	pendingTimer?: ReturnType<typeof setTimeout>;
}

const REGISTRY_KEY = Symbol.for("lh.live-job-progress.v1");
const STREAM_EMIT_INTERVAL_MS = 900;

const shared = globalThis as typeof globalThis & {
	[REGISTRY_KEY]?: Map<string, LiveJobEntry>;
};

function registry(): Map<string, LiveJobEntry> {
	return (shared[REGISTRY_KEY] ??= new Map());
}

/** Update a running job's live progress and announce via the event bus. */
export function setLiveJobProgress(
	jobId: string,
	chatId: string,
	progress: JobProgress,
	opts?: { immediate?: boolean; emitIntervalMs?: number },
): void {
	const map = registry();
	const now = Date.now();
	const interval = opts?.emitIntervalMs ?? STREAM_EMIT_INTERVAL_MS;
	const existing = map.get(jobId);
	const entry: LiveJobEntry = existing ?? { chatId, progress, lastEmitAt: 0 };
	entry.chatId = chatId;
	entry.progress = progress;
	map.set(jobId, entry);

	const announce = () => {
		if (entry.pendingTimer) {
			clearTimeout(entry.pendingTimer);
			entry.pendingTimer = undefined;
		}
		entry.lastEmitAt = Date.now();
		emit("jobs-changed", { chatId: entry.chatId });
	};

	if (opts?.immediate || now - entry.lastEmitAt >= interval) {
		announce();
	} else if (!entry.pendingTimer) {
		const wait = Math.max(10, interval - (now - entry.lastEmitAt));
		entry.pendingTimer = setTimeout(() => {
			entry.pendingTimer = undefined;
			if (map.get(jobId) !== entry) return;
			entry.lastEmitAt = Date.now();
			emit("jobs-changed", { chatId: entry.chatId });
		}, wait);
		entry.pendingTimer.unref?.();
	}
}

/** Read a running job's current live progress, if any. */
export function getLiveJobProgress(jobId: string): JobProgress | undefined {
	return registry().get(jobId)?.progress;
}

/** Remove a settled/aborted job's live progress and cancel any pending timer. */
export function clearLiveJobProgress(jobId: string): void {
	const map = registry();
	const entry = map.get(jobId);
	if (!entry) return;
	if (entry.pendingTimer) {
		clearTimeout(entry.pendingTimer);
		entry.pendingTimer = undefined;
	}
	map.delete(jobId);
}

export interface StreamProgressTracker {
	onAdmission(event: WorkerAdmissionEvent): void;
	onStreamEvent(event: AssistantMessageEvent): void;
	onToolStart(toolName: string): void;
	current(): JobProgressLive | undefined;
}

function toolNameAt(event: Extract<AssistantMessageEvent, { type: "toolcall_start" | "toolcall_delta" }>): string | undefined {
	const block = event.partial.content[event.contentIndex] as { type?: string; name?: string } | undefined;
	return block?.type === "toolCall" && typeof block.name === "string" && block.name.length > 0
		? block.name
		: undefined;
}

/**
 * Stateful translator from raw Pi-AI AssistantMessageEvent + worker admission
 * callbacks into concise JobProgressLive snapshots.
 */
export function createStreamProgressTracker(
	onUpdate: (live: JobProgressLive, immediate: boolean) => void,
): StreamProgressTracker {
	let step = 0;
	let thinkingChars = 0;
	let textChars = 0;
	let toolChars = 0;
	let activeToolName: string | undefined;
	let latest: JobProgressLive | undefined;

	const publish = (next: JobProgressLive, immediate: boolean) => {
		const stateChanged =
			latest?.state !== next.state ||
			latest?.toolName !== next.toolName ||
			latest?.queuePosition !== next.queuePosition;
		latest = next;
		onUpdate(next, immediate || stateChanged);
	};

	return {
		onAdmission(event) {
			if (event.status === "queued") {
				publish(
					{ state: "queued", queuePosition: event.position, step: Math.max(1, step + 1) },
					true,
				);
			} else if (latest?.state === "queued") {
				publish({ state: "thinking", step: Math.max(1, step + 1) }, true);
			}
		},
		onStreamEvent(event) {
			switch (event.type) {
				case "start":
					step++;
					thinkingChars = 0;
					textChars = 0;
					toolChars = 0;
					activeToolName = undefined;
					if (latest?.state === "queued") {
						publish({ state: "thinking", step }, true);
					}
					break;
				case "thinking_start":
					if (step === 0) step = 1;
					publish({ state: "thinking", chars: thinkingChars, step }, true);
					break;
				case "thinking_delta":
					if (step === 0) step = 1;
					thinkingChars += event.delta.length;
					publish({ state: "thinking", chars: thinkingChars, step }, false);
					break;
				case "text_start":
					if (step === 0) step = 1;
					publish({ state: "writing", chars: textChars, step }, true);
					break;
				case "text_delta":
					if (step === 0) step = 1;
					textChars += event.delta.length;
					publish({ state: "writing", chars: textChars, step }, false);
					break;
				case "toolcall_start":
					if (step === 0) step = 1;
					activeToolName = toolNameAt(event) ?? activeToolName;
					toolChars = 0;
					publish(
						{ state: "tool-calling", ...(activeToolName ? { toolName: activeToolName } : {}), chars: 0, step },
						true,
					);
					break;
				case "toolcall_delta":
					if (step === 0) step = 1;
					activeToolName = toolNameAt(event) ?? activeToolName;
					toolChars += event.delta.length;
					publish(
						{ state: "tool-calling", ...(activeToolName ? { toolName: activeToolName } : {}), chars: toolChars, step },
						false,
					);
					break;
				case "toolcall_end":
					if (step === 0) step = 1;
					activeToolName = event.toolCall.name || activeToolName;
					publish(
						{ state: "tool-calling", ...(activeToolName ? { toolName: activeToolName } : {}), chars: toolChars, step },
						false,
					);
					break;
			}
		},
		onToolStart(toolName) {
			if (step === 0) step = 1;
			activeToolName = toolName;
			publish({ state: "tool-running", toolName, step }, true);
		},
		current() {
			return latest;
		},
	};
}
