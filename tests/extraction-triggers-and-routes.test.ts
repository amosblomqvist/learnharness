import assert from "node:assert/strict";
import { after, it } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFauxCore, createProvider, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { getBuiltinModels } from "@earendil-works/pi-ai/providers/all";
import { messageFingerprint } from "../src/core/coverage.ts";
import { newUserMessage, type LhMessage } from "../src/core/native-messages.ts";
import type { EmissionStats } from "../src/core/graph.ts";

// Real route and app composition, with an isolated synthetic data store and
// no upstream requests. Inference below uses only a locally registered faux
// provider; the subscription catalog test uses fake desktop IPC.
const root = mkdtempSync(join(tmpdir(), "lh-extraction-routes-"));
process.env.LH_DATA_DIR = join(root, "data");
process.env.LH_AUTH_FILE = join(root, "auth.json");
writeFileSync(process.env.LH_AUTH_FILE, "{}");
delete process.env.OPENAI_API_KEY;
const realFetch = globalThis.fetch;
globalThis.fetch = async () => { throw new Error("Unexpected network in extraction route tests"); };
after(() => {
	globalThis.fetch = realFetch;
	rmSync(root, { recursive: true, force: true });
});
const { POST } = await import("../app/api/graph/coverage/extract/route.ts");
const { GET } = await import("../app/api/chats/[id]/route.ts");
const { extraction, sessionCoverage, stores } = await import("../src/server/index.ts");
const { piModels } = await import("../src/agent/models.ts");
const { chatGPTModels } = await import("../src/agent/chatgpt-bridge.ts");

function assistant(id: string, text: string): Extract<LhMessage, { role: "assistant" }> {
	return {
		id, role: "assistant", api: "anthropic-messages", provider: "anthropic", model: "fixture",
		content: [{ type: "text", text }], stopReason: "stop", timestamp: 1,
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
	};
}

function chat(messages: LhMessage[] = [assistant("a1", "A concept worth extracting.")], kind?: "practice") {
	const record = stores.chatStore.createChat("Synthetic route fixture", kind);
	stores.chatStore.saveMessages(record.id, messages);
	return record.id;
}

function post(rawBody: string) {
	return POST(new Request("http://localhost/api/graph/coverage/extract", {
		method: "POST", headers: { "content-type": "application/json" }, body: rawBody,
	}));
}
const extract = (chatId: string) => post(JSON.stringify({ chatId }));
const readChat = (id: string, query = "") =>
	GET(new Request(`http://localhost/api/chats/${id}${query}`), { params: Promise.resolve({ id }) });

it("coverage-only GET preserves coverage without transferring or caching the transcript", async () => {
	const image = { type: "image" as const, mimeType: "image/png", data: Buffer.alloc(512 * 1024, 3).toString("base64") };
	const prose = assistant("covered", "A concept worth extracting.");
	const messages: LhMessage[] = [
		newUserMessage("Synthetic private prompt", [image]), prose,
		{ ...assistant("subscription", "Another idea."), provider: "chatgpt", api: "openai-responses" },
		{ ...assistant("cli", "A CLI explanation."), provider: "claude-code" },
		{ ...assistant("native", "A native explanation."), provider: "antigravity" },
	];
	const id = chat(messages);
	stores.chatStore.saveSettings(id, { model: { provider: "antigravity", id: "fixture-not-offered" } });
	const resume = { sessionId: "private-native-resume-fixture", messageCount: messages.length, fingerprint: "a".repeat(64) };
	stores.chatStore.saveAntigravityResume(id, resume);
	assert.deepEqual(stores.chatStore.getChat(id)?.antigravityResume, resume);
	const response = await readChat(id, "?view=coverage");
	assert.equal(response.status, 200);
	assert.equal(response.headers.get("cache-control"), "no-store");
	const wire = await response.text();
	assert.ok(Buffer.byteLength(wire) < 1024, "coverage wire size is independent of the stored attachment");
	const full = await readChat(id);
	assert.equal(full.status, 200);
	const fullWire = await full.text();
	assert.ok(fullWire.includes(image.data), "the ordinary session GET still returns its full transcript");
	assert.ok(!fullWire.includes(resume.sessionId), "the ordinary session GET still redacts the native reference");
	const fullRecord = JSON.parse(fullWire);
	assert.equal(fullRecord.messages.length, messages.length + 1, "the ordinary GET still projects an unavailable native continuation");
	assert.match(fullRecord.messages.at(-1).errorMessage, /Antigravity model metadata is not available/);
	const { coverage } = fullRecord;
	assert.equal(coverage.totalMessages, messages.length, "coverage does not count read-time projection errors");
	assert.deepEqual(JSON.parse(wire), { coverage }, "no transcript, settings, resume reference or other chat data");
	assert.equal(coverage.uncoveredCount, 4);

	// A fold changes the derived coverage on the next read, without a chat write.
	const foldedAt = "2026-09-24T11:30:00Z";
	stores.graphStore.appendCoverage({ chatId: id, fp: messageFingerprint(prose), foldedAt, tokens: 10 });
	const updated = await (await readChat(id, "?view=coverage")).json();
	assert.equal(updated.coverage.coveredCount, 1);
	assert.equal(updated.coverage.uncoveredCount, 3);
	assert.equal(updated.coverage.lastFoldedAt, foldedAt);
	assert.deepEqual(updated, { coverage: (await (await readChat(id)).json()).coverage });
});

it("coverage-only GET preserves the missing-session contract", async () => {
	const response = await readChat("chat_missing_route_test", "?view=coverage");
	assert.equal(response.status, 404);
	assert.deepEqual(await response.json(), { error: "Not found" });
});

it("validates JSON body, chat existence, and practice kind (400 / 404)", async () => {
	for (const body of ["{bad json", "null", "[]", '{"chatId":""}']) assert.equal((await post(body)).status, 400);
	assert.equal((await extract("chat_missing_route_test")).status, 404);
	assert.equal((await extract(chat([], "practice"))).status, 400);
});

it("real readiness refusals return typed 503 before any model run; an empty chat is a 200 no-op", async () => {
	stores.settingsStore.writeSettings({ version: 1 });
	const id = chat();
	let response = await extract(id);
	assert.equal(response.status, 503);
	assert.equal((await response.json()).code, "models_not_configured");
	assert.equal(sessionCoverage(id)?.running, false);

	// Even an unavailable model id must surface the missing API key first.
	stores.settingsStore.writeSettings({ version: 1, models: { cheap: { model: { provider: "openai", id: "fixture-not-in-catalog" } } } });
	response = await extract(id);
	assert.equal(response.status, 503);
	const body = await response.json();
	assert.equal(body.code, "provider_key_missing");
	assert.equal(body.provider, "openai");
	assert.equal(sessionCoverage(id)?.running, false);
	assert.equal(stores.chatStore.getChat(id)?.extractions?.length ?? 0, 0);
	assert.equal(stores.graphStore.readCoverage().filter((entry) => entry.chatId === id).length, 0);

	response = await extract(chat([]));
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), { started: false });
});

it("refreshes a cold subscription catalog before checking connection/model readiness", async () => {
	const send = Object.getOwnPropertyDescriptor(process, "send");
	const connected = Object.getOwnPropertyDescriptor(process, "connected");
	const oldMarker = process.env.LH_DESKTOP_SERVER;
	const oldSecret = process.env.LH_DESKTOP_API_SECRET;
	const offered = getBuiltinModels("openai").find((m) => m.api === "openai-responses")!;
	const operations: string[] = [];
	process.env.LH_DESKTOP_SERVER = "1";
	process.env.LH_DESKTOP_API_SECRET = "d".repeat(64);
	Object.defineProperty(process, "connected", { configurable: true, value: true });
	Object.defineProperty(process, "send", { configurable: true, value: (message: { op: string; id: string }, cb?: () => void) => {
		operations.push(message.op);
		cb?.();
		// Return only a synthetic model catalog; never supply a lease/credential.
		queueMicrotask(() => (process.emit as (name: string, packet: unknown) => boolean)("message", {
			channel: "lh:chatgpt", id: message.id, op: message.op, ok: true,
			value: { epoch: 1, authorityRevision: 1, revision: 1, accountId: "fixture",
				status: { available: true, pending: false, allowBackgroundUse: true, activeId: "fixture",
					accounts: [{ id: "fixture", connected: true, background: false, planEnabled: true }], error: null },
				models: [{ id: offered.id, name: offered.name }] },
		}));
		return true;
	} });
	try {
		assert.equal(chatGPTModels().length, 0);
		stores.settingsStore.writeSettings({ version: 1, models: { cheap: { model: { provider: "chatgpt", id: "not-offered" } } } });
		const id = chat();
		const response = await extract(id);
		assert.equal(response.status, 503);
		assert.equal((await response.json()).code, "model_unavailable", "connected but absent model is not a missing key");
		assert.deepEqual(operations, ["models"]);
		assert.ok(chatGPTModels().some((model) => model.id === offered.id));
		assert.match(sessionCoverage(id)?.lastError ?? "", /model is unavailable/i);
		assert.equal(sessionCoverage(id)?.running, false);
	} finally {
		if (oldMarker === undefined) delete process.env.LH_DESKTOP_SERVER; else process.env.LH_DESKTOP_SERVER = oldMarker;
		if (oldSecret === undefined) delete process.env.LH_DESKTOP_API_SECRET; else process.env.LH_DESKTOP_API_SECRET = oldSecret;
		if (send) Object.defineProperty(process, "send", send); else delete process.send;
		if (connected) Object.defineProperty(process, "connected", connected); else delete (process as { connected?: boolean }).connected;
	}
});

it("real admitted run uses configured chunk size, observes single-flight, and checkpoints each batch", async () => {
	const faux = createFauxCore({});
	const provider = "extraction-fixture";
	const model = { ...faux.getModel(), provider, id: "fixture" };
	let release!: () => void;
	const gate = new Promise<void>((resolve) => { release = resolve; });
	const findings = () => fauxAssistantMessage([fauxToolCall("submit_findings", { propositions: [], chains: [] })], { stopReason: "toolUse" });
	const review = () => fauxAssistantMessage([fauxToolCall("submit_review", { links: [] })], { stopReason: "toolUse" });
	faux.setResponses([async () => { await gate; return findings(); }, review, findings, review]);
	piModels().setProvider(createProvider({ id: provider, models: [model], auth: { apiKey: { name: "fixture", resolve: async () => ({ auth: {} }) } }, api: { stream: faux.streamSimple, streamSimple: faux.streamSimple } }));
	stores.settingsStore.writeSettings({ version: 1, graph: { extractionChunkTokens: 500 }, models: { cheap: { model: { provider, id: model.id } } } });
	// At 500 tokens each message goes in its own job; at factory 4096 both
	// would fit one job. The app must use precisely the saved setting.
	const id = chat([assistant("a1", "First idea. ".repeat(240)), assistant("a2", "Second idea. ".repeat(240))]);
	const originalStart = extraction.startExtraction;
	let done: Promise<EmissionStats> | undefined;
	extraction.startExtraction = async (chatId) => {
		const result = await originalStart(chatId);
		if (result.status === "started") done = result.done;
		return result;
	};
	try {
		const response = await extract(id);
		assert.equal(response.status, 202);
		assert.deepEqual(await response.json(), { started: true });
		assert.equal(sessionCoverage(id)?.running, true);
		assert.equal((await extract(id)).status, 409);
		release();
		assert.ok(done);
		await done;
		assert.equal(sessionCoverage(id)?.running, false);
		assert.equal(sessionCoverage(id)?.lastError, null);
		assert.equal(sessionCoverage(id)?.uncoveredCount, 0);
		assert.equal(stores.chatStore.getChat(id)?.extractions?.length, 2, "one usage record per configured batch");
		const noOp = await extract(id);
		assert.equal(noOp.status, 200);
		assert.deepEqual(await noOp.json(), { started: false });
		assert.equal(stores.chatStore.getChat(id)?.extractions?.length, 2);
	} finally {
		release();
		await done;
		extraction.startExtraction = originalStart;
		piModels().deleteProvider(provider);
	}
});
