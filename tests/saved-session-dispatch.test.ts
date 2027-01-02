import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Agent } from "@earendil-works/pi-agent-core";
import { createFauxCore, fauxAssistantMessage, fauxToolCall, getCurrentTools } from "@earendil-works/pi-ai";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import type { PluginBackendContext } from "../src/core/plugins.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { PiEngine } from "../src/agent/models.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-session-dispatch-"));
const data = path.join(root, "data");
process.env.LH_DATA_DIR = data;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
process.env.OPENROUTER_API_KEY = "offline-presence-only";
const originalFetch = globalThis.fetch;
globalThis.fetch = async () => { throw new Error("Unexpected external fetch"); };
const PLUGIN = "kinds-fixture";
fs.cpSync("tests/fixtures/session-kinds-plugin", path.join(data, "plugins", PLUGIN, "dist"), { recursive: true });

const { stores } = await import("../src/server/stores.ts");
const { backgroundCaptureDir } = await import("../src/agent/background-capture.ts");
const { providerEventsDir } = await import("../src/agent/provider-events.ts");
const { getPluginHost } = await import("../src/server/plugins.ts");
const { resolveChatSessionKind, sessionKindStillCurrent } = await import("../src/server/session-kinds.ts");
const { resolveChatRecord } = await import("../src/server/record-kinds.ts");
const { createExtractionPipeline } = await import("../src/agent/subagents/extraction.ts");
const { createJobRunner, researchModelOverride } = await import("../src/agent/subagents/runner.ts");
const { isJobLive } = await import("../src/agent/subagents/aborts.ts");
const { abortJob, deliverJobResult, recoverStaleJobs, setTurnRunner, discardChatDeliveries, registerLiveAgent, unregisterLiveAgent } = await import("../src/server/jobs.ts");
const { buildSubagentSteer } = await import("../src/core/contracts/jobs.ts");
const { awaitCompaction, kickCompaction } = await import("../src/server/compaction.ts");
const { CURRENT_SETTINGS_VERSION } = await import("../src/core/settings.ts");
const { subscribe } = await import("../src/core/events.ts");
const { newUserMessage, pendingPluginQuestionOf } = await import("../src/core/native-messages.ts");
const { claimPreparingTurn } = await import("../src/server/turn-preparation.ts");
const { applyParkedDismissal } = await import("../src/server/dismissal-park.ts");
const { handleChatInput, handleChatRequest } = await import("../src/server/chat-handler.ts"); // install the real builtin respawn adapter
const { createProberAgent } = await import("../src/agent/teacher-agent.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { POST: create } = await import("../app/api/chats/route.ts");
const { GET: jobs } = await import("../app/api/jobs/route.ts");
const { DELETE: deleteSources } = await import("../app/api/graph/sources/route.ts");
const { POST: dismiss } = await import("../app/api/chats/[id]/dismiss/route.ts");
const host = await getPluginHost();
await host.setCommunityEnabled(true);
await host.setEnabled(PLUGIN, true);
const context = await host.call(PLUGIN, "context") as PluginBackendContext;
const { chatStore, jobStore, coverage } = stores;
after(async () => { await host.dispose(); globalThis.fetch = originalFetch; fs.rmSync(root, { recursive: true, force: true }); });

const request = (url: string, method: string, body?: unknown) => new Request(`http://fixture${url}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const file = (id: string) => path.join(data, "chats", `${id}.json`);
function legacy(id: string) {
	fs.mkdirSync(path.dirname(file(id)), { recursive: true });
	fs.writeFileSync(file(id), JSON.stringify({ id, title: "History", version: 2, kind: `${PLUGIN}:lesson`, createdAt: "t", updatedAt: "t", messages: [] }));
	return id;
}
async function createChat(kind?: string) {
	const response = await create(request("/api/chats", "POST", { title: "Fixture", kind }));
	assert.equal(response.status, 200, await response.clone().text());
	return (await response.json()).id as string;
}
const definition = (id: string, record = `${PLUGIN}:missing-record`) => ({ id, record, label: "Fixture", prompts: { prober: "p", teacher: "t" } });
function engine(responses: Parameters<ReturnType<typeof createFauxCore>["setResponses"]>[0], onRequest: () => void): PiEngine {
	const faux = createFauxCore({});
	faux.setResponses(responses);
	return { model: faux.getModel(), streamFn: (...args) => { onRequest(); return faux.streamSimple(...args); } };
}
function submit(name: string, args: Parameters<typeof fauxToolCall>[1]) {
	return fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
}
async function until(predicate: () => boolean) {
	for (let i = 0; i < 200; i++) { if (predicate()) return; await delay(10); }
	assert.ok(predicate(), "fixture job did not finish");
}
async function production<T>(run: () => Promise<T>): Promise<T> {
	const env = process.env as Record<string, string | undefined>;
	const prior = env.NODE_ENV;
	env.NODE_ENV = "production";
	try { return await run(); }
	finally { if (prior === undefined) delete env.NODE_ENV; else env.NODE_ENV = prior; }
}

test("lazy recovery sends native and compatible jobs, but neither sweep nor builtin runner admits history-only work", async () => {
	const history = legacy("legacy-recovery");
	const off = context.registerSessionKind(definition("worker")); // record deliberately absent
	const native = await createChat();
	const bound = await createChat(`${PLUGIN}:worker`);
	const subjects = [history, native, bound].map((chatId, i) => jobStore.createJob({ kind: "research", chatId, toolCallId: `restart-${i}`, input: { question: `Question for ${chatId}` } }));
	const seen: string[] = [];
	const faux = createFauxCore({});
	faux.setResponses([fauxAssistantMessage("First reply"), fauxAssistantMessage("Second reply"), fauxAssistantMessage("Third reply"), fauxAssistantMessage("Fourth reply")]);
	researchModelOverride.current = {
		model: { ...faux.getModel(), provider: "openrouter" },
		streamFn: (model, ctx, opts) => { seen.push(JSON.stringify(ctx.messages)); return faux.streamSimple(model, ctx, opts); },
	};
	setTurnRunner(async () => 409);
	try {
		// Also drive the route's actual production sweep; test mode skips it.
		await production(async () => { assert.equal((await jobs(request(`/api/jobs?chatId=${history}`, "GET"))).status, 200); });
		await until(() => subjects.slice(1).every(({ id }) => jobStore.getJob(id)?.delivery && !isJobLive(id)));
		assert.equal(jobStore.getJob(subjects[0]!.id)?.activity, subjects[0]!.activity, "history-only jobs must not respawn");
		const direct = createJobRunner({ chatStore, jobStore, deliver: async () => {} });
		await direct.runJob(subjects[0]!.id);
		assert.equal(seen.length, 2);
		assert.ok(seen.some((value) => value.includes(native)));
		assert.ok(seen.some((value) => value.includes(bound)));
		assert.ok(seen.every((value) => !value.includes(history)));
	} finally {
		researchModelOverride.current = undefined;
		off();
		for (const id of [history, native, bound]) { discardChatDeliveries(id); jobStore.deleteJobsForChat(id); chatStore.deleteChat(id); }
	}
});

function withDiagnostics() {
	const previous = { capture: process.env.LH_BACKGROUND_CAPTURE, raw: process.env.LH_PROVIDER_EVENTS };
	process.env.LH_BACKGROUND_CAPTURE = "all";
	process.env.LH_PROVIDER_EVENTS = "1";
	return () => {
		for (const [key, value] of [["LH_BACKGROUND_CAPTURE", previous.capture], ["LH_PROVIDER_EVENTS", previous.raw]] as const) {
			if (value === undefined) delete process.env[key]; else process.env[key] = value;
		}
	};
}
function debugText(directory: string, filter: (file: string) => boolean): string {
	return (fs.existsSync(directory) ? fs.readdirSync(directory) : []).filter(filter).map((name) => fs.readFileSync(path.join(directory, name), "utf8")).join("\n");
}
function withRawReply(base: PiEngine, marker: string, firstReply: () => void): PiEngine {
	let first = true;
	return { ...base, streamFn: (model, ctx, opts) => {
		if (first) {
			first = false;
			firstReply();
			void opts?.onProviderStreamEvent?.({ syntheticReplyMarker: marker }, model);
		}
		return base.streamFn(model, ctx, opts);
	} };
}

test("late researcher tool reply cannot reach search, activity, capture or delivery; native still can", async () => {
	const restore = withDiagnostics();
	try {
		for (const guarded of [true, false]) {
			const off = context.registerSessionKind(definition("worker-late-tool"));
			try {
				const id = await createChat(guarded ? `${PLUGIN}:worker-late-tool` : undefined);
				const saved = chatStore.getChat(id)!;
				const picked = await resolveChatSessionKind(saved);
				const canUse = () => sessionKindStillCurrent(picked, saved, chatStore.getChat(id));
				const marker = `LATE_RESEARCH_MARKER_${guarded}`;
				const searches: string[] = [], activity: string[] = [];
				let sends = 0, deliveries = 0;
				researchModelOverride.current = withRawReply(engine([
					submit("web_search", { query: marker }), fauxAssistantMessage(`Brief from ${marker}`),
				], () => { sends++; }), marker, off);
				const job = jobStore.createJob({ kind: "research", chatId: id, toolCallId: "late-tool", input: { question: "Why?" } });
				const unsubscribe = subscribe((event) => { if (event.type === "jobs-changed") activity.push(jobStore.getJob(job.id)?.activity ?? ""); });
				try {
					await createJobRunner({ chatStore, jobStore, deliver: async () => { deliveries++; }, searchProvider: () => ({ id: "tavily", search: async (query) => { searches.push(query); return []; } }) }).runJob(job.id, undefined, guarded ? canUse : undefined);
				} finally { unsubscribe(); }
				assert.equal(sends, guarded ? 1 : 2);
				assert.equal(deliveries, guarded ? 0 : 1);
				assert.equal(Boolean(jobStore.getJob(job.id)?.result), !guarded);
				assert.deepEqual({ searches, activity: activity.some((line) => line.includes(marker)),
					capture: debugText(backgroundCaptureDir.current, (name) => name.startsWith("researcher-")).includes(marker),
					raw: debugText(providerEventsDir.current, (name) => name === `${id}.jsonl`).includes(marker),
				}, { searches: guarded ? [] : [marker], activity: !guarded, capture: !guarded, raw: !guarded });
			} finally { researchModelOverride.current = undefined; off(); }
		}
	} finally { restore(); }
});

test("a valid bound early refusal retains its originating authority across queue restoration", async () => {
	const def = definition("worker-refusal");
	const off = context.registerSessionKind(def);
	const id = await createChat(`${PLUGIN}:${def.id}`);
	const saved = chatStore.getChat(id)!;
	const session = await resolveChatSessionKind(saved);
	assert.equal(session.status, "plugin");
	const current = () => sessionKindStillCurrent(session, saved, chatStore.getChat(id));
	const job = jobStore.createJob({ kind: "research", chatId: id, toolCallId: "refused-model", input: { question: "Why?" } });
	let restored = false;
	let delivery: Promise<void> | undefined;
	const unsubscribe = subscribe(event => {
		if (event.type !== "jobs-changed" || restored || jobStore.getJob(job.id)?.delivery?.status !== "pending") return;
		restored = true;
		// Simulate restoring while the durable refusal was just written,
		// before the same worker's exact capture reaches the registry.
		registerLiveAgent(id, new Agent({ streamFn: () => assert.fail("unexpected live request") }), true, undefined, current);
		unregisterLiveAgent(id);
	});
	setTurnRunner(async (chatId, input, canDeliver) => {
		assert.equal(chatId, id);
		assert.equal(canDeliver?.(), true);
		assert.equal(input.type, "steers");
		chatStore.saveMessages(id, input.steers);
		return 200;
	});
	try {
		const runner = createJobRunner({ chatStore, jobStore, deliver: (...args) => { delivery = deliverJobResult(...args); return delivery; } });
		await runner.runJob(job.id, undefined, current, session.signal);
		assert.equal(restored, true);
		assert.ok(delivery);
		await delivery;
		assert.equal(jobStore.getJob(job.id)?.status, "error");
		assert.equal(jobStore.getJob(job.id)?.delivery?.status, "delivered");
		assert.match(String(chatStore.getChat(id)?.messages[0]?.content), /Research failed/);
	} finally {
		unsubscribe(); off(); discardChatDeliveries(id); setTurnRunner(async () => 409);
		jobStore.deleteJobsForChat(id); chatStore.deleteChat(id);
	}
});

for (const revoked of [false, true]) test(`END during builtin model preparation ${revoked ? "cannot notify a replacement" : "can notify its original binding"}`, async () => {
	const def = definition("abort-preparing");
	const unregister = context.registerSessionKind(def);
	const id = await createChat(`${PLUGIN}:${def.id}`);
	const saved = chatStore.getChat(id)!;
	const session = await resolveChatSessionKind(saved);
	assert.equal(session.status, "plugin");
	const current = () => sessionKindStillCurrent(session, saved, chatStore.getChat(id));
	const job = jobStore.createJob({ kind: "research", chatId: id, toolCallId: "abort-preparing", input: { question: "Why?" } });
	const prepared = Promise.withResolvers<void>();
	const runner = createJobRunner({ chatStore, jobStore, prepareEngine: () => prepared.promise, deliver: deliverJobResult });
	let wakeCount = 0;
	setTurnRunner(async (chatId, input, canDeliver) => {
		wakeCount++;
		assert.equal(chatId, id);
		assert.equal(canDeliver?.(), true);
		assert.equal(input.type, "steers");
		chatStore.saveMessages(id, input.steers);
		return 200;
	});
	const running = runner.runJob(job.id, undefined, current, session.signal);
	let offReplacement: (() => void) | undefined;
	try {
		assert.equal(isJobLive(job.id), true);
		if (revoked) { unregister(); offReplacement = context.registerSessionKind(def); }
		assert.deepEqual(abortJob(job.id), { ok: true });
		assert.equal(isJobLive(job.id), false);
		prepared.resolve();
		await running;
		await until(() => jobStore.getJob(job.id)?.delivery?.status !== "pending");
		const aborted = jobStore.getJob(job.id)!;
		assert.equal(aborted.status, "error");
		assert.equal(aborted.error, "Aborted by learner");
		assert.deepEqual(aborted.delivery, revoked ? undefined : { kind: "abort", status: "delivered" });
		assert.equal(chatStore.getChat(id)?.messages.some(message => message.id === `steer_${job.id}`), !revoked);
		assert.equal(wakeCount, revoked ? 0 : 1);
	} finally {
		prepared.resolve(); await running;
		unregister(); offReplacement?.(); discardChatDeliveries(id); setTurnRunner(async () => 409);
		jobStore.deleteJobsForChat(id); chatStore.deleteChat(id);
	}
});

test("captured builtin job authority is rechecked after a tool call", async () => {
	const def = definition("worker-retry");
	let off = context.registerSessionKind(def);
	try {
		const id = await createChat(`${PLUGIN}:${def.id}`);
		const saved = chatStore.getChat(id)!;
		const picked = await resolveChatSessionKind(saved);
		const canUse = () => sessionKindStillCurrent(picked, saved, chatStore.getChat(id));
		let calls = 0;
		researchModelOverride.current = engine([
			() => { off(); off = context.registerSessionKind(def); return submit("web_fetch", { url: "https://invalid.fixture/" }); },
			fauxAssistantMessage("No authorized retry"),
		], () => { calls++; });
		const job = jobStore.createJob({ kind: "research", chatId: id, toolCallId: "retry", input: { question: "Why?" } });
		const runner = createJobRunner({ chatStore, jobStore, deliver: async () => {} });
		await runner.runJob(job.id, undefined, canUse);
		assert.equal(calls, 1);
	} finally { researchModelOverride.current = undefined; off(); }
});

test("an already-sent builtin job cannot save or deliver its result after revocation", async () => {
	const off = context.registerSessionKind(definition("worker-write"));
	try {
		const id = await createChat(`${PLUGIN}:worker-write`);
		const saved = chatStore.getChat(id)!;
		const picked = await resolveChatSessionKind(saved);
		const canUse = () => sessionKindStillCurrent(picked, saved, chatStore.getChat(id));
		researchModelOverride.current = engine([() => { off(); return fauxAssistantMessage("In-flight model result"); }], () => {});
		const job = jobStore.createJob({ kind: "research", chatId: id, toolCallId: "in-flight", input: { question: "Why?" } });
		let deliveries = 0;
		const runner = createJobRunner({ chatStore, jobStore, deliver: async () => { deliveries++; } });
		await runner.runJob(job.id, undefined, canUse);
		assert.equal(canUse(), false);
		assert.equal(jobStore.getJob(job.id)?.result, undefined);
		assert.equal(jobStore.getJob(job.id)?.delivery, undefined);
		assert.equal(deliveries, 0);
	} finally { researchModelOverride.current = undefined; off(); }
});

async function runExtraction(id: string, extractor: PiEngine, auditor: PiEngine, canUse?: (record: NonNullable<ReturnType<typeof chatStore.getChat>>) => boolean, graphStore = stores.graphStore) {
	const pipeline = createExtractionPipeline({ ...stores, graphStore, extractor, auditor });
	const result = await pipeline.startExtraction(id, canUse);
	assert.equal(result.status, "started");
	return result.done;
}
const badFindings = () => submit("submit_findings", { propositions: [{ id: "p", name: "Fixture concept", statement: "A concept", messageId: "missing-id" }], chains: [] });
const emptyFindings = () => submit("submit_findings", { propositions: [], chains: [] });
const emptyReview = () => submit("submit_review", { links: [] });

test("extractor tool retry cannot use the registration that was unregistered and replaced", async () => {
	const def = definition("extraction-retry", "graph");
	const off = context.registerSessionKind(def);
	let offReplacement: (() => void) | undefined;
	try {
		const id = await createChat(`${PLUGIN}:${def.id}`);
		chatStore.saveMessages(id, [{ ...fauxAssistantMessage("Synthetic saved prose."), id: "lesson-1" }]);
		const target = await resolveChatRecord(chatStore.getChat(id)!);
		assert.ok(target.status === "graph" && target.isCurrent);
		let extractCalls = 0, auditCalls = 0;
		const extractor = engine([() => { off(); offReplacement = context.registerSessionKind(def); return badFindings(); }, emptyFindings], () => { extractCalls++; });
		const auditor = engine([emptyReview], () => { auditCalls++; });
		await runExtraction(id, extractor, auditor, target.isCurrent).catch(() => undefined);
		assert.equal(extractCalls, 1);
		assert.equal(auditCalls, 0);
		assert.ok(!coverage.read().some((row) => row.chatId === id));
		assert.equal((await resolveChatSessionKind(chatStore.getChat(id)!)).status, "plugin", "fresh work can use the replacement");
	} finally { off(); offReplacement?.(); }
});

test("the auditor checks the graph switch again after tools, while native manual extraction keeps its prior policy", async () => {
	const bound = await createChat(`${PLUGIN}:graph-lesson`);
	const native = await createChat();
	try {
		for (const id of [bound, native]) {
			stores.settingsStore.writeSettings({ version: CURRENT_SETTINGS_VERSION, graph: { enabled: true } });
			chatStore.saveMessages(id, [{ ...fauxAssistantMessage("Synthetic graph prose."), id: "auditor-lesson" }]);
			const target = await resolveChatRecord(chatStore.getChat(id)!);
			assert.equal(target.status, "graph");
			const live = target.isCurrent;
			const canUse = live && ((current: NonNullable<ReturnType<typeof chatStore.getChat>>) => live(current) && stores.settingsStore.readSettings()?.graph?.enabled !== false);
			const extractor = engine([() => submit("submit_findings", { propositions: [{ id: "p", name: "Faux concept", statement: "A fake explanation", messageId: "auditor-lesson" }], chains: [] })], () => {});
			let requests = 0;
			const auditor = engine([() => { stores.settingsStore.writeSettings({ version: CURRENT_SETTINGS_VERSION, graph: { enabled: false } }); return submit("find_candidates", { query: "faux" }); }, emptyReview], () => { requests++; });
			await runExtraction(id, extractor, auditor, canUse).catch(() => undefined);
			assert.equal(requests, id === native ? 2 : 1);
			assert.equal(coverage.read().some((row) => row.chatId === id), id === native);
		}
	} finally { stores.settingsStore.writeSettings({ version: CURRENT_SETTINGS_VERSION }); }
});

test("late graph audit tool reply cannot read the graph, log a step, capture content or merge", async (t) => {
	const restore = withDiagnostics();
	const steps: string[] = [];
	const info = console.info;
	t.mock.method(console, "info", (...args: unknown[]) => { steps.push(args.join(" ")); info(...args); });
	try {
		for (const guarded of [true, false]) {
			const off = context.registerSessionKind(definition("late-audit", "graph"));
			try {
				const id = await createChat(guarded ? `${PLUGIN}:late-audit` : undefined);
				const marker = `LATE_AUDIT_MARKER_${guarded}`;
				chatStore.saveMessages(id, [{ ...fauxAssistantMessage("Auditor marker fixture prose."), id: "audit-prose" }]);
				const target = await resolveChatRecord(chatStore.getChat(id)!);
				assert.ok(target.status === "graph");
				const extractor = engine([() => submit("submit_findings", { propositions: [{ id: "p", name: `Audit concept ${guarded}`, statement: "Fixture proposition", messageId: "audit-prose" }], chains: [] })], () => {});
				let inToolGap = false, sends = 0, reads = 0;
				const graphStore = { ...stores.graphStore, readNodes() { if (inToolGap) reads++; return stores.graphStore.readNodes(); } };
				const auditor = withRawReply(engine([submit("list_sessions", { marker }), emptyReview], () => { inToolGap = ++sends === 1; }), marker, off);
				const from = steps.length;
				await runExtraction(id, extractor, auditor, target.isCurrent, graphStore);
				assert.equal(sends, guarded ? 1 : 2);
				assert.equal(coverage.read().some((row) => row.chatId === id), !guarded);
				assert.equal(stores.graphStore.readNodes().some((node) => node.provenance.some((row) => row.chatId === id)), !guarded);
				assert.deepEqual({ reads, logged: steps.slice(from).some((line) => line.includes("auditor step") && line.includes("list_sessions")),
					capture: debugText(backgroundCaptureDir.current, (name) => name.startsWith("auditor-")).includes(marker),
					raw: debugText(providerEventsDir.current, (name) => name === `${id}.jsonl`).includes(marker),
				}, { reads: guarded ? 0 : 1, logged: !guarded, capture: !guarded, raw: !guarded });
			} finally { off(); }
		}
	} finally { restore(); }
});

test("turning Graph back on cannot revive an auditor that observed Off", async (t) => {
	const restore = withDiagnostics();
	const off = context.registerSessionKind(definition("latched-audit", "graph"));
	const setGraph = (enabled: boolean) => stores.settingsStore.writeSettings({ version: CURRENT_SETTINGS_VERSION, graph: { enabled } });
	const logs: string[] = [];
	t.mock.method(console, "info", (...args: unknown[]) => { logs.push(args.join(" ")); });
	try {
		setGraph(true);
		const id = await createChat(`${PLUGIN}:latched-audit`);
		chatStore.saveMessages(id, [{ ...fauxAssistantMessage("Auditor latch fixture."), id: "latched-audit-prose" }]);
		const target = await resolveChatRecord(chatStore.getChat(id)!);
		assert.ok(target.status === "graph" && target.isCurrent);
		const marker = "OFF_ON_AUDIT_MARKER";
		let sends = 0, checksWhileOff = 0, readsAfterOff = 0, switchedOff = false;
		const graphStore = { ...stores.graphStore, readNodes() { if (switchedOff) readsAfterOff++; return stores.graphStore.readNodes(); } };
		const extractor = engine([submit("submit_findings", { propositions: [{ id: "p", name: "Audit latch concept", statement: "Fixture proposition", messageId: "latched-audit-prose" }], chains: [] })], () => {});
		const base = engine([submit("list_sessions", { marker }), emptyReview], () => { sends++; });
		const auditor: PiEngine = { ...base, streamFn: (model, context, opts) => {
			if (sends === 0) {
				setGraph(false);
				switchedOff = true;
				void opts?.onProviderStreamEvent?.({ syntheticReplyMarker: marker }, model);
				setGraph(true); // the tool call itself arrives after Graph is back on
			}
			return base.streamFn(model, context, opts);
		} };
		const isCurrent = target.isCurrent;
		await runExtraction(id, extractor, auditor, (current) => {
			const enabled = stores.settingsStore.readSettings()?.graph?.enabled !== false;
			if (!enabled) checksWhileOff++;
			return enabled && isCurrent(current);
		}, graphStore);
		assert.ok(checksWhileOff > 0, "the already admitted run observed Off");
		assert.equal(stores.settingsStore.readSettings()?.graph?.enabled, true);
		assert.equal(sends, 1, "the old run cannot continue");
		assert.equal(readsAfterOff, 0, "the late tool cannot read the graph");
		assert.ok(!logs.some((line) => line.includes("auditor step")));
		assert.ok(!debugText(backgroundCaptureDir.current, (name) => name.startsWith("auditor-")).includes(marker));
		assert.ok(!debugText(providerEventsDir.current, (name) => name === `${id}.jsonl`).includes(marker));
		assert.ok(!coverage.read().some((row) => row.chatId === id));
		assert.ok(!stores.graphStore.readNodes().some((node) => node.provenance.some((row) => row.chatId === id)));
	} finally {
		off(); restore();
		stores.settingsStore.writeSettings({ version: CURRENT_SETTINGS_VERSION });
	}
});

for (const afterFinalPoll of [true, false]) test(`a replacement binding cannot deliver a pending Pi job ${afterFinalPoll ? "after foreground settlement" : "already handed to the foreground run"}`, { timeout: 8000 }, async () => {
	const def = definition("held-pi-delivery");
	const unregister = context.registerSessionKind(def);
	const id = await createChat(`${PLUGIN}:${def.id}`);
	chatStore.saveSettings(id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
	const saved = chatStore.getChat(id)!;
	const session = await resolveChatSessionKind(saved);
	assert.equal(session.status, "plugin");
	const sessionCurrent = () => sessionKindStillCurrent(session, saved, chatStore.getChat(id));
	const first = new AssistantMessageEventStream();
	const entered = Promise.withResolvers<void>();
	let sends = 0;
	const offline: PiEngine = { model: createFauxCore({}).getModel(), streamFn: () => {
		if (++sends === 1) { entered.resolve(); return first; }
		const second = new AssistantMessageEventStream();
		second.end(fauxAssistantMessage("Unexpected additional request"));
		return second;
	} };
	const result = { brief: "Bound worker's pending Pi result", sources: [] };
	const job = jobStore.createJob({ kind: "research", chatId: id, toolCallId: "held-pi-result" });
	let delivered: Promise<boolean> | undefined;
	let offReplacement: (() => void) | undefined;
	const parkAndReplace = () => {
		const completed = jobStore.updateJob(job.id, { status: "done", activity: "finished", result, delivery: { kind: "result", status: "pending" } })!;
		delivered = deliverJobResult(buildSubagentSteer(completed, result), sessionCurrent, session.signal).then(() => true, () => false);
		assert.equal(jobStore.getJob(job.id)?.delivery?.status, "pending");
		unregister();
		offReplacement = context.registerSessionKind(def);
	};
	const send: typeof handleChatInput = (chatId, input, _builder, _side, canDeliver) => handleChatInput(chatId, input, (opts) => {
		const agent = createProberAgent({ chatId, chatStore, jobStore, spawn: () => assert.fail("unexpected job"), deliver() {} }, { ...opts, engine: offline });
		if (afterFinalPoll) agent.subscribe(event => {
			// The final Pi steering poll has run, but the live registry still
			// owns the turn. This pending result can only wake after settlement.
			if (event.type === "agent_end" && !delivered) parkAndReplace();
		});
		return agent;
	}, undefined, canDeliver);
	let wakes = 0;
	setTurnRunner(async (chatId, input, canDeliver) => {
		wakes++;
		const response = await send(chatId, input, undefined, undefined, canDeliver);
		const wakeRun = runningTurn(chatId);
		if (wakeRun) await new Response(wakeRun.subscribe()).text();
		return response.status;
	});
	try {
		const response = await send(id, { type: "text", text: "Foreground Pi input" });
		assert.equal(response.status, 200);
		const run = runningTurn(id);
		assert(run);
		const wire = new Response(run.subscribe()).text();
		await entered.promise;
		if (!afterFinalPoll) parkAndReplace();
		first.end(fauxAssistantMessage("Original foreground Pi reply"));
		const sse = await wire;
		assert.match(sse, /Original foreground Pi reply/);
		assert(delivered);
		assert.equal(await delivered, false, `revoked pending delivery must not acknowledge (${wakes} idle wakes, ${sends} Pi sends)`);
		recoverStaleJobs();
		assert.equal(wakes, 0);
		assert.equal(sends, 1);
		assert.doesNotMatch(sse, /Bound worker's pending Pi result/);
		assert(!chatStore.getChat(id)?.messages.some(message => message.id === `steer_${job.id}`));
		const current = jobStore.getJob(job.id)!;
		assert.equal(current.status, "done");
		assert.deepEqual(current.result, result);
		assert.equal(current.delivery, undefined, "the obligation does not survive recovery");
	} finally {
		unregister(); offReplacement?.(); discardChatDeliveries(id);
		setTurnRunner(async () => 409);
	}
});

test("automatic extraction after settlement cannot switch to a replacement session kind", async () => {
	const def = definition("settling", `${PLUGIN}:settle-record`);
	let off = context.registerSessionKind(def);
	const extracted: string[] = [];
	const offRecord = context.registerRecordKind({ id: "settle-record", label: "Settle record", chunkTokens: 500, extract: (batch) => { extracted.push(batch.chatId); } });
	try {
		const retired = await createChat(`${PLUGIN}:${def.id}`);
		const allowed = await createChat(`${PLUGIN}:${def.id}`);
		const unsubscribe = subscribe((event) => {
			// By the settled event, the old turn has called async target
			// resolution, but the awaiting continuation has not run yet.
			if (event.type === "turn-settled" && event.chatId === retired) { off(); off = context.registerSessionKind(def); }
		});
		try {
			await production(async () => {
				for (const id of [retired, allowed]) {
					chatStore.saveSettings(id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
					const response = await handleChatRequest(request("/api/chat", "POST", { chatId: id, input: { type: "text", text: "Fixture evidence ".repeat(900) } }), (opts) =>
						createProberAgent({ chatId: id, chatStore, jobStore, spawn: () => assert.fail("unexpected job"), deliver() {} }, { ...opts, engine: engine([fauxAssistantMessage("Synthetic reply")], () => {}) }));
					assert.equal(response.status, 200, await response.clone().text());
					const active = runningTurn(id);
					if (active) await new Response(active.subscribe()).text();
				}
				await until(() => extracted.includes(allowed));
				assert.ok(!extracted.includes(retired));
			});
		} finally { unsubscribe(); }
	} finally { offRecord(); off(); }
});

test("compaction checks at actual Pi stream launch, not merely when the work starts", async () => {
	const def = definition("compaction"); // missing record must not gate a valid session
	let off = context.registerSessionKind(def);
	try {
		for (const mode of ["revoked", "available", "native"] as const) {
			const id = await createChat(mode === "native" ? undefined : `${PLUGIN}:${def.id}`);
			chatStore.saveMessages(id, ["one", "two", "three", "recent"].map((text, i) => newUserMessage(text + (i < 3 ? " x".repeat(100_000) : ""))));
			const saved = chatStore.getChat(id)!;
			const session = await resolveChatSessionKind(saved);
			const unsubscribe = subscribe((event) => {
				if (mode === "revoked" && event.type === "compaction-changed" && event.chatId === id && event.running) queueMicrotask(() => { off(); off = context.registerSessionKind(def); });
			});
			try {
				let requests = 0;
				kickCompaction(() => ({ chatStore, engine: engine([fauxAssistantMessage("Summary")], () => { requests++; }), modelId: "faux:test", kind: "teach", thresholdTokens: 100, systemPromptTokens: 100,
					...(mode !== "native" ? { canUseRecord: (current) => sessionKindStillCurrent(session, saved, current) } : {}),
				}), id);
				await awaitCompaction(id);
				assert.equal(requests, mode === "revoked" ? 0 : 1, mode);
				assert.equal(chatStore.getChat(id)!.messages.length, mode === "revoked" ? 4 : 5);
			} finally { unsubscribe(); }
		}
	} finally { off(); }
});

test("late compaction tool reply cannot reach diagnostics or save a summary; no tools are declared", async () => {
	const restore = withDiagnostics();
	try {
		for (const [guarded, terminalEvent] of [[true, true], [true, false], [false, true], [false, false]] as const) {
			const off = context.registerSessionKind(definition("compaction-late-tool"));
			try {
				const id = await createChat(guarded ? `${PLUGIN}:compaction-late-tool` : undefined);
				chatStore.saveMessages(id, ["one", "two", "three", "recent"].map((text, i) => newUserMessage(text + (i < 3 ? " x".repeat(100_000) : ""))));
				const saved = chatStore.getChat(id)!;
				const session = await resolveChatSessionKind(saved);
				const marker = `LATE_COMPACTION_MARKER_${guarded}_${terminalEvent}`;
				const faux = createFauxCore({});
				const toolCounts: number[] = [];
				const model: PiEngine = { model: faux.getModel(), streamFn: (_model, ctx) => {
					toolCounts.push(getCurrentTools(ctx.messages).length);
					if (toolCounts.length > 1) {
						const source = new AssistantMessageEventStream();
						source.end(fauxAssistantMessage(`Summary for ${marker}`));
						return source;
					}
					const reply = submit("web_search", { query: marker });
					if (terminalEvent) {
						// Pi accepts a terminal event, then separately awaits result().
						const source = new class extends AssistantMessageEventStream {
							override async result() { await Promise.resolve(); off(); return super.result(); }
						}();
						source.push({ type: "done", reason: "toolUse", message: reply });
						return source;
					}
					const source = new AssistantMessageEventStream();
					queueMicrotask(() => { off(); source.end(reply); });
					return source;
				} };
				kickCompaction(() => ({ chatStore, engine: model, modelId: "faux:test", kind: "teach", thresholdTokens: 100, systemPromptTokens: 100,
					...(guarded ? { canUseRecord: (current) => sessionKindStillCurrent(session, saved, current) } : {}),
				}), id);
				await awaitCompaction(id);
				assert.deepEqual(toolCounts, guarded ? [0] : [0, 0]);
				assert.equal(chatStore.getChat(id)!.messages.length, guarded ? 4 : 5);
				assert.equal(debugText(backgroundCaptureDir.current, (name) => name.startsWith("researcher-")).includes(marker), !guarded);
			} finally { off(); }
		}
	} finally { restore(); }
});

test("combined deletion preflights the entire selection; graph-only deletion is still allowed", async () => {
	const history = legacy("legacy-combined-delete");
	const native = await createChat();
	for (const id of [native, history]) coverage.append({ chatId: id, fp: `trace-${id}`, tokens: 1, foldedAt: "t" });
	const before = coverage.read();
	const histories = [native, history].map((id) => fs.readFileSync(file(id)));
	const del = (sourceIds: string[], deleteSessions: boolean) => deleteSources(request("/api/graph/sources", "DELETE", { sourceIds, folderIds: [], deleteSessions }));
	const refused = await del([native, history], true);
	assert.equal(refused.status, 409);
	assert.equal((await refused.json()).code, "record-kind-unavailable");
	assert.deepEqual(coverage.read(), before);
	assert.deepEqual([native, history].map((id) => fs.readFileSync(file(id))), histories);
	assert.equal((await del([history], false)).status, 200);
	assert.ok(!coverage.read().some((row) => row.chatId === history));
	assert.deepEqual(fs.readFileSync(file(history)), histories[1]);
	assert.equal((await del([native], true)).status, 200);
	assert.ok(!fs.existsSync(file(native)));
	assert.ok(!coverage.read().some((row) => row.chatId === native));
});

test("a parked dismissal is dropped permanently if its exact session registration is replaced", async () => {
	const def = definition("dismiss");
	let off = context.registerSessionKind(def); // unavailable record does not prevent dismissal
	try {
		for (const replaced of [true, false]) {
			const id = await createChat(`${PLUGIN}:${def.id}`);
			const occurrence = { messageId: "pose", contentIndex: 0, toolCallId: "call", toolName: "plugin_code" };
			const message = {
				...fauxAssistantMessage([fauxToolCall(occurrence.toolName, { question: "Why?", payload: {} }, { id: occurrence.toolCallId })], { stopReason: "toolUse" }), id: occurrence.messageId,
				lhQuestions: { 0: { pluginId: PLUGIN, typeId: "code", label: "Code", variant: "probe", questionId: "question", occurrence, contractVersion: 1, protocolVersion: 1,
					input: { question: "Why?", payload: {} }, questionSchema: { type: "object" }, answerSchema: { type: "string" }, showThinking: false } },
			} as LhMessage;
			chatStore.saveMessages(id, [message]);
			const before = fs.readFileSync(file(id));
			const owner = claimPreparingTurn(id);
			assert.ok(owner);
			try {
				const response = await dismiss(request(`/api/chats/${id}/dismiss`, "POST", { input: { type: "dismiss-plugin-question", questionId: "question", occurrence } }), params(id));
				assert.equal(response.status, 202, await response.clone().text());
				if (replaced) { off(); off = context.registerSessionKind(def); }
				applyParkedDismissal(chatStore, id);
				applyParkedDismissal(chatStore, id);
				if (replaced) assert.deepEqual(fs.readFileSync(file(id)), before);
				else assert.equal(pendingPluginQuestionOf(chatStore.getChat(id)!.messages), undefined);
			} finally { owner.finish(); }
		}
	} finally { off(); }
});
