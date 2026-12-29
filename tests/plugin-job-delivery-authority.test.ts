import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Type } from "typebox";
import type { JobRecord } from "../src/core/contracts/jobs.ts";
import type { PluginBackendContext } from "../src/core/plugins.ts";
import type { PluginBackgroundResult } from "../src/core/plugin-workers.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-plugin-job-authority-"));
const data = path.join(root, "data");
process.env.LH_DATA_DIR = data;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
process.env.OPENROUTER_API_KEY = "offline-presence-only";
const pluginId = "kinds-fixture";
const plugin = path.join(data, "plugins", pluginId);
fs.cpSync("tests/fixtures/session-kinds-plugin", path.join(plugin, "dist"), { recursive: true });

// Real host background-tool composition and worker, with a network-free Pi
// response. The shared wake below is a recorder, not another provider call.
const model = { provider: "openrouter", id: "z-ai/glm-5.3-flash" };
const originalFetch = globalThis.fetch;
let requests = 0;
globalThis.fetch = async (input, init) => {
	assert.equal(new Request(input, init).url, "https://openrouter.ai/api/v1/chat/completions");
	requests++;
	const events = [
		{ id: "offline", object: "chat.completion.chunk", created: 1, model: model.id, choices: [{ index: 0, delta: {
			role: "assistant", tool_calls: [{ index: 0, id: "call_result", type: "function", function: { name: "submit_result", arguments: '{"result":"canonical outcome"}' } }],
		}, finish_reason: null }] },
		{ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 } },
	];
	return new Response(`${events.map(event => `data: ${JSON.stringify(event)}\n\n`).join("")}data: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
};

const { stores: { chatStore, jobStore } } = await import("../src/server/stores.ts");
const { getPluginAgentContributions, getPluginHost } = await import("../src/server/plugins.ts");
const { resolveChatSessionKind, sessionKindStillCurrent } = await import("../src/server/session-kinds.ts");
const { createPluginTaskRecordStore } = await import("../src/store/plugin-task-records.ts");
const { buildSubagentSteer } = await import("../src/core/contracts/jobs.ts");
const { subscribe } = await import("../src/core/events.ts");
const { isJobLive } = await import("../src/agent/subagents/aborts.ts");
const { discardChatDeliveries, recoverStaleJobs, setTurnRunner } = await import("../src/server/jobs.ts");
const host = await getPluginHost();
await host.setCommunityEnabled(true);
await host.setEnabled(pluginId, true);
const backend = await host.call(pluginId, "context") as PluginBackendContext;
after(async () => { await host.dispose(); globalThis.fetch = originalFetch; fs.rmSync(root, { recursive: true, force: true }); });

const kind = { id: "worker-lesson", record: "graph", label: "Worker lesson", prompts: { prober: "p", teacher: "t" } };
const kindId = `${pluginId}:${kind.id}` as const;
const startBoundChat = () => chatStore.createChat("Worker fixture", kindId, { shape: "teaching", recordKindId: kind.record });
const taskStore = createPluginTaskRecordStore(path.join(plugin, "data", "tasks"));
const workerId = "worker";
const toolName = "background_fixture";
backend.workers.register({ id: workerId, instructions: "Submit the fixture result.", resultSchema: Type.String() });
function installWakeRecorder() {
	const wakes: { chatId: string; current?: boolean }[] = [];
	setTurnRunner(async (chatId, input, current) => {
		wakes.push({ chatId, current: current?.() });
		const saved = chatStore.getChat(chatId)!;
		assert.equal(input.type, "steers");
		chatStore.saveMessages(chatId, [...saved.messages, ...input.steers]);
		return 200;
	});
	return wakes;
}
function receipt(job: JobRecord) {
	return chatStore.getChat(job.chatId)?.messages.find(message => message.id === `steer_${job.id}`);
}
async function until(predicate: () => boolean, why: string) {
	for (let i = 0; i < 250; i++) { if (predicate()) return; await delay(10); }
	assert.ok(predicate(), why);
}

for (const mode of ["bound", "revoked", "replaced", "factory-replaced", "native"] as const) test(`plugin worker publication: ${mode}`, { timeout: 6000 }, async () => {
	const off = backend.registerSessionKind(kind);
	const chat = mode === "native" ? chatStore.createChat("Native fixture") : startBoundChat();
	const wakes = installWakeRecorder();
	const formatting = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	let replacement: (() => void) | undefined;
	let earlierFactories = 0;
	const unregisterEarlier = backend.registerTools({ agents: ["teacher"], create: () => {
		earlierFactories++;
		if (mode === "factory-replaced") { off(); replacement = backend.registerSessionKind(kind); }
		return [];
	} });
	const unregister = backend.registerTools({ agents: ["teacher"], create: context => [backend.createBackgroundTool(context, {
		name: toolName, label: "Background fixture", description: "Fixture", parameters: Type.Object({}), workerId,
		prepare: input => ({ input, model, prompt: "Return the fixture result", maxTurns: 1 }),
		format: async () => { formatting.resolve(); await release.promise; return { text: "formatted fixture" }; },
	})] });
	try {
		// Use the original admitted session, not a kind lookup after any
		// other synchronous contribution factory got to change registration.
		const session = await resolveChatSessionKind(chat);
		assert.equal(session.status, mode === "native" ? "native" : "plugin");
		const authority = session.status === "plugin" ? {
			current: () => sessionKindStillCurrent(session, chat, chatStore.getChat(chat.id)), signal: session.signal,
		} : undefined;
		const contributions = await getPluginAgentContributions(authority);
		const tool = contributions({ chatId: chat.id, agent: "teacher", sessionKindId: chat.kind ?? "teach" }, []).tools.find(candidate => candidate.name === toolName);
		assert.ok(tool);
		assert.equal(earlierFactories, 1);
		if (mode === "factory-replaced") {
			assert.ok(replacement);
			assert.equal(authority?.current(), false);
			assert.equal(host.resolveSessionKind(kindId).status, "available");
			const before = requests;
			await assert.rejects(tool.execute(`call_${mode}`, {}), /Background tool call aborted/);
			assert.equal(requests, before);
			assert.deepEqual(jobStore.listJobs(chat.id), []);
			assert.deepEqual(wakes, []);
			return;
		}
		const sends = requests;
		await tool.execute(`call_${mode}`, {});
		const job = jobStore.listJobs(chat.id)[0]!;
		await until(() => taskStore.get(job.plugin!.taskId!)?.status === "succeeded", "the worker must persist success");
		await formatting.promise;
		assert.equal(requests, sends + 1);
		assert.equal(jobStore.getJob(job.id)?.status, "done");
		const generic = jobStore.getJob(job.id)?.result;
		assert.deepEqual(wakes, [], "the worker has not published before formatting");
		if (mode === "revoked" || mode === "replaced") off();
		if (mode === "replaced") replacement = backend.registerSessionKind(kind);
		release.resolve();
		await until(() => !isJobLive(job.id), "formatting and publication must settle");
		await until(() => jobStore.getJob(job.id)?.delivery?.status !== "pending", "the notice must deliver or be abandoned");
		const saved = jobStore.getJob(job.id)!;
		const allowed = mode === "bound" || mode === "native";
		assert.equal(saved.status, "done");
		if (allowed) assert.equal((saved.result as PluginBackgroundResult).text, "formatted fixture");
		else assert.deepEqual(saved.result, generic, "revoke during formatting keeps only the exactly committed generic result");
		assert.deepEqual((saved.result as PluginBackgroundResult).outcome, { id: job.plugin!.taskId, status: "succeeded", result: "canonical outcome" });
		assert.deepEqual(wakes, allowed ? [{ chatId: chat.id, current: mode === "bound" ? true : undefined }] : []);
		assert.deepEqual(saved.delivery, allowed ? { kind: "result", status: "delivered" } : undefined);
		assert.equal(receipt(job)?.content, allowed ? "formatted fixture" : undefined);
	} finally {
		release.resolve();
		// The exact-parent factory red can leave an erroneously accepted task.
		// Drain it before the native control observes the shared fixture counter.
		await until(() => jobStore.listJobs(chat.id).every(job => !isJobLive(job.id)), "worker fixture must settle before cleanup");
		unregister(); unregisterEarlier(); off(); replacement?.(); discardChatDeliveries(chat.id);
		jobStore.deleteJobsForChat(chat.id); chatStore.deleteChat(chat.id);
	}
});

test("generic Job serialization never reads retained author input after acceptance", { timeout: 9000 }, async () => {
	const off = backend.registerSessionKind(kind);
	const chat = startBoundChat();
	const wakes = installWakeRecorder();
	const known = new Set(backend.workers.list().map(task => task.id));
	let armed = false, reads = 0, revoked = false;
	const unregister = backend.registerTools({ agents: ["teacher"], create: context => [backend.createBackgroundTool(context, {
		name: toolName, label: "Background fixture", description: "Fixture", parameters: Type.Object({}), workerId,
		prepare: input => {
			Object.defineProperty(input, "derived", { enumerable: true, get() {
				reads++;
				if (armed && !revoked) { revoked = true; off(); }
				return "derived input";
			} });
			return { input: null, model, prompt: "Return the fixture result", maxTurns: 1 };
		},
		format: () => ({ text: "formatted fixture" }),
	})] });
	const unsubscribe = subscribe(event => {
		if (event.type === "activity-changed" && backend.workers.list().some(task => !known.has(task.id) && task.status === "succeeded")) armed = true;
	});
	try {
		const captured = await resolveChatSessionKind(chat);
		assert.equal(captured.status, "plugin");
		const contributions = await getPluginAgentContributions({ current: () => sessionKindStillCurrent(captured, chat, chatStore.getChat(chat.id)), signal: captured.signal });
		const tool = contributions({ chatId: chat.id, agent: "teacher", sessionKindId: kindId }, []).tools.find(candidate => candidate.name === toolName)!;
		await tool.execute("serialization_call", {});
		const job = jobStore.listJobs(chat.id)[0]!;
		assert.equal((await backend.workers.wait(job.plugin!.taskId!)).status, "succeeded");
		await until(() => !isJobLive(job.id) && jobStore.getJob(job.id)?.delivery?.status !== "pending", "bridge settlement");
		assert.equal(armed, true, "the accessor would revoke on any terminal serialization read");
		assert.deepEqual({ reads, revoked }, { reads: 1, revoked: false });
		const saved = jobStore.getJob(job.id)!;
		assert.deepEqual(saved.input, { derived: "derived input" });
		assert.deepEqual((saved.result as PluginBackgroundResult).input, saved.input);
		assert.equal(saved.delivery?.status, "delivered");
		assert.equal(wakes.length, 1);
	} finally {
		unsubscribe(); unregister(); off(); discardChatDeliveries(chat.id); jobStore.deleteJobsForChat(chat.id); chatStore.deleteChat(chat.id);
	}
});

test("restart recovery imports new result content only for native chats and keeps prior lawful outcomes", { timeout: 6000 }, async () => {
	const off = backend.registerSessionKind(kind);
	const chats = [startBoundChat(), chatStore.createChat("Native fixture"), startBoundChat(), startBoundChat()];
	const wakes = installWakeRecorder();
	const sends = requests;
	const jobs = chats.map((chat, index) => {
		const id = `restart_${index}`;
		const requestId = `restart_request_${index}`;
		const input = { index };
		const now = new Date().toISOString();
		taskStore.save({ id, requestId, version: 1, definitionId: workerId, prompt: "Fixture", input, model, purpose: "background", createdAt: now,
			updatedAt: now, completedAt: now, status: "succeeded", turns: 1, result: `persisted result ${index}`, messages: [{ role: "user", content: "Fixture", timestamp: 1 }],
		});
		const job = jobStore.createJob({ chatId: chat.id, kind: "plugin", toolCallId: requestId, plugin: { pluginId, requestId, taskId: id, workerId, toolName, input } });
		if (index > 1) {
			// Pending on disk after completion, with no in-memory entry. A
			// canonical transcript receipt still wins over missing authority.
			const result: PluginBackgroundResult = { pluginId, toolName, input, text: "Already completed", outcome: { id, status: "succeeded", result: `persisted result ${index}` } };
			jobStore.updateJob(job.id, { status: "done", result, activity: "finished", delivery: { kind: "result", status: "pending" } });
			if (index === 3) chatStore.saveMessages(chat.id, [buildSubagentSteer(job, result)]);
		}
		return job;
	});
	try {
		recoverStaleJobs();
		await until(() => jobs.every(job => {
			const saved = jobStore.getJob(job.id);
			return saved && saved.status !== "running" && saved.delivery?.status !== "pending";
		}), "settle all linked jobs and reconcile delivery metadata");
		assert.equal(requests, sends, "no recovered worker was replayed");
		assert.deepEqual(wakes, [{ chatId: chats[1]!.id, current: undefined }]);
		jobs.forEach((job, index) => {
			const saved = jobStore.getJob(job.id)!;
			if (index === 0) {
				assert.equal(saved.status, "error", "a compatible live registration cannot reauthorize disk-only bound recovery");
				assert.equal(saved.result, undefined);
				assert.equal(saved.error, undefined);
			} else {
				assert.equal(saved.status, "done");
				assert.deepEqual((saved.result as PluginBackgroundResult).outcome, { id: job.plugin!.taskId, status: "succeeded", result: `persisted result ${index}` });
			}
			assert.equal(taskStore.get(job.plugin!.taskId!)?.result, `persisted result ${index}`, "the plugin retains its canonical computation");
			const delivered = index === 1 || index === 3;
			assert.equal(!!receipt(job), delivered);
			assert.deepEqual(saved.delivery, delivered ? { kind: "result", status: "delivered" } : undefined);
		});
	} finally {
		off();
		for (const chat of chats) { discardChatDeliveries(chat.id); jobStore.deleteJobsForChat(chat.id); chatStore.deleteChat(chat.id); }
	}
});
