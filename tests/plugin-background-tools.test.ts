import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, describe, it } from "node:test";
import { Type } from "typebox";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { spawn } from "node:child_process";
import type { RunAcpBinary } from "../src/agent/antigravity/acp-agent.ts";
import type { JobRecord, SteerMessage } from "../src/core/contracts/jobs.ts";
import type { JobStore } from "../src/core/ports.ts";
import type { TurnRunner } from "../src/server/jobs.ts";
import type { PluginBackgroundResult, PluginBackgroundTool, PluginTaskOutcome, PluginTaskRecord, PluginWorkerService } from "../src/core/plugin-workers.ts";

// Recovery scans every chat/job in its store. Isolate before configuration
// imports so this file's fake runner cannot deliver another test's markers.
const testDataDirectory = mkdtempSync(join(tmpdir(), "lh-plugin-background-tools-"));
process.env.LH_DATA_DIR = testDataDirectory;
after(() => { rmSync(testDataDirectory, { recursive: true, force: true }); });

const { createPluginWorkerService } = await import("../src/agent/plugin-workers.ts");
const { createPluginTaskRecordStore } = await import("../src/store/plugin-task-records.ts");
const { createPluginBackgroundTool, recoverPluginBackgroundJob } = await import("../src/server/plugin-background-tools.ts");
const { buildAbortSteer, buildSubagentSteer, isSubagentFailure } = await import("../src/core/contracts/jobs.ts");
const { createJobRunner } = await import("../src/agent/subagents/runner.ts");
const { abortJob, deliverJobResult, recoverStaleJobs, registerLiveAgent, setJobRespawn, setPluginJobRecovery, setTurnRunner: setRawTurnRunner, settleSteers, unregisterLiveAgent, noteSteersDurable } = await import("../src/server/jobs.ts");
const { registerJobAbort, unregisterJobAbort, isJobLive } = await import("../src/agent/subagents/aborts.ts");
const { beginTurn, endTurn } = await import("../src/server/turn-liveness.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { jobStore: diskJobs } = await import("../src/store/jobs.ts");
const { modelFromAntigravityOffer, setAntigravityModels } = await import("../src/agent/antigravity/catalog.ts");

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((yes) => { resolve = yes; });
	return { promise, resolve };
}
async function flush() { for (let i = 0; i < 8; i++) await Promise.resolve(); }
/** Test wakes acknowledge only after the marker is canonically persisted. */
function setTurnRunner(run: TurnRunner): void {
	setRawTurnRunner(async (chatId, input) => {
		const status = await run(chatId, input);
		if (status === 200 && input.type === "steers") {
			const chat = chatStore.getChat(chatId);
			if (chat) {
				const messages = [...chat.messages, ...input.steers.filter((steer) => !chat.messages.some((message) => message.id === steer.id))];
				chatStore.saveMessages(chatId, messages);
				noteSteersDurable(chatId, messages);
			}
		}
		return status;
	});
}
function memoryJobs(): JobStore {
	const jobs = new Map<string, JobRecord>();
	return {
		createJob(init) { const job: JobRecord = { ...structuredClone(init), id: `job_${jobs.size}`, status: "running", activity: init.activity ?? "starting", createdAt: "now", updatedAt: "now" }; jobs.set(job.id, job); return structuredClone(job); },
		getJob(id) { return structuredClone(jobs.get(id) ?? null); },
		updateJob(id, patch) { const job = jobs.get(id); if (!job) return null; jobs.set(id, { ...job, ...structuredClone(patch) }); return this.getJob(id); },
		listJobs(chatId) { return [...jobs.values()].filter((job) => job.chatId === chatId).map((job) => structuredClone(job)); },
		findJobByToolCallId(chatId, toolCallId) { return this.listJobs(chatId).find((job) => job.toolCallId === toolCallId) ?? null; },
		deleteJobsForChat(chatId) { const list = this.listJobs(chatId); for (const job of list) jobs.delete(job.id); return list.length; },
	};
}
const schema = Type.Object({ query: Type.String() });
function harness(overrides: Partial<PluginBackgroundTool<typeof schema>> = {}) {
	const jobStore = memoryJobs();
	const active = new AbortController();
	const aborts = new Map<string, AbortController>();
	const deliveries: SteerMessage[] = [];
	const released = deferred<void>();
	let prepareCalls = 0, starts = 0, formats = 0;
	let sourceCurrent = true;
	let task: PluginTaskRecord;
	const listeners = new Set<(task: PluginTaskRecord) => void>();
	const waiters = new Set<(outcome: PluginTaskOutcome) => void>();
	const outcome = (): PluginTaskOutcome => task.status === "succeeded" ? { id: task.id, status: "succeeded", result: task.result } : { id: task.id, status: task.status as "failed" | "cancelled" | "interrupted", error: task.error! };
	const workers: PluginWorkerService = {
		register: () => () => {},
		start(definitionId, options) {
			starts++;
			assert.equal(jobStore.listJobs("chat").length, 0, "synchronous acceptance immediately precedes linked job persistence");
			assert.match(options.requestId, /^background_[a-f0-9]{64}$/);
			task = { ...options, definitionId, version: 1, id: "task_1", status: "running", createdAt: "now", updatedAt: "now", messages: [], turns: 0 };
			return structuredClone(task);
		},
		list: () => task ? [structuredClone(task)] : [],
		get: () => structuredClone(task),
		subscribe(id, listener) {
			assert.equal(jobStore.listJobs("chat")[0]!.plugin?.taskId, id, "task linkage precedes callback attachment");
			listeners.add(listener); return () => { listeners.delete(listener); };
		},
		wait: () => task.status === "running" || task.status === "queued" ? new Promise((resolve) => { waiters.add(resolve); }) : Promise.resolve(outcome()),
		cancel() { update({ status: "cancelled", error: { code: "cancelled", message: "Cancelled" } }); },
		dispose: async () => {},
	};
	function update(patch: Partial<PluginTaskRecord>) {
		task = { ...task, ...patch };
		for (const listener of [...listeners]) listener(structuredClone(task));
		if (task.status !== "queued" && task.status !== "running") { for (const resolve of waiters) resolve(outcome()); waiters.clear(); }
	}
	const definition: PluginBackgroundTool<typeof schema> = {
		name: "background_test", label: "Background test", description: "test", parameters: schema, workerId: "worker",
		prepare: (input) => { prepareCalls++; return { input, prompt: input.query, model: { provider: "openai", id: "fake" }, maxTurns: 3 }; },
		format: () => { formats++; return { text: "Model-facing summary", data: { visible: true, html: "<script>never model text</script>" } }; },
		...overrides,
	};
	const common = {
		jobStore,
		sourceCurrent: () => sourceCurrent,
		deliver: async (steer: SteerMessage) => { deliveries.push(steer); await released.promise; },
		registerAbort: (id: string, controller: AbortController) => { aborts.set(id, controller); },
		unregisterAbort: (id: string) => { aborts.delete(id); },
	};
	const tool = createPluginBackgroundTool({ ...common, pluginId: "test-plugin", context: { chatId: "chat", agent: "teacher", sessionKindId: "teach" as const }, definition, workers, signal: active.signal, isActive: () => !active.signal.aborted });
	return { tool, workers, definition, jobStore, active, aborts, deliveries, released, update, common, revokeSource: () => { sourceCurrent = false; }, counts: () => ({ prepareCalls, starts, formats }), task: () => structuredClone(task), job: () => jobStore.listJobs("chat")[0]!, listeners, waiters };
}
function result(job: JobRecord) { return job.result as PluginBackgroundResult; }

describe("native plugin background tool adapter", () => {
	it("refuses new worker acceptance if copying prepared author data revokes the source", async () => {
		const h = harness({ prepare: () => ({
			input: { get value() { h.revokeSource(); return "private input"; } }, prompt: "Prepared", model: { provider: "openai", id: "fake" },
		}) });
		await assert.rejects(h.tool.execute("call", { query: "input" }), /Background tool call aborted before worker dispatch/);
		assert.equal(h.counts().starts, 0);
		assert.equal(h.job(), undefined);
	});

	for (const bound of [true, false]) it(`disk-only worker request identity ${bound ? "cannot repair a bound linkage" : "still repairs a native linkage"}`, async () => {
		const directory = mkdtempSync(join(tmpdir(), "lh-orphaned-bridge-"));
		const store = createPluginTaskRecordStore(directory);
		const h = harness();
		const requestId = `background_${createHash("sha256").update(JSON.stringify(["chat", "call"])).digest("hex")}`;
		const now = new Date().toISOString();
		store.save({ id: "orphan", requestId, version: 1, definitionId: "worker", prompt: "fixture", input: {},
			model: { provider: "openai", id: "offline" }, purpose: "background", createdAt: now, updatedAt: now, completedAt: now,
			status: "succeeded", turns: 1, result: "saved task result", messages: [{ role: "user", content: "fixture", timestamp: 1 }] });
		const workers = createPluginWorkerService({ store, engineFor: async () => assert.fail("orphan must never replay") });
		const tool = createPluginBackgroundTool({ ...h.common, pluginId: "test-plugin", context: { chatId: "chat", agent: "teacher", sessionKindId: bound ? "test-plugin:lesson" : "teach" },
			definition: h.definition, workers, signal: h.active.signal, isActive: () => true });
		try {
			if (bound) {
				await assert.rejects(tool.execute("call", { query: "input" }), /Background tool call aborted before worker dispatch/);
				assert.equal(h.job(), undefined);
				assert.deepEqual(h.deliveries, []);
				assert.equal(h.counts().formats, 0);
			} else {
				await tool.execute("call", { query: "input" });
				await flush();
				assert.equal(h.job().plugin?.taskId, "orphan");
				assert.equal(h.job().status, "done");
				assert.equal(h.deliveries.length, 1);
				assert.equal(h.counts().formats, 1);
			}
			assert.equal(h.counts().prepareCalls, 0);
			assert.deepEqual(workers.list().map(task => task.id), ["orphan"]);
		} finally { h.released.resolve(); await workers.dispose(); rmSync(directory, { recursive: true, force: true }); }
	});

	it("rechecks an orphan request appearing during a bound prepare await", async () => {
		const h = harness();
		const prepared = deferred<void>();
		const options = { input: {}, model: { provider: "openai", id: "offline" }, prompt: "fixture", purpose: "background" as const };
		const tool = createPluginBackgroundTool({ ...h.common, pluginId: "test-plugin", context: { chatId: "chat", agent: "teacher", sessionKindId: "test-plugin:lesson" },
			definition: { ...h.definition, prepare: async () => { await prepared.promise; return options; } }, workers: h.workers, signal: h.active.signal, isActive: () => true });
		const execution = tool.execute("call", { query: "input" });
		const requestId = `background_${createHash("sha256").update(JSON.stringify(["chat", "call"])).digest("hex")}`;
		h.workers.start("worker", { ...options, requestId });
		prepared.resolve();
		await assert.rejects(execution, /Background tool call aborted before worker dispatch/);
		assert.equal(h.counts().starts, 1);
		assert.equal(h.job(), undefined);
	});

	it("a late rejected prepare does not publish author error text after source revocation", async () => {
		const prepare = deferred<void>();
		const h = harness({ prepare: async () => { await prepare.promise; throw new Error("private prepare failure"); } });
		const execution = h.tool.execute("call", { query: "input" });
		await flush();
		h.revokeSource();
		prepare.resolve();
		await assert.rejects(execution, /Background tool call aborted before worker dispatch/);
		assert.equal(h.counts().starts, 0);
		assert.equal(h.job(), undefined);
	});

	it("a revoked worker can finish its canonical outcome without late linked activity, error or result", async () => {
		const h = harness();
		await h.tool.execute("call", { query: "input" });
		const before = h.job();
		h.revokeSource();
		h.update({ activity: "private progress" });
		assert.deepEqual(h.job(), before);
		h.update({ status: "failed", error: { code: "run_error", message: "private failure" } });
		await flush();
		assert.equal(h.task().status, "failed");
		assert.equal(h.job().status, "error");
		assert.doesNotMatch(JSON.stringify(h.job()), /private/);
		assert.equal(h.job().result, undefined);
		assert.equal(h.job().delivery, undefined);
		assert.equal(h.counts().formats, 0);
		assert.equal(h.aborts.size, 0);
		assert.deepEqual(h.deliveries, []);
	});

	it("does not write progress when reading its data itself revokes the source", async () => {
		const h = harness();
		await h.tool.execute("call", { query: "input" });
		const before = h.job();
		for (const listener of h.listeners) listener({ ...h.task(), get activity() { h.revokeSource(); return "private progress"; } });
		assert.deepEqual(h.job(), before);
		h.update({ status: "succeeded", result: "worker completed" });
		await flush();
		assert.equal(h.job().result, undefined);
	});

	it("does not write a generic outcome when reading its data itself revokes the source", async () => {
		const h = harness();
		await h.tool.execute("call", { query: "input" });
		for (const resolve of h.waiters) resolve({ id: h.task().id, status: "succeeded", result: { get value() { h.revokeSource(); return "private outcome"; } } });
		await flush();
		assert.equal(h.job().status, "done");
		assert.equal(h.job().result, undefined);
		assert.equal(h.job().delivery, undefined);
		assert.deepEqual(h.deliveries, []);
	});

	it("rechecks an allowed recovery after the awaited canonical task read", async () => {
		const h = harness();
		const job = h.jobStore.createJob({ chatId: "chat", kind: "plugin", toolCallId: "recovery", plugin: {
			pluginId: "test-plugin", toolName: "background_test", workerId: "worker", requestId: "restart", taskId: "task", input: {},
		} });
		const task = deferred<PluginTaskRecord>();
		const recovery = recoverPluginBackgroundJob(job, { ...h.common, readTask: () => task.promise });
		await flush();
		h.revokeSource();
		task.resolve({ id: "task", status: "succeeded", result: "private restart content" } as PluginTaskRecord);
		await recovery;
		assert.equal(h.job().status, "error");
		assert.equal(h.job().result, undefined);
		assert.equal(h.job().delivery, undefined);
		assert.deepEqual(h.deliveries, []);
	});
	it("acks before completion, dedupes retries, links before callbacks, and keeps text separate from data", async () => {
		const h = harness();
		const ack = await h.tool.execute("call", { query: "input" });
		assert.match(ack.content[0]!.type === "text" ? ack.content[0]!.text : "", /Dispatched/);
		assert.equal(h.deliveries.length, 0);
		assert.equal(h.task().purpose, "background");
		assert.deepEqual(await h.tool.execute("call", { query: "retry" }), ack);
		assert.deepEqual(h.counts(), { prepareCalls: 1, starts: 1, formats: 0 });
		h.update({ activity: "searching", usage: { model: "openai:fake", steps: 1, inputTokens: 4, outputTokens: undefined, cacheReadTokens: undefined, cacheWriteTokens: undefined, reasoningTokens: undefined } });
		assert.equal(h.job().activity, "searching");
		assert.equal(h.job().usage?.inputTokens, 4);
		h.update({ status: "succeeded", result: false });
		await flush();
		assert.equal(h.deliveries[0]!.id, `steer_${h.job().id}`);
		assert.equal(h.deliveries[0]!.content, "Model-facing summary");
		assert.deepEqual(result(h.job()).data, { visible: true, html: "<script>never model text</script>" });
		assert.deepEqual(result(h.job()).outcome, { id: "task_1", status: "succeeded", result: false });
		assert.equal(h.aborts.has(h.job().id), false, "session delivery does not retain computation resources");
		assert.equal(h.job().status, "done");
		assert.deepEqual(h.job().delivery, { kind: "result", status: "pending" });
		assert.deepEqual(h.job().input, { query: "input" });
		assert.equal(h.listeners.size, 0);
		h.released.resolve(); await flush();
		assert.equal(h.aborts.size, 0);
		assert.deepEqual(await h.tool.execute("call", { query: "retry after delivery" }), ack);
	});

	it("delivery rejection cannot rewrite accepted success or retain computation resources", async (t) => {
		const h = harness(); const logged: unknown[][] = [];
		t.mock.method(console, "error", (...args: unknown[]) => { logged.push(args); });
		const tool = createPluginBackgroundTool({ ...h.common, workers: h.workers, definition: h.definition, pluginId: "example",
			context: { chatId: "chat", agent: "teacher", sessionKindId: "teach" as const }, signal: h.active.signal, isActive: () => true,
			deliver: async () => { throw new Error("wake start unavailable"); },
		});
		await tool.execute("call", { query: "input" }); h.update({ status: "succeeded", result: false }); await flush();
		assert.equal(h.job().status, "done"); assert.equal(h.job().error, undefined);
		assert.deepEqual(h.job().delivery, { kind: "result", status: "pending" });
		assert.equal(result(h.job()).outcome.status, "succeeded"); assert.equal(h.aborts.size, 0);
		assert.equal(logged.length, 1);
	});

	it("rechecks dedup after asynchronous prepare so concurrent calls accept one task",  async () => {
		const gate = deferred<void>(); let prepares = 0;
		const h = harness({ prepare: async (input) => { prepares++; await gate.promise; return { input, prompt: "prompt", model: { provider: "openai", id: "fake" }, maxTurns: 1 }; } });
		const pending = h.tool.execute("call", { query: "first" });
		const retry = h.tool.execute("call", { query: "second" });
		assert.equal(h.jobStore.listJobs("chat").length, 0);
		assert.equal(prepares, 2, "neither preparation was accepted yet");
		assert.equal(h.counts().starts, 0);
		gate.resolve(); assert.deepEqual(await pending, await retry);
		assert.equal(h.counts().starts, 1);
		assert.equal(h.jobStore.listJobs("chat").length, 1);
		h.update({ status: "failed", error: { code: "no_result", message: "No result" } });
		h.released.resolve(); await flush();
	});

	it("persists honest generic success before async formatting and never lets a formatter mutate the outcome", async () => {
		const gate = deferred<void>();
		const h = harness({ format: async (outcome) => { if (outcome.status === "succeeded") outcome.result = "forged"; await gate.promise; throw new Error("format exploded"); } });
		await h.tool.execute("call", { query: "input" });
		h.update({ status: "succeeded", result: { real: true } });
		await flush();
		assert.deepEqual(result(h.job()).outcome, { id: "task_1", status: "succeeded", result: { real: true } });
		assert.match(result(h.job()).text, /completed successfully/);
		assert.equal(h.deliveries.length, 0);
		gate.resolve(); await flush();
		assert.equal(result(h.job()).formatError, "format exploded");
		assert.equal(isSubagentFailure("plugin", result(h.job())), false);
		assert.equal(h.deliveries.length, 1);
		h.released.resolve(); await flush();
	});

	it("does not call a disabled plugin formatter and retains failed/cancelled/interrupted outcomes", async () => {
		for (const status of ["failed", "cancelled", "interrupted"] as const) {
			const h = harness();
			await h.tool.execute("call", { query: "input" }); h.active.abort();
			h.update({ status, error: { code: status === "failed" ? "no_result" : status, message: `real ${status}` } });
			await flush();
			assert.equal(h.counts().formats, 0);
			assert.equal(result(h.job()).outcome.status, status);
			assert.match(result(h.job()).formatError!, /disabled/);
			assert.equal(isSubagentFailure("plugin", result(h.job())), true);
			assert.match(h.deliveries[0]!.content, new RegExp(`real ${status}`));
			h.released.resolve(); await flush();
		}
	});

	it("END cancels an unfinished task while preserving its real outcome without queuing a result", async () => {
		const h = harness(); await h.tool.execute("call", { query: "input" });
		h.jobStore.updateJob(h.job().id, { status: "error", error: "Aborted by learner", activity: "aborted" });
		h.aborts.get(h.job().id)!.abort();
		await flush();
		assert.equal(h.task().status, "cancelled");
		assert.equal(result(h.job()).outcome.status, "cancelled");
		assert.equal(h.job().activity, "aborted");
		assert.equal(h.deliveries.length, 0);
		assert.equal(h.aborts.size, 0);
	});

	it("abort after task success does not change its immutable outcome", async () => {
		const h = harness(); await h.tool.execute("call", { query: "input" });
		h.update({ status: "succeeded", result: null }); await flush();
		assert.equal(h.job().status, "done");
		assert.equal(h.aborts.has(h.job().id), false);
		assert.equal(h.task().status, "succeeded");
		assert.deepEqual(result(h.job()).outcome, { id: "task_1", status: "succeeded", result: null });
		h.released.resolve(); await flush();
	});

	it("disable stops waiting for a stuck formatter without claiming to kill author code", async () => {
		const formatting = deferred<{ text: string }>();
		const h = harness({ format: () => formatting.promise });
		await h.tool.execute("call", { query: "input" });
		h.update({ status: "succeeded", result: false }); await flush();
		assert.equal(h.deliveries.length, 0);
		h.active.abort(); await flush();
		assert.equal(result(h.job()).outcome.status, "succeeded");
		assert.match(result(h.job()).text, /completed successfully/);
		assert.match(result(h.job()).formatError!, /aborted/);
		assert.equal(h.deliveries.length, 1);
		h.released.resolve(); await flush(); assert.equal(h.aborts.size, 0);
		formatting.resolve({ text: "Late stale formatter" }); await flush();
		assert.match(result(h.job()).text, /completed successfully/);
		assert.equal(h.deliveries.length, 1);
	});

	it("invalid author presentation data is formatting failure, never worker or persistence failure", async () => {
		const cyclic: { self?: unknown } = {}; cyclic.self = cyclic;
		for (const data of [cyclic, 1n, () => "function", NaN, Infinity, { nested: undefined }, [Symbol("not JSON")]]) {
			const h = harness({ format: () => ({ text: "Author text", data }) });
			await h.tool.execute("call", { query: "input" }); h.update({ status: "succeeded", result: 0 }); await flush();
			assert.equal(h.job().status, "done", "computation is terminal while the session owns pending delivery");
			assert.deepEqual(h.job().delivery, { kind: "result", status: "pending" });
			assert.equal(h.job().error, undefined);
			assert.equal(result(h.job()).outcome.status, "succeeded");
			assert.match(result(h.job()).text, /completed successfully/);
			assert.match(result(h.job()).formatError!, /JSON/);
			assert.equal(result(h.job()).data, undefined);
			assert.equal(h.deliveries.length, 1);
			h.released.resolve(); await flush(); assert.equal(h.aborts.size, 0);
		}
	});
	it("empty model text falls back and definition method receivers are preserved", async () => {
		const h = harness({ prepare(input) { assert.equal(this.workerId, "worker"); return { input, prompt: input.query, model: { provider: "offline", id: "fake" }, maxTurns: 1 }; }, format() { assert.equal(this.name, "background_test"); return { text: "  ", data: false }; } });
		await h.tool.execute("call", { query: "input" }); h.update({ status: "succeeded", result: true }); await flush();
		assert.match(result(h.job()).formatError!, /nonempty text/);
		assert.match(result(h.job()).text, /completed successfully/);
		assert.equal(h.deliveries.length, 1);
		h.released.resolve(); await flush();
	});

	it("a failed linked-job write cancels accepted work and retry never replays preparation", async () => {
		const h = harness();
		const createJob = h.jobStore.createJob.bind(h.jobStore);
		h.jobStore.createJob = () => { throw new Error("disk full"); };
		await assert.rejects(h.tool.execute("call", { query: "original" }), /disk full/);
		assert.equal(h.task().status, "cancelled");
		assert.deepEqual(h.counts(), { prepareCalls: 1, starts: 1, formats: 0 });
		h.jobStore.createJob = createJob;
		await h.tool.execute("call", { query: "retry" });
		await flush();
		assert.deepEqual(h.counts(), { prepareCalls: 1, starts: 1, formats: 1 });
		assert.equal(result(h.job()).outcome.status, "cancelled");
		h.released.resolve(); await flush();
	});

	it("a preaborted native execution signal does not prepare, accept, or acknowledge new work", async () => {
		const h = harness(); const execution = new AbortController(); execution.abort();
		await assert.rejects(h.tool.execute("call", { query: "input" }, execution.signal), /aborted/);
		assert.deepEqual(h.counts(), { prepareCalls: 0, starts: 0, formats: 0 });
		assert.equal(h.jobStore.listJobs("chat").length, 0);
		assert.equal(h.aborts.size, 0);
	});
	it("native execution abort races pending prepare and prevents late acceptance while the plugin remains enabled", async () => {
		const gate = deferred<void>(); const execution = new AbortController(); let prepares = 0;
		const h = harness({ prepare: async (input) => { prepares++; await gate.promise; return { input, prompt: "prompt", model: { provider: "openai", id: "fake" }, maxTurns: 1 }; } });
		const pending = h.tool.execute("call", { query: "input" }, execution.signal);
		execution.abort();
		await assert.rejects(pending, /aborted/);
		assert.equal(h.active.signal.aborted, false);
		assert.equal(prepares, 1);
		assert.equal(h.counts().starts, 0);
		assert.equal(h.jobStore.listJobs("chat").length, 0);
		gate.resolve(); await flush();
		assert.equal(h.counts().starts, 0, "late prepare resolution cannot start model work");
		assert.equal(h.jobStore.listJobs("chat").length, 0);
		assert.equal(h.aborts.size, 0);
	});
	it("native execution abort inside synchronous prepare cannot dispatch a worker", async () => {
		const execution = new AbortController();
		const h = harness({ prepare: (input) => { execution.abort(); return { input, prompt: "prompt", model: { provider: "openai", id: "fake" }, maxTurns: 1 }; } });
		await assert.rejects(h.tool.execute("call", { query: "input" }, execution.signal), /aborted/);
		assert.equal(h.counts().starts, 0);
		assert.equal(h.jobStore.listJobs("chat").length, 0);
	});
	it("durably accepted tasks ignore later native execution abort and idempotent retries retain their ack", async () => {
		const h = harness(); const execution = new AbortController();
		const ack = await h.tool.execute("call", { query: "input" }, execution.signal);
		execution.abort();
		assert.equal(h.task().status, "running");
		assert.deepEqual(await h.tool.execute("call", { query: "retry" }, execution.signal), ack);
		assert.deepEqual(h.counts(), { prepareCalls: 1, starts: 1, formats: 0 });
		h.update({ status: "succeeded", result: false }); await flush();
		assert.equal(result(h.job()).outcome.status, "succeeded");
		assert.equal(result(h.job()).formatError, undefined);
		assert.equal(h.deliveries.length, 1);
		h.released.resolve(); await flush(); assert.equal(h.aborts.size, 0);
	});

	it("disable during prepare never starts a task or acknowledges dispatch", async () => {
		const gate = deferred<void>();
		const h = harness({ prepare: async (input) => { await gate.promise; return { input, prompt: "prompt", model: { provider: "openai", id: "fake" }, maxTurns: 1 }; } });
		const pending = h.tool.execute("call", { query: "input" });
		h.active.abort(); gate.resolve();
		await assert.rejects(pending, /disabled/);
		assert.equal(h.counts().starts, 0);
		assert.equal(h.jobStore.listJobs("chat").length, 0);
	});

	it("defers settlement to workers.wait() and copies final usage when subscribe sees succeeded before wait settles (PH-3)", async () => {
		const jobStore = memoryJobs();
		const active = new AbortController();
		const aborts = new Map<string, AbortController>();
		const deliveries: SteerMessage[] = [];
		const waitGate = deferred<PluginTaskOutcome>();
		const listeners = new Set<(task: PluginTaskRecord) => void>();
		let task: PluginTaskRecord = {
			version: 1, id: "task_acp", definitionId: "worker", requestId: "req", purpose: "background",
			input: { query: "input" }, prompt: "input", model: { provider: "antigravity", id: "fixture" },
			status: "running", createdAt: "now", updatedAt: "now", messages: [], turns: 0,
		};
		let formats = 0;
		const workers: PluginWorkerService = {
			register: () => () => {},
			start: () => structuredClone(task),
			list: () => [structuredClone(task)],
			get: () => structuredClone(task),
			subscribe(_id, listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
			wait: () => waitGate.promise,
			cancel() {},
			dispose: async () => {},
		};
		const tool = createPluginBackgroundTool({
			pluginId: "test-plugin", context: { chatId: "chat", agent: "teacher", sessionKindId: "teach" }, workers, jobStore,
			sourceCurrent: () => true,
			signal: active.signal, isActive: () => true,
			deliver: async (steer) => { deliveries.push(steer); },
			registerAbort: (id, controller) => { aborts.set(id, controller); },
			unregisterAbort: (id) => { aborts.delete(id); },
			definition: {
				name: "background_acp", label: "Background ACP", description: "test", parameters: schema, workerId: "worker",
				prepare: (input) => ({ input, prompt: input.query, model: { provider: "antigravity", id: "fixture" } }),
				format: () => { formats++; return { text: "ACP formatted summary" }; },
			},
		});
		await tool.execute("call", { query: "input" });
		const job = () => jobStore.listJobs("chat")[0]!;
		// Checkpoint status="succeeded" with usage=undefined while native ACP wait is still held.
		task = { ...task, status: "succeeded", result: "accepted", activity: "result accepted", usage: undefined };
		for (const listener of [...listeners]) listener(structuredClone(task));
		await flush();
		assert.equal(job().status, "running", "subscribe update must not bypass workers.wait()");
		assert.equal(job().activity, "result accepted");
		assert.equal(formats, 0);
		assert.equal(deliveries.length, 0);
		// Aggregate usage lands on task right before workers.wait() settles (without a subscribe event).
		task = { ...task, usage: { model: "antigravity:fixture", steps: 1, inputTokens: 123, outputTokens: 45, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: undefined } };
		waitGate.resolve({ id: task.id, status: "succeeded", result: "accepted" });
		await flush();
		assert.equal(job().status, "done");
		assert.equal(job().usage?.inputTokens, 123);
		assert.equal(job().usage?.outputTokens, 45);
		assert.equal(formats, 1);
		assert.equal(deliveries.length, 1);
		assert.equal(aborts.size, 0);
	});

	it("real native ACP worker background tool holds settlement until onUsage arrives and copies job.usage (PH-3)", { timeout: 15_000 }, async () => {
		const directory = mkdtempSync(join(tmpdir(), "lh-background-acp-"));
		const model = modelFromAntigravityOffer({ id: "fixture-bg-acp", name: "Fixture BG ACP" });
		setAntigravityModels([model]);
		const runAcp: RunAcpBinary = (_args, options) => spawn(process.execPath, ["-e", `
const rl=require('node:readline').createInterface({input:process.stdin});
let server; const sessionId='bg-acp-session';
const send=obj=>process.stdout.write(JSON.stringify(obj)+'\\n');
const reply=(id,result)=>send({jsonrpc:'2.0',id,result});
const mcp=async (method,params)=>fetch(server.url,{method:'POST',headers:{'Content-Type':'application/json',Authorization:server.headers[0].value},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
rl.on('line',async line=>{
 const r=JSON.parse(line);
 if(r.method==='initialize') reply(r.id,{protocolVersion:1,agentInfo:{name:'Antigravity ACP Server',version:'1.5.28'},agentCapabilities:{mcpCapabilities:{http:true},sessionCapabilities:{resume:{},close:{}}}});
 else if(r.method==='session/new'){
  server=r.params.mcpServers[0]; await mcp('tools/list',{});
  reply(r.id,{sessionId,configOptions:[{id:'model',type:'select',currentValue:'fixture-bg-acp',options:[{value:'fixture-bg-acp',name:'Fixture BG ACP'}]}]});
 } else if(r.method==='session/close') reply(r.id,{});
 else if(r.method==='session/prompt'){
  await mcp('tools/call',{name:'submit_result',arguments:{result:'acp-answer'}});
  await new Promise(resolve=>setTimeout(resolve,40));
  reply(r.id,{stopReason:'end_turn',usage:{inputTokens:77,outputTokens:22}});
 }
});`], { cwd: options.cwd, env: options.env, stdio: ["pipe", "pipe", "pipe"] });
		const active = new AbortController();
		const jobStore = memoryJobs();
		const deliveries: SteerMessage[] = [];
		const done = deferred<void>();
		const store = createPluginTaskRecordStore(join(directory, "tasks"));
		const workers = createPluginWorkerService({
			store, signal: active.signal, runAcp,
			engineFor: () => ({ model, level: "off", streamFn: () => { throw new Error("No Pi stream for ACP"); } }),
		});
		workers.register({ id: "worker", instructions: "Submit result", resultSchema: Type.String() });
		const tool = createPluginBackgroundTool({
			pluginId: "acp-plugin", context: { chatId: "chat", agent: "teacher", sessionKindId: "teach" }, workers, jobStore,
			sourceCurrent: () => true,
			signal: active.signal, isActive: () => !active.signal.aborted,
			deliver: async (steer) => { deliveries.push(steer); done.resolve(); },
			registerAbort() {}, unregisterAbort() {},
			definition: {
				name: "acp_bg", label: "ACP BG", description: "test", parameters: schema, workerId: "worker",
				prepare: (input) => ({ input, prompt: input.query, model: { provider: model.provider, id: model.id } }),
				format: (outcome) => ({ text: outcome.status === "succeeded" ? `Result: ${String(outcome.result)}` : "failed" }),
			},
		});
		try {
			await tool.execute("call", { query: "go" });
			await done.promise;
			const job = jobStore.listJobs("chat")[0]!;
			assert.equal(job.status, "done");
			assert.deepEqual(result(job).outcome, { id: job.plugin!.taskId, status: "succeeded", result: "acp-answer" });
			assert.equal(job.usage?.inputTokens, 77, "final ACP input usage must be persisted on the job");
			assert.equal(job.usage?.outputTokens, 22, "final ACP output usage must be persisted on the job");
			assert.equal(deliveries[0]?.content, "Result: acp-answer");
		} finally {
			active.abort(); await workers.dispose(); setAntigravityModels([]);
			rmSync(directory, { recursive: true, force: true });
		}
	});
});

describe("plugin job restart recovery", () => {
	it("restart uses the persisted generic outcome without replaying a pending formatter", async () => {
		const formatting = deferred<{ text: string }>();
		const h = harness({ format: () => formatting.promise });
		await h.tool.execute("call", { query: "input" }); h.update({ status: "succeeded", result: 0 }); await flush();
		const saved = h.job();
		assert.equal(saved.status, "done"); assert.deepEqual(saved.delivery, { kind: "result", status: "pending" });
		assert.match(result(saved).text, /completed successfully/);
		const restarted = memoryJobs();
		restarted.createJob({ kind: saved.kind, chatId: saved.chatId, toolCallId: saved.toolCallId, plugin: saved.plugin, input: saved.input });
		restarted.updateJob(saved.id, { status: saved.status, result: saved.result, delivery: saved.delivery });
		const notices: SteerMessage[] = []; const live = new Set<string>();
		await recoverPluginBackgroundJob(restarted.getJob(saved.id)!, {
			jobStore: restarted, sourceCurrent: () => true, deliver: async (steer) => { notices.push(steer); },
			registerAbort: (id) => { live.add(id); }, unregisterAbort: (id) => { live.delete(id); },
			readTask: () => { assert.fail("persisted generic result requires no task read"); },
		});
		assert.equal(notices.length, 1); assert.equal(notices[0]!.content, result(saved).text);
		assert.deepEqual(result(restarted.getJob(saved.id)!).outcome, { id: "task_1", status: "succeeded", result: 0 });
		assert.equal(live.size, 0);
		h.active.abort(); h.released.resolve(); await flush();
	});
	function orphan() {
		const h = harness();
		const job = h.jobStore.createJob({ kind: "plugin", chatId: "chat", toolCallId: "call", plugin: { pluginId: "disabled-plugin", toolName: "example", workerId: "worker", requestId: "request", input: { original: true } } });
		h.released.resolve();
		return { ...h, original: job };
	}
	it("re-delivers persisted presentation without reading task or calling plugin code", async () => {
		const h = orphan();
		const saved: PluginBackgroundResult = { pluginId: "disabled-plugin", toolName: "example", input: {}, text: "Saved presentation", data: { kept: true }, outcome: { id: "task", status: "succeeded", result: 0 } };
		h.jobStore.updateJob(h.original.id, { result: saved });
		await recoverPluginBackgroundJob(h.job(), { ...h.common, readTask: () => { throw new Error("must not read"); } });
		assert.deepEqual(h.deliveries[0], { ...buildSubagentSteer(h.job(), saved), timestamp: h.deliveries[0]!.timestamp });
		assert.equal(h.aborts.size, 0);
		assert.deepEqual(h.counts(), { prepareCalls: 0, starts: 0, formats: 0 });
	});
	it("does not write recovery linkage or result if canonical serialization revokes the source", async () => {
		const h = orphan();
		await recoverPluginBackgroundJob(h.original, { ...h.common, readTask: () => ({ id: "canonical", status: "succeeded", result: {
			toJSON() { h.revokeSource(); return "private recoverable outcome"; },
		} }) as PluginTaskRecord });
		assert.equal(h.job().status, "error");
		assert.equal(h.job().plugin?.taskId, undefined);
		assert.equal(h.job().result, undefined);
		assert.equal(h.job().delivery, undefined);
		assert.deepEqual(h.deliveries, []);
	});
	it("recovers terminal falsy task outcomes via requestId even without a taskId link", async () => {
		for (const value of [false, 0, null, ""]) {
			const h = orphan();
			await recoverPluginBackgroundJob(h.original, { ...h.common, readTask: (pluginId, taskId, requestId) => {
				assert.equal(pluginId, "disabled-plugin"); assert.equal(taskId, undefined); assert.equal(requestId, "request");
				return { id: "canonical", status: "succeeded", result: value } as PluginTaskRecord;
			} });
			assert.deepEqual(result(h.job()).outcome, { id: "canonical", status: "succeeded", result: value });
			assert.equal(h.job().plugin?.taskId, "canonical");
			assert.equal(h.deliveries.length, 1);
			assert.equal(h.aborts.size, 0);
		}
	});
	it("reports missing/unexpected unfinished tasks as pipeline failures without inventing outcomes", async () => {
		for (const status of [null, "queued", "running"] as const) {
			const h = orphan();
			await recoverPluginBackgroundJob(h.original, { ...h.common, readTask: () => status === null ? null : { id: "canonical", status } as PluginTaskRecord });
			assert.equal(h.job().result, undefined);
			assert.equal(h.job().status, "error");
			assert.deepEqual(h.counts(), { prepareCalls: 0, starts: 0, formats: 0 });
			assert.equal(h.deliveries.length, 1);
			assert.equal(h.deliveries[0]!.customType, "subagent-abort");
			assert.equal(h.deliveries[0]!.id, `steer_${h.original.id}`);
			assert.equal((h.deliveries[0]!.details as { aborted?: true }).aborted, undefined);
			assert.match((h.deliveries[0]!.details as { failure: string }).failure, /recovery failed/);
		}
	});
	it("preserves failed/cancelled canonical outcomes", async () => {
		for (const status of ["failed", "cancelled", "interrupted"] as const) {
			const h = orphan();
			const outcome: PluginTaskOutcome = { id: "canonical", status, error: { code: status === "failed" ? "timeout" : status, message: "Canonical error" } };
			await recoverPluginBackgroundJob(h.original, { ...h.common, readTask: () => outcome as PluginTaskRecord });
			assert.deepEqual(result(h.job()).outcome, outcome);
		}
	});
	it("reports unreadable canonical state honestly, never fabricating an interrupted result", async () => {
		const h = orphan();
		await recoverPluginBackgroundJob(h.original, { ...h.common, readTask: () => { throw new Error("corrupt task JSON"); } });
		assert.equal(h.job().result, undefined);
		assert.equal(h.job().status, "error");
		assert.match(h.job().error!, /corrupt task JSON/);
		assert.equal(h.deliveries.length, 1);
		assert.equal(h.deliveries[0]!.customType, "subagent-abort");
		assert.equal((h.deliveries[0]!.details as { aborted?: true }).aborted, undefined);
		assert.match(h.deliveries[0]!.content, /corrupt task JSON/);
		assert.equal(h.aborts.size, 0);
	});
});

describe("real worker/store terminal ownership", () => {
	for (const disable of ["activation-abort", "explicit-dispose"] as const) {
		it(`${disable} wakes the canonical waiter and delivers interrupted fallback`, async () => {
			const directory = mkdtempSync(join(tmpdir(), "lh-background-"));
			const h = harness(); const admission = deferred<void>(); let enabled = true; let formats = 0;
			const store = createPluginTaskRecordStore(join(directory, "tasks"));
			const workers = createPluginWorkerService({ store, signal: h.active.signal, engineFor: async () => { await admission.promise; throw new Error("No inference should run"); } });
			workers.register({ id: "worker", instructions: "Return a result", resultSchema: Type.Unknown() });
			const tool = createPluginBackgroundTool({ ...h.common, workers, pluginId: "example", context: { chatId: "chat", agent: "teacher", sessionKindId: "teach" as const }, signal: h.active.signal, isActive: () => enabled && !h.active.signal.aborted, definition: {
				name: "test", label: "test", description: "test", parameters: schema, workerId: "worker",
				prepare: (input) => ({ input, prompt: "Complete the task", model: { provider: "offline", id: "fake" }, maxTurns: 1 }),
				format: () => { formats++; throw new Error("Dead plugin formatter must not run"); },
			} });
			try {
				await tool.execute("call", { query: "input" });
				const taskId = h.job().plugin!.taskId!;
				enabled = false;
				if (disable === "activation-abort") h.active.abort(); else await workers.dispose();
				await flush();
				assert.equal(store.get(taskId)?.status, "interrupted");
				assert.equal(result(h.job()).outcome.status, "interrupted");
				assert.equal(formats, 0); assert.equal(h.deliveries.length, 1);
				assert.equal(h.aborts.has(h.job().id), false, "pending terminal delivery is not live computation");
				h.released.resolve(); await flush();
				assert.equal(h.aborts.size, 0);
			} finally { admission.resolve(); h.released.resolve(); await workers.dispose(); rmSync(directory, { recursive: true, force: true }); }
		});
	}
	it("terminal wait rejection reports storage poison honestly and releases ownership", async () => {
		const h = harness();
		// Suppress ephemeral terminal progress; a poisoned canonical waiter is
		// the only terminal signal and must not be turned into a fake failure task.
		const poison = deferred<never>();
		const workers: PluginWorkerService = {
			register: () => () => {},
			start: (definitionId, options) => ({ ...options, definitionId, version: 1, id: "task", status: "queued", createdAt: "now", updatedAt: "now", messages: [], turns: 0 }),
			list: () => [], get: () => ({ status: "running" } as PluginTaskRecord), subscribe: () => () => {},
			wait: () => poison.promise.then(() => { throw new Error("canonical storage poisoned"); }), cancel: () => {}, dispose: async () => {},
		};
		const tool = createPluginBackgroundTool({ ...h.common, workers, pluginId: "example", context: { chatId: "chat", agent: "teacher", sessionKindId: "teach" as const }, signal: h.active.signal, isActive: () => true, definition: {
			name: "test", label: "test", description: "test", parameters: schema, workerId: "worker",
			prepare: (input) => ({ input, prompt: "Complete the task", model: { provider: "offline", id: "fake" }, maxTurns: 1 }), format: () => { throw new Error("must not format"); },
		} });
		await tool.execute("call", { query: "input" }); poison.resolve(undefined as never); await flush();
		assert.equal(h.job().status, "error"); assert.equal(h.job().result, undefined);
		assert.match(h.job().error!, /storage poisoned/);
		assert.equal(h.deliveries[0]!.customType, "subagent-abort");
		assert.equal((h.deliveries[0]!.details as { aborted?: true }).aborted, undefined);
		h.released.resolve(); await flush(); assert.equal(h.aborts.size, 0);
	});
	it("disposal racing async author formatting cannot change accepted worker success", async () => {
		const directory = mkdtempSync(join(tmpdir(), "lh-background-")); const h = harness();
		const formatting = deferred<void>(); const releaseFormat = deferred<void>();
		const faux = createFauxCore({});
		faux.setResponses([fauxAssistantMessage([fauxToolCall("submit_result", { result: false })], { stopReason: "toolUse" })]);
		const store = createPluginTaskRecordStore(join(directory, "tasks"));
		const workers = createPluginWorkerService({ store, signal: h.active.signal, engineFor: () => ({ model: faux.getModel(), streamFn: faux.streamSimple }) });
		workers.register({ id: "worker", instructions: "Return a result", resultSchema: Type.Boolean() });
		const tool = createPluginBackgroundTool({ ...h.common, workers, pluginId: "example", context: { chatId: "chat", agent: "teacher", sessionKindId: "teach" as const }, signal: h.active.signal, isActive: () => !h.active.signal.aborted, definition: {
			name: "test", label: "test", description: "test", parameters: schema, workerId: "worker",
			prepare: (input) => ({ input, prompt: "Complete the task", model: { provider: "offline", id: "fake" }, maxTurns: 2 }),
			format: async () => { formatting.resolve(); await releaseFormat.promise; return { text: "Stale plugin presentation" }; },
		} });
		try {
			await tool.execute("call", { query: "input" }); await formatting.promise;
			h.active.abort(); releaseFormat.resolve(); await flush();
			assert.equal(store.get(h.job().plugin!.taskId!)?.status, "succeeded");
			assert.deepEqual(result(h.job()).outcome, { id: h.job().plugin!.taskId, status: "succeeded", result: false });
			assert.match(result(h.job()).text, /completed successfully/);
			assert.match(result(h.job()).formatError!, /disabled/);
			assert.equal(h.deliveries.length, 1);
			h.released.resolve(); await flush(); assert.equal(h.aborts.size, 0);
		} finally { releaseFormat.resolve(); h.released.resolve(); await workers.dispose(); rmSync(directory, { recursive: true, force: true }); }
	});
});

describe("shared native job integration regressions", () => {
	function setup() {
		const chat = chatStore.createChat("Test: plugin background delivery");
		const job = diskJobs.createJob({ kind: "plugin", chatId: chat.id, toolCallId: "call", plugin: { pluginId: "example", toolName: "example", workerId: "worker", requestId: "request", taskId: "task" } });
		const payload: PluginBackgroundResult = { pluginId: "example", toolName: "example", input: {}, text: "Real worker success", outcome: { id: "task", status: "succeeded", result: true } };
		diskJobs.updateJob(job.id, { result: payload, status: "done", activity: "finished", delivery: { kind: "result", status: "pending" } });
		return { chat, job, steer: buildSubagentSteer(job, payload), cleanup() {
			unregisterLiveAgent(chat.id); endTurn(chat.id);
			diskJobs.updateJob(job.id, { status: "error" });
			diskJobs.deleteJobsForChat(chat.id); chatStore.deleteChat(chat.id);
			setTurnRunner(async () => 200); setJobRespawn(() => {}); setPluginJobRecovery(async () => {});
		} };
	}
	function livePlugin(format: PluginBackgroundTool<typeof schema>["format"], complete = true) {
		const chat = chatStore.createChat("Test: live plugin computation");
		const directory = mkdtempSync(join(tmpdir(), "lh-background-delivery-"));
		const active = new AbortController(); const admission = deferred<void>();
		const faux = createFauxCore({});
		faux.setResponses([fauxAssistantMessage([fauxToolCall("submit_result", { result: false })], { stopReason: "toolUse" })]);
		const taskStore = createPluginTaskRecordStore(join(directory, "tasks"));
		const workers = createPluginWorkerService({ store: taskStore, signal: active.signal, engineFor: async () => {
			if (!complete) await admission.promise;
			return { model: faux.getModel(), streamFn: faux.streamSimple };
		} });
		workers.register({ id: "worker", instructions: "Return a result", resultSchema: Type.Boolean() });
		const tool = createPluginBackgroundTool({ pluginId: "example", context: { chatId: chat.id, agent: "teacher", sessionKindId: "teach" as const }, workers,
			signal: active.signal, isActive: () => !active.signal.aborted, jobStore: diskJobs, sourceCurrent: () => !!chatStore.getChat(chat.id),
			deliver: deliverJobResult, registerAbort: registerJobAbort, unregisterAbort: unregisterJobAbort,
			definition: { name: "test", label: "test", description: "test", parameters: schema, workerId: "worker",
				prepare: (input) => ({ input, prompt: "Return false", model: { provider: "offline", id: "fake" }, maxTurns: 2 }), format,
			},
		});
		return { chat, tool, taskStore, job: () => diskJobs.listJobs(chat.id)[0]!, async cleanup() {
			active.abort(); admission.resolve(); await workers.dispose(); await flush();
			for (const job of diskJobs.listJobs(chat.id)) unregisterJobAbort(job.id);
			unregisterLiveAgent(chat.id); endTurn(chat.id);
			diskJobs.deleteJobsForChat(chat.id); chatStore.deleteChat(chat.id);
			rmSync(directory, { recursive: true, force: true }); setTurnRunner(async () => 200);
		} };
	}
	it("registerLiveAgent cannot deliver a live plugin's generic fallback before its formatter", async () => {
		const entered = deferred<void>(); const formatted = deferred<{ text: string }>();
		const h = livePlugin(() => { entered.resolve(); return formatted.promise; }); const handed: SteerMessage[] = [];
		try {
			await h.tool.execute("call", { query: "input" }); await entered.promise;
			assert.equal(h.job().status, "done"); assert.equal(isJobLive(h.job().id), true, "formatter owns preparation only");
			assert.match(result(h.job()).text, /completed successfully/);
			assert.equal(beginTurn(h.chat.id), true);
			registerLiveAgent(h.chat.id, { steer: (steer: SteerMessage) => handed.push(steer) } as never);
			assert.equal(handed.length, 0);
			assert.deepEqual(abortJob(h.job().id), { ok: false, reason: "not_running" });
			formatted.resolve({ text: "Author presentation ready" }); await flush();
			assert.equal(handed.length, 1); assert.equal(handed[0]!.content, "Author presentation ready");
			assert.equal(isJobLive(h.job().id), false, "session delivery holds no worker resources");
			assert.equal(h.job().delivery?.status, "pending");
			chatStore.saveMessages(h.chat.id, [handed[0]!]); noteSteersDurable(h.chat.id, [handed[0]!]);
			assert.equal(h.job().delivery?.status, "delivered"); assert.equal(h.job().status, "done");
		} finally { formatted.resolve({ text: "cleanup" }); await h.cleanup(); }
	});
	it("synchronous cancellation callbacks cannot replace the durable learner-abort obligation", async () => {
		const h = livePlugin(() => { assert.fail("cancelled task must not call the formatter"); }, false);
		const handed: SteerMessage[] = [];
		try {
			assert.equal(beginTurn(h.chat.id), true);
			registerLiveAgent(h.chat.id, { steer: (steer: SteerMessage) => handed.push(steer) } as never);
			await h.tool.execute("call", { query: "input" });
			assert.deepEqual(abortJob(h.job().id), { ok: true }); await flush();
			assert.equal(h.taskStore.get(h.job().plugin!.taskId!)?.status, "cancelled");
			assert.deepEqual(h.job().delivery, { kind: "abort", status: "pending" });
			assert.equal(h.job().error, "Aborted by learner"); assert.equal(handed.length, 1);
			assert.equal(handed[0]!.customType, "subagent-abort");
			assert.equal((handed[0]!.details as { aborted?: true }).aborted, true);
			assert.equal((handed[0]!.details as { failure?: string }).failure, undefined);
			chatStore.saveMessages(h.chat.id, [handed[0]!]); noteSteersDurable(h.chat.id, [handed[0]!]);
			assert.deepEqual(h.job().delivery, { kind: "abort", status: "delivered" });
		} finally { await h.cleanup(); }
	});
	it("durable pipeline-failure notices restore without learner cancellation or a fabricated outcome", () => {
		const h = setup(); const handed: SteerMessage[] = []; const failure = "Canonical task JSON is unreadable";
		try {
			diskJobs.updateJob(h.job.id, { status: "error", result: undefined, error: failure, delivery: { kind: "failure", status: "pending" } });
			assert.equal(beginTurn(h.chat.id), true);
			registerLiveAgent(h.chat.id, { steer: (steer: SteerMessage) => handed.push(steer) } as never);
			assert.equal(handed.length, 1); assert.equal(handed[0]!.id, `steer_${h.job.id}`);
			assert.equal(handed[0]!.customType, "subagent-abort");
			assert.equal((handed[0]!.details as { aborted?: true }).aborted, undefined);
			assert.equal((handed[0]!.details as { failure: string }).failure, failure);
			chatStore.saveMessages(h.chat.id, handed); noteSteersDurable(h.chat.id, handed);
			assert.equal(diskJobs.getJob(h.job.id)?.delivery?.status, "delivered");
			assert.equal(diskJobs.getJob(h.job.id)?.status, "error");
			assert.equal(diskJobs.getJob(h.job.id)?.error, failure);
			assert.equal(diskJobs.getJob(h.job.id)?.result, undefined);
		} finally { h.cleanup(); }
	});
	it("core runner ignores plugin tasks entirely", async () => {
		const jobStore = memoryJobs();
		const job = jobStore.createJob({ kind: "plugin", chatId: "chat", toolCallId: "call" });
		const runner = createJobRunner({ jobStore, chatStore, deliver: async () => { assert.fail("no delivery"); }, engineFor: () => { assert.fail("no builtin engine resolution"); } });
		await runner.runJob(job.id);
		assert.equal(jobStore.getJob(job.id)?.status, "running");
	});
	it("dedupes result/abort ids already handed to a live native run", async () => {
		const h = setup();
		const handed: SteerMessage[] = [];
		try {
			assert.equal(beginTurn(h.chat.id), true);
			registerLiveAgent(h.chat.id, { steer: (steer: SteerMessage) => handed.push(steer) } as never);
			const delivery = deliverJobResult(h.steer);
			assert.equal(deliverJobResult(h.steer), delivery, "duplicates share original delivery ownership");
			assert.equal(handed.length, 1);
			assert.deepEqual(abortJob(h.job.id), { ok: false, reason: "not_running" });
			assert.equal(handed.length, 1, "abort must not hand a contradictory same-id marker to pi");
			assert.equal(handed[0]!.customType, "subagent-steer");
			unregisterLiveAgent(h.chat.id); settleSteers(h.chat.id, [h.steer]);
			await delivery;
			assert.equal((diskJobs.getJob(h.job.id)!.result as PluginBackgroundResult).outcome.status, "succeeded");
		} finally { h.cleanup(); }
	});
	it("END refuses completed computation and leaves the pending result intact", async () => {
		const h = setup(); let markers: SteerMessage[] = [];
		try {
			assert.equal(beginTurn(h.chat.id), true);
			setTurnRunner(async (_chatId, input) => { assert.equal(input.type, "steers"); if (input.type === "steers") markers = input.steers as SteerMessage[]; return 200; });
			const old = deliverJobResult(h.steer);
			assert.deepEqual(abortJob(h.job.id), { ok: false, reason: "not_running" });
			endTurn(h.chat.id); await old;
			assert.equal(markers.length, 1);
			assert.equal(markers[0]!.customType, "subagent-steer");
			assert.equal(diskJobs.getJob(h.job.id)?.status, "done");
			assert.equal(diskJobs.getJob(h.job.id)?.delivery?.status, "delivered");
		} finally { h.cleanup(); }
	});
	it("dedupes abort against dequeued in-flight wake cargo", async () => {
		const h = setup(); const entered = deferred<void>(); const release = deferred<number>(); let calls = 0;
		try {
			setTurnRunner(async (_chatId, input) => { calls++; assert.equal(input.type, "steers"); entered.resolve(); return release.promise; });
			const delivery = deliverJobResult(h.steer);
			await entered.promise;
			assert.deepEqual(abortJob(h.job.id), { ok: false, reason: "not_running" });
			assert.equal(deliverJobResult(buildAbortSteer(h.job)), delivery);
			release.resolve(200); await delivery;
			assert.equal(calls, 1);
			assert.equal((diskJobs.getJob(h.job.id)!.result as PluginBackgroundResult).outcome.status, "succeeded");
		} finally { release.resolve(200); h.cleanup(); }
	});
	it("recovery sweep routes plugin jobs only through safe recovery, never the builtin respawn", async () => {
		const h = setup(); let recovered = 0; let respawned = 0;
		try {
			diskJobs.updateJob(h.job.id, { result: undefined, status: "running", delivery: undefined });
			setJobRespawn(() => { respawned++; });
			setPluginJobRecovery(async (job) => { if (job.id === h.job.id) recovered++; });
			const global = globalThis as { __lhWakePipeline?: { lastSweepAt: number } };
			if (global.__lhWakePipeline) global.__lhWakePipeline.lastSweepAt = 0;
			recoverStaleJobs();
			assert.equal(recovered, 1); assert.equal(respawned, 0);
		} finally { h.cleanup(); }
	});
});
