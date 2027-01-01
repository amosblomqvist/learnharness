import assert from "node:assert/strict";
import { after, it } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFauxCore, createProvider, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { getBuiltinModels } from "@earendil-works/pi-ai/providers/all";
import { CUSTOM_PROVIDER } from "../src/core/auth-keys.ts";
import { messageFingerprint } from "../src/core/coverage.ts";
import { newUserMessage, type LhMessage } from "../src/core/native-messages.ts";
import { providerKeyMissing } from "../src/core/settings.ts";
import type { EmissionStats } from "../src/core/graph.ts";
import type { SessionCoverage } from "../src/server/chats.ts";

// Real route and app composition, with an isolated synthetic data store and
// no upstream requests. Inference below uses only a locally registered faux
// provider; the subscription catalog test uses fake desktop IPC.
const root = mkdtempSync(join(tmpdir(), "lh-extraction-routes-"));
process.env.LH_DATA_DIR = join(root, "data");
const authFile = join(root, "auth.json");
process.env.LH_AUTH_FILE = authFile;
writeFileSync(authFile, "{}");
delete process.env.OPENAI_API_KEY;
const realFetch = globalThis.fetch;
globalThis.fetch = async () => { throw new Error("Unexpected network in extraction route tests"); };
after(() => {
	globalThis.fetch = realFetch;
	rmSync(root, { recursive: true, force: true });
});
const { POST } = await import("../app/api/graph/coverage/extract/route.ts");
const { GET: getChatRoute } = await import("../app/api/chats/[id]/route.ts");
const keysRoute = await import("../app/api/keys/[id]/route.ts");
const { extraction, sessionCoverage, stores, deleteChatSession, isTurnRunning } = await import("../src/server/index.ts");
const { createExtractionPipeline, isChatExtractionRunning, extractionStatuses } = await import("../src/agent/subagents/extraction.ts");
const { folderDeletionScope } = await import("../src/core/session-folders.ts");
const { subscribe } = await import("../src/core/events.ts");
const { chatDeletionReserved, reserveChatDeletion } = await import("../src/server/chat-deletion-reservation.ts");
const { deleteSources, deleteFolderWithSessions } = await import("../src/server/source-deletion.ts");
const { sourceDirectory } = await import("../src/server/source-organization.ts");
const { awaitCompaction, compactionInFlight, kickCompaction } = await import("../src/server/compaction.ts");
const { piModels } = await import("../src/agent/models.ts");
const { chatGPTModels } = await import("../src/agent/chatgpt-bridge.ts");
const { authorizeFixture } = await import("./helpers/custom-provider-auth.ts");
const { persistCustomAuth } = await import("../src/server/custom-provider-auth.ts");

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
	getChatRoute(new Request(`http://localhost/api/chats/${id}${query}`), { params: Promise.resolve({ id }) });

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
	assert.deepEqual(fullRecord.messages, JSON.parse(JSON.stringify(messages)), "a cold native continuation does not invent a failed turn");
	const { coverage } = fullRecord;
	assert.equal(coverage.totalMessages, messages.length, "coverage does not count read-time projection errors");
	assert.deepEqual(JSON.parse(wire), { coverage }, "no transcript, settings, resume reference or other chat data");
	assert.equal(coverage.uncoveredCount, 4);

	// A fold changes the derived coverage on the next read, without a chat write.
	const foldedAt = "2026-09-24T11:30:00Z";
	stores.coverage.append({ chatId: id, fp: messageFingerprint(prose), foldedAt, tokens: 10 });
	const updated = await (await readChat(id, "?view=coverage")).json();
	assert.equal(updated.coverage.coveredCount, 1);
	assert.equal(updated.coverage.uncoveredCount, 3);
	assert.equal(updated.coverage.lastFoldedAt, foldedAt);
	assert.deepEqual(updated, { coverage: (await (await readChat(id)).json()).coverage });
});

it("coverage-only GET preserves the missing-session contract", async () => {
	const response = await readChat("chat_missing_route_test", "?view=coverage");
	assert.equal(response.headers.get("cache-control"), "no-store");
	assert.equal(response.status, 404);
	assert.deepEqual(await response.json(), { error: "Not found" });
});

async function readCoverage(id: string): Promise<SessionCoverage | null> {
	const response = await getChatRoute(new Request(`http://localhost/api/chats/${id}`), { params: Promise.resolve({ id }) });
	assert.equal(response.status, 200);
	return (await response.json()).coverage;
}

const openAIKeyParams = { params: Promise.resolve({ id: "OPENAI_API_KEY" }) };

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
	assert.equal((await sessionCoverage(id))?.running, false);

	// Even an unavailable model id must surface the missing API key first.
	stores.settingsStore.writeSettings({ version: 1, models: { cheap: { model: { provider: "openai", id: "fixture-not-in-catalog" } } } });
	response = await extract(id);
	assert.equal(response.status, 503);
	const body = await response.json();
	assert.equal(body.code, "provider_key_missing");
	assert.equal(body.provider, "openai");
	assert.equal((await sessionCoverage(id))?.running, false);
	assert.equal(stores.chatStore.getChat(id)?.extractions?.length ?? 0, 0);
	assert.equal(stores.coverage.read().filter((entry) => entry.chatId === id).length, 0);

	response = await extract(chat([]));
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), { started: false });
});

it("a full Graph ring follows local model/key setup without extraction, even after a manual refusal", async (t) => {
	const start = t.mock.method(extraction, "startExtraction");
	const run = t.mock.method(extraction, "runExtraction");
	const version = 1;
	const graph = { extractionChunkTokens: 500 };
	stores.settingsStore.writeSettings({ version, graph });
	const id = chat([assistant("full", "A concept worth extracting. ".repeat(240))]);
	const record = stores.chatStore.getChat(id);
	const readGraphAndCoverage = () => [stores.graphStore.readSources(), stores.graphStore.readNodes(), stores.graphStore.readChains(), stores.coverage.read()];
	const before = readGraphAndCoverage();
	const initial = await readCoverage(id);
	assert.ok(initial && initial.uncoveredTokens >= graph.extractionChunkTokens);
	assert.match(initial.setupHint ?? "", /No model configured/);
	assert.equal(initial.lastError, null, "this is not failed-run history");

	const models = { cheap: { model: { provider: "openai", id: "fixture-not-in-catalog" } } };
	stores.settingsStore.writeSettings({ version, graph, models });
	const keyless = (await readCoverage(id))?.setupHint;
	assert.match(keyless ?? "", /No OpenAI key is set/);
	const refused = await extract(id);
	assert.equal(refused.status, 503);
	assert.equal((await refused.json()).code, "provider_key_missing");
	assert.equal((await readCoverage(id))?.setupHint, keyless, "a refused Extract does not dismiss the notice");

	try {
		writeFileSync(authFile, "{invalid");
		try {
			assert.equal((await readCoverage(id))?.setupHint, undefined, "unreadable authorization is not known key absence");
		} finally { writeFileSync(authFile, "{}"); }
		assert.equal((await readCoverage(id))?.setupHint, keyless, "a readable empty key store confirms the missing key");

		const bindKey = (name: string) => keysRoute.PUT(new Request(`http://localhost/api/keys/${name}`, {
			method: "PUT", body: JSON.stringify({ value: "synthetic-test-key-not-a-credential" }),
		}), { params: Promise.resolve({ id: name }) });
		assert.equal((await bindKey("ANTHROPIC_API_KEY")).status, 200);
		assert.equal((await readCoverage(id))?.setupHint, keyless, "an unrelated key cannot dismiss the notice");
		assert.equal((await bindKey("OPENAI_API_KEY")).status, 200);
		const ready = await readCoverage(id);
		assert.equal(ready?.setupHint, undefined, "key presence is enough to dismiss this hint, not proof the model is runnable");
		assert.equal(ready?.uncoveredTokens, initial.uncoveredTokens);
		assert.equal(ready?.running, false);
		assert.equal(ready?.lastError, null);
		assert.deepEqual(stores.chatStore.getChat(id), record);
		assert.equal(start.mock.callCount(), 1, "only the explicit manual request attempted a start");
		assert.equal(run.mock.callCount(), 0, "reads and saves do not trigger automatic extraction");
		assert.deepEqual(readGraphAndCoverage(), before);
	} finally {
		await keysRoute.DELETE(new Request("http://localhost/api/keys/OPENAI_API_KEY", { method: "DELETE" }), openAIKeyParams);
		await keysRoute.DELETE(new Request("http://localhost/api/keys/ANTHROPIC_API_KEY", { method: "DELETE" }), { params: Promise.resolve({ id: "ANTHROPIC_API_KEY" }) });
	}
});

it("only claims a custom API key is missing for a matching API-key binding", async () => {
	const id = chat([assistant("full", "A concept worth extracting. ".repeat(240))]);
	const endpoint = { id: CUSTOM_PROVIDER.id, baseUrl: "http://fixture.invalid/v1", authMode: "apiKey" as const, models: [{ id: "fixture" }] };
	const settings = { version: 1, graph: { extractionChunkTokens: 500 }, models: { cheap: { model: { provider: CUSTOM_PROVIDER.id, id: "fixture" } } } };
	try {
		const bound = authorizeFixture(endpoint, "synthetic-test-key-not-a-credential");
		stores.settingsStore.writeSettings({ ...settings, customProvider: bound });
		assert.equal((await readCoverage(id))?.setupHint, undefined, "bound key is present");
		stores.settingsStore.writeSettings({ ...settings, customProvider: { ...bound, baseUrl: "http://other-fixture.invalid/v1" } });
		assert.equal((await readCoverage(id))?.setupHint, undefined, "binding mismatch is not proof of key absence");
		stores.settingsStore.writeSettings({ ...settings, customProvider: authorizeFixture(endpoint) });
		assert.equal((await readCoverage(id))?.setupHint, providerKeyMissing(CUSTOM_PROVIDER.id, ["cheap"]).error);
		stores.settingsStore.writeSettings({ ...settings, customProvider: authorizeFixture({ ...endpoint, authMode: "keyless" }) });
		assert.equal((await readCoverage(id))?.setupHint, undefined, "an explicitly keyless endpoint does not need a key");
	} finally { persistCustomAuth(CUSTOM_PROVIDER.id, undefined, undefined); }
});

it("exposes no setup hint below budget, while starting, on deletion, or with Graph off or unavailable", async () => {
	const version = 1;
	const graph = { extractionChunkTokens: 500 };
	stores.settingsStore.writeSettings({ version, graph });
	const id = chat([assistant("full", "A concept worth extracting. ".repeat(240))]);
	assert.equal((await readCoverage(chat()))?.setupHint, undefined);
	assert.equal((await readCoverage(chat([assistant("full", "Practice prose. ".repeat(600))], "practice")))?.setupHint, undefined);
	assert.ok((await readCoverage(id))?.setupHint);
	const uninstalled = stores.chatStore.createChat("Uninstalled Graph-bound session", "fixture:lesson", { shape: "teaching", recordKindId: "graph" });
	stores.chatStore.saveMessages(uninstalled.id, [assistant("full", "A concept worth extracting. ".repeat(240))]);
	const unavailable = await readCoverage(uninstalled.id);
	assert.equal(unavailable?.record?.available, false);
	assert.equal(unavailable?.setupHint, undefined);
	const reserved = reserveChatDeletion([id]);
	assert.ok(reserved);
	try { assert.equal((await readCoverage(id))?.setupHint, undefined); }
	finally { reserved.release(); }

	const gate = Promise.withResolvers<void>();
	const start = createExtractionPipeline({ ...stores, prepareStages: () => gate.promise }).startExtraction(id);
	try {
		const queued = await readCoverage(id);
		assert.equal(queued?.running, true);
		assert.equal(queued?.setupHint, undefined);
	} finally {
		gate.resolve();
		await assert.rejects(start, { name: "ModelsNotConfiguredError" });
	}
	assert.ok((await readCoverage(id))?.setupHint);
	stores.settingsStore.writeSettings({ version, graph: { ...graph, enabled: false } });
	assert.equal((await readCoverage(id))?.setupHint, undefined);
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
		stores.settingsStore.writeSettings({ version: 1, graph: { extractionChunkTokens: 500 }, models: { cheap: { model: { provider: "chatgpt", id: "not-offered" } } } });
		const id = chat([assistant("full", "A concept worth extracting. ".repeat(240))]);
		assert.equal((await readCoverage(id))?.setupHint, undefined, "a cold subscription is not a missing API key");
		assert.deepEqual(operations, [], "reading local setup makes no IPC request or catalog discovery");
		const response = await extract(id);
		assert.equal(response.status, 503);
		assert.equal((await response.json()).code, "model_unavailable", "connected but absent model is not a missing key");
		assert.deepEqual(operations, ["models"]);
		assert.ok(chatGPTModels().some((model) => model.id === offered.id));
		assert.match((await sessionCoverage(id))?.lastError ?? "", /model is unavailable/i);
		assert.equal((await readCoverage(id))?.setupHint, undefined, "cached sign-in is not a verdict on this model");
		assert.equal((await sessionCoverage(id))?.running, false);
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
		assert.equal((await sessionCoverage(id))?.running, true);
		assert.equal((await extract(id)).status, 409);
		release();
		assert.ok(done);
		await done;
		assert.equal((await sessionCoverage(id))?.running, false);
		assert.equal((await sessionCoverage(id))?.lastError, null);
		assert.equal((await sessionCoverage(id))?.uncoveredCount, 0);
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

function putInFolder(id: string) {
	const container = sourceDirectory.change({ action: "create-folder", name: "Fixture folder", parentId: null }).createdFolderId!;
	const directory = sourceDirectory.change({ action: "move", kind: "source", id, parentId: container });
	return { container, scope: folderDeletionScope(directory, container)! };
}

// Real app pipeline with the reviewer's inter-batch event seam: no activity
// row is left, but the source still owns its claim and has a later batch.
for (const path of ["single", "folder", "graph-sources"] as const) it(`native batch gap: ${path} respects the live source claim`, { timeout: 5000 }, async () => {
	const id = chat([assistant("a1", "First idea. ".repeat(240)), assistant("a2", "Second idea. ".repeat(240))]);
	const { container, scope } = putInFolder(id);
	const faux = createFauxCore({});
	const provider = "between-batch-fixture";
	const model = { ...faux.getModel(), provider, id: "fixture" };
	const findings = (messageId: string, name: string) => () => fauxAssistantMessage([fauxToolCall("submit_findings", {
		propositions: [{ id: "p1", name, statement: `${name} is the subject of this fixture batch.`, aliases: [], messageId }], chains: [],
	})], { stopReason: "toolUse" });
	const review = () => fauxAssistantMessage([fauxToolCall("submit_review", { links: [] })], { stopReason: "toolUse" });
	faux.setResponses([findings("a1", "First idea"), review, findings("a2", "Second idea"), review]);
	let hadRow = false;
	let attempted = false;
	let requests = 0;
	let requestsAtGap = 0;
	let forbiddenRequests = 0;
	let firstBatch: ReturnType<typeof stores.coverage.read> = [];
	let operation: Promise<void> | undefined;
	let refusal: unknown;
	let success = false;
	const stream = (...args: Parameters<typeof faux.streamSimple>) => {
		requests++;
		if (chatDeletionReserved(id) || !stores.chatStore.getChat(id)) forbiddenRequests++;
		return faux.streamSimple(...args);
	};
	piModels().setProvider(createProvider({ id: provider, models: [model], auth: { apiKey: { name: "fixture", resolve: async () => ({ auth: {} }) } }, api: { stream, streamSimple: stream } }));
	stores.settingsStore.writeSettings({ version: 1, graph: { extractionChunkTokens: 500 }, models: { cheap: { model: { provider, id: model.id } } } });
	const rows = () => stores.coverage.read().filter(row => row.chatId === id);
	const graphAnchors = () => stores.graphStore.readNodes().flatMap(node => node.provenance.filter(point => point.chatId === id).map(point => point.messageId));
	const off = subscribe(event => {
		if (event.type !== "activity-changed" || attempted) return;
		if (extractionStatuses().some(row => row.chatId === id)) hadRow = true;
		else if (hadRow && isChatExtractionRunning(id)) {
			attempted = true;
			requestsAtGap = requests;
			firstBatch = rows();
			// Session deletion clears coverage, but preserve must keep the
			// first batch's graph contribution without materializing another.
			if (path === "single") operation = deleteChatSession(id, "preserve").then(result => { success = result.ok; });
			else if (path === "folder") operation = deleteFolderWithSessions(container, "preserve", scope).then(() => { success = true; }, error => { refusal = error; });
			else operation = deleteSources({ sourceIds: [id], folderIds: [container], deleteSessions: true }).then(() => { success = true; }, error => { refusal = error; });
		}
	});
	try {
		const started = await extraction.startExtraction(id);
		assert.equal(started.status, "started");
		await started.done;
		assert.ok(operation, "observer saw an empty dock row set while the source was in flight");
		await operation;
		assert.equal(requestsAtGap, 2);
		assert.equal(firstBatch.length, 1, "the already-completed batch committed normally");
		assert.equal(forbiddenRequests, 0, "no provider send while reserved or after unlink");
		assert.equal(chatDeletionReserved(id), false);
		if (path === "graph-sources") {
			assert.equal(success, false);
			assert.match(String(refusal), /An extraction is running/);
			assert.equal((refusal as { status: number }).status, 409);
			assert.equal((refusal as { code: string }).code, "extraction_running");
			assert.ok(stores.chatStore.getChat(id), "busy combined deletion did not unlink");
			assert.deepEqual(folderDeletionScope(sourceDirectory.read(), container), scope);
			assert.equal(requests, 4, "refusal releases the reservation without cancelling the existing extraction");
			assert.equal(rows().length, 2);
			assert.deepEqual(rows()[0], firstBatch[0]);
			assert.deepEqual(graphAnchors(), ["a1", "a2"]);
		} else {
			assert.equal(success, true);
			assert.equal(requests, 2, "wind-down must not launch another batch");
			assert.equal(stores.chatStore.getChat(id), null);
			assert.equal(rows().length, 0);
			assert.deepEqual(graphAnchors(), ["a1"]);
		}
	} finally { off(); await operation; piModels().deleteProvider(provider); }
});

it("cancels the canonical native claim during readiness even before it has an activity row", { timeout: 5000 }, async () => {
	const id = chat();
	const release = Promise.withResolvers<void>();
	let deletion: ReturnType<typeof deleteChatSession> | undefined;
	let readinessChecks = 0;
	const pipeline = createExtractionPipeline({
		...stores,
		prepareStages() {
			assert.ok(isChatExtractionRunning(id));
			assert.ok(!extractionStatuses().some(row => row.chatId === id));
			deletion = deleteChatSession(id, "preserve");
			return release.promise;
		},
		engineFor() { readinessChecks++; return undefined; },
	});
	const starting = pipeline.startExtraction(id);
	try {
		assert.ok(deletion && chatDeletionReserved(id));
		assert.ok(stores.chatStore.getChat(id), "deletion waits for the actual readiness task to drain");
		assert.equal((await extract(id)).status, 409, "no new production extraction while reserved");
		release.resolve();
		assert.deepEqual(await starting, { status: "cancelled" });
		assert.equal(readinessChecks, 0);
		assert.ok((await deletion).ok);
		assert.equal(stores.chatStore.getChat(id), null);
		assert.equal(isChatExtractionRunning(id), false);
	} finally { release.resolve(); await Promise.allSettled([starting, deletion]); }
});

for (const path of ["single", "folder", "graph-sources"] as const) it(`native ${path} deletion allows an idle summary and prevents its late write`, { timeout: 5000 }, async t => {
	const id = chat(Array.from({ length: 5 }, (_, i) => assistant(`summary-${i}`, i < 3 ? "evidence ".repeat(15_000) : "tail")));
	const { container, scope } = putInFolder(id);
	const entered = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const save = t.mock.method(stores.chatStore, "saveMessages");
	const usage = t.mock.method(stores.chatStore, "appendTurnUsage");
	const faux = createFauxCore({});
	kickCompaction(() => ({
		chatStore: stores.chatStore, engine: { model: faux.getModel(), streamFn: faux.streamSimple }, modelId: "fixture", kind: "teach",
		thresholdTokens: 100, systemPromptTokens: 0,
		async summarize() {
			entered.resolve();
			await release.promise;
			return { summary: "A nonempty late summary", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
		},
	}), id);
	try {
		await entered.promise;
		assert.ok(compactionInFlight(id));
		assert.equal(isTurnRunning(id), false);
		if (path === "single") assert.equal((await deleteChatSession(id, "preserve")).ok, true);
		else if (path === "folder") await deleteFolderWithSessions(container, "preserve", scope);
		else await deleteSources({ sourceIds: [id], folderIds: [container], deleteSessions: true });
		assert.equal(stores.chatStore.getChat(id), null);
		release.resolve();
		await awaitCompaction(id);
		assert.equal(save.mock.callCount(), 0);
		assert.equal(usage.mock.callCount(), 0);
		assert.equal(stores.chatStore.getChat(id), null, "resuming a real summary cannot revive the chat");
	} finally { release.resolve(); await awaitCompaction(id); }
});

it("ordinary native preserve performs at most two full reads across its wait", async t => {
	const id = chat();
	const get = t.mock.method(stores.chatStore, "getChat");
	try {
		assert.ok((await deleteChatSession(id, "preserve")).ok);
		assert.ok(get.mock.callCount() <= 2, `read full chat ${get.mock.callCount()} times`);
	} finally { get.mock.restore(); }
	assert.equal(stores.chatStore.getChat(id), null);
});
