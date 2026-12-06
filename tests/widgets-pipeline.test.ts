/**
 * Inline widgets, server pipeline (plan D3/D4/D8): fence detection on the
 * turn's agent events, idempotent builds, the retry/repair endpoints, and
 * limits and restart recovery. The builder is stubbed at the service's `build` seam;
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
let MAX_WIDGET_SPEC_BYTES: number;
let MAX_WIDGET_HTML_BYTES: number;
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
	({ widgetId: widgetIdOf, MAX_WIDGET_SPEC_BYTES, MAX_WIDGET_HTML_BYTES } = await import("../src/core/widgets.ts"));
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
/** A POST whose body streams `parts` (no Content-Length); `pulled` counts the parts read. */
function streamed(parts: string[]) {
	const encoder = new TextEncoder();
	let pulled = 0;
	const body = new ReadableStream<Uint8Array>({
		pull(controller) {
			const part = parts[pulled++];
			if (part === undefined) controller.close();
			else controller.enqueue(encoder.encode(part));
		},
	});
	const init: RequestInit & { duplex: "half" } = { method: "POST", body, duplex: "half" };
	return { req: new Request("http://localhost/x", init), pulled: () => pulled };
}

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
		outcome = async () => ({ ok: false, error: "first try" });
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

	it("a ready widget is not retried", async () => {
		const { chatId, id } = await readyWidget();
		assert.equal((await routes.retry(post(), ctx(chatId, id))).status, 409);
		assert.equal(builds.length, 0);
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

	it("repair rejects a Content-Length over 16 KB before parsing it", async () => {
		const { chatId, id } = await readyWidget();
		assert.equal((await routes.repair(post({ error: "e".repeat(17 * 1024) }), ctx(chatId, id))).status, 413);
		assert.equal(builds.length, 0);
		assert.equal(chatStore.getWidget(chatId, id)?.status, "ready");
	});

	it("repair stops reading a body with no Content-Length once it passes 16 KB", async () => {
		const { chatId, id } = await readyWidget();
		const parts = Array.from({ length: 32 }, () => "e".repeat(4096));
		const { req, pulled } = streamed(parts);
		assert.equal((await routes.repair(req, ctx(chatId, id))).status, 413);
		assert.ok(pulled() < parts.length, "the rest of the stream is never read");
		assert.equal(builds.length, 0);
	});

	it("repair reads a body split into chunks", async () => {
		const { chatId, id } = await readyWidget();
		const { req } = streamed(['{"error":', '"boom"}']);
		assert.equal((await routes.repair(req, ctx(chatId, id))).status, 200);
		await service.idle();
		assert.equal(builds[0]?.input.repair?.error, "boom");
	});

	it("repair of a failed widget is a 409 (retry instead)", async () => {
		const chatId = newChat();
		outcome = async () => ({ ok: false, error: "nope" });
		service.observe(chatId, end(fenced(SPEC)));
		await service.idle();
		assert.equal((await routes.repair(post({ error: "x" }), ctx(chatId, await idOf(chatId)))).status, 409);
	});
});

describe("limits", () => {
	async function failedKind(chatId: string, id: Awaited<ReturnType<typeof idOf>>) {
		const record = chatStore.getWidget(chatId, id);
		return record?.status === "failed" ? [record.kind, record.error] : record?.status;
	}

	it("an oversize spec fails invalid_spec without a build", async () => {
		const chatId = newChat();
		const huge = JSON.stringify({ title: "t", description: "d".repeat(MAX_WIDGET_SPEC_BYTES) });
		service.observe(chatId, end(fenced(huge)));
		await service.idle();
		assert.equal(builds.length, 0);
		assert.deepEqual(await failedKind(chatId, await idOf(chatId, huge)), ["invalid_spec", "Widget spec is larger than 16 KB"]);
	});

	it("oversize html fails the build; error strings are bounded", async () => {
		const chatId = newChat();
		outcome = async () => ({ ok: true, html: "x".repeat(MAX_WIDGET_HTML_BYTES + 1) });
		service.observe(chatId, end(fenced(SPEC)));
		await service.idle();
		assert.deepEqual(await failedKind(chatId, await idOf(chatId)), ["build", "the widget is larger than 512 KB"]);

		const other = newChat();
		outcome = async () => ({ ok: false, error: "e".repeat(10_000) });
		service.observe(other, end(fenced(SPEC)));
		await service.idle();
		const record = chatStore.getWidget(other, await idOf(other));
		assert.equal(record?.status === "failed" && record.error.length, 2000);
	});

	it("builds at most 6 widgets per message, and retry does not lift the limit", async () => {
		const chatId = newChat();
		service.observe(chatId, end(Array.from({ length: 8 }, () => fenced(SPEC)).join("\n")));
		await service.idle();
		assert.equal(builds.length, 6);
		for (const index of [6, 7]) {
			assert.deepEqual(await failedKind(chatId, await idOf(chatId, SPEC, index)), ["invalid_spec", "too many widgets in one reply"]);
		}
		await routes.retry(post(), ctx(chatId, await idOf(chatId, SPEC, 6)));
		await service.idle();
		assert.equal(builds.length, 6);
	});

	it("allows 5 retries, then 429", async () => {
		const chatId = newChat();
		outcome = async () => ({ ok: false, error: "nope" });
		service.observe(chatId, end(fenced(SPEC)));
		await service.idle();
		const id = await idOf(chatId);
		for (let i = 0; i < 5; i++) {
			assert.equal((await routes.retry(post(), ctx(chatId, id))).status, 200);
			await service.idle();
		}
		const refused = await routes.retry(post(), ctx(chatId, id));
		assert.equal(refused.status, 429);
		assert.match((await refused.json()).error, /retries/);
		assert.equal(builds.length, 6);
	});

	/** A service of its own whose builds finish only when the test says so. */
	function deferredService(buildTimeoutMs?: number) {
		const finish: Array<() => void> = [];
		const signals: AbortSignal[] = [];
		const own = createWidgetService({
			chatStore,
			buildTimeoutMs,
			build: (_chatId, _input, signal) => {
				signals.push(signal);
				return new Promise((resolve) => finish.push(() => resolve({ ok: true, html: "<p></p>" })));
			},
		});
		return { own, finish, signals };
	}

	const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

	it("runs two builds at once; the third waits for a slot", async () => {
		const chatId = newChat();
		const { own, finish } = deferredService();
		own.observe(chatId, end([0, 1, 2].map(() => fenced(SPEC)).join("\n")));
		await settle();
		assert.equal(finish.length, 2);
		finish[0]!();
		await settle();
		assert.equal(finish.length, 3);
		finish.forEach((done) => done());
		await own.idle();
	});

	it("fails builds past the queue cap as busy, and they stay retryable", async () => {
		const { own, finish } = deferredService();
		const chatId = newChat();
		const ids = await Promise.all(Array.from({ length: 23 }, (_, n) => idOf(chatId, SPEC, n)));
		for (const id of ids) chatStore.putWidget(chatId, { id, specText: SPEC, status: "building", attempt: 1, startedAt: new Date().toISOString() });
		own.recover(chatId);
		const busy = chatStore.listWidgets(chatId).filter((record) => record.status === "failed");
		assert.equal(busy.length, 1, "2 running + 20 queued");
		assert.deepEqual(busy[0]?.status === "failed" && [busy[0].kind, busy[0].error], ["build", "builder busy, retry later"]);
		const refused = own.retry(chatId, busy[0]!.id);
		assert.equal(refused.ok && refused.widget.retries, undefined, "a busy refusal spends no retry");
		for (let done = 0; done < 22; done++) {
			await settle();
			finish[done]!();
		}
		await own.idle();
		const retried = own.retry(chatId, busy[0]!.id);
		assert.equal(retried.ok && retried.widget.status, "building");
		await settle();
		finish.at(-1)!();
		await own.idle();
	});

	it("a repair refused for a full queue leaves the ready widget untouched", async () => {
		const { own, finish } = deferredService();
		const chatId = newChat();
		const ids = await Promise.all(Array.from({ length: 23 }, (_, n) => idOf(chatId, SPEC, n)));
		const ready = ids.pop()!;
		const record = { id: ready, specText: SPEC, status: "ready", html: "<p>works</p>", builtAt: new Date().toISOString(), repairs: 0 } as const;
		for (const id of ids) chatStore.putWidget(chatId, { id, specText: SPEC, status: "building", attempt: 1, startedAt: new Date().toISOString() });
		own.recover(chatId); // 2 running + 20 queued
		chatStore.putWidget(chatId, record);
		emitted = [];
		assert.deepEqual(own.repair(chatId, ready, "boom"), { ok: false, status: 429, error: "builder busy, retry later" });
		assert.deepEqual(chatStore.getWidget(chatId, ready), record);
		assert.equal(emitted.length, 0, "nothing was written");
		for (let done = 0; done < 22; done++) {
			await settle();
			finish[done]!();
		}
		await own.idle();
	});

	it("a build past the time limit is aborted, fails and frees its slot", async () => {
		const chatId = newChat();
		const { own, signals } = deferredService(10);
		own.observe(chatId, end([0, 1, 2].map(() => fenced(SPEC)).join("\n")));
		await settle();
		await settle();
		await own.idle();
		assert.equal(signals.length, 3, "the third got a freed slot");
		assert.ok(signals.every((signal) => signal.aborted));
		const id = await idOf(chatId);
		assert.deepEqual(await failedKind(chatId, id), ["build", `the build took longer than ${10 / 60_000} minutes`]);
		const retried = own.retry(chatId, id);
		assert.equal(retried.ok && retried.widget.status, "building", "nothing is left in flight");
		await own.idle();
	});
});

describe("restart recovery", () => {
	it("reading an orphaned build neither writes nor builds", async () => {
		const chatId = newChat();
		const id = await idOf(chatId);
		chatStore.putWidget(chatId, { id, specText: SPEC, status: "building", attempt: 3, startedAt: new Date().toISOString() });
		const res = await routes.get(new Request("http://localhost/x"), ctx(chatId, id));
		assert.equal((await res.json()).status, "building");
		await service.idle();
		assert.equal(builds.length, 0);
		assert.deepEqual(emitted, []);
		assert.equal(chatStore.getWidget(chatId, id)?.status, "building");
	});

	it("recover restarts an orphaned building record, and fails it after the attempt cap", async () => {
		const chatId = newChat();
		const id = await idOf(chatId);
		chatStore.putWidget(chatId, { id, specText: SPEC, status: "building", attempt: 1, startedAt: new Date().toISOString() });
		service.recover(chatId);
		const restarted = service.get(chatId, id);
		assert.equal(restarted?.status === "building" && restarted.attempt, 2);
		await service.idle();
		assert.equal(builds.length, 1);
		assert.equal(chatStore.getWidget(chatId, id)?.status, "ready");

		chatStore.putWidget(chatId, { id, specText: SPEC, status: "building", attempt: 3, startedAt: new Date().toISOString() });
		service.recover(chatId);
		const failed = service.get(chatId, id);
		assert.deepEqual(failed?.status === "failed" && failed.kind, "build");
		assert.equal(builds.length, 1);
	});
});
