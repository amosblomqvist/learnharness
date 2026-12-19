import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-chat-delete-unlink-"));
process.env.LH_DATA_DIR = TMP_DATA;
process.env.LH_AUTH_FILE = path.join(TMP_DATA, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");

const { PATHS } = await import("../config.ts");
const { subscribe } = await import("../src/core/events.ts");
const { stores } = await import("../src/server/stores.ts");
const { deleteIdleChatRecord } = await import("../src/server/chats.ts");
const { DELETE: deleteChatRoute } = await import("../app/api/chats/[id]/route.ts");

beforeEach(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
	fs.mkdirSync(TMP_DATA, { recursive: true });
	fs.writeFileSync(process.env.LH_AUTH_FILE!, "{}\n");
});

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

describe("R3: propagate chat unlinkSync failures on session deletion", () => {
	it("chatStore.deleteChat returns false on ENOENT and rethrows non-ENOENT without emitting chats-changed", (t) => {
		assert.equal(stores.chatStore.deleteChat("chat_missing_id"), false);

		const chat = stores.chatStore.createChat("Locked session");
		const file = path.join(PATHS.chats, `${chat.id}.json`);
		let chatsChanged = 0;
		const unsub = subscribe((event) => {
			if (event.type === "chats-changed") chatsChanged++;
		});
		t.after(unsub);

		const origUnlink = fs.unlinkSync;
		t.mock.method(fs, "unlinkSync", ((target: fs.PathLike) => {
			if (String(target) === file) {
				throw Object.assign(new Error("resource busy or locked"), { code: "EBUSY" });
			}
			return origUnlink(target);
		}) as typeof fs.unlinkSync);

		assert.throws(() => stores.chatStore.deleteChat(chat.id), { code: "EBUSY" });
		assert.equal(chatsChanged, 0, "failed unlink must not emit chats-changed");
		assert.ok(stores.chatStore.getChat(chat.id), "chat record still exists");
	});

	it("DELETE /api/chats/[id] returns HTTP 500 delete_failed on EBUSY and preserves jobs", async (t) => {
		const chat = stores.chatStore.createChat("Locked delete route");
		const job = stores.jobStore.createJob({ kind: "research", chatId: chat.id, toolCallId: "tc-1" });
		stores.jobStore.updateJob(job.id, { status: "done" });
		const file = path.join(PATHS.chats, `${chat.id}.json`);

		const origUnlink = fs.unlinkSync;
		t.mock.method(fs, "unlinkSync", ((target: fs.PathLike) => {
			if (String(target) === file) {
				throw Object.assign(new Error("resource busy or locked"), { code: "EBUSY" });
			}
			return origUnlink(target);
		}) as typeof fs.unlinkSync);

		const res = await deleteChatRoute(
			new Request(`http://localhost/api/chats/${chat.id}?mode=preserve-graph`, { method: "DELETE" }),
			{ params: Promise.resolve({ id: chat.id }) },
		);
		assert.equal(res.status, 500);
		const body = (await res.json()) as { code?: string; error?: string };
		assert.equal(body.code, "delete_failed");
		assert.equal(typeof body.error, "string");
		assert.ok(stores.chatStore.getChat(chat.id), "chat remains on disk");
		assert.ok(stores.jobStore.getJob(job.id), "jobs are preserved when chat unlink fails");
	});

	it("deleteIdleChatRecord throws plain Error and preserves jobs on EBUSY and on mocked false return", (t) => {
		const chat1 = stores.chatStore.createChat("Idle EBUSY");
		const job1 = stores.jobStore.createJob({ kind: "research", chatId: chat1.id, toolCallId: "tc-idle-1" });
		stores.jobStore.updateJob(job1.id, { status: "done" });
		const file1 = path.join(PATHS.chats, `${chat1.id}.json`);

		const origUnlink = fs.unlinkSync;
		t.mock.method(fs, "unlinkSync", ((target: fs.PathLike) => {
			if (String(target) === file1) {
				throw Object.assign(new Error("operation not permitted"), { code: "EPERM" });
			}
			return origUnlink(target);
		}) as typeof fs.unlinkSync);

		assert.throws(() => deleteIdleChatRecord(chat1.id), { code: "EPERM" });
		assert.ok(stores.jobStore.getJob(job1.id), "jobs preserved on EPERM");
		t.mock.restoreAll();

		const chat2 = stores.chatStore.createChat("Idle mocked false");
		const job2 = stores.jobStore.createJob({ kind: "research", chatId: chat2.id, toolCallId: "tc-idle-2" });
		stores.jobStore.updateJob(job2.id, { status: "done" });
		const origDeleteChat = stores.chatStore.deleteChat;
		try {
			stores.chatStore.deleteChat = () => false;
			assert.throws(() => deleteIdleChatRecord(chat2.id), /Could not remove the selected session record/);
			assert.ok(stores.jobStore.getJob(job2.id), "jobs preserved when deleteChat returns false for surviving record");
		} finally {
			stores.chatStore.deleteChat = origDeleteChat;
		}
	});
});
