import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { PluginBackendContext } from "../src/core/plugins.ts";
import type { LhMessage } from "../src/core/native-messages.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-saved-binding-"));
const data = path.join(root, "data");
process.env.LH_DATA_DIR = data;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
process.env.OPENROUTER_API_KEY = "offline-presence-only";
const fetchBefore = globalThis.fetch;
globalThis.fetch = async () => { throw new Error("Unexpected external fetch"); };
const PLUGIN = "kinds-fixture", LESSON = `${PLUGIN}:lesson`, NOTEBOOK = `${PLUGIN}:notebook`;
fs.cpSync(path.resolve("tests/fixtures/session-kinds-plugin"), path.join(data, "plugins", PLUGIN, "dist"), { recursive: true });

const { chatStore } = await import("../src/store/chats.ts");
const { getPluginHost } = await import("../src/server/plugins.ts");
const { newUserMessage, pendingPluginQuestionOf } = await import("../src/core/native-messages.ts");
const { handleChatRequest } = await import("../src/server/chat-handler.ts");
const { createProberAgent } = await import("../src/agent/teacher-agent.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { stores: { jobStore } } = await import("../src/server/stores.ts");
const { POST: create } = await import("../app/api/chats/route.ts");
const { GET: view, PUT: rename, DELETE: remove } = await import("../app/api/chats/[id]/route.ts");
const { GET: exportMarkdown } = await import("../app/api/chats/[id]/markdown/route.ts");
const { POST: sideAsk } = await import("../app/api/chats/[id]/side-chats/route.ts");
const { POST: extract } = await import("../app/api/graph/coverage/extract/route.ts");
const { PUT: settings } = await import("../app/api/settings/[section]/route.ts");
const host = await getPluginHost();
await host.setCommunityEnabled(true);
await host.setEnabled(PLUGIN, true);
const context = async () => await host.call(PLUGIN, "context") as PluginBackendContext;
after(async () => { await host.dispose(); globalThis.fetch = fetchBefore; fs.rmSync(root, { recursive: true, force: true }); });

const req = (url: string, method = "GET", body?: unknown) => new Request(`http://fixture${url}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const file = (id: string) => path.join(data, "chats", `${id}.json`);
const bytes = (id: string) => fs.readFileSync(file(id), "utf8");
const read = (id: string) => JSON.parse(bytes(id));
const get = async (id: string) => (await view(req(`/api/chats/${id}`), ctx(id))).json();
const turn = (id: string, factory?: Parameters<typeof handleChatRequest>[1]) => handleChatRequest(req("/api/chat", "POST", { chatId: id, input: { type: "text", text: "A draft worth saving." } }), factory);
const manual = (id: string) => extract(req("/api/graph/coverage/extract", "POST", { chatId: id }));
const del = (id: string, mode: "preserve" | "purge") => remove(req(`/api/chats/${id}?mode=${mode}`, "DELETE"), ctx(id));
const retitle = (id: string) => rename(req(`/api/chats/${id}`, "PUT", { title: "Renamed history" }), ctx(id));
const createRoute = (kind?: string) => create(req("/api/chats", "POST", { title: "Binding fixture", ...(kind === undefined ? {} : { kind }) }));
async function createChat(kind?: string): Promise<string> {
	const response = await createRoute(kind);
	assert.equal(response.status, 200, await response.clone().text());
	return (await response.json()).id;
}
async function runTurn(id: string) {
	chatStore.saveSettings(id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
	const faux = createFauxCore({});
	faux.setResponses([fauxAssistantMessage("A fixture reply without extraction.")]);
	const response = await turn(id, opts => createProberAgent({ chatId: id, chatStore, jobStore, spawn: () => assert.fail("fixture spawned a model job"), deliver() {} }, { ...opts, engine: { model: faux.getModel(), streamFn: faux.streamSimple } }));
	assert.equal(response.status, 200, await response.clone().text());
	const active = runningTurn(id);
	if (active) await new Response(active.subscribe()).text();
	assert.ok(chatStore.getChat(id)?.messages.some(message => message.role === "assistant"));
}

// A real saved question shape, deliberately unreadable by the current
// protocol. GET normally appends a quiet cancellation, so it detects a write
// even if no provider or live question registration is available.
function unreadableQuestion(): LhMessage {
	const occurrence = { messageId: "pose", contentIndex: 0, toolCallId: "call", toolName: "plugin_code" };
	return {
		...fauxAssistantMessage([fauxToolCall(occurrence.toolName, { question: "Why?", payload: {} }, { id: occurrence.toolCallId })], { stopReason: "toolUse" }),
		id: occurrence.messageId,
		lhQuestions: { 0: { protocolVersion: 99, pluginId: PLUGIN, typeId: "code", label: "Code", variant: "probe", questionId: "unreadable", occurrence, contractVersion: 1,
			input: { question: "Why?", payload: {} }, questionSchema: { type: "object" }, answerSchema: { type: "string" }, showThinking: false, requiresAnswerRefinement: false } },
	} as unknown as LhMessage;
}

async function checkReadOnly(id: string, reason: RegExp, shape?: string) {
	const before = bytes(id);
	const history = await get(id);
	assert.equal(bytes(id), before, "GET must not reconcile read-only history");
	assert.equal(history.sessionKind.available, false);
	assert.equal(history.sessionKind.shape, shape);
	assert.match(history.sessionKind.reason, reason);
	assert.equal(history.coverage.record.available, false);
	assert.equal(history.messages.length, read(id).messages.length);
	const response = await turn(id, () => assert.fail("read-only chat reached an agent factory"));
	assert.equal(response.status, 409);
	assert.equal((await response.json()).code, "session-kind-unavailable");
	const side = await sideAsk(req(`/api/chats/${id}/side-chats`, "POST", { text: "Explain", quotes: [], anchor: { messageId: "pose", blockIndex: 0, partId: "pose-t0", blockText: "Why?" } }), ctx(id));
	assert.equal(side.status, 409, await side.clone().text());
	assert.equal((await side.json()).code, "session-kind-unavailable");
	assert.equal((await manual(id)).status, 409);
	assert.deepEqual(await (await context()).records.extractNow(id), { status: "refused", reason: "unavailable" });
	assert.equal((await del(id, "purge")).status, 409);
	assert.equal(bytes(id), before, "refused work must never write the saved transcript or stamp");
	assert.equal((await exportMarkdown(req(`/api/chats/${id}/markdown`), ctx(id))).status, 200);
	assert.equal((await retitle(id)).status, 200);
	assert.deepEqual(read(id), { ...JSON.parse(before), title: "Renamed history", titleRenamed: true });
	assert.equal((await del(id, "preserve")).status, 200);
	assert.equal(fs.existsSync(file(id)), false);
}

test("native create and re-save round-trip stays v2; a bound plugin chat stays v3", async () => {
	for (const kind of [undefined, "teach", "practice", LESSON]) {
		const id = await createChat(kind);
		const saved = read(id);
		assert.equal(saved.version, kind === LESSON ? 3 : 2);
		assert.equal(saved.kind, kind === "teach" ? undefined : kind);
		assert.deepEqual(saved.sessionKindBinding, kind === LESSON ? { shape: "teaching", recordKindId: NOTEBOOK } : undefined);
		assert.deepEqual(chatStore.getChat(id), saved);
		const learning = (await context()).learning;
		assert.ok(!Object.hasOwn(learning.getSession(id)!, "sessionKindBinding"), "the SDK view does not publish bind authority");
		assert.ok(!Object.hasOwn(learning.listSessions().find(session => session.id === id)!, "sessionKindBinding"));
		assert.ok(!Object.hasOwn(await get(id), "sessionKindBinding"));
		const messages = [newUserMessage("Persist this.")];
		chatStore.saveMessages(id, messages);
		assert.equal((await retitle(id)).status, 200);
		const updated = read(id);
		assert.deepEqual(updated, { ...saved, title: "Renamed history", titleRenamed: true, messages, updatedAt: updated.updatedAt });
	}
	const ids = fs.readdirSync(path.join(data, "chats"));
	assert.equal((await createRoute(`${PLUGIN}:not-registered`)).status, 400);
	assert.deepEqual(fs.readdirSync(path.join(data, "chats")), ids, "a missing kind cannot leave an orphan chat");
});

test("v3 missing its binding and v1/v2 experiments stay history-only even with the active kind present", async () => {
	const messages = [unreadableQuestion()];
	assert.equal(pendingPluginQuestionOf(messages), undefined);
	// Native control pins that the exact same history would reconcile.
	const native = await createChat();
	chatStore.saveMessages(native, messages);
	assert.notEqual((await get(native)).messages.length, messages.length);
	for (const version of [undefined, 1, 2, 3]) {
		const id = `history-${version}`;
		const history = { id, title: "Older history", createdAt: "t", updatedAt: "t", messages, kind: LESSON, version,
			...(version === 2 ? { sessionKindBinding: { shape: "teaching", recordKindId: NOTEBOOK, experimentalField: true } } : {}) };
		fs.writeFileSync(file(id), JSON.stringify(history));
		await checkReadOnly(id, /no saved binding/i);
	}
});

test("same ID reinstalled with a different shape or record cannot take over a saved binding", async () => {
	const live = await context();
	const id = `${PLUGIN}:reinstalled`;
	const original = { id: "reinstalled", label: "Reinstalled", shape: "practice" as const, record: NOTEBOOK, prompts: { practice: "p" } };
	for (const mismatch of ["shape", "record"] as const) {
		const unregister = live.registerSessionKind(original);
		const saved = await createChat(id);
		chatStore.saveMessages(saved, [unreadableQuestion()]);
		unregister();
		assert.equal((await get(saved)).sessionKind.available, false);
		const off = live.registerSessionKind(mismatch === "shape"
			? { id: original.id, label: original.label, record: original.record, prompts: { prober: "p", teacher: "t" } }
			: { ...original, record: "graph" });
		try { await checkReadOnly(saved, /no longer matches/i, "practice"); }
		finally { off(); }
	}
});

test("a declared record may be missing at creation or disappear later; only extraction and explicit purge refuse", async () => {
	const kind = `${PLUGIN}:cross`, recordKindId = `${PLUGIN}:late-record`;
	const live = await context();
	const offKind = live.registerSessionKind({ id: "cross", record: recordKindId, label: "Cross", prompts: { prober: "p", teacher: "t" } });
	let drops = 0;
	try {
		const missing = await createChat(kind);
		assert.deepEqual(chatStore.getChat(missing)?.sessionKindBinding, { shape: "teaching", recordKindId });
		const source = { id: "late-record", label: "Late", extract() { drops++; } };
		const offRecord = live.registerRecordKind(source);
		const existing = await createChat(kind);
		assert.equal((await get(existing)).coverage.record.available, true);
		offRecord();
		for (const id of [missing, existing]) {
			await runTurn(id);
			const history = await get(id);
			assert.equal(history.sessionKind.available, true);
			assert.deepEqual(history.coverage.record, { available: false, id: recordKindId, label: null, chunkTokens: null });
			assert.equal((await manual(id)).status, 409);
			assert.equal((await del(id, "purge")).status, 409);
		}
		const restore = live.registerRecordKind(source);
		try {
			assert.equal((await get(existing)).coverage.record.available, true);
			assert.equal(drops, 0, "record restoration does not replay paused work");
			assert.deepEqual(await live.records.extractNow(existing), { status: "done", batches: 1 });
			assert.equal(drops, 1);
			assert.equal((await del(missing, "preserve")).status, 200);
		} finally { restore(); }
	} finally { offKind(); }
});

test("extraction Off doesn't gate creation or continuation", async () => {
	const beforeOff = await createChat(LESSON);
	const put = (body: unknown) => settings(req("/api/settings/records", "PUT", body), { params: Promise.resolve({ section: "records" }) });
	assert.equal((await put({ [NOTEBOOK]: { extraction: false } })).status, 200);
	try {
		const duringOff = await createChat(LESSON);
		for (const id of [beforeOff, duringOff]) {
			await runTurn(id);
			const history = await get(id);
			assert.equal(history.sessionKind.available, true);
			assert.equal(history.coverage.record.extraction, false);
			assert.equal((await (await manual(id)).json()).code, "record-extraction-disabled");
			assert.deepEqual(await (await context()).records.extractNow(id), { status: "refused", reason: "extraction-off" });
		}
		assert.equal((await put({})).status, 200);
		assert.equal((await get(duringOff)).coverage.coveredCount, 0, "On does not replay or auto-admit old work");
		assert.deepEqual(await (await context()).records.extractNow(duringOff), { status: "done", batches: 1 });
	} finally { await put({}); }
});

test("the graph switch also suppresses extraction, not conversation, for a graph-bound plugin chat", async () => {
	const put = (body: unknown) => settings(req("/api/settings/graph", "PUT", body), { params: Promise.resolve({ section: "graph" }) });
	assert.equal((await put({ enabled: false })).status, 200);
	try {
		const id = await createChat(`${PLUGIN}:graph-lesson`);
		assert.deepEqual(chatStore.getChat(id)?.sessionKindBinding, { shape: "teaching", recordKindId: "graph" });
		await runTurn(id);
		const history = await get(id);
		assert.equal(history.sessionKind.available, true);
		assert.equal(history.coverage.record.extraction, false);
		const response = await manual(id);
		assert.equal(response.status, 409);
		assert.equal((await response.json()).code, "record-extraction-disabled");
	} finally { await put({}); }
});
