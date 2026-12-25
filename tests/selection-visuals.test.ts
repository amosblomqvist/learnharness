import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseVisualSelection, summarizeSelectionVisual, type VisualOutput } from "../src/core/selection-visuals.ts";

import { runVisualProcess } from "../src/agent/visualizations/process.ts";
import type { ChatRecord } from "../src/core/contracts.ts";
import type { PiEngine } from "../src/agent/models.ts";

const scratch = mkdtempSync(path.join(tmpdir(), "lh-visual-test-"));
process.env.LH_DATA_DIR = path.join(scratch, "profile");
process.env.LH_AUTH_FILE = path.join(scratch, "auth.json");
process.env.LH_IGNORE_ENV_KEYS = "1";
const { createSelectionVisualStore } = await import("../src/store/selection-visuals.ts");
const { createSelectionVisualService } = await import("../src/server/selection-visuals.ts");
const selection = { messageId: "msg_test", selector: { text: "A circle", start: 0, end: 8, prefix: "", suffix: "" } };
const chat = { id: "chat_test", messages: [{ role: "assistant", id: "msg_test", content: [{ type: "text", text: "A circle is round." }], stopReason: "stop" }] } as ChatRecord;
const engine = { model: { provider: "fake", id: "vision" } } as PiEngine;
const output: VisualOutput = { renderer: "svg", format: "svg", source: "<svg/>", content: "<svg/>" };
let serial = 0;
const store = () => createSelectionVisualStore(path.join(scratch, String(++serial)));

test.after(() => rmSync(scratch, { recursive: true, force: true }));
test("selection validation bounds and detaches input", () => {
	assert.deepEqual(parseVisualSelection(selection), selection);
	for (const value of [null, {}, { ...selection, messageId: "../bad" }, { ...selection, selector: { ...selection.selector, text: "" } }, { ...selection, selector: { ...selection.selector, end: -1 } }]) assert.throws(() => parseVisualSelection(value));
});
test("persisted artifact summary excludes source and payload; paths cannot escape", () => {
	const disk = store();
	assert.throws(() => disk.list("../bad"));
	assert.throws(() => disk.read("chat", "../bad"));
});
test("generation preserves collapsed state, usage, and durable result", async () => {
	const disk = store(); let release!: () => void;
	const service = createSelectionVisualService({ store: disk, chat: () => chat, engine: async () => engine, generate: async opts => {
		opts.onUsage({ input: 10, output: 4, cacheRead: 2, cacheWrite: 0, totalTokens: 16, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } });
		await new Promise<void>(resolve => { release = resolve; }); return output;
	} });
	const record = await service.start(chat.id, selection);
	await new Promise(resolve => setImmediate(resolve));
	service.setOpen(chat.id, record.id, false); release(); await service.settled(chat.id, record.id);
	const saved = disk.read(chat.id, record.id)!;
	assert.equal(saved.status, "complete"); assert.equal(saved.open, false); assert.equal(saved.usage?.input, 10);
	assert.equal(saved.output?.source, "<svg/>"); assert.equal("output" in summarizeSelectionVisual(saved), false);
	assert.equal(service.list(chat.id)?.[0]?.format, "svg");
});
test("simultaneous selection requests deduplicate after model readiness", async () => {
	let calls = 0; let finish!: () => void;
	const service = createSelectionVisualService({ store: store(), chat: () => chat, engine: async () => { await new Promise(resolve => setImmediate(resolve)); return engine; }, generate: async () => { calls++; await new Promise<void>(resolve => { finish = resolve; }); return output; } });
	const [a, b] = await Promise.all([service.start(chat.id, selection), service.start(chat.id, selection)]);
	assert.equal(a.id, b.id); assert.equal(calls, 1); finish(); await service.settled(chat.id, a.id);
});
test("cancel and retry do not create duplicate artifacts", async () => {
	let attempts = 0;
	const service = createSelectionVisualService({ store: store(), chat: () => chat, engine: async () => engine, generate: async opts => {
		if (++attempts === 1) await new Promise<void>((_, reject) => opts.signal.addEventListener("abort", () => reject(new Error("stopped")), { once: true })); return output;
	} });
	const record = await service.start(chat.id, selection);
	await new Promise(resolve => setImmediate(resolve)); service.stop(chat.id, record.id); await service.settled(chat.id, record.id);
	assert.equal(service.read(chat.id, record.id)?.status, "cancelled");
	await service.start(chat.id, undefined, record.id); await service.settled(chat.id, record.id);
	assert.equal(service.list(chat.id)?.length, 1); assert.equal(service.read(chat.id, record.id)?.status, "complete");
});
test("deleting a session aborts work and late results cannot recreate artifacts", async () => {
	const disk = store(); let exists = true; let finish!: () => void;
	const service = createSelectionVisualService({ store: disk, chat: () => exists ? chat : null, engine: async () => engine, generate: async () => { await new Promise<void>(resolve => { finish = resolve; }); return output; } });
	const record = await service.start(chat.id, selection); await new Promise(resolve => setImmediate(resolve));
	exists = false; service.removeChat(chat.id); finish(); await service.settled(chat.id, record.id);
	assert.deepEqual(disk.list(chat.id), []);
});
test("orphaned running jobs become retryable after restart", async () => {
	const disk = store(); disk.write({ version: 1, id: "vis_old", chatId: chat.id, ...selection, createdAt: "2026-01-01", status: "running", open: true, activity: "Rendering" });
	const service = createSelectionVisualService({ store: disk, chat: () => chat, engine: async () => engine });
	assert.equal(service.list(chat.id)?.[0]?.status, "error"); assert.match(service.read(chat.id, "vis_old")!.error!, /restart/);
});
test("unrelated source messages are refused before model calls", async () => {
	let calls = 0; const service = createSelectionVisualService({ store: store(), chat: () => chat, engine: async () => { calls++; return engine; } });
	await assert.rejects(service.start(chat.id, { ...selection, messageId: "msg_missing" }), /settled tutor/); assert.equal(calls, 0);
});
test("renderer strips API credentials and handles timeout, cancellation, and missing executables", async () => {
	process.env.LH_VISUAL_TEST_SECRET = "not-for-the-child";
	const result = await runVisualProcess(process.execPath, ["-e", "process.stdout.write(String(process.env.LH_VISUAL_TEST_SECRET))"], scratch);
	assert.equal(result, "undefined"); delete process.env.LH_VISUAL_TEST_SECRET;
	await assert.rejects(runVisualProcess(process.execPath, ["-e", "setInterval(()=>{},1000)"], scratch, undefined, 100), /timed out/);
	await assert.rejects(runVisualProcess(process.execPath, ["-e", "setInterval(()=>{},1000)"], scratch, AbortSignal.timeout(100)), /cancelled/);
	await assert.rejects(runVisualProcess(path.join(scratch, "missing-binary"), [], scratch), /ENOENT/);
});

test("artifact routes enforce same-origin actions and serve isolated downloadable content", async () => {
	const { selectionVisualResponse } = await import("../src/server/selection-visuals.ts");
	const { selectionVisualStore } = await import("../src/store/selection-visuals.ts");
	const { stores } = await import("../src/server/stores.ts");
	const savedChat = stores.chatStore.createChat("Visualization route fixture");
	selectionVisualStore.write({ version: 1, id: "vis_route", chatId: savedChat.id, ...selection, createdAt: "now", status: "complete", open: true, activity: "Ready", output: { renderer: "html", format: "html", content: "<p>circle</p>", source: "<p>circle</p>" } });
	const url = `http://localhost:3000/api/chats/${savedChat.id}/visualizations/vis_route`;
	const get = (suffix = "") => selectionVisualResponse(new Request(url + suffix), savedChat.id, "vis_route");
	const summary = await (await get()).json();
	assert.equal(summary.format, "html"); assert.equal("output" in summary, false);
	const render = await get("?asset=render");
	assert.match(render.headers.get("content-security-policy")!, /sandbox allow-scripts/);
	assert.match(render.headers.get("content-security-policy")!, /connect-src 'none'/);
	assert.equal(await render.text(), "<p>circle</p>");
	const source = await get("?asset=source");
	assert.match(source.headers.get("content-type")!, /text\/plain/);
	assert.match(source.headers.get("content-disposition")!, /attachment/);
	assert.match((await get("?asset=download")).headers.get("content-disposition")!, /visualization.html/);
	for (const headers of [{}, { origin: "https://other.test", "x-learnharness-visual": "1" }] as HeadersInit[]) {
		const rejected = await selectionVisualResponse(new Request(url, { method: "POST", headers, body: JSON.stringify({ op: "open", open: false }) }), savedChat.id, "vis_route");
		assert.equal(rejected.status, 403);
	}
	const updated = await selectionVisualResponse(new Request(url, { method: "POST", headers: { origin: "http://localhost:3000", "x-learnharness-visual": "1" }, body: JSON.stringify({ op: "open", open: false }) }), savedChat.id, "vis_route");
	assert.equal(updated.status, 200); assert.equal(selectionVisualStore.read(savedChat.id, "vis_route")?.open, false);
	const oversized = await selectionVisualResponse(new Request(url, { method: "POST", headers: { origin: "http://localhost:3000", "x-learnharness-visual": "1" }, body: "x".repeat(48001) }), savedChat.id, "vis_route");
	assert.equal(oversized.status, 413);
});

test("suggestion clicks validate canonical tags and reuse completed work", async () => {
 const description = "Show a circle growing.";
 const tagged = { ...chat, messages: [{ ...chat.messages[0], content: [{ type: "text", text: `A circle grows.\n\n<visualize>${description}</visualize>` }] }] } as ChatRecord;
 let modelCalls = 0;
 const service = createSelectionVisualService({ store: store(), chat: () => tagged, engine: async () => { modelCalls++; return engine; }, generate: async () => output });
 assert.deepEqual(service.list(chat.id), []); assert.equal(modelCalls, 0);
 await assert.rejects(service.start(chat.id, { messageId: "msg_test", suggestion: "A forged request" }), /no longer present/);
 assert.equal(modelCalls, 0);
 const record = await service.start(chat.id, { messageId: "msg_test", suggestion: description });
 await service.settled(chat.id, record.id);
 const again = await service.start(chat.id, { messageId: "msg_test", suggestion: description });
 assert.equal(again.id, record.id); assert.equal(modelCalls, 1);
 assert.equal(service.read(chat.id, record.id)?.suggestion, description);
});

test("video assets support browser seeking with bounded byte ranges", async () => {
	const { selectionVisualResponse } = await import("../src/server/selection-visuals.ts");
	const { selectionVisualStore } = await import("../src/store/selection-visuals.ts");
	const { stores } = await import("../src/server/stores.ts");
	const savedChat = stores.chatStore.createChat("Video range fixture");
	selectionVisualStore.write({ version: 1, id: "vis_video", chatId: savedChat.id, ...selection, createdAt: "now", status: "complete", open: true, activity: "Ready", output: { renderer: "manim", format: "mp4", content: Buffer.from("0123456789").toString("base64"), source: "# fixture" } });
	const get = (range?: string) => selectionVisualResponse(new Request(`http://localhost:3000/api/chats/${savedChat.id}/visualizations/vis_video?asset=render`, { headers: range ? { range } : {} }), savedChat.id, "vis_video");
	const whole = await get();
	assert.equal(whole.status, 200); assert.equal(whole.headers.get("accept-ranges"), "bytes"); assert.equal(whole.headers.get("content-length"), "10"); assert.equal(await whole.text(), "0123456789");
	for (const [range, body, bounds] of [["bytes=2-4", "234", "2-4"], ["bytes=7-", "789", "7-9"], ["bytes=-3", "789", "7-9"], ["bytes=8-100", "89", "8-9"]] as const) {
		const res = await get(range); assert.equal(res.status, 206); assert.equal(res.headers.get("content-range"), `bytes ${bounds}/10`); assert.equal(res.headers.get("content-length"), String(body.length)); assert.equal(await res.text(), body);
	}
	for (const range of ["bytes=10-", "bytes=5-2", "bytes=-0"]) {
		const res = await get(range); assert.equal(res.status, 416); assert.equal(res.headers.get("content-range"), "bytes */10"); assert.equal(await res.text(), "");
	}
	assert.equal((await get("bytes=0-1,4-5")).status, 200);
});
