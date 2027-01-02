import { closeLiveAcpSession } from "../agent/antigravity/acp-agent.ts";
import { abortExtraction, abortGraphChatExtraction, clearExtractionError, isChatExtractionRunning } from "../agent/subagents/extraction.ts";
import { isJobLive } from "../agent/subagents/aborts.ts";
import type { JobStore } from "../core/ports.ts";
import type { SavedChatRecord } from "../core/contracts.ts";
import { deleteChatTraces, type ChatDeleteMode, type ChatDeletionStats } from "../core/graph-deletion.ts";
import { hasNoBoundRecord, isNativeSessionKind } from "../core/session-kinds.ts";
import { cleanupChatCoverage, type CoverageCleanup } from "./chat-coverage-cleanup.ts";
import { deletionPending, reserveChatDeletion, type ChatDeletionReservation } from "./chat-deletion-reservation.ts";
import { graphRevision } from "./graph.ts";
import { discardChatDeliveries } from "./jobs.ts";
import { chatRecordTarget, type ChatRecordTarget } from "./record-kinds.ts";
import { runRecordHook, withRecordLock } from "./record-lock.ts";
import { classifyChatSessionKind, sessionKindHost } from "./session-kinds.ts";
import { sideChats } from "./side-chat.ts";
import { stores } from "./stores.ts";
import { isTurnRunning } from "./turn-liveness.ts";
import { clearTurnFailure } from "./turn-runs.ts";

const WIND_DOWN_TIMEOUT_MS = 10_000;
const WIND_DOWN_POLL_MS = 50;

type Effect = "not_attempted" | "completed" | "possibly_partial";
interface ChatDeletionEntry {
	chatId: string;
	coverage: { status: Effect; removedRows: number; skipped: string[] };
	purge: Effect | "not_requested";
	source: "kept" | "deleted" | "delete_failed";
}
export interface DeletionReport {
	graph: Effect;
	chats: ChatDeletionEntry[];
}
export function deletionReport(chatIds: readonly string[]): DeletionReport {
	return { graph: "not_attempted", chats: chatIds.map(chatId => ({ chatId, coverage: { status: "not_attempted", removedRows: 0, skipped: [] }, purge: "not_requested", source: "kept" })) };
}

export class ChatDeletionError extends Error {
	constructor(message: string, public readonly status: 404 | 409 | 500 | 503, public readonly code: string,
		public readonly chatId?: string, public readonly jobIds?: string[], public readonly report?: DeletionReport) { super(message); }
}

type DeletionJobs = Pick<JobStore, "listJobs" | "deleteJobsForChat">;

export function runningWorkBlocker(chatId: string, jobs: Pick<JobStore, "listJobs"> = stores.jobStore): ChatDeletionError | null {
	if (isTurnRunning(chatId)) return new ChatDeletionError("A turn is running in this session — try again when it finishes", 409, "turn_in_flight", chatId, []);
	// A legacy terminal result waiting for delivery is not running computation.
	const runningJobs = jobs.listJobs(chatId).filter(job => job.status === "running" && (!job.result || isJobLive(job.id)));
	return runningJobs.length ? new ChatDeletionError("Background jobs are still running in this session — try again when they finish", 409,
		"jobs_running", chatId, runningJobs.map(job => job.id)) : null;
}

export function extractionWindingDown(chatId: string): ChatDeletionError {
	return new ChatDeletionError("The session's extraction is still winding down — try again in a moment", 503, "extraction_winding_down", chatId);
}

async function windDown(chatIds: readonly string[]): Promise<void> {
	for (const id of chatIds) if (isChatExtractionRunning(id)) abortExtraction(id);
	const deadline = Date.now() + WIND_DOWN_TIMEOUT_MS;
	for (let active = chatIds.find(isChatExtractionRunning); active !== undefined; active = chatIds.find(isChatExtractionRunning)) {
		if (Date.now() > deadline) throw extractionWindingDown(active);
		await new Promise(resolve => setTimeout(resolve, WIND_DOWN_POLL_MS));
	}
}

export function requireDeletionReservation(chatIds: readonly string[]): ChatDeletionReservation {
	const reservation = reserveChatDeletion(chatIds);
	if (!reservation) throw new ChatDeletionError(deletionPending.error, 409, deletionPending.code);
	return reservation;
}

const notFound = (id: string) => new ChatDeletionError("No such session", 404, "not_found", id);
const bindingUnavailable = (id: string) => new ChatDeletionError("This session's saved record binding is unavailable — you can delete the session without removing its traces", 409, "record-kind-unavailable", id);

type PluginTarget = Extract<ChatRecordTarget, { status: "plugin" }>;
interface DeletePlan { chat: SavedChatRecord; target: ChatRecordTarget | null; entry: ChatDeletionEntry }
interface PluginPurgePlan extends DeletePlan { target: PluginTarget }

function requireCurrent(reservation: ChatDeletionReservation, plan: DeletePlan, loaded?: SavedChatRecord): SavedChatRecord {
	const { chat, target } = plan;
	reservation.requireActive(chat.id);
	const current = loaded ?? stores.chatStore.getChat(chat.id);
	if (!current) throw notFound(chat.id);
	if (chat.createdAt !== current.createdAt || chat.kind !== current.kind ||
		(target?.status === "none" && !isNativeSessionKind(current.kind) && !hasNoBoundRecord(current)) ||
		((target?.status === "plugin" || target?.status === "graph") && target.isCurrent?.(current) === false)) throw bindingUnavailable(chat.id);
	return current;
}

function withRecordLocks<T>(ids: readonly string[], signal: AbortSignal, run: () => Promise<T>, index = 0): Promise<T> {
	const id = ids[index];
	return id === undefined ? run() : withRecordLock(id, signal, () => withRecordLocks(ids, signal, run, index + 1));
}

/** Single and folder deletion share reservation, wind-down, purge and failure
 * semantics. The folder supplies a synchronous scope recheck/guard and a final
 * organization write. No source is removed until all requested hooks succeed. */
export async function deleteReservedChats<T>(
	chatIds: readonly string[], mode: ChatDeleteMode,
	beforeEffects: (pluginPurge: boolean) => (() => void) | undefined,
	finish: (plans: readonly DeletePlan[], reservation: ChatDeletionReservation, report: DeletionReport, jobs: DeletionJobs) => T,
): Promise<T> {
	const reservation = requireDeletionReservation(chatIds);
	const report = deletionReport(chatIds);
	let releaseScope: (() => void) | undefined;
	try {
		const chats = stores.jobStore.withDeletionJobs(chatIds, jobs => chatIds.map(id => {
			const chat = stores.chatStore.getChat(id);
			if (!chat) throw notFound(id);
			const work = runningWorkBlocker(id, jobs);
			if (work) throw work;
			return chat;
		}));
		// Latch Graph transport cancellation in the reservation's synchronous
		// step, even if a later awaited binding preflight refuses deletion.
		for (const id of chatIds) abortGraphChatExtraction(id);
		const needsHost = mode === "purge" && chats.some(chat => !isNativeSessionKind(chat.kind) && !hasNoBoundRecord(chat));
		const host = needsHost ? await sessionKindHost() : null;
		const plans: DeletePlan[] = chats.map((chat, index) => {
			const target = mode === "purge" ? chatRecordTarget(chat, classifyChatSessionKind(chat, host), host) : null;
			if (target?.status === "unavailable") throw bindingUnavailable(chat.id);
			if (target?.status === "plugin" && !target.definition.purge) throw new ChatDeletionError(`${target.label} cannot remove a session's traces`, 409, "purge-unsupported", chat.id);
			const entry = report.chats[index]!;
			if (target?.status === "plugin") entry.purge = "not_attempted";
			const plan = { chat, target, entry };
			plan.chat = requireCurrent(reservation, plan, needsHost ? undefined : chat);
			return plan;
		});
		await windDown(chatIds);
		const purges = plans.filter((plan): plan is PluginPurgePlan => plan.target?.status === "plugin");
		const recordIds = [...new Set(purges.map(plan => plan.target.recordKindId))].sort();
		const signal = AbortSignal.any(purges.flatMap(({ target }) => [target.signal, target.sessionSignal, target.registrationSignal]));
		const requirePurge = (plan: DeletePlan) => {
			signal.throwIfAborted();
			return requireCurrent(reservation, plan);
		};
		return await withRecordLocks(recordIds, signal, async () => {
			// Check again after record-lock waits. The scope recheck and taking
			// the guard are synchronous and precede every destructive effect.
			releaseScope = beforeEffects(purges.length > 0);
			const checkPlans = (jobs: DeletionJobs) => {
				for (const plan of plans) {
					plan.chat = requireCurrent(reservation, plan);
					const work = runningWorkBlocker(plan.chat.id, jobs);
					if (work) throw work;
					if (isChatExtractionRunning(plan.chat.id)) throw extractionWindingDown(plan.chat.id);
				}
			};
			const finishBatch = (jobs: DeletionJobs) => {
				try { return finish(plans, reservation, report, jobs); }
				catch (error) {
					if (error instanceof ChatDeletionError) throw error;
					throw deletionIoFailure(error, report);
				}
			};
			// A synchronous finish can reuse the checked inventory. Plugin hooks
			// may await, so they never share a pre-hook inventory with that finish.
			if (!purges.length) return stores.jobStore.withDeletionJobs(chatIds, jobs => {
				checkPlans(jobs);
				return finishBatch(jobs);
			});
			stores.jobStore.withDeletionJobs(chatIds, checkPlans);
			try {
				// Fail closed for the whole set before the first invalidation.
				const checked = new Set<string>();
				for (const plan of purges) {
					requirePurge(plan);
					if (checked.has(plan.target.recordKindId)) continue;
					try { plan.target.coverage.read(); }
					catch (error) {
						for (const peer of purges) if (peer.target.recordKindId === plan.target.recordKindId) peer.entry.coverage.skipped.push(plan.target.recordKindId);
						throw error;
					}
					checked.add(plan.target.recordKindId);
				}
				for (const plan of purges) {
					plan.entry.coverage.status = "possibly_partial";
					plan.entry.coverage.removedRows = plan.target.coverage.invalidateChat(plan.chat.id, () => requirePurge(plan));
					plan.entry.coverage.status = "completed";
				}
			} catch (error) {
				console.error("[deletion] could not invalidate plugin record coverage:", error);
				throw new ChatDeletionError("Could not clear the selected record coverage. The sessions were kept and no plugin purge hook ran.", 500, "purge_failed", undefined, undefined, report);
			}
			try {
				for (const plan of purges) {
					const { chat, target, entry } = plan;
					requirePurge(plan);
					const requireActive = () => requirePurge(plan);
					await runRecordHook({ storageOwner: target.storageOwner, signal, requireActive }, hookSignal => {
						requireActive();
						entry.purge = "possibly_partial";
						return target.definition.purge!(chat.id, hookSignal);
					});
					requireActive();
					entry.purge = "completed";
				}
				for (const plan of plans) plan.chat = requirePurge(plan);
			} catch (error) {
				console.error("[deletion] plugin record purge could not finish:", error);
				throw new ChatDeletionError("Could not remove all selected record traces. The sessions were kept; some traces may already have been removed. Try again.",
					500, "purge_failed", undefined, undefined, report);
			}
			return stores.jobStore.withDeletionJobs(chatIds, jobs => {
				// Hooks have yielded. Detect any newly busy peer before the
				// first host-side deletion and preserve the completed purge report.
				for (const { chat } of plans) {
					const work = runningWorkBlocker(chat.id, jobs);
					if (work) throw new ChatDeletionError(work.message, work.status, work.code, chat.id, work.jobIds, report);
				}
				return finishBatch(jobs);
			});
		});
	} catch (error) {
		if (error instanceof DOMException && error.name === "AbortError") throw bindingUnavailable(chatIds[0] ?? "");
		throw error;
	} finally {
		releaseScope?.();
		reservation.release();
	}
}

export function deletionIoFailure(error: unknown, report: DeletionReport): ChatDeletionError {
	console.error("[deletion] host deletion could not finish:", error);
	return new ChatDeletionError("Could not finish source deletion. Some entries may already have been removed; refresh or retry.", 500,
		"deletion_failed", undefined, undefined, report);
}

export function markGraphDeletion<T>(report: DeletionReport, mutate: () => T): T {
	report.graph = "possibly_partial";
	const result = mutate();
	report.graph = "completed";
	return result;
}

/** The sync block ends with the actual chat unlink. Track completed unlinks
 * even if a later chat or the organization write fails. */
export function deleteReservedChatRecord(chat: SavedChatRecord, reservation: ChatDeletionReservation, entry: ChatDeletionEntry,
	jobs: Pick<JobStore, "deleteJobsForChat"> = stores.jobStore): number {
	const requireActive = () => reservation.requireActive(chat.id);
	requireActive();
	if (entry.coverage.status === "not_attempted") {
		// The caller passes the record checked in this synchronous segment,
		// after its last host/lock/hook wait and before any effects.
		const cleanup: CoverageCleanup = cleanupChatCoverage(chat, requireActive);
		entry.coverage = { status: cleanup.skipped.length ? "possibly_partial" : "completed", ...cleanup };
	}
	requireActive();
	const jobsRemoved = jobs.deleteJobsForChat(chat.id);
	if (!stores.chatStore.deleteChat(chat.id)) {
		entry.source = "delete_failed";
		throw new Error("Could not remove the selected session record");
	}
	entry.source = "deleted";
	// Retire local ownership only after a real unlink. Native CLI history is not application data.
	void closeLiveAcpSession(chat.id);
	discardChatDeliveries(chat.id);
	clearTurnFailure(chat.id);
	clearExtractionError(chat.id);
	sideChats.stopAll(chat.id);
	return jobsRemoved;
}

export type ChatDeleteOutcome =
	| { ok: false; status: number; code: string; error: string; jobIds?: string[]; report?: DeletionReport }
	| { ok: true; mode: ChatDeleteMode; stats: ChatDeletionStats; jobsRemoved: number; graphRevision: number; report: DeletionReport };

export async function deleteChatSession(chatId: string, mode: ChatDeleteMode): Promise<ChatDeleteOutcome> {
	try {
		return await deleteReservedChats([chatId], mode, () => undefined, ([plan], reservation, report) => {
			const stats = markGraphDeletion(report, () => deleteChatTraces(stores, chatId, hasNoBoundRecord(plan!.chat) ? "preserve" : mode));
			const jobsRemoved = deleteReservedChatRecord(plan!.chat, reservation, plan!.entry);
			return { ok: true, mode, stats, jobsRemoved, graphRevision: graphRevision(), report };
		});
	} catch (error) {
		const outcome = error instanceof ChatDeletionError ? error : deletionIoFailure(error, deletionReport([chatId]));
		return { ok: false, status: outcome.status, code: outcome.code, error: outcome.message,
			...(outcome.jobIds ? { jobIds: outcome.jobIds } : {}), ...(outcome.report ? { report: outcome.report } : {}) };
	}
}
