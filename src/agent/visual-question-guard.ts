import type { ToolCallHooks } from "@earendil-works/pi-agent-core";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { steerDelivered, type JobRecord } from "../core/contracts.ts";
import { subscribe } from "../core/events.ts";
import type { LhMessage } from "../core/native-messages.ts";
import { QUESTION_TOOLS } from "../core/pending.ts";
import type { JobStore } from "../core/ports.ts";

export type AutomaticDeliveryStatus = "handed" | "deferred" | "none";

export interface VisualQuestionGuardDeps {
	chatId: string;
	jobStore: Pick<JobStore, "listJobs">;
	/** Extra question tool names for this run (e.g. plugin question tools). */
	questionToolNames?: ReadonlySet<string>;
	/** Ensure any pending steers for this chat are handed to the live agent
	 *  when automatic follow-ups are allowed. */
	ensureAutomaticDelivery?: () => AutomaticDeliveryStatus;
}

const SAME_BATCH_ORDER_REASON =
	"Cannot pose a question in the same response before `visual` has run and delivered its figure. " +
	"Let `visual` dispatch first, read the delivered figure message when it arrives, and then pose your question.";

const FAILED_DISPATCH_REASON =
	"The `visual` call in this response failed, so no figure was dispatched. " +
	"Fix the `visual` call or adapt without a figure before posing this question.";

const VISUAL_READY_DELIVERY_REASON =
	"A visual figure just finished and is being delivered into the conversation now. " +
	"Read the delivered figure message first, reference it if needed, and then pose your question.";

const VISUAL_FAILED_OR_ABORTED_REASON =
	"A visual figure job failed or was aborted and its outcome is being delivered into the conversation now. " +
	"Read that update before posing your question so you do not reference a missing figure.";

const VISUAL_DEFERRED_REASON =
	"A visual figure finished, but automatic background delivery is paused for this connection so it cannot be injected mid-turn. " +
	"End your turn without posing the question yet so the figure can be delivered, or adapt without relying on the undelivered figure.";

function isQuestionTool(name: string, extraNames?: ReadonlySet<string>): boolean {
	return (QUESTION_TOOLS as readonly string[]).includes(name) || Boolean(extraNames?.has(name));
}

function listVisualJobs(jobStore: Pick<JobStore, "listJobs">, chatId: string): JobRecord[] {
	return jobStore.listJobs(chatId).filter((job) => job.kind === "visual");
}

function waitForRunningVisuals(
	chatId: string,
	jobStore: Pick<JobStore, "listJobs">,
	signal?: AbortSignal,
): Promise<void> {
	const hasRunning = () => listVisualJobs(jobStore, chatId).some((job) => job.status === "running");
	if (signal?.aborted || !hasRunning()) return Promise.resolve();

	return new Promise<void>((resolve) => {
		let settled = false;
		let timer: ReturnType<typeof setInterval> | undefined;
		let unsubscribe: (() => void) | undefined;

		const cleanup = () => {
			if (settled) return;
			settled = true;
			if (timer !== undefined) clearInterval(timer);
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

export interface VisualQuestionGuardHooks extends ToolCallHooks {
	finishTurn?: (turn: { message: AssistantMessage }, signal?: AbortSignal) => Promise<void>;
}

/**
 * Synchronize question tools with in-flight or awaiting-delivery `visual` jobs
 * (#928): a question posed before a visual finishes would end the turn and trap
 * the figure behind `hasUnresolvedQuestion` until after the learner answers.
 */
export function makeVisualQuestionGuard(deps: VisualQuestionGuardDeps): VisualQuestionGuardHooks {
	const failedVisualDispatches = new WeakSet<AssistantMessage>();
	const orderedBlockedMessages = new WeakSet<AssistantMessage>();
	const unhandedWarnedByJob = new Map<string, WeakSet<AssistantMessage>>();
	const unhandedAttemptedMessages = new WeakSet<AssistantMessage>();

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

			if (failedVisualDispatches.has(assistantMessage)) {
				return { block: true, reason: FAILED_DISPATCH_REASON };
			}

			const callIndex = assistantMessage.content.indexOf(toolCall);
			const visualEnabled = context.tools?.some((tool) => tool.name === "visual") ?? true;
			const hasLaterVisualCall =
				visualEnabled &&
				assistantMessage.content.some(
					(block, index) => index > callIndex && block.type === "toolCall" && block.name === "visual",
				);
			if (hasLaterVisualCall) {
				orderedBlockedMessages.add(assistantMessage);
				return { block: true, reason: SAME_BATCH_ORDER_REASON };
			}

			await waitForRunningVisuals(deps.chatId, deps.jobStore, signal);
			if (signal?.aborted) return undefined;

			const contextMessages = context.messages as LhMessage[];
			const pendingVisuals = listVisualJobs(deps.jobStore, deps.chatId).filter(
				(job) =>
					job.status !== "running" &&
					job.delivery?.status === "pending" &&
					!steerDelivered(contextMessages, `steer_${job.id}`),
			);
			if (pendingVisuals.length === 0) return undefined;

			const deliveryStatus = deps.ensureAutomaticDelivery?.() ?? "handed";
			const pendingIds = pendingVisuals.map((job) => job.id);

			if (deliveryStatus === "deferred" || deliveryStatus === "none") {
				if (!unhandedAttemptedMessages.has(assistantMessage) && alreadyWarnedOtherMessage(pendingIds, assistantMessage)) {
					return undefined;
				}
				recordUnhandedWarning(pendingIds, assistantMessage);
				if (deliveryStatus === "deferred") {
					return { block: true, reason: VISUAL_DEFERRED_REASON };
				}
			}

			const anyErrored = pendingVisuals.some((job) => job.status === "error");
			return {
				block: true,
				reason: anyErrored ? VISUAL_FAILED_OR_ABORTED_REASON : VISUAL_READY_DELIVERY_REASON,
			};
		},
		afterToolCall: async ({ assistantMessage, toolCall, result, isError }) => {
			if (toolCall.name === "visual" && (isError || result.isError)) {
				failedVisualDispatches.add(assistantMessage);
			}
			return undefined;
		},
		finishTurn: async ({ message }, signal) => {
			if (!orderedBlockedMessages.has(message)) return;
			await waitForRunningVisuals(deps.chatId, deps.jobStore, signal);
			if (!signal?.aborted) deps.ensureAutomaticDelivery?.();
		},
	};
}
