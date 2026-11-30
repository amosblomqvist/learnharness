/**
 * Hanson's fork: the open chat re-checks its title, archive state and cram style on every
 * chats-changed event (?only=title, ?only=style). Those answers come from the list's summary
 * cache, so a re-check never parses the chat's record: for an archived or very large chat the
 * record is not kept in memory, and each parse of a 33 MB record blocks the server ~75 ms.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { after, it, mock } from "node:test";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-chat-header-read-"));
process.env.LH_DATA_DIR = directory;
process.env.LH_AUTH_FILE = path.join(directory, "auth.json");
const { chatStore, chatHeader } = await import("../src/store/chats.ts");
const { PATHS } = await import("../config.ts");
const route = await import("../app/api/chats/[id]/route.ts");
after(() => fs.rmSync(directory, { recursive: true, force: true }));

const context = (id: string) => ({ params: Promise.resolve({ id }) });
const only = async (id: string, what: "title" | "style") => {
	const response = await route.GET(new Request(`http://test/api/chats/${id}?only=${what}`), context(id));
	return { status: response.status, body: await response.json() };
};
const put = (id: string, body: unknown) =>
	route.PUT(new Request(`http://test/api/chats/${id}`, { method: "PUT", body: JSON.stringify(body) }), context(id));

/** Reads of any chat record file while fn runs. */
async function chatFileReads(fn: () => Promise<void> | void): Promise<number> {
	let reads = 0;
	const realRead = fs.readFileSync;
	const counting = mock.method(fs, "readFileSync", ((target: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
		if (String(target).startsWith(PATHS.chats)) reads++;
		return (realRead as (...args: unknown[]) => unknown)(target, ...rest);
	}) as typeof fs.readFileSync);
	syncBuiltinESMExports();
	try {
		await fn();
	} finally {
		counting.mock.restore();
		syncBuiltinESMExports();
	}
	return reads;
}

it("?only=title and ?only=style answer as before: title, archive state, cram style, 404s", async () => {
	const chat = chatStore.createChat("Header lesson");
	assert.deepEqual(await only(chat.id, "title"), { status: 200, body: { title: "Header lesson", archived: false } });
	assert.deepEqual(await only(chat.id, "style"), { status: 200, body: { style: null } });
	assert.equal((await put(chat.id, { style: "cram" })).status, 200);
	assert.deepEqual(await only(chat.id, "style"), { status: 200, body: { style: "cram" } });
	assert.equal((await put(chat.id, { title: "Renamed lesson" })).status, 200);
	assert.equal((await put(chat.id, { archived: true })).status, 200);
	assert.deepEqual(await only(chat.id, "title"), { status: 200, body: { title: "Renamed lesson", archived: true } });
	assert.equal((await put(chat.id, { archived: false, style: null })).status, 200);
	assert.deepEqual(await only(chat.id, "title"), { status: 200, body: { title: "Renamed lesson", archived: false } });
	assert.deepEqual(await only(chat.id, "style"), { status: 200, body: { style: null } });
	assert.equal((await only("chat_missing_header", "title")).status, 404);
	assert.equal((await only("../etc/passwd", "style")).status, 404, "an invalid id is not found, not an error");
	assert.equal(chatHeader("chat_missing_header"), null);
});

it("re-checks of an archived chat (whose record is not kept in memory) never read its file again", async () => {
	const chat = chatStore.createChat("Archived header");
	assert.equal((await put(chat.id, { archived: true })).status, 200);
	await only(chat.id, "title"); // primes the summary cache, as the sidebar's list fetch does
	const reads = await chatFileReads(async () => {
		for (let i = 0; i < 5; i++) {
			assert.deepEqual((await only(chat.id, "title")).body, { title: "Archived header", archived: true });
			assert.deepEqual((await only(chat.id, "style")).body, { style: null });
		}
		// A flag change is seen at once and still costs no record read.
		assert.equal((await put(chat.id, { archived: false })).status, 200);
		assert.deepEqual((await only(chat.id, "title")).body, { title: "Archived header", archived: false });
		assert.equal((await put(chat.id, { archived: true })).status, 200);
		assert.deepEqual((await only(chat.id, "title")).body, { title: "Archived header", archived: true });
	});
	assert.equal(reads, 0);
});

it("a record that changed on disk is read once, then served from the cache again", async () => {
	const chat = chatStore.createChat("Changing header");
	await only(chat.id, "title");
	chatStore.renameChat(chat.id, "Changed header");
	assert.deepEqual((await only(chat.id, "title")).body, { title: "Changed header", archived: false });
	assert.equal(await chatFileReads(async () => { await only(chat.id, "title"); await only(chat.id, "style"); }), 0);
});
