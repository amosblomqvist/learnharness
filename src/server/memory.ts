/**
 * The personal-memory service: what Settings → Memory reads and does.
 *
 * - the overview (topic rows, size against the limits, what the memory
 *   agents have spent) and one topic's entries;
 * - the learner's own edits, applied through the same reducer as every
 *   other writer, as actor "user";
 * - clearing everything;
 * - the manager: one instruction, one model run (agent/memory-manager.ts).
 */

import type { PiEngine } from "../agent/models.ts";
import { piEngineForSpec } from "../agent/models.ts";
import { runMemoryManager } from "../agent/memory-manager.ts";
import { callUsageSteps } from "../core/fallback-usage.ts";
import { isSubscriptionProvider } from "../agent/subscription-connections.ts";
import type { CallUsage } from "../core/contracts/chat.ts";
import {
	applyMemoryOps,
	emptyMemory,
	findMemoryTopic,
	isMemoryEmpty,
	memoryLimits,
	memoryOverview,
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

export function memoryView(): MemoryView {
	return { ...memoryOverview(stores.memoryStore.read(), currentMemoryLimits()), spend: memorySpend() };
}

/** One topic with its entries, or null when the id matches none. */
export function memoryTopic(id: string): MemoryTopic | null {
	return findMemoryTopic(stores.memoryStore.read(), id) ?? null;
}

/** The learner's own edits (Settings → Memory). Entries they add or change are marked theirs. */
export function applyUserMemoryOps(operations: readonly MemoryOp[]): MemoryOpResult[] {
	const outcome = applyMemoryOps(stores.memoryStore.read(), operations, {
		actor: "user",
		limits: currentMemoryLimits(),
		now: new Date().toISOString(),
	});
	if (outcome.changed) stores.memoryStore.write(outcome.state);
	return outcome.results;
}

/** Delete every topic and entry. The worker's per-session watermarks stay,
 *  so clearing never makes it re-read sessions it has already processed. */
export function clearMemory(): void {
	const state = stores.memoryStore.read();
	const now = new Date().toISOString();
	stores.memoryStore.write({ ...emptyMemory(now), createdAt: state.createdAt, sessions: state.sessions });
}

/** Should home invite the learner to an intake? Models ready, memory on and
 *  empty, and the invitation not dismissed. An unreadable memory file never
 *  invites: there is something there, and an intake could not write to it. */
export function memoryInviteDue(): boolean {
	const record = stores.settingsStore.readSettings();
	const memory = effectiveSettings().memory;
	if (!memory.enabled || memory.intakeDismissed || !slotsConfigured(record?.models)) return false;
	try {
		return isMemoryEmpty(stores.memoryStore.read());
	} catch {
		return false;
	}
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
	/** Run one instruction. 400 bad input, 409 already running, 503 model not ready, 502 the run failed. */
	instruct(instruction: unknown, signal?: AbortSignal): Promise<Response>;
	busy(): boolean;
}

export function createMemoryManagerService(deps: MemoryManagerDeps): MemoryManagerService {
	let running = false;
	return {
		busy: () => running,
		async instruct(instruction, signal) {
			if (typeof instruction !== "string" || !instruction.trim()) {
				return Response.json({ error: "instruction must be a non-empty string" }, { status: 400 });
			}
			if (instruction.length > MEMORY_INSTRUCTION_MAX_CHARS) {
				return Response.json({ error: `instruction must be at most ${MEMORY_INSTRUCTION_MAX_CHARS} characters` }, { status: 400 });
			}
			// One at a time: two runs would each plan against a memory the other is changing.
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
						memory: { memoryStore: deps.memoryStore, limits: deps.limits },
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
