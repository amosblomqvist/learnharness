/**
 * CHAT STORE EVENT PINS (push-architecture S6, 2026-10-02): the sidebar's
 * 2.5s poll died — list truth now rides chats-changed. The store's law:
 * list-SHAPE writes (create/rename/delete) announce post-write; content
 * writes (messages/usage/settings/tree) are DELIBERATELY silent — the
 * silence law is pinned here so it reads as law, not oversight. Runs
 * under an isolated LH_DATA_DIR (the chat-birth-stamp discipline: the
 * seam is set before any config-loading import, so every app-module
 * import is dynamic).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

// ── the seam, BEFORE any config-loading import ──────────────────────────────
const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-chat-store-events-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { chatStore } = await import("../src/store/chats.ts");
const { subscribe } = await import("../src/core/events.ts");

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

describe("chat store events (S6: the silence law)", () => {
	it("createChat, renameChat, deleteChat each announce chats-changed", () => {
		let announces = 0;
		const off = subscribe((e) => {
			if (e.type === "chats-changed") announces++;
		});

		const chat = chatStore.createChat("Store events fixture");
		assert.equal(announces, 1, "create announces post-write");

		chatStore.renameChat(chat.id, "Renamed");
		assert.equal(announces, 2, "rename announces (a list-shape write)");

		assert.equal(chatStore.deleteChat(chat.id), true);
		assert.equal(announces, 3, "a real delete announces");
		off();
	});

	it("deleteChat on a missing id stays silent", () => {
		let announces = 0;
		const off = subscribe((e) => {
			if (e.type === "chats-changed") announces++;
		});
		assert.equal(chatStore.deleteChat("chat_never_existed"), false);
		assert.equal(announces, 0, "nothing was written — nothing announced");
		off();
	});

	it("content writes are DELIBERATELY silent (the law)", () => {
		const chat = chatStore.createChat("Silent content fixture");
		let announces = 0;
		const off = subscribe((e) => {
			if (e.type === "chats-changed") announces++;
		});

		// saveMessages: fires per turn-persist — would spam the bus during
		// turns; its list-visible effects arrive via turn-started/settled.
		chatStore.saveMessages(chat.id, [{ id: "m1", role: "user", content: "hello", timestamp: 1 } as never]);
		// usage appends + settings + tree: record CONTENT, not list shape.
		chatStore.appendTurnUsage(chat.id, { id: "t1", messageId: "m1", at: "2026-10-02T00:00:00.000Z", model: "x:y", steps: [] });
		chatStore.appendExtractionUsage(chat.id, { startedAt: 1, at: "2026-10-02T00:00:00.000Z", durationMs: 1, stages: { extractor: { model: "x:y", steps: [] }, auditor: { model: "x:y", steps: [] } } });
		chatStore.saveSettings(chat.id, {});
		chatStore.saveTree(chat.id, { nodes: [], edges: [], version: 1 });

		assert.equal(announces, 0, "the silence law: content writes never announce");
		off();
		chatStore.deleteChat(chat.id);
	});
});

describe("title provenance (titleSource)", () => {
	const titleEvents = () => {
		const seen: unknown[] = [];
		let changes = 0;
		const off = subscribe((e) => {
			if (e.type === "chat-title-changed") seen.push({ chatId: e.chatId, title: e.title });
			if (e.type === "chats-changed") changes++;
		});
		return { seen, changes: () => changes, off };
	};

	it("createChat stamps prompt; a rename that changes the title stamps user and announces once", () => {
		const chat = chatStore.createChat("First message");
		assert.equal(chat.titleSource, "prompt");
		assert.equal(chatStore.getChat(chat.id)!.titleSource, "prompt");
		let announces = 0;
		const off = subscribe((e) => { if (e.type === "chats-changed") announces++; });
		const renamed = chatStore.renameChat(chat.id, "Mine");
		off();
		assert.equal(renamed.titleSource, "user");
		assert.equal(announces, 1, "still exactly one chats-changed");
		chatStore.deleteChat(chat.id);
	});

	it("submitting the rename box unchanged is not a rename", () => {
		const chat = chatStore.createChat("First message");
		chatStore.renameChat(chat.id, "  First message ");
		assert.equal(chatStore.getChat(chat.id)!.titleSource, "prompt", "same title keeps the provenance");
		chatStore.deleteChat(chat.id);
	});

	it("setGeneratedTitle writes, stamps generated, keeps updatedAt and announces both events", () => {
		const chat = chatStore.createChat("First message");
		const ev = titleEvents();
		const result = chatStore.setGeneratedTitle(chat.id, "Bayes basics", { title: "First message", titleSource: "prompt" });
		ev.off();
		assert.equal(result.status, "written");
		const record = chatStore.getChat(chat.id)!;
		assert.equal(record.title, "Bayes basics");
		assert.equal(record.titleSource, "generated");
		assert.equal(record.updatedAt, chat.updatedAt, "not conversation activity");
		assert.equal(ev.changes(), 1);
		assert.deepEqual(ev.seen, [{ chatId: chat.id, title: "Bayes basics" }]);
		chatStore.deleteChat(chat.id);
	});

	it("a failed guard or a missing chat writes and announces nothing", () => {
		const chat = chatStore.createChat("First message");
		chatStore.renameChat(chat.id, "Mine");
		const ev = titleEvents();
		assert.deepEqual(chatStore.setGeneratedTitle(chat.id, "Generated", { title: "First message", titleSource: "prompt" }), { status: "superseded" });
		assert.deepEqual(chatStore.setGeneratedTitle("chat_never_existed", "x", { title: "a", titleSource: "prompt" }), { status: "gone" });
		ev.off();
		assert.equal(chatStore.getChat(chat.id)!.title, "Mine");
		assert.equal(ev.changes(), 0);
		assert.equal(ev.seen.length, 0);
		chatStore.deleteChat(chat.id);
	});
});
