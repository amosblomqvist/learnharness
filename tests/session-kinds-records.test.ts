// Session/record kinds — stage C (owner principles C1–C4 confirmed
// 2026-11-19): what the UI needs from the host — kind/record summaries,
// record views, the per-record extraction switch, and purge on deletion.
// Runs offline against an isolated data directory with the stage-B fixture.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it, mock } from "node:test";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import type { PluginBackendContext, PluginFrontendContext, PluginInfo } from "../src/core/plugins.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import { createBoundFixtureChat } from "./helpers/bound-chat.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-session-records-"));
const data = path.join(root, "data");
process.env.LH_DATA_DIR = data;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
const realFetch = globalThis.fetch;
globalThis.fetch = async () => { throw Error("Unexpected external network"); };
const PLUGIN = "kinds-fixture", LESSON = "kinds-fixture:lesson", GRAPH_LESSON = "kinds-fixture:graph-lesson", NOTEBOOK = "kinds-fixture:notebook";
fs.cpSync(path.resolve("tests/fixtures/session-kinds-plugin"), path.join(data, "plugins", PLUGIN, "dist"), { recursive: true });

const { getPluginHost } = await import("../src/server/plugins.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { resolveChatRecord } = await import("../src/server/record-kinds.ts");
const { runRecordExtraction } = await import("../src/server/record-extraction.ts");
const { sessionCoverage, deleteChatSession } = await import("../src/server/chats.ts");
const { preparePluginRecordKind, preparePluginSessionKind } = await import("../src/core/plugin-session-kinds.ts");
const { sanitizeUserSettings } = await import("../src/core/settings.ts");
const { recordExtractionEnabled } = await import("../src/core/settings-resolution.ts");
const { parseRecordsSettingsBody } = await import("../src/server/settings-body.ts");
const { newUserMessage } = await import("../src/core/native-messages.ts");
const { PUT: putSettingsSection } = await import("../app/api/settings/[section]/route.ts");
const { POST: extractRoute } = await import("../app/api/graph/coverage/extract/route.ts");
const { POST: createChatRoute, GET: listChatsRoute } = await import("../app/api/chats/route.ts");
const { POST: stopRoute } = await import("../app/api/activity/abort/route.ts");
const { withRecordLock } = await import("../src/server/record-lock.ts");
const { extractionStatuses, isChatExtractionRunning } = await import("../src/agent/subagents/extraction.ts");
const { DELETE: deleteChatRoute, GET: getChatRoute } = await import("../app/api/chats/[id]/route.ts");
const { DELETE: deleteSourcesRoute } = await import("../app/api/graph/sources/route.ts");
const { handleChatRequest } = await import("../src/server/chat-handler.ts");
const { stores } = await import("../src/server/stores.ts");
const { sideChats } = await import("../src/server/side-chat.ts");
const { PluginFrontendManager } = await import("../components/plugin-manager.ts");
const { kindCatalog, kindsForRecord, recordOfKind, sessionFilters, matchesSessionFilter, savedSessionFilter, graphPicksFor, sessionKindOf } = await import("../components/session-kind-catalog.ts");

const host = await getPluginHost();
await host.setCommunityEnabled(true);
await host.setEnabled(PLUGIN, true);
type Control = { fail: boolean; gate?: (batch: { chatId: string; signal: AbortSignal }) => Promise<void>; purgeGate?: (chatId: string) => Promise<void>; purgeFail: boolean; purged: string[] };
const control = async () => await host.call(PLUGIN, "control") as Control;
const context = async () => await host.call(PLUGIN, "context") as PluginBackendContext;
const notebook = async () => await host.call(PLUGIN, "notebook") as Array<{ chatId: string }>;
after(async () => { await host.dispose(); globalThis.fetch = realFetch; fs.rmSync(root, { recursive: true, force: true }); });

const assistant = (id: string, text: string) => ({ ...fauxAssistantMessage(text), id }) as unknown as LhMessage;
const user = (id: string, text: string) => ({ ...newUserMessage(text), id }) as LhMessage;
function lessonChat(title: string, kind: `${string}:${string}` = LESSON) {
	const chat = createBoundFixtureChat(chatStore, host, title, kind);
	chatStore.saveMessages(chat.id, [user(`${chat.id}-u1`, "teach me ".repeat(100)), assistant(`${chat.id}-a1`, "lesson text ".repeat(75))]);
	return chatStore.getChat(chat.id)!;
}
async function extracted(title: string) {
	const chat = lessonChat(title);
	const target = await resolveChatRecord(chat);
	if (target.status !== "plugin") throw Error("expected plugin record");
	assert.equal((await runRecordExtraction({ chatStore }, chat.id, target, "manual")).status, "done");
	return { chat, coverageFile: path.join((await context()).dataDirectory, "records", "notebook", "coverage.jsonl") };
}
const putRecords = (body: unknown) => putSettingsSection(new Request("http://x/api/settings/records", { method: "PUT", body: JSON.stringify(body) }), { params: Promise.resolve({ section: "records" }) });
const extract = (chatId: string) => extractRoute(new Request("http://x/api/graph/coverage/extract", { method: "POST", body: JSON.stringify({ chatId }) }));
const del = (chatId: string, mode?: string) => deleteChatRoute(new Request(`http://x/api/chats/${chatId}${mode === undefined ? "" : `?mode=${mode}`}`, { method: "DELETE" }), { params: Promise.resolve({ id: chatId }) });

describe("Optional records", () => {
	for (const shape of ["teaching", "practice"] as const) it(`persists a ${shape} binding with no record and does not fall back, including after unregister`, async () => {
		const ctx = await context();
		const id = `unrecorded-${shape}`, kindId = `${PLUGIN}:${id}`;
		const off = ctx.registerSessionKind(shape === "practice"
			? { id, label: "Private practice", shape, prompts: { practice: "p" } }
			: { id, label: "Private teaching", shape, prompts: { prober: "p", teacher: "t" } });
		try {
			const definition = host.list().find(plugin => plugin.id === PLUGIN)!.sessionKinds!.find(kind => kind.id === kindId)!;
			assert.equal(Object.hasOwn(definition, "record"), false);
			const res = await createChatRoute(new Request("http://x/api/chats", { method: "POST", body: JSON.stringify({ title: "Private thread", kind: kindId }) }));
			assert.equal(res.status, 200);
			const { id: chatId } = await res.json();
			const saved = chatStore.getChat(chatId)!;
			assert.equal(saved.version, 3);
			assert.deepEqual(saved.sessionKindBinding, { shape });
			chatStore.saveMessages(chatId, [assistant(`${chatId}-answer`, "Uncovered content ".repeat(100))]);
			assert.deepEqual(await ctx.records.extractNow(chatId), { status: "refused", reason: "not-own-record" });
			const active = await extract(chatId);
			assert.equal(active.status, 200);
			assert.deepEqual(await active.json(), { started: false });
			off();
			assert.equal((await resolveChatRecord(saved)).status, "none");
			assert.equal(await sessionCoverage(chatId), null);
			const disabled = await extract(chatId);
			assert.equal(disabled.status, 200);
			assert.deepEqual(await disabled.json(), { started: false });
			const { chats } = await (await listChatsRoute()).json();
			assert.equal(chats.find((row: { id: string }) => row.id === chatId).hasRecord, false);
			assert.deepEqual(recordOfKind(kindCatalog({ plugins: [], recordViews: [] }), saved.kind, false), { status: "none" });
			const deleted = await del(chatId, "purge");
			assert.equal(deleted.status, 200);
			assert.equal((await deleted.json()).report.chats[0].purge, "not_requested");
			assert.ok(!(await control()).purged.includes(chatId));
		} finally { off(); }
	});

	it("treats a null record reference as malformed, not known-none", async () => {
		const chat = lessonChat("Malformed null binding");
		const file = path.join(data, "chats", `${chat.id}.json`);
		fs.writeFileSync(file, JSON.stringify({ ...chat, sessionKindBinding: { shape: "teaching", recordKindId: null }, hasRecord: false }));
		const { chats } = await (await listChatsRoute()).json();
		assert.equal(chats.find((row: { id: string }) => row.id === chat.id).hasRecord, undefined, "ignore a raw client-facing flag saved to disk");
		const target = await resolveChatRecord(chatStore.getChat(chat.id)!);
		assert.equal(target.status, "unavailable");
		assert.equal((await extract(chat.id)).status, 409);
		assert.equal((await del(chat.id, "purge")).status, 409);
		assert.equal((await del(chat.id, "preserve")).status, 200);
	});

	for (const binding of [{ shape: "free", lifecycle: "selected" }, { shape: "teaching", lifecycle: "future" }]) it(`refuses purge but permits history and preserve deletion for unsupported binding ${JSON.stringify(binding)}`, async () => {
		const chat = lessonChat("Unreadable binding");
		const file = path.join(data, "chats", `${chat.id}.json`);
		const bytes = Buffer.from(JSON.stringify({ ...chat, sessionKindBinding: binding }));
		fs.writeFileSync(file, bytes);
		assert.equal((await del(chat.id, "purge")).status, 409);
		assert.deepEqual(fs.readFileSync(file), bytes);
		const read = await getChatRoute(new Request(`http://x/api/chats/${chat.id}`), { params: Promise.resolve({ id: chat.id }) });
		assert.equal(read.status, 200);
		assert.deepEqual((await read.json()).messages, chat.messages);
		assert.equal((await del(chat.id, "preserve")).status, 200);
		assert.equal(fs.existsSync(file), false);
	});
});

describe("C1 — summaries carry what the chrome needs; record views are owner-scoped", () => {
	it("validates icon and purge, and lists record/icon/chunkTokens/purge", () => {
		assert.throws(() => preparePluginSessionKind(PLUGIN, { id: "ok", label: "x", record: "graph", prompts: { prober: "a", teacher: "b" }, icon: " " }), /icon/);
		assert.throws(() => preparePluginRecordKind(PLUGIN, { id: "ok", label: "x", extract() {}, purge: "no" as never }), /purge/);
		const info = host.list().find((plugin) => plugin.id === PLUGIN)!;
		const lesson = info.sessionKinds!.find((kind) => kind.id === LESSON)!;
		assert.equal(lesson.record, NOTEBOOK);
		assert.match(lesson.icon ?? "", /data-fixture-icon="lesson"/);
		assert.equal(info.sessionKinds!.find((kind) => kind.id === GRAPH_LESSON)!.icon, undefined);
		assert.deepEqual(info.recordKinds, [{ id: NOTEBOOK, label: "Fixture notebook", chunkTokens: 500, purge: true }]);
	});

	it("prepares an optional, immutable practice vocabulary without exposing it in record summaries", async () => {
		const base = { id: "vocabulary", label: "Words", extract() {} };
		assert.equal(preparePluginRecordKind(PLUGIN, base).practiceTargets, undefined);
		assert.throws(() => preparePluginRecordKind(PLUGIN, { ...base, practiceTargets: { description: " ", resolve: () => ({ ids: ["id"] }) } }), /practiceTargets/);
		assert.throws(() => preparePluginRecordKind(PLUGIN, { ...base, practiceTargets: { description: "Words", resolve: "missing" } as never }), /practiceTargets/);
		const targets = { description: "Names of known words", resolve: () => ({ ids: ["word-1"] }) };
		const off = (await context()).registerRecordKind({ ...base, practiceTargets: targets });
		try {
			const record = host.resolveRecordKind(`${PLUGIN}:${base.id}`);
			assert.equal(record.status, "available");
			if (record.status !== "available") assert.fail("record unavailable");
			targets.description = "replacement";
			targets.resolve = () => ({ ids: ["replacement"] });
			const prepared = record.definition.practiceTargets!;
			assert(Object.isFrozen(prepared));
			assert.equal(prepared.description, "Names of known words");
			assert.deepEqual(prepared.resolve(["alias"], { chatId: "chat", sessionKindId: LESSON, recordKindId: record.definition.id }), { ids: ["word-1"] });
			const listed = host.list().find(plugin => plugin.id === PLUGIN)!.recordKinds!;
			assert.deepEqual(listed.find(kind => kind.id === record.definition.id), { id: record.definition.id, label: "Words", chunkTokens: 4096, purge: false });
		} finally { off(); }
	});

	it("does not project the donor composer opt-out in record summaries", async () => {
		const record = { id: "another", label: "Another record", chunkTokens: 500, extract() {}, composer: false };
		const off = (await context()).registerRecordKind(record);
		try {
			const listed = host.list().find((plugin) => plugin.id === PLUGIN)!.recordKinds!;
			assert.deepEqual(listed.find(kind => kind.id === `${PLUGIN}:another`), { id: `${PLUGIN}:another`, label: "Another record", chunkTokens: 500, purge: false });
		} finally { off(); }
	});

	it("registerRecordView namespaces under the registering plugin, rejects bad or duplicate ids, and expires with activation", async () => {
		const info = (id: string): PluginInfo => ({ id, origin: "community", enabled: true, status: "active", revision: "1", manifest: { apiVersion: 1, id, name: id, version: "1.0.0", minAppVersion: "0.4.1", main: "index.js" } });
		const contexts: PluginFrontendContext[] = [];
		const manager = new PluginFrontendManager({ fetch: async () => Response.json({}), pathname: () => "/", navigate() {}, async importModule() { return { activate(ctx) {
			contexts.push(ctx);
			ctx.registerRecordView({ recordKind: "notebook", mount() {} });
		} }; } });
		try {
			manager.reconcile([info("one"), info("two")]); await new Promise<void>((resolve) => setImmediate(resolve));
			assert.deepEqual(manager.getSnapshot().recordViews!.map((view) => view.recordKindId), ["one:notebook", "two:notebook"]);
			assert.throws(() => contexts[0]!.registerRecordView({ recordKind: "notebook", mount() {} }), /Duplicate/);
			assert.throws(() => contexts[0]!.registerRecordView({ recordKind: "two:notebook", mount() {} }), /recordKind/);
			assert.throws(() => contexts[0]!.registerRecordView({ recordKind: "other" } as never), /mount/);
			assert.throws(() => contexts[0]!.registerRecordView({ recordKind: "other", mount() {}, mountTopBar: "bar" } as never), /mountTopBar must be a function/);
			manager.reconcile([info("two")]);
			assert.deepEqual(manager.getSnapshot().recordViews!.map((view) => view.recordKindId), ["two:notebook"]);
		} finally { manager.dispose(); }
	});
});

describe("C2/C3 — the client catalog", () => {
	const plugin = (id: string, extra: Partial<PluginInfo>) => ({ info: { id, origin: "community" as const, enabled: true, status: "active" as const, revision: "1", manifest: { apiVersion: 1 as const, id, name: `${id} name`, version: "1.0.0", minAppVersion: "0.4.1" }, ...extra } }) as never;
	const snapshot = {
		plugins: [
			plugin("lang", { sessionKinds: [{ id: "lang:lesson", label: "Lesson", record: "lang:vocab", icon: "<svg/>" }, { id: "lang:review", label: "Review", record: "graph" }], recordKinds: [{ id: "lang:vocab", label: "Vocabulary", chunkTokens: 800, purge: true }, { id: "lang:hidden", label: "No view", chunkTokens: 800, purge: false }] }),
			plugin("off", { enabled: false, status: "disabled", sessionKinds: [{ id: "off:x", label: "X", record: "graph" }] }),
		],
		recordViews: [{ pluginId: "lang", recordKindId: "lang:vocab", mount() {} }, { pluginId: "ghost", recordKindId: "ghost:r", mount() {} }],
	};
	const catalog = kindCatalog(snapshot);

	it("home shows the graph plus plugin records that have a view; graph alone means no switcher", () => {
		assert.deepEqual(catalog.homeRecords.map((record) => record.id), ["graph", "lang:vocab"]);
		assert.deepEqual(kindCatalog({ plugins: [], recordViews: [] }).homeRecords.map((record) => record.id), ["graph"]);
	});

	it("the mode switch lists the kinds writing into the shown record", () => {
		assert.deepEqual(kindsForRecord(catalog, "graph").map((kind) => kind.id), ["teach", "practice", "lang:review"]);
		assert.deepEqual(kindsForRecord(catalog, "lang:vocab").map((kind) => kind.id), ["lang:lesson"]);
	});

	it("resolves a chat's record client-side", () => {
		assert.deepEqual(recordOfKind(catalog, undefined), { status: "graph" });
		assert.deepEqual(recordOfKind(catalog, "practice"), { status: "none" });
		assert.deepEqual(recordOfKind(catalog, "lang:review"), { status: "graph" });
		assert.equal(recordOfKind(catalog, "lang:lesson").status, "plugin");
		assert.equal(recordOfKind(catalog, "off:x").status, "unavailable");
	});

	it("the filter has one entry per active plugin, covering all of its kinds", () => {
		assert.deepEqual(sessionFilters(catalog), [{ id: "all", label: "All" }, { id: "teach", label: "Teaching" }, { id: "practice", label: "Practice" }, { id: "lang:*", label: "lang name" }]);
		assert.equal(matchesSessionFilter("lang:lesson", "lang:*"), true);
		assert.equal(matchesSessionFilter("lang:review", "lang:*"), true);
		assert.equal(matchesSessionFilter("lang:retired", "lang:*"), true, "a kind the plugin no longer registers");
		assert.equal(matchesSessionFilter("language:lesson", "lang:*"), false);
		for (const malformed of ["lang:*", "lang:", "lang", "Lang:lesson"]) assert.equal(matchesSessionFilter(malformed as never, "lang:*"), false, malformed);
		assert.equal(matchesSessionFilter("practice", "lang:*"), false);
		assert.equal(matchesSessionFilter("lang:lesson", "teach"), false);
		assert.equal(matchesSessionFilter(undefined, "teach"), true);
		assert.equal(matchesSessionFilter("off:x", "all"), true);
		assert.equal(matchesSessionFilter("off:x", "teach"), false);
	});

	it("reads saved filters, including one saved for a single plugin kind", () => {
		for (const saved of ["teach", "practice", "all", "lang:*"] as const) assert.equal(savedSessionFilter(saved), saved);
		assert.equal(savedSessionFilter("lang:lesson"), "lang:*");
		for (const saved of [null, "", "lang", "lang:", ":*", "Lang:*", "lang:*:*"]) assert.equal(savedSessionFilter(saved), "all");
	});
});

describe("the client reads each kind's shape", () => {
	const plugin = (id: string, extra: Partial<PluginInfo>) => ({ info: { id, origin: "community" as const, enabled: true, status: "active" as const, revision: "1", manifest: { apiVersion: 1 as const, id, name: `${id} name`, version: "1.0.0", minAppVersion: "0.4.1" }, ...extra } }) as never;
	const catalog = kindCatalog({ plugins: [plugin("lang", { sessionKinds: [
		{ id: "lang:lesson", label: "Lesson", record: "lang:vocab", shape: "teaching" },
		{ id: "lang:drill", label: "Drill", record: "lang:vocab", shape: "practice" },
		{ id: "lang:graph-drill", label: "Graph drill", record: "graph", shape: "practice" },
		{ id: "lang:older", label: "Older", record: "graph" },
	], recordKinds: [{ id: "lang:vocab", label: "Vocabulary", chunkTokens: 800, purge: true }] })], recordViews: [] });

	it("the mode switch carries each kind's shape", () => {
		assert.deepEqual(kindsForRecord(catalog, "graph").map(({ id, shape }) => ({ id, shape })), [
			{ id: "teach", shape: "teaching" }, { id: "practice", shape: "practice" }, { id: "lang:graph-drill", shape: "practice" }, { id: "lang:older", shape: "teaching" },
		]);
		assert.deepEqual(kindsForRecord(catalog, "lang:vocab").map(({ id, shape }) => ({ id, shape })), [{ id: "lang:lesson", shape: "teaching" }, { id: "lang:drill", shape: "practice" }]);
	});

	it("graph picks are offered for native practice and practice-shaped kinds that record to the graph only", () => {
		const picks = (kind: Parameters<typeof sessionKindOf>[1]) => graphPicksFor(kind, sessionKindOf(catalog, kind));
		assert.equal(picks("practice"), true, "native unchanged");
		assert.equal(picks("teach"), false);
		assert.equal(picks("lang:graph-drill"), true);
		assert.equal(picks("lang:drill"), false, "a plugin record: no graph picks");
		assert.equal(picks("lang:older"), false);
		assert.equal(picks("lang:gone"), false);
	});
});

describe("C4 — the record's host-owned extraction switch", () => {
	it("settings: sanitizer keeps only plugin record ids with boolean switches; PUT is strict; absent = on", () => {
		assert.deepEqual(sanitizeUserSettings({ version: 1, records: { [NOTEBOOK]: { extraction: false }, graph: { extraction: false }, "a:b": { extraction: "no" } } })!.records, { [NOTEBOOK]: { extraction: false }, "a:b": {} });
		assert.equal(parseRecordsSettingsBody({ graph: { extraction: false } }).ok, false);
		assert.equal(parseRecordsSettingsBody({ [NOTEBOOK]: { extraction: 1 } }).ok, false);
		assert.deepEqual(parseRecordsSettingsBody({ [NOTEBOOK]: { extraction: false } }), { ok: true, settings: { [NOTEBOOK]: { extraction: false } } });
		assert.equal(recordExtractionEnabled(null, NOTEBOOK), true);
		assert.equal(recordExtractionEnabled({ records: { [NOTEBOOK]: {} } }, NOTEBOOK), true);
		assert.equal(recordExtractionEnabled({ records: { [NOTEBOOK]: { extraction: false } } }, NOTEBOOK), false);
	});

	it("off: coverage reports it and manual extract refuses; on again: extract starts", async () => {
		const chat = lessonChat("Switch");
		assert.equal((await putRecords({ [NOTEBOOK]: { extraction: false } })).status, 200);
		try {
			assert.equal((await sessionCoverage(chat.id))!.record!.extraction, false);
			const refused = await extract(chat.id);
			assert.equal(refused.status, 409);
			assert.equal((await refused.json()).code, "record-extraction-disabled");
		} finally {
			assert.equal((await putRecords({})).status, 200);
		}
		assert.equal((await sessionCoverage(chat.id))!.record!.extraction, true);
		assert.equal((await extract(chat.id)).status, 202);
	});

	it("Off keeps the first checkpoint and an externally notified hook cannot publish from its abort listener", { timeout: 5000 }, async () => {
		const chat = lessonChat("Partially covered");
		chatStore.saveMessages(chat.id, [user("before-off-1", "learner ".repeat(160)), assistant("before-off-2", "teacher ".repeat(160))]); // two batches
		const target = await resolveChatRecord(chat);
		if (target.status !== "plugin") throw Error("expected plugin record");
		const ctx = await context(), state = await control();
		const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
		let deliveries = 0;
		let lateWrite: Promise<unknown> | undefined;
		state.gate = async ({ signal }) => {
			if (++deliveries !== 2) return;
			signal.addEventListener("abort", () => {
				lateWrite = ctx.storage.withWriteScope(scope => scope.appendJsonl("abort-write.jsonl", ["revoked"]));
				void lateWrite.catch(() => {});
			}, { once: true });
			entered.resolve();
			await finish.promise;
		};
		const run = runRecordExtraction({ chatStore }, chat.id, target, "manual");
		try {
			await entered.promise;
			const before = target.coverage.read().filter(row => row.chatId === chat.id);
			assert.equal(before.length, 1);
			assert.equal((await putRecords({ [NOTEBOOK]: { extraction: false } })).status, 200);
			// The same activation outside the admitted hook is not revoked.
			await ctx.storage.withWriteScope(scope => scope.appendJsonl("outside-hook.jsonl", ["ordinary work"]));
			assert.equal((await putRecords({})).status, 200);
			finish.resolve();
			const result = await run;
			assert.equal(result.status, "aborted");
			assert.equal(result.batches, 1);
			assert.ok(lateWrite);
			await assert.rejects(lateWrite);
			assert.ok(!fs.existsSync(path.join(ctx.dataDirectory, "abort-write.jsonl")));
			assert.deepEqual(await ctx.storage.withWriteScope(scope => scope.readJsonl("outside-hook.jsonl")), ["ordinary work"]);
			assert.deepEqual(target.coverage.read().filter(row => row.chatId === chat.id), before);
		} finally { finish.resolve(); await run; delete state.gate; await putRecords({}); }
	});

	for (const reason of ["Stop", "Off then On"] as const) {
		it(`${reason} cancels an admitted extract already queued on its record`, { timeout: 5000 }, async () => {
			const chat = lessonChat(`Queued: ${reason}`);
			const target = await resolveChatRecord(chat);
			if (target.status !== "plugin") throw Error("expected plugin record");
			const ctx = await context();
			const state = await control();
			const locked = Promise.withResolvers<void>(), unlock = Promise.withResolvers<void>();
			const blocker = withRecordLock(NOTEBOOK, new AbortController().signal, async () => { locked.resolve(); await unlock.promise; });
			let deliveries = 0;
			state.gate = async () => { ++deliveries; };
			let run: ReturnType<typeof ctx.records.extractNow> | undefined;
			try {
				await locked.promise;
				run = ctx.records.extractNow(chat.id);
				await new Promise<void>(resolve => setImmediate(resolve));
				assert.ok(isChatExtractionRunning(chat.id));
				assert.deepEqual(await ctx.records.extractNow(chat.id), { status: "busy" });
				if (reason === "Stop") {
					const response = await stopRoute(new Request("http://x/api/activity/abort", { method: "POST", body: JSON.stringify({ kind: "extraction", id: chat.id }) }));
					assert.equal(response.status, 200);
				} else {
					assert.equal((await putRecords({ [NOTEBOOK]: { extraction: false } })).status, 200);
					assert.equal((await putRecords({})).status, 200);
				}
				// The waiter is still behind an intentionally held lock. Let
				// cancellation continuations drain without waiting on that lock.
				const stopped = await Promise.race([run, new Promise<null>(resolve => setImmediate(() => resolve(null)))]);
				assert.equal(stopped?.status, "aborted");
				assert.equal(stopped?.batches, 0);
				assert.equal(deliveries, 0);
				assert.equal(isChatExtractionRunning(chat.id), false);
				unlock.resolve();
				await blocker;
				assert.equal((await ctx.records.extractNow(chat.id)).status, "done");
				assert.ok(deliveries > 0);
			} finally {
				unlock.resolve();
				await Promise.allSettled([blocker, run]);
				delete state.gate;
				if (reason !== "Stop") await putRecords({});
			}
		});
	}
});

describe("manual plugin extraction admission", () => {
	it("fully covered returns 200 with no activity and keeps the ledger unchanged", async () => {
		const { chat, coverageFile } = await extracted("Already covered");
		const rows = fs.readFileSync(coverageFile);
		const response = await extract(chat.id);
		assert.equal(response.status, 200);
		assert.deepEqual(await response.json(), { started: false });
		assert.deepEqual(fs.readFileSync(coverageFile), rows);
		assert.equal(isChatExtractionRunning(chat.id), false);
		assert.deepEqual(extractionStatuses().filter(row => row.chatId === chat.id), []);
	});

	it("an invalid complete ledger row refuses before starting a hook, with a sanitized 503", async () => {
		const { coverageFile } = await extracted("Valid prior ledger");
		const chat = lessonChat("Unreadable admission");
		const previous = fs.readFileSync(coverageFile);
		const invalidRow = '{"broken":true}\n';
		const state = await control();
		let deliveries = 0;
		state.gate = async () => { deliveries++; };
		try {
			fs.writeFileSync(coverageFile, invalidRow);
			const response = await extract(chat.id);
			assert.equal(response.status, 503);
			assert.deepEqual(await response.json(), { code: "extraction-failed", error: "Record extraction failed. Check the server logs for details." });
			assert.equal(fs.readFileSync(coverageFile, "utf8"), invalidRow);
			assert.equal(deliveries, 0);
			assert.equal(isChatExtractionRunning(chat.id), false);
			assert.deepEqual(extractionStatuses().filter(row => row.chatId === chat.id), []);
			const ctx = await context();
			assert.deepEqual(await ctx.records.extractNow(chat.id), { status: "failed", batches: 0, error: "Record extraction failed. Check the server logs for details." });
			assert.equal(deliveries, 0);
		} finally { delete state.gate; fs.writeFileSync(coverageFile, previous); }
		assert.equal((await (await context()).records.extractNow(chat.id)).status, "done", "the failed claims were released");
	});

	it("a chat removed after target resolution is missing, not an unavailable target or a start", async () => {
		const chat = lessonChat("Removed during resolution");
		const resolve = host.resolveRecordKind;
		const lookup = mock.method(host, "resolveRecordKind", (id: string) => {
			const target = resolve(id);
			queueMicrotask(() => { chatStore.deleteChat(chat.id); });
			return target;
		});
		try {
			const response = await extract(chat.id);
			assert.equal(response.status, 404);
			assert.deepEqual(await response.json(), { error: "Unknown chat" });
			assert.equal(isChatExtractionRunning(chat.id), false);
		} finally { lookup.mock.restore(); }
	});

	it("returns 202 for a held hook without waiting; both HTTP and the owning plugin see busy", { timeout: 5000 }, async () => {
		const chat = lessonChat("Actually started");
		const state = await control(), ctx = await context();
		const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
		state.gate = async () => { entered.resolve(); await finish.promise; };
		const first = extract(chat.id);
		try {
			await entered.promise;
			const response = await Promise.race([first, new Promise<null>(r => setImmediate(() => r(null)))]);
			assert.equal(response?.status, 202);
			assert.deepEqual(await response.json(), { started: true });
			assert.equal(isChatExtractionRunning(chat.id), true);
			assert.equal((await extract(chat.id)).status, 409);
			assert.deepEqual(await ctx.records.extractNow(chat.id), { status: "busy" });
		} finally {
			finish.resolve();
			await first;
			await new Promise<void>(r => setImmediate(r));
			delete state.gate;
		}
		assert.equal(isChatExtractionRunning(chat.id), false);
	});

	it("plugin Off takes precedence over unreadable plugin coverage, without altering native Graph admission", async () => {
		const { chat, coverageFile } = await extracted("Off with corrupt coverage");
		const native = chatStore.createChat("Empty native Graph chat");
		const previous = fs.readFileSync(coverageFile);
		try {
			fs.writeFileSync(coverageFile, '{"broken":true}\n');
			assert.equal((await putRecords({ [NOTEBOOK]: { extraction: false } })).status, 200);
			const stopped = await extract(chat.id);
			assert.equal(stopped.status, 409);
			assert.equal((await stopped.json()).code, "record-extraction-disabled");
			assert.deepEqual(await (await context()).records.extractNow(chat.id), { status: "refused", reason: "extraction-off" });
			assert.equal(isChatExtractionRunning(chat.id), false);
			const empty = await extract(native.id);
			assert.equal(empty.status, 200);
			assert.deepEqual(await empty.json(), { started: false });
		} finally { fs.writeFileSync(coverageFile, previous); await putRecords({}); }
	});
});

describe("C4 — host serialization per record (q92)", () => {
	it("queues purge and extraction in order across sessions, without blocking another record", { timeout: 5000 }, async () => {
		const state = await control();
		const ctx = await context();
		const offRecord = ctx.registerRecordKind({ id: "other", label: "Other", extract() {} });
		const offKind = ctx.registerSessionKind({ id: "other-lesson", label: "Other lesson", record: `${PLUGIN}:other`, prompts: { prober: "a", teacher: "b" } });
		const first = lessonChat("First extraction");
		const remove = lessonChat("Purged during extraction");
		const next = lessonChat("Next extraction");
		const other = lessonChat("Other record", `${PLUGIN}:other-lesson`);
		const target = await resolveChatRecord(first);
		const nextTarget = await resolveChatRecord(next);
		const otherTarget = await resolveChatRecord(other);
		if (target.status !== "plugin" || nextTarget.status !== "plugin" || otherTarget.status !== "plugin") throw Error("expected plugin records");
		const firstEntered = Promise.withResolvers<void>();
		const releaseFirst = Promise.withResolvers<void>();
		const purgeEntered = Promise.withResolvers<void>();
		const releasePurge = Promise.withResolvers<void>();
		let nextStarted = false;
		let purgeStarted = false;
		state.gate = async ({ chatId }) => {
			if (chatId === first.id) { firstEntered.resolve(); await releaseFirst.promise; }
			if (chatId === next.id) nextStarted = true;
		};
		state.purgeGate = async () => { purgeStarted = true; purgeEntered.resolve(); await releasePurge.promise; };
		const tasks: Promise<unknown>[] = [];
		try {
			const extracting = runRecordExtraction({ chatStore }, first.id, target, "manual");
			tasks.push(extracting);
			await firstEntered.promise;
			const deleting = del(remove.id, "purge");
			tasks.push(deleting);
			await new Promise<void>((resolve) => setImmediate(resolve));
			assert.equal(purgeStarted, false, "purge must wait for an active extract on the same record");
			releaseFirst.resolve();
			await purgeEntered.promise;
			const queued = runRecordExtraction({ chatStore }, next.id, nextTarget, "manual");
			tasks.push(queued);
			assert.equal((await runRecordExtraction({ chatStore }, other.id, otherTarget, "manual")).status, "done");
			assert.equal(nextStarted, false, "extract must wait for an active purge on the same record");
			releasePurge.resolve();
			assert.equal((await deleting).status, 200);
			assert.equal((await queued).status, "done");
			assert.equal((await extracting).status, "done");
			assert.equal(nextStarted, true);
		} finally {
			releaseFirst.resolve();
			releasePurge.resolve();
			await Promise.allSettled(tasks);
			delete state.gate;
			delete state.purgeGate;
			offKind(); offRecord();
		}
	});
});

describe("C4 — purge on deletion (owner q52)", () => {
	it("single-session DELETE requires preserve|purge and refuses the old modes without changing the session", async () => {
		for (const chat of [chatStore.createChat("Native lesson"), lessonChat("Plugin lesson")]) {
			const before = chatStore.getChat(chat.id);
			assert.ok(before);
			for (const mode of [undefined, "preserve-graph", "delete-nodes"]) {
				assert.equal((await del(chat.id, mode)).status, 400, String(mode));
				assert.deepEqual(chatStore.getChat(chat.id), before);
			}
		}
	});

	it("purge asks the plugin record to remove the session's traces, then deletes", async () => {
		const { chat, coverageFile } = await extracted("Purge me");
		assert.ok((await notebook()).some((row) => row.chatId === chat.id));
		const res = await del(chat.id, "purge");
		assert.equal(res.status, 200);
		assert.ok((await control()).purged.includes(chat.id));
		assert.ok(!(await notebook()).some((row) => row.chatId === chat.id), "the plugin removed its rows");
		assert.ok(!fs.readFileSync(coverageFile, "utf8").includes(chat.id), "host coverage rows removed");
		assert.equal(chatStore.getChat(chat.id), null);
	});

	it("preserve never calls purge", async () => {
		const { chat } = await extracted("Keep traces");
		assert.equal((await del(chat.id, "preserve")).status, 200);
		assert.ok(!(await control()).purged.includes(chat.id));
		assert.ok((await notebook()).some((row) => row.chatId === chat.id), "record data kept");
	});

	it("invalidates coverage before purge, excludes other admissions, and retains the source on hook failure", { timeout: 5000 }, async () => {
		const { chat, coverageFile } = await extracted("Purge fails");
		const removedRows = fs.readFileSync(coverageFile, "utf8").trimEnd().split("\n").filter(line => JSON.parse(line).chatId === chat.id).length;
		assert.ok(removedRows > 0);
		const state = await control();
		const entered = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		state.purgeFail = true;
		state.purgeGate = async () => { entered.resolve(); await release.promise; };
		const deleting = del(chat.id, "purge");
		try {
			await entered.promise;
			const record = fs.readFileSync(coverageFile, "utf8");
			assert.ok(!record.includes(chat.id), "coverage invalidated before the hook enters");
			assert.equal((await del(chat.id, "preserve")).status, 409);
			const graphDelete = await deleteSourcesRoute(new Request("http://x/api/graph/sources", { method: "DELETE", body: JSON.stringify({ sourceIds: [chat.id], folderIds: [], deleteSessions: true }) }));
			assert.equal(graphDelete.status, 409);
			assert.equal((await graphDelete.json()).code, "chat_deletion_pending");
			const turn = await handleChatRequest(new Request("http://x/api/chat", { method: "POST", body: JSON.stringify({ chatId: chat.id, input: { type: "text", text: "hi" } }) }), () => { throw Error("must not build an agent"); });
			assert.equal(turn.status, 409);
			assert.equal((await turn.json()).code, "chat_deletion_pending");
			const side = await sideChats.ask(chat.id, { anchor: { messageId: chat.messages[1]!.id, partId: "p", blockIndex: 0, blockText: "x" }, text: "why?" } as never);
			assert.equal(side.status, 409);
			assert.equal((await side.json()).code, "chat_deletion_pending");
			const extraction = await extract(chat.id);
			assert.equal(extraction.status, 409);
			assert.equal((await extraction.json()).code, "chat_deletion_pending");
			assert.deepEqual(await (await context()).records.extractNow(chat.id), { status: "busy" });
			release.resolve();
			const res = await deleting;
			assert.equal(res.status, 500);
			const body = await res.json();
			assert.equal(body.code, "purge_failed");
			assert.deepEqual(body.report, { graph: "not_attempted", chats: [{ chatId: chat.id, coverage: { status: "completed", removedRows, skipped: [] }, purge: "possibly_partial", source: "kept" }] });
			assert.ok(chatStore.getChat(chat.id));
			assert.equal(fs.readFileSync(coverageFile, "utf8"), record);
		} finally { release.resolve(); await deleting; delete state.purgeGate; state.purgeFail = false; }
		assert.equal((await (await context()).records.extractNow(chat.id)).status, "done", "fresh work is admitted after the reservation releases");
		assert.ok(fs.readFileSync(coverageFile, "utf8").includes(chat.id));
		assert.equal((await del(chat.id, "purge")).status, 200, "retry succeeds");
	});

	it("Graph Sources reports a same-chat reservation conflict even with no extraction activity", { timeout: 5000 }, async () => {
		const chat = lessonChat("Graph Sources collides with purge");
		const state = await control();
		const entered = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		state.purgeGate = async () => { entered.resolve(); await release.promise; };
		const deleting = del(chat.id, "purge");
		try {
			await entered.promise;
			const response = await deleteSourcesRoute(new Request("http://x/api/graph/sources", { method: "DELETE", body: JSON.stringify({ sourceIds: [chat.id], folderIds: [], deleteSessions: true }) }));
			assert.equal(response.status, 409);
			assert.equal((await response.json()).code, "chat_deletion_pending");
			assert.ok(chatStore.getChat(chat.id));
		} finally { release.resolve(); await deleting; delete state.purgeGate; }
	});

	it("refuses an unsafe ledger for purge, reports a preserve skip, and leaves corrupt bytes alone", async () => {
		const { chat, coverageFile } = await extracted("Unreadable deletion bookkeeping");
		const original = fs.readFileSync(coverageFile);
		const malformed = '{"private-fixture-row":true}\n';
		const state = await control();
		fs.writeFileSync(coverageFile, malformed);
		try {
			const purge = await del(chat.id, "purge");
			assert.equal(purge.status, 500);
			const body = await purge.json();
			assert.doesNotMatch(JSON.stringify(body), /private-fixture-row|coverage\.jsonl/);
			assert.equal(body.report.chats[0].purge, "not_attempted");
			assert.ok(chatStore.getChat(chat.id));
			assert.ok(!state.purged.includes(chat.id));
			const preserve = await del(chat.id, "preserve");
			assert.equal(preserve.status, 200);
			assert.deepEqual((await preserve.json()).report.chats[0], { chatId: chat.id, coverage: { status: "possibly_partial", removedRows: 0, skipped: [NOTEBOOK] }, purge: "not_requested", source: "deleted" });
			assert.equal(fs.readFileSync(coverageFile, "utf8"), malformed);
			assert.ok((await notebook()).some(row => row.chatId === chat.id));
		} finally { fs.writeFileSync(coverageFile, original); }
	});

	it("uses a native chat's exact saved record reference only for host bookkeeping", async () => {
		const { coverageFile } = await extracted("Ledger to seed from");
		const chat = chatStore.createChat("Defensive native chat");
		const other = path.join(path.dirname(path.dirname(coverageFile)), "unrelated", "coverage.jsonl");
		fs.mkdirSync(path.dirname(other), { recursive: true });
		const seed = fs.readFileSync(coverageFile, "utf8").trimEnd().split("\n").map(line => ({ ...JSON.parse(line), chatId: chat.id }));
		const rows = JSON.stringify(seed[0]) + "\n";
		const chatFile = path.join(data, "chats", `${chat.id}.json`);
		fs.writeFileSync(chatFile, JSON.stringify({ ...chat, sessionKindBinding: { shape: "teaching", recordKindId: NOTEBOOK } }));
		const old = fs.readFileSync(coverageFile);
		fs.appendFileSync(coverageFile, rows);
		fs.writeFileSync(other, rows);
		try {
			assert.equal((await resolveChatRecord(chatStore.getChat(chat.id)!)).status, "graph");
			const res = await del(chat.id, "preserve");
			assert.equal(res.status, 200);
			assert.ok(!fs.readFileSync(coverageFile, "utf8").includes(chat.id));
			assert.equal(fs.readFileSync(other, "utf8"), rows);
			assert.equal((await res.json()).report.chats[0].coverage.removedRows, 1);
			assert.ok(!(await control()).purged.includes(chat.id));
		} finally { fs.writeFileSync(coverageFile, old); fs.rmSync(path.dirname(other), { recursive: true, force: true }); }
	});

	it("limits the legacy sweep to truly unbound experimental records, checks ledgers strictly and leaves native legacy records alone", async () => {
		const { coverageFile } = await extracted("Legacy ledger seed");
		const legacy = lessonChat("Unbound experimental");
		const badBinding = lessonChat("Malformed binding");
		const native = chatStore.createChat("Unbound native");
		const rewire = (chat: { id: string }, metadata: object) => {
			const file = path.join(data, "chats", `${chat.id}.json`);
			const record = JSON.parse(fs.readFileSync(file, "utf8"));
			delete record.sessionKindBinding;
			fs.writeFileSync(file, JSON.stringify({ ...record, ...metadata }));
		};
		rewire(legacy, { version: 2 });
		rewire(badBinding, { version: 2, sessionKindBinding: { shape: "teaching", recordKindId: "../bad" } });
		const base = path.dirname(path.dirname(coverageFile));
		const valid = path.join(base, "extra", "coverage.jsonl");
		const invalid = path.join(base, "malformed", "coverage.jsonl");
		for (const file of [valid, invalid]) fs.mkdirSync(path.dirname(file), { recursive: true });
		const seed = JSON.parse(fs.readFileSync(coverageFile, "utf8").trimEnd().split("\n")[0]!);
		const rows = [legacy, badBinding, native].map(chat => JSON.stringify({ ...seed, chatId: chat.id }) + "\n");
		fs.writeFileSync(valid, rows.join(""));
		const corrupt = rows[0] + '{"invalid":true}\n';
		fs.writeFileSync(invalid, corrupt);
		try {
			for (const chat of [badBinding, native]) assert.equal((await del(chat.id, "preserve")).status, 200);
			assert.equal(fs.readFileSync(valid, "utf8"), rows.join(""), "no sweep from native or ambiguous saved binding");
			const response = await del(legacy.id, "preserve");
			assert.equal(response.status, 200);
			const entry = (await response.json()).report.chats[0];
			assert.deepEqual(entry.coverage, { status: "possibly_partial", removedRows: 1, skipped: [`${PLUGIN}:malformed`] });
			assert.equal(fs.readFileSync(valid, "utf8"), rows.slice(1).join(""));
			assert.equal(fs.readFileSync(invalid, "utf8"), corrupt);
		} finally { for (const file of [valid, invalid]) fs.rmSync(path.dirname(file), { recursive: true, force: true }); }
	});

	it("does not claim the source was deleted after host unlink failure", async t => {
		const { chat } = await extracted("Unlink fails");
		const unlink = t.mock.method(stores.chatStore, "deleteChat", () => false);
		const response = await del(chat.id, "purge");
		unlink.mock.restore();
		assert.equal(response.status, 500);
		const body = await response.json();
		assert.equal(body.code, "deletion_failed");
		assert.equal(body.report.chats[0].source, "delete_failed");
		assert.equal(body.report.chats[0].purge, "completed");
		assert.ok(chatStore.getChat(chat.id));
		assert.equal((await del(chat.id, "purge")).status, 200);
	});

	it("an unavailable record refuses purge but plain deletion still works", async () => {
		const { chat } = await extracted("Disabled purge");
		await host.setEnabled(PLUGIN, false);
		try {
			const res = await del(chat.id, "purge");
			assert.equal(res.status, 409);
			assert.equal((await res.json()).code, "record-kind-unavailable");
			assert.ok(chatStore.getChat(chat.id));
			assert.equal((await del(chat.id, "preserve")).status, 200);
		} finally { await host.setEnabled(PLUGIN, true); }
	});

	it("a record without purge refuses purge; a kind naming the graph purges graph traces as before", async () => {
		const ctx = await context();
		const offRecord = ctx.registerRecordKind({ id: "plain", label: "Plain", extract() {} });
		const offKind = ctx.registerSessionKind({ id: "plain-lesson", label: "Plain lesson", record: `${PLUGIN}:plain`, prompts: { prober: "a", teacher: "b" } });
		try {
			const chat = lessonChat("No purge", `${PLUGIN}:plain-lesson`);
			const res = await del(chat.id, "purge");
			assert.equal(res.status, 409);
			assert.equal((await res.json()).code, "purge-unsupported");
			assert.equal((await del(chat.id, "preserve")).status, 200);
		} finally { offKind(); offRecord(); }
		const graphChat = lessonChat("Graph purge", GRAPH_LESSON);
		const before = (await control()).purged.length;
		const res = await deleteChatSession(graphChat.id, "purge");
		assert.equal(res.ok, true);
		assert.equal((await control()).purged.length, before, "graph records never reach a plugin purge");
	});
});

describe("ctx.records.extractNow(chatId)", () => {
	/** A chat well under the notebook's 500-token budget. */
	function smallChat(title: string, kind: `${string}:${string}` = LESSON) {
		const chat = createBoundFixtureChat(chatStore, host, title, kind);
		chatStore.saveMessages(chat.id, [user(`${chat.id}-u1`, "hi"), assistant(`${chat.id}-a1`, "hello")]);
		return chatStore.getChat(chat.id)!;
	}
	/** Fail instead of hanging if a call would deadlock. */
	const within = <T,>(promise: Promise<T>, ms = 2000) => Promise.race([promise, new Promise<never>((_, reject) => setTimeout(() => reject(Error("timed out: deadlock")), ms))]);

	it("extracts a below-threshold chat into the plugin's own record, then reports nothing left", async () => {
		const chat = smallChat("Extract now");
		const target = await resolveChatRecord(chat);
		if (target.status !== "plugin") throw Error("expected plugin record");
		assert.deepEqual(await runRecordExtraction({ chatStore }, chat.id, target, "trigger"), { status: "below-threshold" }, "the turn trigger would wait");
		const ctx = await context();
		assert.deepEqual(await ctx.records.extractNow(chat.id), { status: "done", batches: 1 });
		assert.ok((await notebook()).some((row) => row.chatId === chat.id));
		assert.deepEqual(await ctx.records.extractNow(chat.id), { status: "nothing" });
		assert.deepEqual(await ctx.records.extractNow("chat_absent"), { status: "missing" });
		await assert.rejects(async () => ctx.records.extractNow("../escape"), /chat id/);
	});

	it("refuses a chat whose record is not the plugin's own", async () => {
		const ctx = await context();
		assert.deepEqual(await ctx.records.extractNow(smallChat("Graph lesson", GRAPH_LESSON).id), { status: "refused", reason: "not-own-record" });
		const native = chatStore.createChat("Native teach");
		assert.deepEqual(await ctx.records.extractNow(native.id), { status: "refused", reason: "not-own-record" });
		assert.ok(!(await notebook()).some((row) => row.chatId === native.id));
	});

	it("respects the host's extraction switch for the record", async () => {
		const chat = smallChat("Switch off");
		assert.equal((await putRecords({ [NOTEBOOK]: { extraction: false } })).status, 200);
		try {
			assert.deepEqual(await (await context()).records.extractNow(chat.id), { status: "refused", reason: "extraction-off" });
			assert.ok(!(await notebook()).some((row) => row.chatId === chat.id));
		} finally { assert.equal((await putRecords({})).status, 200); }
		assert.equal((await (await context()).records.extractNow(chat.id)).status, "done");
	});

	it("surfaces busy while the chat is already extracting", async () => {
		const chat = smallChat("Busy");
		const live = await control();
		let release!: () => void, entered!: () => void;
		const started = new Promise<void>((resolve) => { entered = resolve; });
		live.gate = (batch) => batch.chatId === chat.id ? (entered(), new Promise<void>((resolve) => { release = resolve; })) : Promise.resolve();
		try {
			const ctx = await context();
			const first = ctx.records.extractNow(chat.id);
			await started;
			assert.deepEqual(await ctx.records.extractNow(chat.id), { status: "busy" });
			release();
			assert.deepEqual(await first, { status: "done", batches: 1 });
		} finally { live.gate = undefined; }
	});

	it("refuses re-entry from inside extract and purge instead of deadlocking on the record queue", async () => {
		const ctx = await context();
		const outer = smallChat("Outer"), other = smallChat("Other");
		const live = await control();
		let inner: unknown;
		live.gate = async (batch) => { if (batch.chatId === outer.id) inner = await ctx.records.extractNow(other.id); };
		try { assert.deepEqual(await within(ctx.records.extractNow(outer.id)), { status: "done", batches: 1 }); }
		finally { live.gate = undefined; }
		assert.deepEqual(inner, { status: "refused", reason: "re-entry" });
		inner = undefined;
		live.purgeGate = async () => { inner = await ctx.records.extractNow(other.id); };
		try { assert.equal((await within(deleteChatSession(outer.id, "purge"))).ok, true); }
		finally { live.purgeGate = undefined; }
		assert.deepEqual(inner, { status: "refused", reason: "re-entry" });
		let later: Promise<unknown> | undefined;
		live.gate = async (batch) => { if (batch.chatId === other.id) later = new Promise((resolve) => setTimeout(() => resolve(ctx.records.extractNow(other.id)), 0)); };
		try { assert.equal((await ctx.records.extractNow(other.id)).status, "done"); }
		finally { live.gate = undefined; }
		assert.deepEqual(await within(later!), { status: "nothing" }, "work scheduled from extract runs normally once extract has settled");
	});
});
