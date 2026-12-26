import type { ToolCallHooks } from "@earendil-works/pi-agent-core";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { steerDelivered, type JobRecord } from "../core/contracts.ts";
import { subscribe } from "../core/events.ts";
import type { LhMessage } from "../core/native-messages.ts";
import { QUESTION_TOOLS } from "../core/pending.ts";
import type { JobStore } from "../core/ports.ts";

export type AutomaticDeliveryStatus = "handed" | "deferred" | "none";

export interface JobQuestionGuardDeps {
	chatId: string;
	jobStore: Pick<JobStore, "listJobs">;
	/** Extra question tool names for this run (e.g. plugin question tools). */
	questionToolNames?: ReadonlySet<string>;
	/** Ensure any pending steers for this chat are handed to the live agent
	 *  when automatic follow-ups are allowed. */
	ensureAutomaticDelivery?: () => AutomaticDeliveryStatus;
}

/** Background artifact/research jobs whose result the next question may rely on. */
const GUARDED_JOB_KINDS = ["research", "demo", "visual"] as const;
type GuardedJobKind = (typeof GUARDED_JOB_KINDS)[number];
type GuardedJobRecord = JobRecord & { kind: GuardedJobKind };

const JOB_LABEL: Record<GuardedJobKind, string> = {
	research: "research brief",
	demo: "interactive demo",
	visual: "figure",
};

function isGuardedJobKind(name: string): name is GuardedJobKind {
	return (GUARDED_JOB_KINDS as readonly string[]).includes(name);
}

function toolList(names: readonly string[]): string {
	return [...new Set(names)].map((name) => `\`${name}\``).join(", ");
}

function jobLabel(kinds: readonly GuardedJobKind[]): string {
	return [...new Set(kinds)].map((kind) => JOB_LABEL[kind]).join(", ");
}

function sameBatchReason(names: readonly string[]): string {
	const list = toolList(names);
	return `Cannot pose a question in the same response before ${list} has run and delivered its result. ` +
		`Let ${list} dispatch first, read the delivered result when it arrives, and then pose your question.`;
}

function failedDispatchReason(names: readonly string[]): string {
	const list = toolList(names);
	return `The ${list} call in this response failed, so no result was dispatched. ` +
		`Fix the call or adapt without its result before posing this question.`;
}

function readyDeliveryReason(kinds: readonly GuardedJobKind[]): string {
	return `A background ${jobLabel(kinds)} job just finished and is being delivered into the conversation now. ` +
		`Read the delivered message first, reference it if needed, and then pose your question.`;
}

function failedOrAbortedReason(kinds: readonly GuardedJobKind[]): string {
	return `A background ${jobLabel(kinds)} job failed or was aborted and its outcome is being delivered into the conversation now. ` +
		`Read that update before posing your question so you do not reference a missing result.`;
}

function deferredReason(kinds: readonly GuardedJobKind[]): string {
	return `A background ${jobLabel(kinds)} job finished, but automatic background delivery is paused for this connection so it cannot be injected mid-turn. ` +
		`End your turn without posing the question yet so the result can be delivered, or adapt without relying on it.`;
}

function isQuestionTool(name: string, extraNames?: ReadonlySet<string>): boolean {
	return (QUESTION_TOOLS as readonly string[]).includes(name) || Boolean(extraNames?.has(name));
}

function listGuardedJobs(jobStore: Pick<JobStore, "listJobs">, chatId: string): GuardedJobRecord[] {
	return jobStore.listJobs(chatId).filter((job): job is GuardedJobRecord => isGuardedJobKind(job.kind));
}

function waitForRunningJobs(
	chatId: string,
	jobStore: Pick<JobStore, "listJobs">,
	signal?: AbortSignal,
): Promise<void> {
	const hasRunning = () => listGuardedJobs(jobStore, chatId).some((job) => job.status === "running");
	if (signal?.aborted || !hasRunning()) return Promise.resolve();

	return new Promise<void>((resolve) => {
		let settled = false;
		let timer: ReturnType<typeof setInterval> | undefined;
		let unsubscribe: (() => void) | undefined;

		const cleanup = () => {
			if (settled) return;
			settled = true;
			clearInterval(timer);
			unsubscribe?.();
			signal?.removeEventListener("abort", cleanup);
			resolve();
		};

		const check = () => {
			if (settled) return;
			if (signal?.aborted || !hasRunning()) cleanup();
		};

		signal?.addEventListener("abort", cleanup, { once: true });
		unsubscribe = subscribe((event) => {
			if (event.type === "jobs-changed" && (!event.chatId || event.chatId === chatId)) {
				// Defer onto a microtask so deliverJobResult() on the line after
				// jobStore.updateJob() queues/hands off its steer before we resume.
				queueMicrotask(check);
			}
		});

		if (signal?.aborted || !hasRunning()) {
			cleanup();
			return;
		}

		// Fallback poll for test stores that implement JobStore without emitting ServerEvents.
		timer = setInterval(check, 25);
		(timer as { unref?: () => void }).unref?.();
	});
}

export interface JobQuestionGuardHooks extends ToolCallHooks {
	finishTurn?: (turn: { message: AssistantMessage }, signal?: AbortSignal) => Promise<void>;
}

/**
 * Synchronize question tools with in-flight or awaiting-delivery background
 * artifact/research jobs: a question posed before a job's result arrives would
 * end the turn and trap that result behind `hasUnresolvedQuestion` until after
 * the learner answers.
 */
export function makeJobQuestionGuard(deps: JobQuestionGuardDeps): JobQuestionGuardHooks {
	const failedDispatches = new WeakMap<AssistantMessage, Set<GuardedJobKind>>();
	const orderedBlockedMessages = new WeakSet<AssistantMessage>();
	const unhandedWarnedByJob = new Map<string, WeakSet<AssistantMessage>>();
	const unhandedAttemptedMessages = new WeakSet<AssistantMessage>();

	const recordFailedDispatch = (message: AssistantMessage, kind: GuardedJobKind): void => {
		let failed = failedDispatches.get(message);
		if (!failed) {
			failed = new Set();
			failedDispatches.set(message, failed);
		}
		failed.add(kind);
	};

	const alreadyWarnedOtherMessage = (jobIds: string[], current: AssistantMessage): boolean => {
		return jobIds.every((id) => {
			const seen = unhandedWarnedByJob.get(id);
			return seen !== undefined && !seen.has(current);
		});
	};

	const recordUnhandedWarning = (jobIds: string[], current: AssistantMessage): void => {
		unhandedAttemptedMessages.add(current);
		for (const id of jobIds) {
			let seen = unhandedWarnedByJob.get(id);
			if (!seen) {
				seen = new WeakSet();
				unhandedWarnedByJob.set(id, seen);
			}
			seen.add(current);
		}
	};

	return {
		beforeToolCall: async ({ assistantMessage, toolCall, context }, signal) => {
			if (!isQuestionTool(toolCall.name, deps.questionToolNames)) return undefined;

			const failed = failedDispatches.get(assistantMessage);
			if (failed && failed.size > 0) {
				return { block: true, reason: failedDispatchReason([...failed]) };
			}

			const callIndex = assistantMessage.content.indexOf(toolCall);
			const laterJobNames: string[] = [];
			for (const [index, block] of assistantMessage.content.entries()) {
				if (index <= callIndex || block.type !== "toolCall" || !isGuardedJobKind(block.name)) continue;
				if (context.tools === undefined || context.tools.some((tool) => tool.name === block.name)) laterJobNames.push(block.name);
			}
			if (laterJobNames.length > 0) {
				orderedBlockedMessages.add(assistantMessage);
				return {
					block: true,
					reason: sameBatchReason(laterJobNames),
				};
			}

			await waitForRunningJobs(deps.chatId, deps.jobStore, signal);
			if (signal?.aborted) return undefined;

			const contextMessages = context.messages as LhMessage[];
			const pendingJobs = listGuardedJobs(deps.jobStore, deps.chatId).filter(
				(job) =>
					job.status !== "running" &&
					job.delivery?.status === "pending" &&
					!steerDelivered(contextMessages, `steer_${job.id}`),
			);
			if (pendingJobs.length === 0) return undefined;

			const deliveryStatus = deps.ensureAutomaticDelivery?.() ?? "handed";
			const pendingIds = pendingJobs.map((job) => job.id);
			const kinds = pendingJobs.map((job) => job.kind);

			if (deliveryStatus === "deferred" || deliveryStatus === "none") {
				if (!unhandedAttemptedMessages.has(assistantMessage) && alreadyWarnedOtherMessage(pendingIds, assistantMessage)) {
					return undefined;
				}
				recordUnhandedWarning(pendingIds, assistantMessage);
				if (deliveryStatus === "deferred") {
					return { block: true, reason: deferredReason(kinds) };
				}
			}

			const anyErrored = pendingJobs.some((job) => job.status === "error");
			return {
				block: true,
				reason: anyErrored ? failedOrAbortedReason(kinds) : readyDeliveryReason(kinds),
			};
		},
		afterToolCall: async ({ assistantMessage, toolCall, result, isError }) => {
			if (isGuardedJobKind(toolCall.name) && (isError || result.isError)) {
				recordFailedDispatch(assistantMessage, toolCall.name);
			}
			return undefined;
		},
		finishTurn: async ({ message }, signal) => {
			if (!orderedBlockedMessages.has(message)) return;
			await waitForRunningJobs(deps.chatId, deps.jobStore, signal);
			if (!signal?.aborted) deps.ensureAutomaticDelivery?.();
		},
	};
}
