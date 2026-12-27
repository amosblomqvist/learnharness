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
const { deleteReservedChatRecord, deletionReport, requireDeletionReservation } = await import("../src/server/chat-deletion.ts");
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

	it("DELETE /api/chats/[id] returns HTTP 500 deletion_failed with source delete_failed on EBUSY/EACCES and preserves jobs", async (t) => {
		for (const code of ["EBUSY", "EACCES", "EPERM"] as const) {
			const chat = stores.chatStore.createChat(`Locked delete route (${code})`);
			const job = stores.jobStore.createJob({ kind: "research", chatId: chat.id, toolCallId: `tc-${code}` });
			stores.jobStore.updateJob(job.id, { status: "done" });
			const file = path.join(PATHS.chats, `${chat.id}.json`);

			const origUnlink = fs.unlinkSync;
			const stub = t.mock.method(fs, "unlinkSync", ((target: fs.PathLike) => {
				if (String(target) === file) {
					throw Object.assign(new Error(`unlink failed (${code})`), { code });
				}
				return origUnlink(target);
			}) as typeof fs.unlinkSync);

			try {
				const res = await deleteChatRoute(
					new Request(`http://localhost/api/chats/${chat.id}?mode=preserve`, { method: "DELETE" }),
					{ params: Promise.resolve({ id: chat.id }) },
				);
				assert.equal(res.status, 500);
				const body = (await res.json()) as {
					code?: string;
					error?: string;
					report?: { chats: Array<{ chatId: string; source: string }> };
				};
				assert.equal(body.code, "deletion_failed");
				assert.equal(typeof body.error, "string");
				assert.equal(body.report?.chats[0]?.chatId, chat.id);
				assert.equal(body.report?.chats[0]?.source, "delete_failed", `${code} must report source=delete_failed`);
				assert.ok(stores.chatStore.getChat(chat.id), "chat remains on disk");
				assert.ok(stores.jobStore.getJob(job.id), "jobs are preserved when chat unlink fails");
			} finally {
				stub.mock.restore();
			}
		}
	});

	it("deleteReservedChatRecord marks entry.source delete_failed and preserves jobs on EPERM and on mocked false return", (t) => {
		const chat1 = stores.chatStore.createChat("Reserved EPERM");
		const job1 = stores.jobStore.createJob({ kind: "research", chatId: chat1.id, toolCallId: "tc-res-1" });
		stores.jobStore.updateJob(job1.id, { status: "done" });
		const file1 = path.join(PATHS.chats, `${chat1.id}.json`);

		const origUnlink = fs.unlinkSync;
		t.mock.method(fs, "unlinkSync", ((target: fs.PathLike) => {
			if (String(target) === file1) {
				throw Object.assign(new Error("operation not permitted"), { code: "EPERM" });
			}
			return origUnlink(target);
		}) as typeof fs.unlinkSync);

		const res1 = requireDeletionReservation([chat1.id]);
		const report1 = deletionReport([chat1.id]);
		try {
			assert.throws(() => deleteReservedChatRecord(chat1, res1, report1.chats[0]!), { code: "EPERM" });
		} finally {
			res1.release();
		}
		assert.equal(report1.chats[0]!.source, "delete_failed");
		assert.ok(stores.jobStore.getJob(job1.id), "jobs preserved on EPERM");
		t.mock.restoreAll();

		const chat2 = stores.chatStore.createChat("Reserved mocked false");
		const job2 = stores.jobStore.createJob({ kind: "research", chatId: chat2.id, toolCallId: "tc-res-2" });
		stores.jobStore.updateJob(job2.id, { status: "done" });
		const origDeleteChat = stores.chatStore.deleteChat;
		const res2 = requireDeletionReservation([chat2.id]);
		const report2 = deletionReport([chat2.id]);
		try {
			stores.chatStore.deleteChat = () => false;
			assert.throws(() => deleteReservedChatRecord(chat2, res2, report2.chats[0]!), /Could not remove the selected session record/);
			assert.equal(report2.chats[0]!.source, "delete_failed");
			assert.ok(stores.jobStore.getJob(job2.id), "jobs preserved when deleteChat returns false for surviving record");
		} finally {
			stores.chatStore.deleteChat = origDeleteChat;
			res2.release();
		}
	});
});
