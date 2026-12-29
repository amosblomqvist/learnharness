import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { Type } from "typebox";
import type { JobRecord } from "../src/core/contracts/jobs.ts";
import type { PluginBackendContext } from "../src/core/plugins.ts";
import type { PluginBackgroundResult } from "../src/core/plugin-workers.ts";

// The restart probe uses this same host composition in a fresh process, with
// only the parent fixture's persisted data (not its registrations or queues).
const restarting = process.argv[2] === "--recover-pi-bridge";
const root = restarting ? process.env.LH_DATA_DIR! : fs.mkdtempSync(path.join(tmpdir(), "lh-pi-bridge-"));
const pluginId = "kinds-fixture";
const pluginDirectory = path.join(root, "plugins", pluginId);
if (!restarting) {
	fs.mkdirSync(path.join(root, "home"));
	fs.writeFileSync(path.join(root, "auth.json"), "{}");
	fs.cpSync(path.join(import.meta.dirname, "fixtures/session-kinds-plugin"), path.join(pluginDirectory, "dist"), { recursive: true });
	process.env.HOME = path.join(root, "home");
	process.env.LH_DATA_DIR = root;
	process.env.LH_AUTH_FILE = path.join(root, "auth.json");
}
process.env.OPENROUTER_API_KEY = "offline-pi-bridge-fixture";
const model = { provider: "openrouter", id: "z-ai/glm-5.3-flash" };
const toolName = "background_pi_bridge";
const workerId = "pi-bridge-worker";
const formatted = "Fixture formatted Pi worker presentation";
const reply = "Fixture foreground Pi reply";
const originalFetch = globalThis.fetch;
const requests: string[] = [];
const workers = new Map<string, () => Promise<void>>();
const foreground = new Map<string, () => { name: string; args: unknown } | undefined>();
globalThis.fetch = async (input, init) => {
	const request = new Request(input, init);
	assert.equal(request.url, "https://openrouter.ai/api/v1/chat/completions");
	const body = await request.json() as { messages: { role: string; content: string | { text?: string }[] }[] };
	const prompts = body.messages.filter(message => message.role === "user").map(({ content }) =>
		typeof content === "string" ? content : content.map(part => part.text ?? "").join(""));
	// The bridge may present a steer as a later user-role message. Route
	// the fake transport by the latest enrolled foreground or worker input.
	const prompt = prompts.findLast(text => foreground.has(text) || workers.has(text)) ?? prompts.at(-1)!;
	requests.push(prompt);
	const tutor = foreground.get(prompt);
	const worker = workers.get(prompt);
	assert.ok(tutor || worker, "only registered fixture requests may reach the Pi transport");
	await worker?.();
	const tool = tutor ? tutor() : { name: "submit_result", args: { result: `worker outcome: ${prompt}` } };
	const delta = tool ? { tool_calls: [{ index: 0, id: `call_${tool.name}`, type: "function", function: { name: tool.name, arguments: JSON.stringify(tool.args) } }] } : { content: reply };
	const chunk = { id: "offline", object: "chat.completion.chunk", created: 1, model: model.id };
	const events = [
		{ ...chunk, choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: null }] },
		{ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: tool ? "tool_calls" : "stop" }], usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 } },
	];
	return new Response(`${events.map(value => `data: ${JSON.stringify(value)}\n\n`).join("")}data: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
};

const { stores: { chatStore, jobStore } } = await import("../src/server/stores.ts");
const { getPluginHost } = await import("../src/server/plugins.ts");
const { createPluginTaskRecordStore } = await import("../src/store/plugin-task-records.ts");
const { handleChatInput } = await import("../src/server/chat-handler.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { reserveChatDeletion } = await import("../src/server/chat-deletion-reservation.ts");
const { DELETE: deleteChat } = await import("../app/api/chats/[id]/route.ts");
const { discardChatDeliveries, noteSteersDurable, recoverStaleJobs, setTurnRunner } = await import("../src/server/jobs.ts");
const { isJobLive } = await import("../src/agent/subagents/aborts.ts");
const { subscribe } = await import("../src/core/events.ts");
const { pluginWorkerActivities } = await import("../src/server/plugin-worker-activity.ts");
const host = await getPluginHost();
await host.setCommunityEnabled(true);
await host.setEnabled(pluginId, true);
const backend = await host.call(pluginId, "context") as PluginBackendContext;
const diskTasks = createPluginTaskRecordStore(path.join(pluginDirectory, "data", "tasks"));

function recordWakes() {
	const wakes: string[] = [];
	setTurnRunner(async (chatId, input) => {
		wakes.push(chatId);
		assert.equal(input.type, "steers");
		const messages = [...chatStore.getChat(chatId)!.messages, ...input.steers];
		chatStore.saveMessages(chatId, messages);
		noteSteersDurable(chatId, messages);
		return 200;
	});
	return wakes;
}
async function until(predicate: () => boolean, why: string) {
	const end = Date.now() + 4_000;
	while (!predicate() && Date.now() < end) await delay(10);
	assert.ok(predicate(), why);
}
function watchJob(job: JobRecord) {
	const writes: JobRecord[] = [];
	const off = subscribe(event => {
		if (event.type === "jobs-changed" && event.chatId === job.chatId) {
			const saved = jobStore.getJob(job.id);
			if (saved) writes.push(saved);
		}
	});
	return { writes, off };
}
function noContent(job: JobRecord, allowedUsage?: JobRecord["usage"]) {
	assert.deepEqual({ result: job.result, error: job.error, delivery: job.delivery, usage: job.usage },
		{ result: undefined, error: undefined, delivery: undefined, usage: allowedUsage });
	assert.doesNotMatch(job.activity, /tool: submit_result|result accepted/, "do not mirror worker activity after the cutoff");
}
const existingTerminal = (job: JobRecord) => job.status === "done" || job.status === "error";
const receipt = (job: JobRecord) => chatStore.getChat(job.chatId)?.messages.find(message => message.id === `steer_${job.id}`);
const kind = (id: string) => ({ id, record: "graph", label: "Pi worker lesson", prompts: { prober: "p", teacher: "t" } });
function boundChat(id: string) {
	const chat = chatStore.createChat("Pi worker fixture", `${pluginId}:${id}`, { shape: "teaching", recordKindId: "graph" });
	chatStore.saveSettings(chat.id, { model });
	return chat.id;
}
function cleanChat(chatId: string) {
	discardChatDeliveries(chatId);
	jobStore.deleteJobsForChat(chatId);
	chatStore.deleteChat(chatId);
}

function bridgeFixture(prompt: string, hold: "prepare" | "worker" | "format", workerInput: (input: { query: string }) => unknown = input => input) {
	let entered = false, formattedReturned = false;
	const release = Promise.withResolvers<void>();
	const barrier = async (phase: typeof hold) => {
		if (hold === phase) { entered = true; await release.promise; }
	};
	workers.set(prompt, () => barrier("worker"));
	let prepareCalls = 0, formatCalls = 0;
	const off = backend.registerTools({ agents: ["prober"], create: context => [backend.createBackgroundTool(context, {
		name: toolName, label: "Pi bridge fixture", description: "Dispatch a fixture worker", workerId,
		parameters: Type.Object({ query: Type.String() }),
		prepare: async input => { prepareCalls++; await barrier("prepare"); return { input: workerInput(input), model, prompt: input.query, maxTurns: 1 }; },
		format: async () => { formatCalls++; await barrier("format"); formattedReturned = true; return { text: formatted, data: { fixture: true } }; },
	})] });
	return {
		waitUntilHeld: () => until(() => entered, `the real Pi bridge reaches the ${hold} barrier`),
		waitForFormatterReturn: () => until(() => formattedReturned, "the plugin returned its late format"),
		release: release.resolve, prepareCalls: () => prepareCalls, formatCalls: () => formatCalls,
		close: () => { off(); workers.delete(prompt); },
	};
}
async function startForeground(chatId: string, prompt: string, text = `Run the Pi fixture worker: ${prompt}`) {
	let sends = 0;
	foreground.set(text, () => ++sends === 1 ? { name: toolName, args: { query: prompt } } : undefined);
	try {
		const response = await handleChatInput(chatId, { type: "text", text });
		assert.equal(response.status, 200, await response.clone().text());
		const run = runningTurn(chatId);
		assert.ok(run, "the admitted foreground turn owns the real Pi loop");
		return { run, wire: new Response(run.subscribe()).text().finally(() => foreground.delete(text)), sends: () => sends };
	} catch (error) { foreground.delete(text); throw error; }
}
function finishedForeground(chatId: string, wire: string, learnerMessages = 1) {
	assert.equal(runningTurn(chatId), undefined);
	assert.match(wire, /data: \[DONE\]/);
	assert.doesNotMatch(wire, /"stopReason":"aborted"/);
	const saved = chatStore.getChat(chatId)!;
	assert.equal(saved.messages.filter(message => message.role === "user").length, learnerMessages, "the foreground turn was neither split nor rolled back");
	const result = saved.messages.findLast(message => message.role === "toolResult" && message.toolName === toolName);
	assert.ok(result?.role === "toolResult", "the original foreground callback settled");
	return result;
}

const restartModes = ["revoked", "compatible", "lawfully-saved", "native"] as const;
type RestartMode = (typeof restartModes)[number];

if (restarting) {
	const ids = JSON.parse(process.argv[3]!) as Record<RestartMode, string>;
	assert.equal(host.resolveSessionKind(`${pluginId}:revoked-restart`).status, "unavailable");
	assert.equal(host.resolveSessionKind(`${pluginId}:graph-lesson`).status, "available");
	const before = Object.fromEntries(restartModes.map(mode => [mode, jobStore.getJob(ids[mode])!])) as Record<RestartMode, JobRecord>;
	const wakes = recordWakes();
	const traces = restartModes.map(mode => watchJob(before[mode]));
	try {
		recoverStaleJobs();
		await until(() => restartModes.every(mode => {
			const job = jobStore.getJob(ids[mode])!;
			return existingTerminal(job) && job.delivery?.status !== "pending" && !isJobLive(job.id);
		}), "cold host recovery must settle every existing job");
		assert.deepEqual(requests, [], "recovery cannot respawn a worker");
		assert.deepEqual(wakes, [before.native.chatId], "only the native recovery can wake a chat");
		for (const mode of ["revoked", "compatible"] as const) {
			const job = jobStore.getJob(ids[mode])!;
			for (const write of traces[restartModes.indexOf(mode)]!.writes) noContent(write);
			noContent(job);
			assert.equal(receipt(job), undefined);
			assert.equal(diskTasks.get(job.plugin!.taskId!)?.result, `restart outcome: ${mode}`);
		}
		const saved = jobStore.getJob(ids["lawfully-saved"])!;
		assert.equal(JSON.stringify(saved.result), JSON.stringify(before["lawfully-saved"].result));
		assert.equal(saved.status, before["lawfully-saved"].status);
		assert.equal(saved.delivery, undefined);
		assert.equal(receipt(saved), undefined);
		const native = jobStore.getJob(ids.native)!;
		assert.deepEqual((native.result as PluginBackgroundResult).outcome, { id: native.plugin!.taskId, status: "succeeded", result: "restart outcome: native" });
		assert.deepEqual(native.delivery, { kind: "result", status: "delivered" });
		assert.match(receipt(native)?.content as string, /restart outcome: native/);
	} finally { for (const trace of traces) trace.off(); await host.dispose(); }
} else {
	backend.workers.register({ id: workerId, instructions: "Submit the fixture result.", resultSchema: Type.String() });
	after(async () => { await host.dispose(); globalThis.fetch = originalFetch; fs.rmSync(root, { recursive: true, force: true }); });

	for (const mode of ["current", "revoked", "reserved"] as const) test(`Pi foreground background-tool admission after prepare: ${mode}`, { timeout: 8_000 }, async () => {
		const definition = kind(`pi-prepare-${mode}`);
		const off = backend.registerSessionKind(definition);
		const chatId = boundChat(definition.id);
		const prompt = `prepare case: ${mode}`;
		const fixture = bridgeFixture(prompt, "prepare");
		const wakes = recordWakes();
		const accepted = backend.workers.list().length;
		let replacement: (() => void) | undefined;
		let reservation: ReturnType<typeof reserveChatDeletion>;
		let turn: Awaited<ReturnType<typeof startForeground>> | undefined;
		try {
			turn = await startForeground(chatId, prompt);
			await fixture.waitUntilHeld();
			assert.equal(backend.workers.list().length, accepted);
			assert.deepEqual(jobStore.listJobs(chatId), []);
			if (mode === "revoked") { off(); replacement = backend.registerSessionKind(definition); }
			if (mode === "reserved") { reservation = reserveChatDeletion([chatId]); assert.ok(reservation); }
			assert.equal(runningTurn(chatId), turn.run, "a worker cutoff does not cancel the foreground turn");
			fixture.release();
			const wire = await turn.wire;
			const result = finishedForeground(chatId, wire);
			if (mode === "revoked") assert.equal(turn.sends(), 1, "the independent exact-kind Pi request fence still owns a later send");
			else assert.match(wire, new RegExp(reply));
			if (mode === "current") {
				assert.equal(result.isError, false);
				const [job] = jobStore.listJobs(chatId);
				assert.ok(job?.plugin?.taskId);
				assert.match(JSON.stringify(result.content), /Dispatched/);
				assert.equal(backend.workers.list().length, accepted + 1);
				assert.equal((await backend.workers.wait(job.plugin.taskId)).status, "succeeded");
				await until(() => jobStore.getJob(job.id)?.delivery?.status === "delivered", "the unrevoked chat still receives its worker result");
				assert.equal(receipt(job)?.content, formatted);
			} else {
				assert.equal(result.isError, true, "Pi must receive the existing tool failure rather than a dispatch ack");
				assert.match(JSON.stringify(result.content), /aborted/i);
				assert.equal(backend.workers.list().length, accepted, "revoked acceptance created no plugin task");
				assert.deepEqual(jobStore.listJobs(chatId), [], "revoked acceptance created no linked Job");
				assert.ok(!requests.includes(prompt));
				assert.equal(fixture.formatCalls(), 0);
				assert.deepEqual(wakes, []);
			}
		} finally {
			fixture.release(); await turn?.wire;
			for (const job of jobStore.listJobs(chatId)) await until(() => !isJobLive(job.id), "fixture worker settled before cleanup");
			fixture.close(); reservation?.release(); off(); replacement?.(); cleanChat(chatId);
		}
	});

	test("same-ID Pi retry under a replacement cannot link a worker orphaned during synchronous acceptance", { timeout: 8_000 }, async () => {
		const definition = kind("pi-orphaned-acceptance");
		const off = backend.registerSessionKind(definition);
		const chatId = boundChat(definition.id);
		const prompt = "Pi orphaned acceptance";
		const fixture = bridgeFixture(prompt, "worker");
		const wakes = recordWakes();
		const known = new Set(backend.workers.list().map(task => task.id));
		let taskId: string | undefined;
		let replacement: (() => void) | undefined;
		const unsubscribe = subscribe(event => {
			if (event.type !== "activity-changed" || taskId) return;
			const queued = pluginWorkerActivities().find(row => row.pluginId === pluginId && row.definitionId === workerId && row.status === "queued" && !known.has(row.taskId));
			if (!queued) return;
			taskId = queued.taskId;
			off();
			replacement = backend.registerSessionKind(definition);
		});
		let turn: Awaited<ReturnType<typeof startForeground>> | undefined;
		try {
			turn = await startForeground(chatId, prompt);
			const refused = finishedForeground(chatId, await turn.wire);
			assert.equal(refused.isError, true);
			assert.match(JSON.stringify(refused.content), /aborted/i);
			assert.ok(taskId && replacement, "the synchronous queued notification revoked the accepting generation");
			assert.deepEqual(jobStore.listJobs(chatId), []);
			await fixture.waitUntilHeld();
			assert.equal(diskTasks.get(taskId)?.status, "running");
			fixture.release();
			assert.deepEqual(await backend.workers.wait(taskId), { id: taskId, status: "succeeded", result: `worker outcome: ${prompt}` });

			// The faux transport returns the same raw call ID for this tool.
			// Pi's transcript uniquifier only changes the saved/wire ID, not
			// the raw value the adapter uses to look up worker acceptance.
			turn = await startForeground(chatId, prompt, "Retry the Pi fixture tool under the replacement");
			const retryWire = await turn.wire;
			const retried = finishedForeground(chatId, retryWire, 2);
			assert.equal(retried.toolCallId, `${refused.toolCallId}~2`);
			assert.match(retryWire, new RegExp(reply), "the replacement foreground turn continues after the tool response");
			await until(() => jobStore.listJobs(chatId).every(job => !isJobLive(job.id) && job.delivery?.status !== "pending"), "retry linkage and any wake must settle");
			assert.equal(fixture.prepareCalls(), 1);
			assert.deepEqual(backend.workers.list().filter(task => !known.has(task.id)).map(task => task.id), [taskId]);
			assert.deepEqual({ rejected: retried.isError, jobs: jobStore.listJobs(chatId).map(job => ({ result: job.result, delivery: job.delivery })), formats: fixture.formatCalls(), wakes },
				{ rejected: true, jobs: [], formats: 0, wakes: [] });
			assert.match(JSON.stringify(retried.content), /aborted/i);
			assert.doesNotMatch(JSON.stringify(chatStore.getChat(chatId)?.messages), new RegExp(formatted));
		} finally {
			fixture.release(); await turn?.wire;
			for (const job of jobStore.listJobs(chatId)) await until(() => !isJobLive(job.id), "fixture worker settled before cleanup");
			unsubscribe(); fixture.close(); off(); replacement?.(); cleanChat(chatId);
		}
	});

	test("Pi Job input accessor cannot serialize a new linked Job after revoking the source", { timeout: 8_000 }, async () => {
		const definition = kind("pi-job-input-accessor");
		const off = backend.registerSessionKind(definition);
		const chatId = boundChat(definition.id);
		const prompt = "Pi Job input accessor";
		let revoked = false;
		const fixture = bridgeFixture(prompt, "worker", input => {
			Object.defineProperty(input, "derived", { enumerable: true, get() {
				if (!revoked) { revoked = true; off(); }
				return "author-owned input";
			} });
			return null; // Prepared worker options do not contain this accessor.
		});
		const wakes = recordWakes();
		const known = new Set(backend.workers.list().map(task => task.id));
		const writes: JobRecord[] = [];
		const unsubscribe = subscribe(event => {
			if (event.type === "jobs-changed" && event.chatId === chatId) writes.push(...jobStore.listJobs(chatId));
		});
		let turn: Awaited<ReturnType<typeof startForeground>> | undefined;
		try {
			turn = await startForeground(chatId, prompt);
			const result = finishedForeground(chatId, await turn.wire);
			assert.ok(revoked, "the actual Pi tool input retained the author-owned accessor until the bridge read it");
			assert.equal(result.isError, true);
			assert.match(JSON.stringify(result.content), /aborted/i);
			fixture.release();
			for (const task of backend.workers.list().filter(task => !known.has(task.id))) {
				assert.equal((await backend.workers.wait(task.id)).status, "succeeded", "any already-accepted task may finish privately");
			}
			await until(() => jobStore.listJobs(chatId).every(job => !isJobLive(job.id)), "the bridge has settled");
			assert.deepEqual({ writes, jobs: jobStore.listJobs(chatId), formats: fixture.formatCalls(), wakes }, { writes: [], jobs: [], formats: 0, wakes: [] });
		} finally {
			fixture.release(); await turn?.wire;
			for (const job of jobStore.listJobs(chatId)) await until(() => !isJobLive(job.id), "fixture worker settled before cleanup");
			unsubscribe(); fixture.close(); off(); cleanChat(chatId);
		}
	});

	test("a detached Pi worker survives revocation without mirroring its progress or outcome to its Job", { timeout: 8_000 }, async () => {
		const definition = kind("pi-detached");
		const off = backend.registerSessionKind(definition);
		const chatId = boundChat(definition.id);
		const prompt = "accepted and then revoked";
		const fixture = bridgeFixture(prompt, "worker");
		const wakes = recordWakes();
		let unrelatedEntered = false;
		const unrelatedRelease = Promise.withResolvers<void>();
		const unrelated = "unrelated standalone worker";
		workers.set(unrelated, async () => { unrelatedEntered = true; await unrelatedRelease.promise; });
		const other = backend.workers.start(workerId, { requestId: "unrelated-pi-bridge", purpose: "user", input: null, prompt: unrelated, model, maxTurns: 1 });
		let turn: Awaited<ReturnType<typeof startForeground>> | undefined;
		let trace: ReturnType<typeof watchJob> | undefined;
		try {
			turn = await startForeground(chatId, prompt);
			await Promise.all([fixture.waitUntilHeld(), until(() => unrelatedEntered, "the unrelated worker reached transport")]);
			assert.equal(finishedForeground(chatId, await turn.wire).isError, false);
			const [job] = jobStore.listJobs(chatId);
			assert.ok(job?.plugin?.taskId);
			const taskId = job.plugin.taskId;
			assert.equal(diskTasks.get(taskId)?.status, "running");
			const deletion = await deleteChat(new Request(`http://fixture/api/chats/${chatId}?mode=preserve`, { method: "DELETE" }), { params: Promise.resolve({ id: chatId }) });
			assert.equal(deletion.status, 409);
			const blocker = await deletion.json();
			assert.equal(blocker.code, "jobs_running");
			assert.deepEqual(blocker.jobIds, [job.id]);
			assert.equal(diskTasks.get(taskId)?.status, "running", "C2 did not cancel its blocker");
			trace = watchJob(job);
			off();
			fixture.release(); unrelatedRelease.resolve();
			assert.deepEqual(await backend.workers.wait(taskId), { id: taskId, status: "succeeded", result: `worker outcome: ${prompt}` });
			assert.equal(diskTasks.get(taskId)?.result, `worker outcome: ${prompt}`);
			assert.ok(diskTasks.get(taskId)?.usage?.steps, "the private worker actually accrued post-cutoff usage");
			assert.deepEqual(await backend.workers.wait(other.id), { id: other.id, status: "succeeded", result: `worker outcome: ${unrelated}` });
			await until(() => !isJobLive(job.id), "the linked bridge stops observing the task");
			const saved = jobStore.getJob(job.id)!;
			assert.ok(existingTerminal(saved));
			for (const write of trace.writes) noContent(write, job.usage);
			noContent(saved, job.usage);
			assert.equal(fixture.formatCalls(), 0, "revocation before settlement must skip the formatter");
			assert.deepEqual(wakes, []);
			assert.equal(receipt(job), undefined);
		} finally {
			fixture.release(); unrelatedRelease.resolve(); await turn?.wire; await backend.workers.wait(other.id);
			for (const job of jobStore.listJobs(chatId)) await until(() => !isJobLive(job.id), "fixture worker settled before cleanup");
			trace?.off(); fixture.close(); workers.delete(unrelated); off(); cleanChat(chatId);
		}
	});

	test("Pi revocation during formatting preserves the committed generic outcome but drops pending delivery", { timeout: 8_000 }, async () => {
		const definition = kind("pi-formatting");
		const off = backend.registerSessionKind(definition);
		const chatId = boundChat(definition.id);
		const fixture = bridgeFixture("revoked during Pi format", "format");
		const wakes = recordWakes();
		let turn: Awaited<ReturnType<typeof startForeground>> | undefined;
		let trace: ReturnType<typeof watchJob> | undefined;
		try {
			turn = await startForeground(chatId, "revoked during Pi format");
			await fixture.waitUntilHeld();
			assert.equal(finishedForeground(chatId, await turn.wire).isError, false);
			const [generic] = jobStore.listJobs(chatId);
			assert.ok(generic?.result);
			assert.equal(generic.status, "done");
			assert.match((generic.result as PluginBackgroundResult).text, /completed successfully/);
			assert.deepEqual(generic.delivery, { kind: "result", status: "pending" });
			const bytes = JSON.stringify(generic.result);
			trace = watchJob(generic);
			off();
			fixture.release();
			await fixture.waitForFormatterReturn();
			await until(() => !isJobLive(generic.id), "revoked formatting must settle");
			const saved = jobStore.getJob(generic.id)!;
			for (const write of [...trace.writes, saved]) {
				assert.equal(JSON.stringify(write.result), bytes, "a late formatter must not overwrite the lawful generic result");
				assert.deepEqual({ status: write.status, error: write.error, activity: write.activity, usage: write.usage },
					{ status: generic.status, error: generic.error, activity: generic.activity, usage: generic.usage });
			}
			assert.equal(saved.delivery, undefined);
			assert.equal(fixture.formatCalls(), 1);
			assert.deepEqual(wakes, []);
			assert.equal(receipt(saved), undefined);
		} finally {
			fixture.release(); await turn?.wire;
			for (const job of jobStore.listJobs(chatId)) await until(() => !isJobLive(job.id), "fixture formatter settled before cleanup");
			trace?.off(); fixture.close(); off(); cleanChat(chatId);
		}
	});

	test("cold Pi worker recovery fails closed for both revoked and compatible bound chats", { timeout: 15_000 }, async () => {
		const definition = kind("revoked-restart");
		const off = backend.registerSessionKind(definition);
		const chats = {
			revoked: boundChat(definition.id), compatible: boundChat("graph-lesson"),
			"lawfully-saved": boundChat(definition.id), native: chatStore.createChat("Native Pi restart control").id,
		};
		try {
			const ids = Object.fromEntries(restartModes.map(mode => {
				const taskId = `restart_${mode}`;
				const requestId = `request_${mode}`;
				const now = new Date().toISOString();
				const outcome = `restart outcome: ${mode}`;
				// Crash images: terminal worker on disk, with either a running
				// linked Job or a lawful result whose delivery was still pending.
				diskTasks.save({ id: taskId, requestId, version: 1, definitionId: workerId, prompt: "Fixture", input: null, model, purpose: "background",
					createdAt: now, updatedAt: now, completedAt: now, status: "succeeded", turns: 1, result: outcome, messages: [{ role: "user", content: "Fixture", timestamp: 1 }] });
				const job = jobStore.createJob({ chatId: chats[mode], kind: "plugin", toolCallId: requestId,
					plugin: { pluginId, requestId, taskId, workerId, toolName, input: null } });
				if (mode === "lawfully-saved") {
					const result: PluginBackgroundResult = { pluginId, toolName, input: null, text: "Previously committed generic result", outcome: { id: taskId, status: "succeeded", result: outcome } };
					jobStore.updateJob(job.id, { status: "done", activity: "finished", result, delivery: { kind: "result", status: "pending" } });
				}
				return [mode, job.id];
			}));
			off();
			await promisify(execFile)(process.execPath, ["--import", "tsx", import.meta.filename, "--recover-pi-bridge", JSON.stringify(ids)], {
				env: { NODE_ENV: "test", PATH: process.env.PATH, HOME: process.env.HOME, LH_DATA_DIR: root, LH_AUTH_FILE: process.env.LH_AUTH_FILE }, timeout: 10_000,
			});
		} finally {
			off();
			for (const chatId of Object.values(chats)) cleanChat(chatId);
		}
	});
}
