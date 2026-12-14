import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const data = fs.mkdtempSync(path.join(tmpdir(), "lh-chat-list-isolation-"));
process.env.LH_DATA_DIR = data;
const { chatStore } = await import("../src/store/chats.ts");
const { grepSavedSessions, querySavedSessions } = await import("../src/server/session-query/evidence.ts");
test.after(() => fs.rmSync(data, { recursive: true, force: true }));

const healthy = chatStore.createChat("Healthy session");
const phrase = "A distinct learner phrase";
const messages = [{ id: "m1", timestamp: 1, role: "user" as const, content: phrase }];
chatStore.saveMessages(healthy.id, messages);
const damaged = { ...healthy, id: "chat_damaged", title: "Damaged session", messages };
const file = path.join(data, "chats", `${damaged.id}.json`);

for (const sideChats of [{}, "x", [null], [false]]) {
	test(`isolates malformed sideChats: ${JSON.stringify(sideChats)}`, async (t) => {
		const logged = t.mock.method(console, "error", () => {});
		const bytes = Buffer.from(`${JSON.stringify({ ...damaged, sideChats }, null, 2)}\n`);
		fs.writeFileSync(file, bytes);

		await t.test("the sidebar still lists the healthy session and logs the damaged one", () => {
			assert.deepEqual(chatStore.listChats().map(chat => chat.id), [healthy.id]);
			assert.match(String(logged.mock.calls[0]?.arguments[0]), /\[chat chat_damaged\].*malformed sideChats/);
		});
		await t.test("direct and side-resume reads return absence without rewriting", () => {
			assert.equal(chatStore.getChat(damaged.id), null);
			assert.equal(chatStore.getSideAntigravityResume(damaged.id, "thread"), undefined);
			assert.deepEqual(fs.readFileSync(file), bytes);
		});
		await t.test("session query and grep count the damaged file as a coverage gap", async () => {
			const query = await querySavedSessions("SELECT session_id FROM sessions");
			assert.deepEqual(query.rows, [[healthy.id]]);
			assert.deepEqual(query.coverage, { sessions: 1, skipped: 1, complete: false });
			const grep = await grepSavedSessions({ pattern: phrase, literal: true });
			assert.deepEqual(grep.hits.map(hit => hit.session_id), [healthy.id]);
			assert.deepEqual(grep.coverage, { ...query.coverage, scanFinished: true });
			assert.deepEqual(fs.readFileSync(file), bytes);
		});
		await t.test("a write refuses the damaged record and leaves the bytes alone", () => {
			assert.throws(() => chatStore.renameChat(damaged.id, "Renamed"), { message: `Chat not found: ${damaged.id}` });
			assert.deepEqual(fs.readFileSync(file), bytes);
		});
	});
}
