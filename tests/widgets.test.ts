import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import type { WidgetRecord } from "../src/core/contracts.ts";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-widgets-"));
process.env.LH_DATA_DIR = directory;

const { parseWidgetSpec, widgetId, isWidgetId } = await import("../src/core/widgets.ts");
const { parseWidgetSegments, closedWidgetFences, messageWidgetFences } = await import("../src/core/widget-fences.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { PATHS } = await import("../config.ts");

after(() => fs.rmSync(directory, { recursive: true, force: true }));

describe("parseWidgetSpec", () => {
	it("accepts a valid spec and drops unknown keys", () => {
		const result = parseWidgetSpec(JSON.stringify({
			title: "BFS", description: "Step through", type: "graph_stepper", extra: 1,
			steps: [{ title: "Start", state: { queue: [1] } }], controls: ["next"], interactions: ["click"],
		}));
		assert.ok(result.ok);
		assert.deepEqual(result.spec.steps, [{ title: "Start", state: { queue: [1] } }]);
		assert.ok(!("extra" in result.spec));
	});

	it("distinguishes broken JSON from schema errors", () => {
		const broken = parseWidgetSpec('{"title": ');
		assert.ok(!broken.ok);
		assert.match(broken.error, /^Invalid JSON: /);
		const untitled = parseWidgetSpec('{"description":"d"}');
		assert.ok(!untitled.ok);
		assert.match(untitled.error, /^Invalid widget spec: title: /);
		for (const bad of ['{"title":" ","description":"d"}', '{"title":"t","description":"d","type":"pie"}', "[]"]) {
			assert.equal(parseWidgetSpec(bad).ok, false, bad);
		}
	});
});

describe("widget fences", () => {
	it("splits multiple blocks from the surrounding markdown", () => {
		assert.deepEqual(parseWidgetSegments("Intro\n```widget-spec\n{\"a\":1}\n```\nMiddle\n   ````widget-spec  \n   {}\n   ````\nEnd"), [
			{ kind: "markdown", text: "Intro" },
			{ kind: "widget", index: 0, specText: '{"a":1}', closed: true },
			{ kind: "markdown", text: "Middle" },
			{ kind: "widget", index: 1, specText: "{}", closed: true },
			{ kind: "markdown", text: "End" },
		]);
	});

	it("reports an unclosed streaming block, excluded from closed fences", () => {
		const text = "```widget-spec\n{}\n```\n```widget-spec\n{\"title\":";
		assert.deepEqual(parseWidgetSegments(text).at(-1), { kind: "widget", index: 1, specText: '{"title":', closed: false });
		assert.deepEqual(closedWidgetFences(text).map((fence) => fence.index), [0]);
	});

	it("ignores a widget fence quoted inside another fence", () => {
		for (const quoted of [
			"````markdown\n```widget-spec\n{}\n```\n````",
			"```markdown\n```widget-spec\n```",
			"~~~\n```widget-spec\n{}\n```\n~~~",
		]) {
			assert.deepEqual(parseWidgetSegments(quoted), [{ kind: "markdown", text: quoted }]);
		}
		assert.equal(closedWidgetFences("```js\ncode\n```\n```widget-spec\n{}\n```").length, 1);
	});

	it("reads CRLF like LF", () => {
		assert.deepEqual(closedWidgetFences("a\r\n```widget-spec\r\n{\r\n}\r\n```\r\n"), [
			{ kind: "widget", index: 0, specText: "{\n}", closed: true },
		]);
	});

	it("indexes across a message's learner-facing texts in content order", () => {
		const fence = (body: string) => `\`\`\`widget-spec\n${body}\n\`\`\``;
		const fences = messageWidgetFences([
			{ type: "text", text: fence("a") },
			{ type: "thinking", thinking: fence("hidden") },
			{ type: "toolCall", id: "c", name: "send_to_user", arguments: { message: fence("b") } },
			{ type: "text", text: fence("c") },
		]);
		assert.deepEqual(fences.map((f) => [f.index, f.specText]), [[0, "a"], [1, "b"], [2, "c"]]);
	});
});

describe("widgetId", () => {
	const source = { chatId: "chat_1", messageTimestamp: 1700000000000, index: 0, specText: "{}" };

	it("is a stable sha256 that ignores surrounding whitespace", async () => {
		const id = await widgetId(source);
		assert.ok(isWidgetId(id));
		assert.equal(await widgetId({ ...source, specText: "\n{}\n" }), id);
	});

	it("changes with chat, message, index and spec", async () => {
		const ids = await Promise.all([
			source, { ...source, chatId: "chat_2" }, { ...source, messageTimestamp: 1 },
			{ ...source, index: 1 }, { ...source, specText: "{ }" },
		].map(widgetId));
		assert.equal(new Set(ids).size, ids.length);
	});
});

describe("widget store", () => {
	it("upserts by id, survives message saves and stays out of summaries", async () => {
		const chat = chatStore.createChat("Widgets");
		const id = await widgetId({ chatId: chat.id, messageTimestamp: 1, index: 0, specText: "{}" });
		const building: WidgetRecord = { id, specText: "{}", status: "building", attempt: 1, startedAt: chat.createdAt };
		const ready: WidgetRecord = { id, specText: "{}", status: "ready", html: "<p>", builtAt: chat.createdAt, repairs: 0 };
		assert.equal(chatStore.getWidget(chat.id, id), null);
		assert.equal(chatStore.putWidget(chat.id, building), true);
		assert.equal(chatStore.putWidget(chat.id, ready), true);
		assert.equal(chatStore.putWidget(chat.id, ready), true);
		chatStore.saveMessages(chat.id, []);
		assert.deepEqual(chatStore.getWidget(chat.id, id), ready);
		assert.deepEqual(chatStore.listWidgets(chat.id), [ready]);
		assert.ok(!("widgets" in chatStore.listChats().find((summary) => summary.id === chat.id)!));
	});

	it("reads a record without widgets, and tolerates a deleted chat", async () => {
		fs.mkdirSync(PATHS.chats, { recursive: true });
		fs.writeFileSync(path.join(PATHS.chats, "chat_old.json"), JSON.stringify({ id: "chat_old", title: "Old", createdAt: "2026-01-01", updatedAt: "2026-01-01", messages: [] }));
		const id = await widgetId({ chatId: "chat_old", messageTimestamp: 1, index: 0, specText: "{}" });
		assert.equal(chatStore.getWidget("chat_old", id), null);
		assert.deepEqual(chatStore.listWidgets("chat_old"), []);
		assert.equal(chatStore.putWidget("chat_gone", { id, specText: "{}", status: "building", attempt: 1, startedAt: "2026-01-01" }), false);
	});
});
