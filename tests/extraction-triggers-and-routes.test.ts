import assert from "node:assert/strict";
import { after, it } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFauxCore, createProvider, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { getBuiltinModels } from "@earendil-works/pi-ai/providers/all";
import type { LhMessage } from "../src/core/native-messages.ts";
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
const { extraction, sessionCoverage, stores, deleteChatSession, isTurnRunning } = await import("../src/server/index.ts");
const { createExtractionPipeline, isChatExtractionRunning, extractionError, extractionStatuses } = await import("../src/agent/subagents/extraction.ts");
const { triggerExtraction } = await import("../src/server/turn-service.ts");
const { folderDeletionScope } = await import("../src/core/session-folders.ts");
const { subscribe } = await import("../src/core/events.ts");
const { chatDeletionReserved } = await import("../src/server/chat-deletion-reservation.ts");
const { deleteSources, deleteFolderWithSessions } = await import("../src/server/source-deletion.ts");
const { sourceDirectory } = await import("../src/server/source-organization.ts");
const { awaitCompaction, compactionInFlight, kickCompaction } = await import("../src/server/compaction.ts");
const { piModels } = await import("../src/agent/models.ts");
const { chatGPTModels } = await import("../src/agent/chatgpt-bridge.ts");

function assistant(id: string, text: string): LhMessage {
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
	assert.equal((await sessionCoverage(id))?.lastError, null, "manual refusal is returned to the caller, not recorded");

	// Even an unavailable model id must surface the missing API key first.
	stores.settingsStore.writeSettings({ version: 1, models: { cheap: { model: { provider: "openai", id: "fixture-not-in-catalog" } } } });
	response = await extract(id);
	assert.equal(response.status, 503);
	const body = await response.json();
	assert.equal(body.code, "provider_key_missing");
	assert.equal(body.provider, "openai");
	assert.equal((await sessionCoverage(id))?.running, false);
	assert.equal((await sessionCoverage(id))?.lastError, null);
	assert.equal(stores.chatStore.getChat(id)?.extractions?.length ?? 0, 0);
	assert.equal(stores.coverage.read().filter((entry) => entry.chatId === id).length, 0);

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
		assert.match((await sessionCoverage(id))?.lastError ?? "", /model is unavailable/i);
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

/** The environment guard is read synchronously; lift it only for the trigger call. */
function triggerOutsideTestMode(chatId: string, chunkTokens: number) {
	const env: Record<string, string | undefined> = process.env;
	const original = env.NODE_ENV;
	env.NODE_ENV = "development";
	try {
		triggerExtraction(stores, extraction, chatId, chunkTokens);
	} finally {
		if (original === undefined) delete env.NODE_ENV;
		else env.NODE_ENV = original;
	}
}

it("automatic Graph extraction discloses setup refusals at the terminal activity event (#1167)", async (t) => {
	const run = t.mock.method(extraction, "runExtraction");
	const chunkTokens = 500;
	const big = [assistant("a1", "A concept worth extracting. ".repeat(180))];
	const keylessChat = chat(big);
	const cases = [
		{ id: chat(big), provider: null, message: "No model configured — set up your models first" },
		{ id: keylessChat, provider: "openai", message: "No OpenAI key is set — add one in Settings → Providers" },
	];
	for (const { id, provider, message } of cases) {
		stores.settingsStore.writeSettings({
			version: 1,
			graph: { extractionChunkTokens: chunkTokens },
			...(provider ? { models: { cheap: { model: { provider, id: "fixture-not-in-catalog" } } } } : {}),
		});
		const record = stores.chatStore.getChat(id);
		const rows = stores.coverage.read();
		const nodes = stores.graphStore.readNodes();
		const chains = stores.graphStore.readChains();
		const terminal: (string | null)[] = [];
		const off = subscribe(event => {
			if (event.type === "activity-changed" && !isChatExtractionRunning(id)) terminal.push(extractionError(id));
		});
		try {
			triggerOutsideTestMode(id, chunkTokens);
			const attempt = run.mock.calls.at(-1)?.result;
			assert.ok(attempt);
			await assert.rejects(attempt, { message });
			assert.deepEqual(terminal, [message], "the listener's first read already sees the refusal");
			const coverage = await sessionCoverage(id);
			assert.equal(coverage?.lastError, message);
			assert.equal(coverage?.uncoveredCount, 1);
			assert.deepEqual(stores.coverage.read(), rows);
			assert.deepEqual(stores.graphStore.readNodes(), nodes);
			assert.deepEqual(stores.graphStore.readChains(), chains);
			assert.deepEqual(stores.chatStore.getChat(id), record, "no extraction or usage was written to the chat");
		} finally {
			off();
		}
	}

	const quiet = chat([assistant("a1", "Short.")]);
	triggerOutsideTestMode(quiet, chunkTokens);
	assert.equal(run.mock.callCount(), cases.length, "below-budget teaching makes no attempt");
	assert.equal((await sessionCoverage(quiet))?.lastError, null);

	// A later admitted run clears the refusal using the existing lifecycle.
	const faux = createFauxCore({});
	const provider = "extraction-refusal-fixture";
	const model = { ...faux.getModel(), provider, id: "fixture" };
	faux.setResponses([
		() => fauxAssistantMessage([fauxToolCall("submit_findings", { propositions: [], chains: [] })], { stopReason: "toolUse" }),
		() => fauxAssistantMessage([fauxToolCall("submit_review", { links: [] })], { stopReason: "toolUse" }),
	]);
	piModels().setProvider(createProvider({ id: provider, models: [model], auth: { apiKey: { name: "fixture", resolve: async () => ({ auth: {} }) } }, api: { stream: faux.streamSimple, streamSimple: faux.streamSimple } }));
	try {
		stores.settingsStore.writeSettings({ version: 1, graph: { extractionChunkTokens: chunkTokens }, models: { cheap: { model: { provider, id: model.id } } } });
		triggerOutsideTestMode(keylessChat, chunkTokens);
		assert.equal(run.mock.callCount(), cases.length + 1);
		assert.equal(extractionError(keylessChat), null, "cleared at the start of the next run");
		await run.mock.calls.at(-1)!.result;
		const coverage = await sessionCoverage(keylessChat);
		assert.equal(coverage?.lastError, null);
		assert.equal(coverage?.uncoveredCount, 0, "the faux extraction and audit ran to completion");
	} finally {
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
