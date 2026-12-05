/**
 * Inline widgets, server pipeline (plan D3/D4/D8): fence detection on the
 * turn's agent events, idempotent builds, the retry/repair endpoints, and
 * restart recovery. The builder is stubbed at the service's `build` seam;
 * the routes get the stubbed service through the globalThis singleton slot.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import type { AgentEvent } from "@earendil-works/pi-agent-core";
import type { AssistantMessage } from "@earendil-works/pi-ai";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-widgets-"));
process.env.LH_DATA_DIR = TMP_DATA;

type WidgetsModule = typeof import("../src/server/widgets.ts");
type Ctx = { params: Promise<{ id: string; widgetId: string }> };
type Route = (req: Request, ctx: Ctx) => Promise<Response>;

let createWidgetService: WidgetsModule["createWidgetService"];
let MAX_REPAIRS: number;
let chatStore: typeof import("../src/store/chats.ts").chatStore;
let widgetIdOf: typeof import("../src/core/widgets.ts").widgetId;
let emitted: Array<{ chatId: string; widgetId: string }> = [];
let routes: { get: Route; retry: Route; repair: Route };

/** The stubbed builder: every call recorded; outcome scripted per test. */
let builds: Array<{ chatId: string; input: import("../src/agent/subagents/widget-builder.ts").WidgetBuilderInput }> = [];
let outcome: () => Promise<import("../src/agent/subagents/widget-builder.ts").WidgetBuildResult>;
let service: import("../src/server/widgets.ts").WidgetService;

before(async () => {
	({ createWidgetService, MAX_REPAIRS } = await import("../src/server/widgets.ts"));
	({ chatStore } = await import("../src/store/chats.ts"));
	({ widgetId: widgetIdOf } = await import("../src/core/widgets.ts"));
	const { subscribe } = await import("../src/core/events.ts");
	subscribe((event) => {
		if (event.type === "widget-changed") emitted.push({ chatId: event.chatId, widgetId: event.widgetId });
	});
	service = createWidgetService({
		chatStore,
		build: async (chatId, input) => {
			builds.push({ chatId, input });
			return outcome();
		},
	});
	(globalThis as { __lhWidgets?: unknown }).__lhWidgets = service;
	routes = {
		get: (await import("../app/api/chats/[id]/widgets/[widgetId]/route.ts")).GET,
		retry: (await import("../app/api/chats/[id]/widgets/[widgetId]/retry/route.ts")).POST,
		repair: (await import("../app/api/chats/[id]/widgets/[widgetId]/repair/route.ts")).POST,
	};
});

after(() => fs.rmSync(TMP_DATA, { recursive: true, force: true }));

beforeEach(() => {
	builds = [];
	emitted = [];
	outcome = async () => ({ ok: true, html: "<!doctype html><p>ok</p>" });
});

const SPEC = JSON.stringify({ title: "Bisection", description: "Halve the interval each step." });
const TIMESTAMP = 1_700_000_000_000;

function assistant(text: string): AssistantMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text }],
		api: "faux",
		provider: "faux",
		model: "faux",
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		stopReason: "stop",
		timestamp: TIMESTAMP,
	};
}

function update(text: string, delta: string): AgentEvent {
	const message = assistant(text);
	return { type: "message_update", message, assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta, partial: message } };
}

function end(text: string): AgentEvent {
	return { type: "message_end", message: assistant(text) };
}

const fenced = (spec: string, closed = true) => `Look:\n\n\`\`\`widget-spec\n${spec}\n${closed ? "```\n" : ""}`;

function newChat(): string {
	return chatStore.createChat("widgets").id;
}

async function idOf(chatId: string, specText = SPEC, index = 0) {
	return widgetIdOf({ chatId, messageTimestamp: TIMESTAMP, index, specText });
}

const ctx = (id: string, widgetId: string): Ctx => ({ params: Promise.resolve({ id, widgetId }) });
const post = (body?: unknown) => new Request("http://localhost/x", { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });

describe("widget detection during the turn stream", () => {
	it("a closed fence builds exactly once across repeated updates and the message end", async () => {
		const chatId = newChat();
		const text = fenced(SPEC);
		service.observe(chatId, update(text, "```"));
		service.observe(chatId, update(text, "`"));
		service.observe(chatId, update(`${text}More prose.`, "` more"));
		service.observe(chatId, end(`${text}More prose.`));
		await service.idle();

		assert.equal(builds.length, 1);
		assert.equal(builds[0]?.input.spec.title, "Bisection");
		const id = await idOf(chatId);
		const record = chatStore.getWidget(chatId, id);
		assert.equal(record?.status, "ready");
		assert.deepEqual(emitted.map((e) => e.widgetId), [id, id], "building, then ready");
	});

	it("an unclosed fence builds nothing", async () => {
		const chatId = newChat();
		service.observe(chatId, update(fenced(SPEC, false), "`"));
		service.observe(chatId, end(fenced(SPEC, false)));
		await service.idle();
		assert.equal(builds.length, 0);
		assert.deepEqual(chatStore.listWidgets(chatId), []);
	});

	it("an invalid spec is recorded as failed invalid_spec without a build", async () => {
		const chatId = newChat();
		const bad = JSON.stringify({ title: "No description" });
		service.observe(chatId, end(fenced(bad)));
		await service.idle();
		assert.equal(builds.length, 0);
		const record = chatStore.getWidget(chatId, await idOf(chatId, bad));
		assert.equal(record?.status, "failed");
		assert.equal(record?.status === "failed" && record.kind, "invalid_spec");
	});

	it("a builder failure is recorded as failed build", async () => {
		const chatId = newChat();
		outcome = async () => ({ ok: false, error: "no Chrome" });
		service.observe(chatId, end(fenced(SPEC)));
		await service.idle();
		const record = chatStore.getWidget(chatId, await idOf(chatId));
		assert.deepEqual(record?.status === "failed" && [record.kind, record.error], ["build", "no Chrome"]);
	});

	it("deltas without a backtick never re-scan", async () => {
		const chatId = newChat();
		service.observe(chatId, update(fenced(SPEC), "plain words"));
		await service.idle();
		assert.equal(builds.length, 0);
	});
});

describe("widget endpoints", () => {
	async function readyWidget() {
		const chatId = newChat();
		service.observe(chatId, end(fenced(SPEC)));
		await service.idle();
		builds = [];
		return { chatId, id: await idOf(chatId) };
	}

	it("GET returns the record; unknown or malformed ids are 404", async () => {
		const { chatId, id } = await readyWidget();
		const res = await routes.get(new Request("http://localhost/x"), ctx(chatId, id));
		assert.equal(res.status, 200);
		assert.equal((await res.json()).status, "ready");
		assert.equal((await routes.get(new Request("http://localhost/x"), ctx(chatId, "nope"))).status, 404);
		assert.equal((await routes.get(new Request("http://localhost/x"), ctx(chatId, "a".repeat(64)))).status, 404);
	});

	it("retry rebuilds from the stored spec text and is idempotent while in flight", async () => {
		const { chatId, id } = await readyWidget();
		let finish!: () => void;
		outcome = () => new Promise((resolve) => { finish = () => resolve({ ok: true, html: "<p>v2</p>" }); });
		const first = await routes.retry(post(), ctx(chatId, id));
		const second = await routes.retry(post(), ctx(chatId, id));
		assert.equal((await first.json()).status, "building");
		assert.equal((await second.json()).status, "building");
		await new Promise((resolve) => setImmediate(resolve));
		finish();
		await service.idle();
		assert.equal(builds.length, 1);
		const record = chatStore.getWidget(chatId, id);
		assert.equal(record?.status === "ready" && record.html, "<p>v2</p>");
	});

	it("repair sends the previous html and error to the builder, counts repairs, then fails runtime at the cap", async () => {
		const { chatId, id } = await readyWidget();
		for (let round = 1; round <= MAX_REPAIRS; round++) {
			const res = await routes.repair(post({ error: `boom ${round}` }), ctx(chatId, id));
			assert.equal((await res.json()).status, "building");
			await service.idle();
			const record = chatStore.getWidget(chatId, id);
			assert.equal(record?.status === "ready" && record.repairs, round);
		}
		assert.deepEqual(builds[0]?.input.repair, { previousHtml: "<!doctype html><p>ok</p>", error: "boom 1" });
		assert.equal(builds.length, MAX_REPAIRS);

		const capped = await (await routes.repair(post({ error: "boom again" }), ctx(chatId, id))).json();
		assert.deepEqual([capped.status, capped.kind, capped.error], ["failed", "runtime", "boom again"]);
		assert.equal(builds.length, MAX_REPAIRS, "no build past the cap");
	});

	it("repair validates its body and bounds the error text", async () => {
		const { chatId, id } = await readyWidget();
		assert.equal((await routes.repair(post({}), ctx(chatId, id))).status, 400);
		assert.equal((await routes.repair(post({ error: "x" }), ctx(chatId, "bad"))).status, 404);
		await routes.repair(post({ error: "e".repeat(10_000) }), ctx(chatId, id));
		await service.idle();
		assert.equal(builds[0]?.input.repair?.error.length, 2000);
	});

	it("repair of a failed widget is a 409 (retry instead)", async () => {
		const chatId = newChat();
		outcome = async () => ({ ok: false, error: "nope" });
		service.observe(chatId, end(fenced(SPEC)));
		await service.idle();
		assert.equal((await routes.repair(post({ error: "x" }), ctx(chatId, await idOf(chatId)))).status, 409);
	});
});

describe("restart recovery", () => {
	it("an orphaned building record restarts on read, and fails after the attempt cap", async () => {
		const chatId = newChat();
		const id = await idOf(chatId);
		chatStore.putWidget(chatId, { id, specText: SPEC, status: "building", attempt: 1, startedAt: new Date().toISOString() });
		const restarted = service.get(chatId, id);
		assert.equal(restarted?.status === "building" && restarted.attempt, 2);
		await service.idle();
		assert.equal(builds.length, 1);
		assert.equal(chatStore.getWidget(chatId, id)?.status, "ready");

		chatStore.putWidget(chatId, { id, specText: SPEC, status: "building", attempt: 3, startedAt: new Date().toISOString() });
		const failed = service.get(chatId, id);
		assert.deepEqual(failed?.status === "failed" && failed.kind, "build");
		assert.equal(builds.length, 1);
	});
});
