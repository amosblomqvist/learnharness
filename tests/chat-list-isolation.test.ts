import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { cuedCheck } from "./helpers/session-query-fixtures.ts";

const data = fs.mkdtempSync(path.join(tmpdir(), "lh-chat-list-isolation-"));
process.env.LH_DATA_DIR = data;
const { chatStore } = await import("../src/store/chats.ts");
const { grepSavedSessions, querySavedSessions } = await import("../src/server/session-query/evidence.ts");
const { GET: getChatRoute } = await import("../app/api/chats/[id]/route.ts");
const { PATCH: patchSideThread } = await import("../app/api/chats/[id]/side-chats/[threadId]/route.ts");
test.after(() => fs.rmSync(data, { recursive: true, force: true }));

const healthy = chatStore.createChat("Healthy session");
const phrase = "A distinct learner phrase";
const messages = [{ id: "m1", timestamp: 1, role: "user" as const, content: phrase }];
chatStore.saveMessages(healthy.id, messages);
const damaged = { ...healthy, id: "chat_damaged", title: "Damaged session", messages };
const file = path.join(data, "chats", `${damaged.id}.json`);
const chatUrl = `http://localhost/api/chats/${damaged.id}`;
function saveDamaged(value: unknown): Buffer {
	const bytes = Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
	fs.writeFileSync(file, bytes);
	return bytes;
}

for (const sideChats of [{}, "x", [null], [false]]) {
	test(`isolates malformed sideChats: ${JSON.stringify(sideChats)}`, async (t) => {
		const logged = t.mock.method(console, "error", () => {});
		const bytes = saveDamaged({ ...damaged, sideChats });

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

const thread = cuedCheck.sideChats![0]!;
for (const threadMessages of [undefined, {}, [null], [false], [[]]]) {
	test(`isolates malformed side-thread messages: ${JSON.stringify(threadMessages)}`, async (t) => {
		t.mock.method(console, "error", () => {});
		const bytes = saveDamaged({ ...cuedCheck, id: damaged.id, sideChats: [{ ...thread, open: true, messages: threadMessages }] });

		await t.test("the sidebar skips the damaged chat and its direct read returns 404", async () => {
			const list = chatStore.listChats().map(chat => chat.id);
			const response = await getChatRoute(new Request(chatUrl), { params: Promise.resolve({ id: damaged.id }) });
			assert.equal(response.status, 404);
			assert.deepEqual(list, [healthy.id]);
			assert.equal(chatStore.getChat(damaged.id), null);
			assert.deepEqual(fs.readFileSync(file), bytes);
		});
		await t.test("closing the side thread returns 404 without rewriting the file", async () => {
			const request = new Request(`${chatUrl}/side-chats/${thread.id}`, { method: "PATCH", body: '{"open":false}' });
			const response = await patchSideThread(request, { params: Promise.resolve({ id: damaged.id, threadId: thread.id }) });
			assert.deepEqual(fs.readFileSync(file), bytes);
			assert.equal(response.status, 404);
		});
	});
}

for (const value of [null, [], 17, "x", false]) {
	test(`reads non-object JSON as absent: ${JSON.stringify(value)}`, (t) => {
		const logged = t.mock.method(console, "error", () => {});
		const bytes = saveDamaged(value);
		assert.equal(chatStore.getChat(damaged.id), null);
		assert.match(String(logged.mock.calls[0]?.arguments[0]), /\[chat chat_damaged\].*expected a JSON object/);
		assert.deepEqual(chatStore.listChats().map(chat => chat.id), [healthy.id]);
		assert.deepEqual(fs.readFileSync(file), bytes);
	});
}

test("a non-string updatedAt cannot blank or reorder the healthy sidebar entries", (t) => {
	const logged = t.mock.method(console, "error", () => {});
	const older = { ...healthy, id: "chat_older", title: "Older session", updatedAt: "2000-01-01T00:00:00.000Z" };
	fs.writeFileSync(path.join(data, "chats", `${older.id}.json`), JSON.stringify(older));
	const bytes = saveDamaged({ ...damaged, updatedAt: 17 });
	assert.deepEqual(chatStore.listChats().map(chat => chat.id), [healthy.id, older.id]);
	assert.match(String(logged.mock.calls[0]?.arguments[0]), /\[chat chat_damaged\].*updatedAt/);
	assert.deepEqual(fs.readFileSync(file), bytes);
});

test("a record whose embedded id differs from its filename cannot rewrite the victim", (t) => {
	const logged = t.mock.method(console, "error", () => {});
	const victimFile = path.join(data, "chats", `${healthy.id}.json`);
	const victimBytes = fs.readFileSync(victimFile);
	const aliasId = "chat_alias_victim";
	const aliasFile = path.join(data, "chats", `${aliasId}.json`);
	const aliasBytes = Buffer.from(`${JSON.stringify({ ...healthy, id: healthy.id }, null, 2)}\n`);
	fs.writeFileSync(aliasFile, aliasBytes);

	assert.throws(() => chatStore.renameChat(aliasId, "Hijacked"), { message: `Chat not found: ${aliasId}` });
	assert.equal(chatStore.getChat(aliasId), null);
	assert.ok(!chatStore.listChats().some(chat => chat.id === aliasId));
	assert.match(String(logged.mock.calls[0]?.arguments[0]), /\[chat chat_alias_victim\].*does not match the filename/);
	assert.deepEqual(fs.readFileSync(victimFile), victimBytes);
	assert.deepEqual(fs.readFileSync(aliasFile), aliasBytes);
});

for (const invalid of [{ messages: null }, { messages: ["x"] }, { messages: "oops" }, { title: 17 }, { createdAt: 17 }]) {
	test(`isolates malformed core fields: ${JSON.stringify(invalid)}`, async (t) => {
		const logged = t.mock.method(console, "error", () => {});
		const bytes = saveDamaged({ ...damaged, ...invalid });

		assert.equal(chatStore.getChat(damaged.id), null);
		assert.match(String(logged.mock.calls[0]?.arguments[0]), /\[chat chat_damaged\].*malformed record/);
		const list = chatStore.listChats();
		assert.ok(list.some(chat => chat.id === healthy.id));
		assert.ok(!list.some(chat => chat.id === damaged.id));
		const response = await getChatRoute(new Request(chatUrl), { params: Promise.resolve({ id: damaged.id }) });
		assert.equal(response.status, 404);
		assert.deepEqual(fs.readFileSync(file), bytes);
	});
}
