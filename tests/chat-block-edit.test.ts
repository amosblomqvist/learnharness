/**
 * MANUAL TRANSCRIPT BLOCK EDITING — pins for POST /api/chats/[id]/blocks
 * and the ChatStore `preserveUpdatedAt` write option it relies on.
 *
 * The route rewrites ONE markdown block (fenced code, Mermaid, display math,
 * inline math) inside a stored assistant message's text content. That stored
 * native content IS the model-facing history, so the write must (a) land on
 * disk, (b) invalidate any native resume reference whose synchronized prefix
 * changed, and (c) leave updatedAt alone — a manual correction is not
 * conversation activity and must not reorder the sidebar. Busy chats are
 * rejected, malformed bodies are 400s, foreign targets 404/400, and a stale
 * `expectedSource` is a retryable 409.
 *
 * Runs under an isolated LH_DATA_DIR set BEFORE any config-loading import
 * (the chat-store-events / folder-deletion-route discipline), so every app
 * module import is dynamic.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import type { LhMessage } from "../src/core/native-messages.ts";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-chat-block-edit-"));
process.env.LH_DATA_DIR = TMP_DATA;
process.env.LH_AUTH_FILE = path.join(TMP_DATA, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");

const { POST } = await import("../app/api/chats/[id]/blocks/route.ts");
const { stores } = await import("../src/server/stores.ts");
const { beginTurn, endTurn } = await import("../src/server/turn-liveness.ts");
const { subscribe } = await import("../src/core/events.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { PATHS } = await import("../config.ts");

after(() => fs.rmSync(TMP_DATA, { recursive: true, force: true }));

/** Deliberately ancient so a bump is unmistakable (saveMessages would stamp
 *  "now", never this value). */
const FIXED_UPDATED_AT = "2000-01-01T00:00:00.000Z";

const userMessage = (id: string, text: string): LhMessage => ({ id, role: "user", content: text, timestamp: 5 } as LhMessage);

const assistantMessage = (id: string, texts: string[]): LhMessage => ({
	id,
	role: "assistant",
	content: texts.map((text) => ({ type: "text", text })),
	api: "openai-completions",
	provider: "openrouter",
	model: "fixture",
	stopReason: "stop",
	timestamp: 10,
	usage: { input: 3, output: 4, cacheRead: 0, cacheWrite: 0, totalTokens: 7, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
} as LhMessage);

/** Seed one user + one assistant message (each string = one text block), then
 *  pin updatedAt so the unchanged assertion cannot pass by clock collision. */
function seedChat(texts: string[]) {
	const chat = chatStore.createChat("Block edit fixture");
	const input = userMessage("u1", "Explain this.");
	const assistant = assistantMessage(`a1_${chat.id}`, texts);
	chatStore.saveMessages(chat.id, [input, assistant]);
	const file = path.join(PATHS.chats, `${chat.id}.json`);
	const record = JSON.parse(fs.readFileSync(file, "utf8")) as { updatedAt: string };
	record.updatedAt = FIXED_UPDATED_AT;
	fs.writeFileSync(file, JSON.stringify(record, null, "\t"));
	return { chat, input, assistant, file };
}

const post = (id: string, body: unknown) => POST(
	new Request(`http://localhost/api/chats/${id}/blocks`, {
		method: "POST",
		body: typeof body === "string" ? body : JSON.stringify(body),
		headers: { "Content-Type": "application/json" },
	}),
	{ params: Promise.resolve({ id }) },
);

const bodyOf = (id: string, texts: string[]) => ({ messageId: `a1_${id}`, contentIndex: 0, kind: "code" as const, index: 0, expectedSource: "x", source: "y" });

function storedAssistant(chatId: string, messageId: string): LhMessage {
	const message = stores.chatStore.getChat(chatId)?.messages.find((entry) => entry.id === messageId);
	assert.ok(message, "the assistant message is still stored");
	return message;
}

describe("POST /api/chats/[id]/blocks", () => {
	it("edits a fenced code block in place, persists it, and preserves updatedAt + message metadata", async () => {
		const { chat, assistant, file } = seedChat(["Intro paragraph.", "```ts\nconst a = 1;\n```", "Outro paragraph."]);

		let recordChanged = 0;
		let chatsChanged = 0;
		const off = subscribe((event) => {
			if (event.type === "record-changed" && event.chatId === chat.id) recordChanged++;
			if (event.type === "chats-changed") chatsChanged++;
		});
		const response = await post(chat.id, {
			messageId: assistant.id, contentIndex: 1, kind: "code", index: 0,
			expectedSource: "const a = 1;", source: "const a = 2;",
		});
		off();

		assert.equal(response.status, 200);
		const payload = await response.json() as { ok: boolean; messages: LhMessage[] };
		assert.equal(payload.ok, true);
		const projected = payload.messages.find((message) => message.id === assistant.id);
		assert.ok(projected && Array.isArray(projected.content));
		assert.deepEqual(projected.content.map((part) => part.type === "text" ? part.text : null), [
			"Intro paragraph.", "```ts\nconst a = 2;\n```", "Outro paragraph.",
		], "only the edited block's text changed in the returned projection");

		// Durable truth: the record on disk is the edited transcript.
		const stored = storedAssistant(chat.id, assistant.id);
		assert.ok(Array.isArray(stored.content));
		assert.deepEqual(stored.content.map((part) => part.type === "text" ? part.text : null), [
			"Intro paragraph.", "```ts\nconst a = 2;\n```", "Outro paragraph.",
		]);
		assert.equal(fs.readFileSync(file, "utf8").includes("const a = 2;"), true, "the edit landed in the JSON file");
		assert.equal(fs.readFileSync(file, "utf8").includes("const a = 1;"), false);

		// Metadata untouched: usage/stopReason survive the targeted clone.
		const original = assistant as LhMessage & { usage?: unknown; stopReason?: unknown };
		assert.deepEqual((stored as typeof original).usage, original.usage);
		assert.equal((stored as typeof original).stopReason, original.stopReason);

		// Not conversation activity: sidebar order must not churn.
		const record = stores.chatStore.getChat(chat.id)!;
		assert.equal(record.updatedAt, FIXED_UPDATED_AT);
		assert.equal(record.messages[0]!.id, "u1");
		assert.equal(recordChanged, 1, "other surfaces are told the transcript moved");
		assert.equal(chatsChanged, 0, "the silence law: no list-shape announcement");
	});

	it("rejects a stale expectedSource with 409 and writes nothing", async () => {
		const { chat, assistant } = seedChat(["```ts\nconst a = 1;\n```"]);
		const response = await post(chat.id, {
			messageId: assistant.id, contentIndex: 0, kind: "code", index: 0,
			expectedSource: "const a = 999;", source: "const a = 2;",
		});
		assert.equal(response.status, 409);
		const payload = await response.json() as { error: string; code?: string };
		assert.equal(payload.code, "stale_source");
		assert.match(payload.error, /reload/i);
		const stored = storedAssistant(chat.id, assistant.id) as LhMessage & { content: { text: string }[] };
		assert.equal(stored.content[0]!.text, "```ts\nconst a = 1;\n```");
		assert.equal(stores.chatStore.getChat(chat.id)!.updatedAt, FIXED_UPDATED_AT);
	});

	it("rejects a busy chat with 409 and accepts the same edit once the turn settles", async () => {
		const { chat, assistant } = seedChat(["```ts\nconst a = 1;\n```"]);
		const edit = {
			messageId: assistant.id, contentIndex: 0, kind: "code" as const, index: 0,
			expectedSource: "const a = 1;", source: "const a = 2;",
		};
		beginTurn(chat.id);
		try {
			const busy = await post(chat.id, edit);
			assert.equal(busy.status, 409);
			assert.equal((await busy.json() as { code?: string }).code, "turn_in_flight");
		} finally {
			endTurn(chat.id);
		}
		const idle = await post(chat.id, edit);
		assert.equal(idle.status, 200);
	});

	it("wires mermaid and math kinds through the same compare-and-swap", async () => {
		const { chat, assistant } = seedChat([
			"```mermaid\ngraph TD\n  a --> b\n```",
			"$$\nE = mc^2\n$$",
			"Inline $x^2$ math.",
		]);
		const cases = [
			{ contentIndex: 0, kind: "mermaid" as const, expectedSource: "graph TD\n  a --> b", source: "graph TD\n  a --> c" },
			{ contentIndex: 1, kind: "display-math" as const, expectedSource: "E = mc^2", source: "E = mc^3" },
			{ contentIndex: 2, kind: "inline-math" as const, expectedSource: "x^2", source: "x^3" },
		];
		for (const entry of cases) {
			const response = await post(chat.id, { messageId: assistant.id, index: 0, ...entry });
			assert.equal(response.status, 200, `${entry.kind} is editable`);
		}
		const stored = storedAssistant(chat.id, assistant.id) as LhMessage & { content: { text: string }[] };
		assert.equal(stored.content[0]!.text, "```mermaid\ngraph TD\n  a --> c\n```");
		assert.equal(stored.content[1]!.text, "$$\nE = mc^3\n$$");
		assert.equal(stored.content[2]!.text, "Inline $x^3$ math.");
	});

	it("rejects a replacement source the markdown grammar cannot represent with 400", async () => {
		const { chat, assistant } = seedChat(["Inline $x^2$ math.", "$$\nE = mc^2\n$$"]);
		const inline = await post(chat.id, {
			messageId: assistant.id, contentIndex: 0, kind: "inline-math", index: 0,
			expectedSource: "x^2", source: "x$y",
		});
		assert.equal(inline.status, 400, "a literal dollar cannot be written in inline math");
		assert.equal(typeof (await inline.json() as { error?: unknown }).error, "string");

		const display = await post(chat.id, {
			messageId: assistant.id, contentIndex: 1, kind: "display-math", index: 0,
			expectedSource: "E = mc^2", source: "E = mc^2\n$$\nnot math",
		});
		assert.equal(display.status, 400, "a closing $$ line cannot be embedded in display math");

		const stored = storedAssistant(chat.id, assistant.id) as LhMessage & { content: { text: string }[] };
		assert.deepEqual(stored.content.map((part) => part.text), ["Inline $x^2$ math.", "$$\nE = mc^2\n$$"], "nothing was written");
	});

	it("rejects malformed bodies and oversized sources with 400", async () => {
		const { chat } = seedChat(["```ts\nconst a = 1;\n```"]);
		const base = bodyOf(chat.id, []);
		for (const bad of [
			"{",
			null,
			[],
			{ ...base, messageId: "" },
			{ ...base, messageId: 7 },
			{ ...base, contentIndex: -1 },
			{ ...base, contentIndex: 1.5 },
			{ ...base, kind: "html" },
			{ ...base, index: -1 },
			{ ...base, expectedSource: 1 },
			{ ...base, source: null },
			{ ...base, source: "a".repeat(200_001) },
		]) {
			const response = await post(chat.id, bad);
			assert.equal(response.status, 400, `400 for ${JSON.stringify(bad)?.slice(0, 60)}`);
			assert.equal(typeof (await response.json() as { error?: unknown }).error, "string");
		}
	});

	it("rejects unknown chats, unknown messages, foreign roles and non-text blocks", async () => {
		const { chat, assistant } = seedChat(["```ts\nconst a = 1;\n```"]);
		const base = {
			messageId: assistant.id, contentIndex: 0, kind: "code" as const, index: 0,
			expectedSource: "const a = 1;", source: "const a = 2;",
		};
		assert.equal((await post("chat_missing", base)).status, 404);
		assert.equal((await post(chat.id, { ...base, messageId: "nope" })).status, 404);
		assert.equal((await post(chat.id, { ...base, messageId: "u1" })).status, 400, "user messages own no editable blocks");
		assert.equal((await post(chat.id, { ...base, contentIndex: 3 })).status, 400, "out-of-range content block");
		assert.equal((await post(chat.id, { ...base, contentIndex: 1 })).status, 400, "only contentIndex 0 exists");

		// A stored assistant message whose addressed block is not text.
		const thinking = {
			id: "thinking1", role: "assistant", content: [{ type: "thinking", thinking: "hidden" }],
			stopReason: "stop", timestamp: 1,
		} as unknown as LhMessage;
		chatStore.saveMessages(chat.id, [...chatStore.getChat(chat.id)!.messages, thinking]);
		assert.equal((await post(chat.id, { ...base, messageId: "thinking1" })).status, 400);
	});
});

describe("ChatStore.saveMessages preserveUpdatedAt", () => {
	const reference = { sessionId: "native-session", messageCount: 2, fingerprint: "a".repeat(64) };

	it("keeps updatedAt but still invalidates a changed resume prefix", () => {
		const { chat, assistant } = seedChat(["```ts\nconst a = 1;\n```"]);
		const before = chatStore.getChat(chat.id)!;
		chatStore.saveAntigravityResume(chat.id, reference);
		assert.deepEqual(chatStore.getChat(chat.id)!.antigravityResume, reference);

		const edited = before.messages.map((message) => message.id === assistant.id
			? { ...message, content: [{ type: "text", text: "```ts\nconst a = 2;\n```" }] } as LhMessage
			: message);
		chatStore.saveMessages(chat.id, edited, { preserveUpdatedAt: true });

		const after = chatStore.getChat(chat.id)!;
		assert.equal(after.updatedAt, FIXED_UPDATED_AT, "a manual edit is not conversation activity");
		assert.deepEqual(after.messages.map((message) => message.id), ["u1", assistant.id]);
		assert.equal(after.antigravityResume, undefined, "the next turn must rebuild from the edited record");
	});

	it("still bumps updatedAt without the option (existing behavior unchanged)", () => {
		const { chat } = seedChat(["```ts\nconst a = 1;\n```"]);
		chatStore.saveMessages(chat.id, chatStore.getChat(chat.id)!.messages);
		assert.notEqual(chatStore.getChat(chat.id)!.updatedAt, FIXED_UPDATED_AT);
	});

	it("keeps a resume reference when the edited block is outside the synchronized prefix", () => {
		const { chat } = seedChat(["```ts\nconst a = 1;\n```"]);
		const tail = { ...assistantMessage("a2", ["tail block"]), content: [{ type: "text" as const, text: "tail block" }] } as LhMessage;
		chatStore.saveMessages(chat.id, [...chatStore.getChat(chat.id)!.messages, tail]);
		chatStore.saveAntigravityResume(chat.id, reference);
		const edited = chatStore.getChat(chat.id)!.messages.map((message) => message.id === "a2"
			? { ...message, content: [{ type: "text" as const, text: "edited after the prefix" }] } as LhMessage
			: message);
		chatStore.saveMessages(chat.id, edited, { preserveUpdatedAt: true });
		assert.deepEqual(chatStore.getChat(chat.id)!.antigravityResume, reference);
	});
});
