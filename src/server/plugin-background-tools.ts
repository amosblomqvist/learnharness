/** Native ack-now/result-steer-later adapter. Workers own execution and canonical outcomes. */
import { createHash } from "node:crypto";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { Static, TSchema } from "typebox";
import { buildJobFailureSteer, buildSubagentSteer, type JobRecord, type SteerMessage } from "../core/contracts/jobs.ts";
import type { JobStore } from "../core/ports.ts";
import type { PluginToolContext } from "../core/plugins.ts";
import type { PluginBackgroundResult, PluginBackgroundTool, PluginTaskOutcome, PluginTaskRecord, PluginWorkerService } from "../core/plugin-workers.ts";
import { isNativeSessionKind } from "../core/session-kinds.ts";

interface JobDeliveryDeps {
	jobStore: JobStore;
	/** Host-only source admission; never reacquire a live job's saved binding. */
	sourceCurrent: (chatId: string) => boolean;
	deliver: (steer: SteerMessage) => Promise<void>;
	registerAbort: (jobId: string, controller: AbortController) => void;
	unregisterAbort: (jobId: string) => void;
}
export interface PluginBackgroundToolDeps<T extends TSchema> extends JobDeliveryDeps {
	pluginId: string;
	context: PluginToolContext;
	definition: PluginBackgroundTool<T>;
	workers: PluginWorkerService;
	signal: AbortSignal;
	/** The existing exact binding signal can stop bridge waits, never the accepted task. */
	sourceSignal?: AbortSignal;
	isActive: () => boolean;
}
export interface PluginBackgroundRecoveryDeps extends JobDeliveryDeps {
	/** Safe host read only; works even for disabled plugins. Bootstrap interrupts unfinished tasks. */
	readTask: (pluginId: string, taskId?: string, requestId?: string) => PluginTaskRecord | null | Promise<PluginTaskRecord | null>;
}
function reason(error: unknown): string {
	try { return String(error instanceof Error ? error.message : error); }
	catch { return "Unknown background operation error"; }
}
/** Use the Job file's JSON semantics before the final guard, not at the write
 * boundary: a getter, proxy or toJSON must never run inside that boundary. */
function storageData<T>(value: T): T {
	const json = JSON.stringify(value);
	return json === undefined ? undefined as T : JSON.parse(json) as T;
}
/** Stop waiting, not a claim that arbitrary author code can be forcibly killed. */
function abortable<T>(run: () => T | Promise<T>, signal: AbortSignal): Promise<T> {
	return new Promise((resolve, reject) => {
		const aborted = () => { signal.removeEventListener("abort", aborted); reject(new Error("Background operation wait aborted: plugin disabled or operation cancelled")); };
		if (signal.aborted) { aborted(); return; }
		signal.addEventListener("abort", aborted, { once: true });
		try {
			Promise.resolve(run()).then((value) => { signal.removeEventListener("abort", aborted); resolve(value); }, (error: unknown) => { signal.removeEventListener("abort", aborted); reject(error); });
		} catch (error) { signal.removeEventListener("abort", aborted); reject(error); }
	});
}
/** Strict finite JSON snapshot: unsupported data is formatting failure, not storage failure. */
function presentationData(value: unknown, ancestors = new Set<object>()): unknown {
	if (value === null || typeof value === "string" || typeof value === "boolean") return value;
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (!value || typeof value !== "object" || (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) || ancestors.has(value)) throw new Error("Background presentation data must be finite, acyclic JSON");
	ancestors.add(value);
	try {
		if (Array.isArray(value)) return Array.from(value, (entry) => presentationData(entry, ancestors));
		if (Object.getOwnPropertySymbols(value).length) throw new Error("Background presentation data must have JSON string keys");
		return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, presentationData(entry, ancestors)]));
	} finally { ancestors.delete(value); }
}
function taskOutcome(task: PluginTaskRecord): PluginTaskOutcome | null {
	if (task.status === "succeeded") return { id: task.id, status: "succeeded", result: task.result };
	if (task.status === "queued" || task.status === "running") return null;
	return { id: task.id, status: task.status, error: task.error ?? { code: task.status === "failed" ? "run_error" : task.status, message: `Worker ${task.status}` } };
}
function fallback(job: JobRecord, outcome: PluginTaskOutcome): PluginBackgroundResult {
	const meta = job.plugin!;
	return {
		pluginId: meta.pluginId, toolName: meta.toolName, input: meta.input, outcome,
		text: outcome.status === "succeeded"
			? `Background tool ${meta.toolName} completed successfully. Result:\n${JSON.stringify(outcome.result)}`
			: `Background tool ${meta.toolName} ${outcome.status}: ${outcome.error.message}`,
	};
}
function acknowledge(job: JobRecord) {
	return { content: [{ type: "text" as const, text: `Dispatched ${job.plugin?.toolName ?? "background tool"} — continue your turn. The result will arrive separately.` }], details: { jobId: job.id, dispatched: true } };
}
/** End worker ownership without publishing an outcome. A generic result
 * committed before revocation, and any separate END notice, stay intact. */
function settleWithoutSource(job: JobRecord, status: "done" | "error", deps: JobDeliveryDeps): void {
	const current = deps.jobStore.getJob(job.id);
	if (!current) return;
	const abandon = current.delivery?.status === "pending" && current.delivery.kind !== "abort";
	if (current.status !== "running" && !abandon) return;
	deps.jobStore.updateJob(job.id, {
		...(current.status === "running" ? { status } : { updatedAt: current.updatedAt }),
		...(abandon ? { delivery: undefined } : {}),
	});
}
function deliver(job: JobRecord, result: PluginBackgroundResult, deps: JobDeliveryDeps): void {
	const current = deps.jobStore.getJob(job.id);
	if (current?.delivery?.kind !== "result" || current.delivery.status !== "pending") return;
	const steer = buildSubagentSteer(job, result);
	if (!deps.sourceCurrent(job.chatId)) { settleWithoutSource(job, "error", deps); return; }
	// Session delivery owns this promise. Failed starts cannot rewrite the
	// terminal computation or keep worker abort/resources registered.
	void deps.deliver(steer).catch((error: unknown) => {
		console.error(`[plugin job ${job.id}] result delivery remains pending:`, error);
	});
}
async function notifyFailure(job: JobRecord, error: string, deps: JobDeliveryDeps): Promise<void> {
	const running = deps.jobStore.getJob(job.id)?.status === "running";
	if (!deps.sourceCurrent(job.chatId)) { settleWithoutSource(job, "error", deps); return; }
	// Not a worker outcome or learner cancellation. The teacher still needs to
	// learn why its acknowledged dispatch cannot produce a delivered result.
	if (!running) return;
	deps.jobStore.updateJob(job.id, { status: "error", error, activity: "delivery failed", delivery: { kind: "failure", status: "pending" } });
	const steer = buildJobFailureSteer(job, error);
	if (!deps.sourceCurrent(job.chatId)) { settleWithoutSource(job, "error", deps); return; }
	void deps.deliver(steer).catch(() => { /* retained session-owned failure notice */ });
}

export function createPluginBackgroundTool<T extends TSchema>(deps: PluginBackgroundToolDeps<T>): AgentTool<T> {
	const { definition, context, workers, jobStore } = deps;
	const { chatId, sessionKindId } = context;
	const { workerId, prepare, format, ...native } = definition;
	const bound = !isNativeSessionKind(sessionKindId);
	return { ...native, execute: async (toolCallId, input, executionSignal) => {
		const sourceCurrent = () => deps.sourceCurrent(chatId);
		if (!sourceCurrent()) throw new Error("Background tool call aborted: plugin disabled or operation cancelled");
		const known = jobStore.findJobByToolCallId(chatId, toolCallId);
		if (known) return acknowledge(known);
		const preacceptSignal = AbortSignal.any([deps.signal, ...(executionSignal ? [executionSignal] : []), ...(deps.sourceSignal ? [deps.sourceSignal] : [])]);
		if (preacceptSignal.aborted) throw new Error("Background tool call aborted: plugin disabled or operation cancelled");
		if (!deps.isActive()) throw new Error("Plugin is disabled");
		const requestId = `background_${createHash("sha256").update(JSON.stringify([chatId, toolCallId])).digest("hex")}`;
		const refuse = () => { throw new Error("Background tool call aborted before worker dispatch: plugin disabled or operation cancelled"); };
		const requireSource = () => { if (!sourceCurrent()) refuse(); };
		const existingTask = () => workers.list().find(task => task.requestId === requestId);
		// Request identity proves deduplication, not the authority of an unlinked
		// task. Only native chats can repair a linkage from a request ID alone.
		let snapshot = existingTask();
		if (snapshot && bound) refuse();
		if (snapshot && (snapshot.definitionId !== workerId || snapshot.purpose !== "background")) throw new Error("Background request identity belongs to a different worker or purpose");
		// Pi already validated the model arguments against definition.parameters.
		// Keep the public TypeBox callback type; Pi's generic JSON Schema inference differs.
		const options = snapshot ? undefined : await abortable(() => prepare.call(definition, input as Static<T>, context), preacceptSignal).catch(error => {
			requireSource(); // A revoked prepare rejection must not publish author text either.
			throw error;
		});
		requireSource();
		const accepted = jobStore.findJobByToolCallId(chatId, toolCallId);
		if (accepted) return acknowledge(accepted);
		// Prepare sees the original input. The Job and its later outcome share
		// only this one plain snapshot, never the input retained by the author.
		let prepared, savedInput, identity;
		try {
			prepared = snapshot ? undefined : structuredClone({ ...options!, requestId, purpose: "background" as const });
			savedInput = storageData(input);
			identity = storageData({ pluginId: deps.pluginId, toolName: definition.name, workerId, requestId, label: definition.label });
		} catch (error) { requireSource(); throw error; }
		// Another callback could accept during prepare or an author accessor.
		// Refuse before workers.start can deduplicate to that unlinked task.
		if (bound && existingTask()) refuse();
		if (preacceptSignal.aborted) refuse();
		if (!deps.isActive()) throw new Error("Plugin disabled before worker dispatch");
		// After synchronous durable acceptance, only END and the worker lifetime
		// own the task; no await separates acceptance from authorized linkage.
		requireSource();
		snapshot ??= workers.start(workerId, prepared!);
		const task = storageData({ id: snapshot.id, activity: snapshot.activity ?? snapshot.status });
		const init = { kind: "plugin" as const, chatId, toolCallId, input: savedInput, activity: task.activity,
			plugin: { ...identity, taskId: task.id, input: savedInput } };
		// The synchronous worker notification can revoke before linkage.
		let job: JobRecord;
		requireSource();
		try { job = jobStore.createJob(init); }
		catch (error) { workers.cancel(task.id); throw error; }
		const controller = new AbortController();
		deps.registerAbort(job.id, controller);
		let terminal = false;
		let unsubscribe: (() => void) | undefined;
		controller.signal.addEventListener("abort", () => { if (!terminal) workers.cancel(task.id); }, { once: true });
		const finish = async (rawOutcome: PluginTaskOutcome): Promise<void> => {
			if (terminal) return;
			terminal = true;
			unsubscribe?.();
			let status: "done" | "error" = "error";
			const canSettle = () => {
				if (sourceCurrent()) return true;
				settleWithoutSource(job, status, deps);
				return false;
			};
			let usage: JobRecord["usage"];
			try { usage = storageData(workers.get(task.id).usage); } catch { /* Best-effort final usage snapshot. */ }
			try {
				status = rawOutcome.status === "succeeded" ? "done" : "error";
				if (!canSettle()) return;
				const outcome = storageData(rawOutcome);
				let result = fallback(job, outcome);
				// Learner abort already owns its separate durable notice. Keep the
				// real task outcome without replacing that notice or invoking authors.
				const ended = jobStore.getJob(job.id)?.status !== "running";
				const patch = ended
					? { result, ...(usage !== undefined ? { usage } : {}) }
					: {
						result,
						...(usage !== undefined ? { usage } : {}),
						status,
						error: outcome.status === "succeeded" ? undefined : outcome.error.message,
						activity: outcome.status === "succeeded" ? "finished" : "failed",
						delivery: { kind: "result" as const, status: "pending" as const },
					};
				// Commit the plain generic outcome before asynchronous formatting.
				if (!canSettle()) return;
				jobStore.updateJob(job.id, patch);
				if (ended) return;
				if (!canSettle()) return;
				if (deps.signal.aborted || !deps.isActive()) result = { ...result, formatError: "Plugin is disabled; using the persisted worker outcome" };
				else if (!controller.signal.aborted) {
					try {
						const formatterSignal = AbortSignal.any([controller.signal, deps.signal, ...(deps.sourceSignal ? [deps.sourceSignal] : [])]);
						const presentation = await abortable(() => format.call(definition, structuredClone(outcome), context), formatterSignal);
						if (!canSettle()) return;
						if (deps.signal.aborted || !deps.isActive()) throw new Error("Plugin disabled during result formatting");
						const text = presentation?.text;
						if (typeof text !== "string" || !text.trim()) throw new Error("Background formatter must return nonempty text");
						const rawData = presentation.data;
						const data = rawData === undefined ? undefined : presentationData(rawData);
						result = { ...result, text, ...(data === undefined ? {} : { data }) };
					} catch (error) { result = { ...result, formatError: reason(error) }; }
				}
				if (!canSettle()) return;
				jobStore.updateJob(job.id, { result });
				if (!controller.signal.aborted) deliver(job, result, deps);
			} catch (error) {
				if (!canSettle()) return;
				const saved = jobStore.getJob(job.id);
				if (saved?.result && saved.delivery?.kind === "result") {
					// The generic outcome was already committed. A later presentation
					// write failure cannot retroactively fail the worker.
					console.error(`[plugin job ${job.id}] presentation persistence failed:`, error);
					deliver(saved, saved.result as PluginBackgroundResult, deps);
				} else await notifyFailure(job, `Background result persistence failed: ${reason(error)}`, deps);
			}
			finally { deps.unregisterAbort(job.id); }
		};
		try {
			const update = (record: PluginTaskRecord) => {
				if (terminal) return;
				if (sourceCurrent()) {
					const progress = storageData({ usage: record.usage,
						...(jobStore.getJob(job.id)?.status === "running" ? { activity: record.activity ?? record.status } : {}) });
					const patch = { ...progress, usage: progress.usage };
					if (sourceCurrent()) jobStore.updateJob(job.id, patch);
				}
			};
			unsubscribe = workers.subscribe(task.id, update);
			// Subscription is ephemeral progress only. The canonical waiter also
			// settles on disposal and holds until native ACP usage settles.
			void workers.wait(task.id).then(finish, async (error: unknown) => {
				if (terminal) return;
				terminal = true;
				unsubscribe?.();
				try { await notifyFailure(job, `Worker outcome unavailable: ${reason(error)}`, deps); }
				finally { deps.unregisterAbort(job.id); }
			}).catch((error: unknown) => { console.error(`[plugin job ${job.id}] outcome delivery failed:`, error); });
			update(workers.get(task.id));
			if (terminal) unsubscribe();
		} catch (error) {
			// A linkage/subscription failure is not a worker failure.
			unsubscribe?.();
			void notifyFailure(job, `Worker dispatch linkage failed: ${reason(error)}`, deps).finally(() => deps.unregisterAbort(job.id));
		}
		requireSource();
		return acknowledge(job);
	} };
}

/** Recovery never calls the plugin, prepares input, or respawns tools/tasks. */
export async function recoverPluginBackgroundJob(job: JobRecord, deps: PluginBackgroundRecoveryDeps): Promise<void> {
	if (job.kind !== "plugin" || (job.status !== "running" && !(job.delivery?.kind === "result" && job.delivery.status === "pending"))) return;
	const controller = new AbortController();
	deps.registerAbort(job.id, controller);
	const canSettle = () => {
		if (deps.sourceCurrent(job.chatId)) return true;
		settleWithoutSource(job, "error", deps);
		return false;
	};
	try {
		if (!canSettle()) return;
		const saved = storageData(job);
		let result = saved.result as PluginBackgroundResult | undefined;
		if (!result) {
			if (!saved.plugin) throw new Error("Plugin job has no durable worker linkage");
			if (!canSettle()) return;
			const task = await deps.readTask(saved.plugin.pluginId, saved.plugin.taskId, saved.plugin.requestId);
			if (!canSettle()) return;
			if (!task) throw new Error("Canonical worker task is missing; no task was replayed");
			const outcome = taskOutcome(task);
			if (!outcome) throw new Error(`Canonical worker task is unexpectedly ${task.status}; no task was replayed`);
			result = fallback(saved, storageData(outcome));
			const linkage = storageData({ usage: task.usage, plugin: { ...saved.plugin, taskId: task.id } });
			const patch = { ...linkage, usage: linkage.usage };
			const running = deps.jobStore.getJob(job.id)?.status === "running";
			if (!canSettle() || controller.signal.aborted || !running) return;
			deps.jobStore.updateJob(job.id, patch);
		}
		if (!controller.signal.aborted) {
			const current = deps.jobStore.getJob(job.id);
			if (!current) return;
			const patch = { result,
				status: result.outcome.status === "succeeded" ? "done" as const : "error" as const,
				error: result.outcome.status === "succeeded" ? undefined : result.outcome.error.message,
				activity: result.outcome.status === "succeeded" ? "finished" : "failed",
				delivery: { kind: "result" as const, status: "pending" as const },
			};
			if (!canSettle()) return;
			if (current.status === "running") deps.jobStore.updateJob(job.id, patch);
			deliver(saved, result, deps);
		}
	} catch (error) {
		// An unreadable task might have completed. Never fabricate an outcome.
		await notifyFailure(job, `Plugin job recovery failed: ${reason(error)}`, deps);
	} finally { deps.unregisterAbort(job.id); }
}
