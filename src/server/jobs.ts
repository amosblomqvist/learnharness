// Finished job results reach the chat by steering a live run (injected at its next turn boundary)
// or, when idle, by firing one server-side wake turn. A run that ends on a question never injects,
// so its handed markers return to pending at settlement. Probe handoffs always use the wake,
// because they must start the teacher's run.
// State lives on globalThis because Next dev gives each route its own module instances.

import {
	buildAbortSteer,
	buildJobFailureSteer,
	buildSubagentSteer,
	steerDelivered,
	type JobRecord,
	type SteerMessage,
} from "../core/contracts.ts";
import type { TurnInput, UserSteerInput } from "../core/input-events.ts";
import { endsInDismissal, endsInQuestionRecovery, newUserSteer, type LhMessage } from "../core/native-messages.ts";
import { hasUnresolvedQuestion } from "../core/question-calls.ts";
import { fireJobAbort, isJobLive } from "../agent/subagents/aborts.ts";
import { stores, effectiveSettings } from "./stores.ts";
import { resolveConversationSpec } from "../core/settings-resolution.ts";
import { connectionBackgroundAllowed, isSubscriptionProvider, onSubscriptionChange } from "../agent/subscription-connections.ts";
import { isTurnRunning } from "./turn-liveness.ts";
import type { Agent } from "@earendil-works/pi-agent-core";

// Returns an HTTP status.
export type TurnRunner = (chatId: string, input: TurnInput) => Promise<number>;

export type JobRespawn = (jobId: string) => void;

interface QueuedSteer {
	steer: SteerMessage;
	promise: Promise<void>;
	// Wake cargo stays owned here but must not be steered into its own run.
	waking?: boolean;
	// Set once the wake claims a turn; until then an unrelated settlement cannot clear waking.
	wakeAgent?: Agent;
	// A failed start waits for a learner run or process restart, not a timer.
	deferred?: boolean;
	resolve: () => void;
	reject: (reason: Error) => void;
	// Guards against handing the same marker to a run twice; cleared at settlement if never injected.
	handedTo?: Agent;
}

interface WakeState {
	turnRunner?: TurnRunner;
	respawn?: JobRespawn;
	// The source of truth; an agent's steering queue is only a per-run copy.
	queues: Map<string, QueuedSteer[]>;
	// Learner steers; one stranded behind a question or abort rides the chat's next run.
	userSteers: Map<string, UserSteerEntry[]>;
	liveAgents: Map<string, Agent>;
	pumping: Set<string>;
	lastSweepAt: number;
	stopConnectionWatch?: () => void;
	automaticDeferred: WeakSet<Agent>;
}

interface LhWakeGlobal {
	__lhWakePipeline?: WakeState;
}

function state(): WakeState {
	const g = globalThis as typeof globalThis & LhWakeGlobal;
	return (g.__lhWakePipeline ??= { queues: new Map(), liveAgents: new Map(), userSteers: new Map(), pumping: new Set(), lastSweepAt: 0, automaticDeferred: new WeakSet() });
}

export function setTurnRunner(run: TurnRunner): void {
	state().turnRunner = run;
}

export function setJobRespawn(respawn: JobRespawn): void {
	state().respawn = respawn;
}

const POLL_MS = 400;
// A client that just answered a question is about to post its turn; wait so the wake doesn't 409 it.
// 750ms covers a realistic answer round trip; a miss self-heals via the 409 retry.
const GRACE_MS = 750;
const RETRY_BACKOFF_MS = [500, 1000, 2000, 5000] as const;

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

// Probe-handoff steers have no job.
function jobIdOf(steer: SteerMessage): string | null {
	const details = steer.details as { jobId?: string } | undefined;
	return typeof details?.jobId === "string" ? details.jobId : null;
}

// Call only after the conversation is saved; a streamed marker is not yet delivered.
export function noteSteersDurable(chatId: string, persisted: readonly LhMessage[]): void {
	for (const message of persisted) {
		if (message.role === "custom") finalizeSteer(message);
	}
	for (const entry of [...(state().queues.get(chatId) ?? [])]) {
		if (persisted.some((message) => message.id === entry.steer.id)) completeEntry(chatId, entry);
	}
}

function removeEntry(chatId: string, entry: QueuedSteer): void {
	const remaining = (state().queues.get(chatId) ?? []).filter((candidate) => candidate !== entry);
	if (remaining.length > 0) state().queues.set(chatId, remaining);
	else state().queues.delete(chatId);
}

function completeEntry(chatId: string, entry: QueuedSteer): void {
	finalizeSteer(entry.steer);
	removeEntry(chatId, entry);
	entry.resolve();
}

export function discardChatDeliveries(chatId: string): void {
	const s = state();
	const queue = s.queues.get(chatId) ?? [];
	s.queues.delete(chatId);
	s.userSteers.delete(chatId);
	for (const entry of queue) entry.resolve();
}

function finalizeSteer(steer: SteerMessage): void {
	const jobId = jobIdOf(steer);
	if (jobId) finalizeJob(jobId);
}

// One delivery per steer id. Job promises resolve once the marker is saved (or the chat is deleted);
// failed starts stay pending.
export function deliverJobResult(steer: SteerMessage): Promise<void> {
	const chatId = chatIdOf(steer);
	const entry = queueSteer(chatId, steer);
	void pump(chatId);
	return entry.promise;
}

function queueSteer(chatId: string, steer: SteerMessage): QueuedSteer {
	const queue = state().queues.get(chatId) ?? [];
	const existing = queue.find((entry) => entry.steer.id === steer.id);
	if (existing) return existing;
	let resolve!: () => void;
	let reject!: (error: Error) => void;
	const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej; });
	// Recovery may create an entry nobody awaits.
	void promise.catch(() => undefined);
	const entry: QueuedSteer = { steer, promise, resolve, reject };
	queue.push(entry);
	state().queues.set(chatId, queue);
	return entry;
}

export function automaticFollowUpAllowed(chatId: string, agent?: Agent): boolean {
	if (agent && state().automaticDeferred.has(agent)) return false;
	const provider = agent?.state?.model?.provider ?? resolveConversationSpec(stores.chatStore.getChat(chatId)?.settings, effectiveSettings().models.strong)?.provider;
	return connectionBackgroundAllowed(provider);
}

function handOffEligible(chatId: string, agent: Agent): void {
	const queue = state().queues.get(chatId);
	// Automatic results never join a foreground run without the connection's background consent.
	// Learner steers below are always deliverable.
	if (automaticFollowUpAllowed(chatId, agent) && queue && queue.length > 0) {
		for (const entry of queue) {
			if (!entry.waking && !entry.deferred && entry.handedTo !== agent && entry.steer.customType !== "probe-handoff") {
				agent.steer(entry.steer);
				entry.handedTo = agent;
			}
		}
	}
	const userQueue = state().userSteers.get(chatId);
	if (userQueue && userQueue.length > 0) {
		for (const entry of userQueue) {
			if (entry.handedTo !== agent) {
				agent.steer(entry.message);
				entry.handedTo = agent;
			}
		}
	}
}

// Must be called before runPiTurn: the loop drains the steering queue synchronously inside it.
export function registerLiveAgent(chatId: string, agent: Agent, allowDeferred = true, wakeSteerIds?: ReadonlySet<string>): void {
	state().liveAgents.set(chatId, agent);
	restorePendingDeliveries(chatId);
	for (const entry of state().queues.get(chatId) ?? []) {
		if (allowDeferred) entry.deferred = false;
		if (entry.waking && wakeSteerIds?.has(entry.steer.id)) entry.wakeAgent = agent;
	}
	handOffEligible(chatId, agent);
}

export interface UserSteerEntry {
	message: LhMessage;
	handedTo?: Agent;
}

// The steer belongs to the current live run; later chat settings changes do not matter.
export async function prepareAndSteerChat(chatId: string, input: UserSteerInput): Promise<"accepted" | "settled" | "stale"> {
	const agent = state().liveAgents.get(chatId);
	if (!agent) return "settled";
	if (!agent.state.model || !stores.chatStore.getChat(chatId)) return "stale";
	return steerLiveChat(chatId, newUserSteer(input.text, input.id)) ? "accepted" : "settled";
}

// False when no run is live, so the caller can fall back to an ordinary send.
export function steerLiveChat(chatId: string, message: LhMessage): boolean {
	const agent = state().liveAgents.get(chatId);
	if (!agent) return false;
	const entry: UserSteerEntry = { message };
	const q = state().userSteers.get(chatId) ?? [];
	q.push(entry);
	state().userSteers.set(chatId, q);
	agent.steer(message);
	entry.handedTo = agent;
	return true;
}

// Memory-only: a restart drops parked steers, but the turn dies with it anyway.
export function reconcileUserSteers(chatId: string, persisted: readonly LhMessage[]): void {
	const q = state().userSteers.get(chatId);
	if (!q || q.length === 0) return;
	const ids = new Set(persisted.map((m) => (m as { id?: string }).id));
	const kept = q.filter((e) => !ids.has(e.message.id));
	if (kept.length === 0) state().userSteers.delete(chatId);
	else state().userSteers.set(chatId, kept);
}

// Must run before settleSteers so its re-pump never hands a marker to the dying agent.
export function unregisterLiveAgent(chatId: string): void {
	const agent = state().liveAgents.get(chatId);
	if (agent) state().automaticDeferred.delete(agent);
	state().liveAgents.delete(chatId);
}

export function restoreUncommittedAutomatic(chatId: string, agent: Agent, automaticIds: ReadonlySet<string>, retainedIds: ReadonlySet<string>): void {
	const s = state();
	s.automaticDeferred.add(agent);
	for (const entry of s.queues.get(chatId) ?? []) {
		if (entry.handedTo === agent && automaticIds.has(entry.steer.id)) entry.handedTo = undefined;
	}
	agent.clearSteeringQueue();
	for (const entry of s.userSteers.get(chatId) ?? []) {
		if (!retainedIds.has(entry.message.id)) { agent.steer(entry.message); entry.handedTo = agent; }
	}
}

// Delivered markers resolve; markers handed to the run but never injected return to pending
// for the idle wake. pi never retries a marker stranded in a settled agent's queue.
export function settleSteers(chatId: string, persisted: { id?: string }[], failed = false, settledAgent?: Agent): void {
	const queue = state().queues.get(chatId);
	if (!queue || queue.length === 0) return;
	const deliveredIds = new Set(persisted.map((m) => m.id).filter(Boolean));
	const remaining: QueuedSteer[] = [];
	for (const entry of queue) {
		if (deliveredIds.has(entry.steer.id)) {
			finalizeSteer(entry.steer);
			entry.resolve();
		} else {
			const handedHere = entry.handedTo !== undefined && (!settledAgent || entry.handedTo === settledAgent);
			const wakeHere = settledAgent !== undefined && entry.wakeAgent === settledAgent;
			if (handedHere) entry.handedTo = undefined;
			if (wakeHere) { entry.waking = false; entry.wakeAgent = undefined; }
			if (failed && (handedHere || wakeHere) && jobIdOf(entry.steer)) entry.deferred = true;
			remaining.push(entry);
		}
	}
	if (remaining.length === 0) state().queues.delete(chatId);
	else {
		state().queues.set(chatId, remaining);
		void pump(chatId);
	}
}

export interface AbortOutcome {
	ok: boolean;
	reason?: "not_found" | "not_running";
}

// The error and pending abort notice are saved before the abort fires, since its callbacks run synchronously.
export function abortJob(jobId: string): AbortOutcome {
	const job = stores.jobStore.getJob(jobId);
	if (!job) return { ok: false, reason: "not_found" };
	if (job.status !== "running") return { ok: false, reason: "not_running" };

	stores.jobStore.updateJob(jobId, {
		status: "error", error: "Aborted by learner", activity: "aborted",
		delivery: { kind: "abort", status: "pending" },
	});
	fireJobAbort(jobId);
	void deliverJobResult(buildAbortSteer(job)).catch(() => {
	});
	return { ok: true };
}

function chatIdOf(steer: SteerMessage): string {
	if (steer.customType === "probe-handoff") {
		return (steer.details as { chatId: string }).chatId;
	}
	const jobId = jobIdOf(steer);
	const job = jobId ? stores.jobStore.getJob(jobId) : undefined;
	return job?.chatId ?? "";
}

// One pump loop per chat; later arrivals join the registry.
async function pump(chatId: string): Promise<void> {
	if (!chatId) return;
	const s = state();
	if (s.pumping.has(chatId)) return;
	s.pumping.add(chatId);
	let parked = false;
	try {
		for (let attempt = 0; ; ) {
			const queue = s.queues.get(chatId);
			if (!queue || queue.length === 0) {
				s.queues.delete(chatId);
				return;
			}

			const record = stores.chatStore.getChat(chatId);
			if (!record) {
				s.queues.delete(chatId);
				for (const entry of queue) {
					entry.reject(new Error(`chat ${chatId} not found — cannot deliver steer ${entry.steer.id}`));
				}
				continue;
			}

			noteSteersDurable(chatId, record.messages);
			const stillPending = (s.queues.get(chatId) ?? []).filter((entry) => !entry.waking && !entry.deferred);
			if (stillPending.length === 0) { parked = true; return; }
			if (!automaticFollowUpAllowed(chatId, s.liveAgents.get(chatId))) { parked = true; return; }

			const live = s.liveAgents.get(chatId);
			if (live && isTurnRunning(chatId)) {
				handOffEligible(chatId, live);
				const handable = stillPending.filter((e) => e.handedTo === live);
				// A probe handoff must start the teacher's run, so wait this run out.
				const handoffWaits = stillPending.some(
					(e) => e.steer.customType === "probe-handoff",
				);
				if (handable.length > 0 && !handoffWaits) {
					return; // settleSteers re-pumps the rest
				}
				if (handable.length > 0) {
					await delay(POLL_MS);
					await waitForIdle(chatId);
					continue;
				}
			}

			await waitForIdle(chatId);

			// Re-fetch: a stale pre-wait snapshot would clobber the learner's answer.
			const fresh = stores.chatStore.getChat(chatId);
			if (!fresh) {
				continue;
			}

			if (!s.turnRunner) {
				const err = new Error("wake pipeline: no turn runner wired (setTurnRunner)");
				for (const entry of stillPending) deferOrReject(chatId, entry, err);
				parked = true;
				return;
			}

			noteSteersDurable(chatId, fresh.messages);
			const fire = (s.queues.get(chatId) ?? []).filter((entry) => !entry.waking && !entry.deferred && !entry.handedTo);
			if (fire.length === 0) return;

			// After a dismissal or an interrupted question recovery the session waits for the learner;
			// their next send carries the queued markers.
			if (endsInDismissal(fresh.messages) || endsInQuestionRecovery(fresh.messages) || !automaticFollowUpAllowed(chatId)) {
				parked = true;
				return;
			}

			for (const entry of fire) entry.waking = true;
			const steers = fire.map((e) => e.steer);

			const status = await s.turnRunner(chatId, { type: "steers", steers }).catch((err: unknown) => {
				console.error(`[steer ${steers.map((x) => x.id).join(",")}] wake turn crashed:`, err);
				return -1;
			});
			const saved = stores.chatStore.getChat(chatId);
			if (saved) noteSteersDurable(chatId, saved.messages);
			const owned = fire.filter((entry) => s.queues.get(chatId)?.includes(entry));
			if (status === 403 || status === 409) {
				for (const entry of owned) { entry.waking = false; entry.wakeAgent = undefined; }
				if (status === 403) { parked = true; return; }
				await delay(RETRY_BACKOFF_MS[Math.min(attempt++, RETRY_BACKOFF_MS.length - 1)]!);
				continue;
			}
			attempt = 0;
			for (const entry of owned) {
				if (status === 200 && !jobIdOf(entry.steer)) {
					completeEntry(chatId, entry);
				} else if (status !== 200 || !isTurnRunning(chatId)) {
					deferOrReject(chatId, entry, new Error(`wake turn did not persist steer (status ${status})`));
				}
				// A 200 is not proof the marker was saved; the live turn still owns it.
			}
		}
	} finally {
		s.pumping.delete(chatId);
		// Restart for a steer that arrived after the last check. Entries handed to a
		// live run are settleSteers' job; restarting for them would wait forever.
		const q = state().queues.get(chatId) ?? [];
		if (!parked && automaticFollowUpAllowed(chatId, state().liveAgents.get(chatId)) && q.some((e) => e.handedTo === undefined && !e.waking && !e.deferred)) void pump(chatId);
	}
}

// Connection changes are the only wake for consent-deferred automatic work.
state().stopConnectionWatch?.();
state().stopConnectionWatch = onSubscriptionChange(() => {
	const s = state();
	for (const [chatId, agent] of s.liveAgents) {
		if (!isSubscriptionProvider(agent.state?.model?.provider) || automaticFollowUpAllowed(chatId, agent)) continue;
		const consumed = new Set(agent.state.messages.map((m) => (m as { id?: string }).id));
		const pending = (s.queues.get(chatId) ?? []).filter((entry) => entry.handedTo === agent && !consumed.has(entry.steer.id));
		if (pending.length === 0) continue;
		agent.clearSteeringQueue();
		for (const entry of pending) entry.handedTo = undefined;
		for (const entry of s.userSteers.get(chatId) ?? []) if (!consumed.has(entry.message.id)) entry.handedTo = undefined;
		handOffEligible(chatId, agent);
	}
	for (const chatId of s.queues.keys()) {
		if (automaticFollowUpAllowed(chatId, s.liveAgents.get(chatId))) void pump(chatId);
	}
});

function deferOrReject(chatId: string, entry: QueuedSteer, error: Error): void {
	entry.waking = false;
	entry.wakeAgent = undefined;
	if (jobIdOf(entry.steer)) {
		entry.deferred = true;
		console.error(`[steer ${entry.steer.id}] delivery remains pending:`, error.message);
	} else {
		removeEntry(chatId, entry);
		entry.reject(error);
	}
}

function finalizeJob(jobId: string): void {
	try {
		const job = stores.jobStore.getJob(jobId);
		if (!job) return;
		if (job.delivery?.status !== "pending") return;
		stores.jobStore.updateJob(jobId, { delivery: { ...job.delivery, status: "delivered" } });
	} catch (error) {
		// The conversation is already saved; this failure must not replay the marker or fail the job.
		console.error(`[job ${jobId}] delivery acknowledgement failed:`, error);
	}
}

function restorePendingDeliveries(chatId: string): void {
	const record = stores.chatStore.getChat(chatId);
	if (!record) return;
	noteSteersDurable(chatId, record.messages);
	for (const job of stores.jobStore.listJobs(chatId)) {
		if (job.delivery?.status !== "pending") continue;
		const steer = job.delivery.kind === "abort" ? buildAbortSteer(job)
			: job.delivery.kind === "failure" ? buildJobFailureSteer(job, job.error ?? "Background job recovery or delivery failed")
			: job.result ? buildSubagentSteer(job, job.result as never) : undefined;
		if (!steer) continue;
		if (steerDelivered(record.messages, steer.id)) finalizeSteer(steer);
		else queueSteer(chatId, steer);
	}
}

// No turn may run while a question is unanswered; the learner may take any amount of time.
async function waitForIdle(chatId: string): Promise<void> {
	for (;;) {
		const record = stores.chatStore.getChat(chatId);
		if (!record || !(state().queues.get(chatId) ?? []).some((entry) => !entry.waking && !entry.deferred && !entry.handedTo)) return;
		const blocked = isTurnRunning(chatId) || hasUnresolvedQuestion(record.messages);
		if (!blocked) {
			await delay(GRACE_MS);
			const recheck = stores.chatStore.getChat(chatId);
			if (
				!isTurnRunning(chatId) &&
				recheck &&
				!hasUnresolvedQuestion(recheck.messages)
			) {
				return;
			}
		}
		await delay(POLL_MS);
	}
}

const SWEEP_THROTTLE_MS = 30_000;

// A "running" job with no live loop registration died with a previous process: re-spawn it.
// A registered job is never touched, however old, so a hung call is not run twice.
function recoverStaleJobs(): void {
	const s = state();
	const now = Date.now();
	if (now - s.lastSweepAt < SWEEP_THROTTLE_MS) return;
	s.lastSweepAt = now;
	try {
		for (const chat of stores.chatStore.listChats()) {
			for (const job of stores.jobStore.listJobs(chat.id)) {
				if (isJobLive(job.id)) continue;
				if (!stores.chatStore.getChat(job.chatId)) continue;
				if (isTurnRunning(job.chatId)) continue;
				if (job.delivery?.status === "pending") {
					restorePendingDeliveries(job.chatId);
					void pump(job.chatId);
				} else if (job.status === "running") {
					if (!s.respawn) continue;
					stores.jobStore.updateJob(job.id, { activity: "recovering: re-running" });
					s.respawn(job.id);
				}
			}
		}
	} catch (err) {
		console.error("[jobs] stale-job recovery sweep failed:", err);
	}
}

export function listJobs(chatId: string): JobRecord[] {
	recoverStaleJobs();
	return stores.jobStore.listJobs(chatId);
}
