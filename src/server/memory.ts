/**
 * The personal-memory service: what Settings → Memory reads and does.
 *
 * Everything here works in one project's view (the shared Profile and the
 * project's topics); the size against capacity and the spend stay those of
 * the whole memory.
 *
 * - the overview (topic rows, size against the limits, what the memory
 *   agents have spent) and one topic's entries;
 * - the learner's own edits, applied through the same reducer as every
 *   other writer, as actor "user";
 * - removing a project's topics (Settings' clear, and deleting a project);
 * - the snapshot a session in a project is born with;
 * - the manager: one instruction, one model run (agent/memory-manager.ts).
 */

import type { PiEngine } from "../agent/models.ts";
import { piEngineForSpec } from "../agent/models.ts";
import { runMemoryManager } from "../agent/memory-manager.ts";
import { callUsageSteps } from "../core/fallback-usage.ts";
import { isSubscriptionProvider } from "../agent/subscription-connections.ts";
import type { CallUsage, MemorySnapshot } from "../core/contracts/chat.ts";
import type { LhMessage } from "../core/native-messages.ts";
import { isProjectId } from "../core/contracts/projects.ts";
import { currentProjectOf } from "../core/projects.ts";
import {
	applyMemoryOps,
	buildMemorySnapshot,
	findMemoryTopic,
	INTAKE_REQUIRED_CODE,
	isMemoryEmpty,
	memoryLimits,
	memoryOverview,
	projectTopicCount,
	withoutProjectTopics,
	type IntakeLockState,
	type MemoryCommitDetails,
	type MemoryLimits,
	type MemoryOp,
	type MemoryOpResult,
	type MemorySpend,
	type MemoryTopic,
	type MemoryView,
} from "../core/memory.ts";
import type { MemoryStore } from "../core/ports.ts";
import { resolveRoleSpec } from "../core/settings-resolution.ts";
import { modelsNotConfigured, providerKeyMissing as providerKeyMissingEnvelope, slotsConfigured } from "../core/settings.ts";
import { providerKeyPresent } from "./keys.ts";
import { refreshConnectionCatalog } from "./model-catalog.ts";
import { callCost } from "./pricing.ts";
import { effectiveSettings, stores } from "./stores.ts";

/** The limits in force now: the fixed ones plus the capacity setting. */
export function currentMemoryLimits(): MemoryLimits {
	return memoryLimits(effectiveSettings().memory.capacityTokens);
}

export function memorySpend(store: MemoryStore = stores.memoryStore): MemorySpend {
	const spend: MemorySpend = { runs: 0, dollars: 0, unpricedRuns: 0 };
	for (const entry of store.readUsage()) {
		spend.runs++;
		let dollars = 0;
		let priced = true;
		for (const step of entry.steps) {
			const cost = callCost(step, entry.model);
			if (cost === null) { priced = false; break; }
			dollars += cost;
		}
		if (priced) spend.dollars += dollars;
		else spend.unpricedRuns++;
	}
	return spend;
}

/** The project a memory request names: its `projectId`, the current
 *  project when it names none, or null for a value that is not the id of a
 *  registered project (the routes answer 404). */
export function requestedMemoryProject(raw: unknown): string | null {
	const registry = stores.projectStore.read();
	if (raw === undefined || raw === null) return currentProjectOf(registry);
	return isProjectId(raw) && registry.projects.some((p) => p.id === raw) ? raw : null;
}

/** A project's view: the Profile and its topics, the whole memory's size, and the spend. */
export function memoryView(projectId: string): MemoryView {
	return { ...memoryOverview(stores.memoryStore.read(), projectId, currentMemoryLimits()), spend: memorySpend() };
}

/** One topic of the project's view with its entries, or null when the id matches none. */
export function memoryTopic(projectId: string, id: string): MemoryTopic | null {
	return findMemoryTopic(stores.memoryStore.read(), projectId, id) ?? null;
}

/** The learner's own edits (Settings → Memory) in a project. Entries they add or change are marked theirs. */
export function applyUserMemoryOps(projectId: string, operations: readonly MemoryOp[]): MemoryOpResult[] {
	const outcome = applyMemoryOps(stores.memoryStore.read(), operations, {
		actor: "user",
		projectId,
		limits: currentMemoryLimits(),
		now: new Date().toISOString(),
	});
	if (outcome.changed) stores.memoryStore.write(outcome.state);
	return outcome.results;
}

/** How many topics a project owns: what removing its memory would delete. */
export function projectMemoryTopicCount(projectId: string): number {
	return projectTopicCount(stores.memoryStore.read(), projectId);
}

/** Delete a project's topics and their entries in one write, whoever wrote
 *  them; returns how many topics went. The Profile, the other projects'
 *  topics and the worker's per-session watermarks stay, so this never makes
 *  it re-read sessions it has already processed. Settings → Memory's "Clear
 *  project topics" and deleting a project both come here. Nothing here
 *  stops a running writer from adding topics to the project afterwards:
 *  deleting a project must first make sure none is working in it (the
 *  manager: `memoryManager.busy()`), or its later topics belong to no
 *  project. */
export function removeProjectMemory(projectId: string): number {
	const state = stores.memoryStore.read();
	const removed = projectTopicCount(state, projectId);
	if (removed > 0) stores.memoryStore.write(withoutProjectTopics(state, projectId));
	return removed;
}

/** The memory snapshot a session in `projectId` gets now: at creation, or
 *  when a move re-stamps it. The Profile and that project's topic index;
 *  null while memory is off or the project's view holds nothing, and then
 *  the session carries no snapshot: a move must remove the old project's
 *  rather than keep it, or that index would reach the moved session's
 *  prompt. Throws when the memory file cannot be read. */
export function projectMemorySnapshot(projectId: string, now: string = new Date().toISOString()): MemorySnapshot | null {
	if (!effectiveSettings().memory.enabled) return null;
	return buildMemorySnapshot(stores.memoryStore.read(), projectId, now);
}

// ─── The intake lock ────────────────────────────────────────────────────────

/** THE INTAKE LOCK: teaching and practice stay closed until an intake has
 *  saved something to memory. Locked while memory is on, all three model
 *  slots are saved and the whole memory (the Profile and every project's
 *  topics) is empty. Turning memory off lifts it; clearing memory brings it
 *  back. An unreadable memory file never locks: there is something there,
 *  and an intake could not write to it. A connected provider is the
 *  client's own precondition (its setup flow comes first); a turn without
 *  one is refused by the key gate anyway. */
export function intakeRequired(): boolean {
	if (!effectiveSettings().memory.enabled || !slotsConfigured(stores.settingsStore.readSettings()?.models)) return false;
	try {
		return isMemoryEmpty(stores.memoryStore.read());
	} catch {
		return false;
	}
}

/** Did this transcript save anything to memory? A memory_commit result
 *  with at least one applied operation. */
function savedToMemory(messages: readonly LhMessage[]): boolean {
	return messages.some((message) => {
		if (message.role !== "toolResult" || message.toolName !== "memory_commit") return false;
		const details = message.details as Partial<MemoryCommitDetails> | undefined;
		return !!details?.ok && Array.isArray(details.results) && details.results.some((result) => result.ok);
	});
}

/** What the lock screen shows: whether it is locked, and the intake session
 *  to continue. Only the newest intake session (any project) is offered,
 *  and only while it never saved anything: an older abandoned one is stale,
 *  and one that did save was a finished intake whose memory was cleared. */
export function intakeLockState(): IntakeLockState {
	if (!intakeRequired()) return { locked: false, resumeChatId: null };
	// listChats is newest-first by updatedAt.
	const newest = stores.chatStore.listChats().find((summary) => summary.kind === "intake");
	const record = newest ? stores.chatStore.getChat(newest.id) : null;
	return { locked: true, resumeChatId: record && !savedToMemory(record.messages) ? record.id : null };
}

/** The refusal every teach/practice entry point answers while locked. */
export const INTAKE_REQUIRED = {
	code: INTAKE_REQUIRED_CODE,
	error: "Finish your intake first. Teaching and practice unlock once it has saved to Memory.",
} as const;

export function intakeRequiredResponse(): Response {
	return Response.json(INTAKE_REQUIRED, { status: 403 });
}

/** The lock for a request on an existing session: a 403 for a teach or
 *  practice session while locked, null otherwise (intake sessions and
 *  unknown chats pass; the caller answers those itself). */
export function intakeLockRefusal(chatId: string): Response | null {
	if (!intakeRequired()) return null;
	const record = stores.chatStore.getChat(chatId);
	return record && record.kind !== "intake" ? intakeRequiredResponse() : null;
}

// ─── The manager: one instruction, one run ──────────────────────────────────

export const MEMORY_INSTRUCTION_MAX_CHARS = 2000;

type ManagerEngine = PiEngine & { usageAdmitted?: () => boolean };

export interface MemoryManagerDeps {
	memoryStore: MemoryStore;
	limits: () => MemoryLimits;
	/** The manager's engine, or the refusal to return (models/keys not ready). */
	engineFor: () => Promise<ManagerEngine | Response>;
}

export interface MemoryManagerService {
	/** Run one instruction in a project's view (the Profile and its topics).
	 *  400 bad input, 409 already running, 503 model not ready, 502 the run failed. */
	instruct(instruction: unknown, projectId: string, signal?: AbortSignal): Promise<Response>;
	busy(): boolean;
}

export function createMemoryManagerService(deps: MemoryManagerDeps): MemoryManagerService {
	let running = false;
	return {
		busy: () => running,
		async instruct(instruction, projectId, signal) {
			if (typeof instruction !== "string" || !instruction.trim()) {
				return Response.json({ error: "instruction must be a non-empty string" }, { status: 400 });
			}
			if (instruction.length > MEMORY_INSTRUCTION_MAX_CHARS) {
				return Response.json({ error: `instruction must be at most ${MEMORY_INSTRUCTION_MAX_CHARS} characters` }, { status: 400 });
			}
			// One at a time, across every project: two runs would each plan
			// against a memory the other is changing (the Profile is shared).
			if (running) return Response.json({ error: "Another memory instruction is still running." }, { status: 409 });
			running = true;
			try {
				const engine = await deps.engineFor();
				if (engine instanceof Response) return engine;
				const steps: CallUsage[] = [];
				try {
					const result = await runMemoryManager({
						instruction: instruction.trim(),
						engine,
						memory: { memoryStore: deps.memoryStore, projectId: () => projectId, limits: deps.limits },
						signal,
						onUsage: (usage) => steps.push(...callUsageSteps(usage, `${engine.model.provider}:${engine.model.id}`)),
					});
					return Response.json(result);
				} catch (err) {
					if ((err as { name?: string }).name === "AbortError") return Response.json({ error: "The instruction was cancelled." }, { status: 499 });
					console.error("[memory] manager run failed:", err);
					return Response.json({ error: "The memory instruction failed. Nothing further was changed." }, { status: 502 });
				} finally {
					// Money was spent whether or not the run finished.
					if (steps.length > 0 && engine.usageAdmitted?.() !== false) {
						deps.memoryStore.appendUsage({
							at: new Date().toISOString(),
							role: "memoryManager",
							model: `${engine.model.provider}:${engine.model.id}`,
							steps,
						});
					}
				}
			} finally {
				running = false;
			}
		},
	};
}

/** The production engine: the memoryManager role (strong slot unless overridden), foreground purpose. */
async function productionManagerEngine(): Promise<ManagerEngine | Response> {
	const settings = stores.settingsStore.readSettings();
	const spec = resolveRoleSpec("memoryManager", settings);
	if (!spec) return Response.json(modelsNotConfigured(["strong"]), { status: 503 });
	if (isSubscriptionProvider(spec.provider)) await refreshConnectionCatalog(spec.provider);
	if (!providerKeyPresent(spec.provider)) return Response.json(providerKeyMissingEnvelope(spec.provider, ["strong"]), { status: 503 });
	try {
		let denied = false;
		const engine = piEngineForSpec(spec, false, { captured() {}, beforeDispatch() {}, noDispatch() { denied = true; } },
			() => stores.settingsStore.readSettings()?.models?.strong?.cacheRetention);
		return { ...engine, usageAdmitted: () => !denied };
	} catch {
		return Response.json({ error: "The selected model is unavailable." }, { status: 503 });
	}
}

interface MemoryManagerGlobal { __lhMemoryManager?: MemoryManagerService }
/** One service per server process (Next compiles each route entry separately). */
export const memoryManager: MemoryManagerService = ((globalThis as typeof globalThis & MemoryManagerGlobal).__lhMemoryManager ??= createMemoryManagerService({
	memoryStore: stores.memoryStore,
	limits: currentMemoryLimits,
	engineFor: productionManagerEngine,
}));
