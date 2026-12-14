import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-plugin-delete-hook-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));
process.env.LH_DATA_DIR = root;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");

const { DELETE: deleteChat } = await import("../app/api/chats/[id]/route.ts");
const { DELETE: deleteSources } = await import("../app/api/graph/sources/route.ts");
const { stores } = await import("../src/server/stores.ts");
const { getPluginHost } = await import("../src/server/plugins.ts");

const remove = (id: string, mode = "preserve-graph") =>
	deleteChat(new Request("http://localhost/api/chats/" + id + "?mode=" + mode, { method: "DELETE" }), { params: Promise.resolve({ id }) });
const create = () => stores.chatStore.createChat("synthetic").id;

test("actual deletion routes notify an active backend about native removals only", async t => {
	const runtime = globalThis as typeof globalThis & { __lhPlugins?: unknown };
	assert.equal((await remove(create())).status, 200);
	assert.equal(runtime.__lhPlugins, undefined, "a deletion never starts the plugin host");

	const directory = path.join(root, "plugins", "deletion-proof", "dist");
	fs.mkdirSync(directory, { recursive: true });
	fs.writeFileSync(path.join(root, "plugins-state.json"), JSON.stringify({ version: 1, enabled: {}, communityEnabled: true }));
	fs.writeFileSync(path.join(directory, "manifest.json"), JSON.stringify({
		apiVersion: 1, id: "deletion-proof", name: "Deletion probe", version: "1.0.0", minAppVersion: "0.3.0", backend: "backend.cjs",
	}));
	fs.writeFileSync(path.join(directory, "backend.cjs"), `exports.activate = ctx => {
		const events = [];
		ctx.onSessionDeleted(event => { events.push([event, ctx.learning.getSession(event.sessionId) === null]); });
		ctx.handle("read", () => events);
	};`);
	const host = await getPluginHost();
	t.after(() => host.dispose());
	await host.setEnabled("deletion-proof", true);
	const read = async () => await host.call("deletion-proof", "read") as Array<[{ sessionId: string }, boolean]>;
	assert.deepEqual(await read(), [], "cold deletes are not replayed");

	const first = create(), second = create(), third = create(), kept = create();
	const failedUnlink = t.mock.method(stores.chatStore, "deleteChat", () => false);
	await remove(kept);
	failedUnlink.mock.restore();
	assert.ok(stores.chatStore.getChat(kept));
	assert.deepEqual(await read(), [], "a failed unlink is not a deletion notification");

	assert.equal((await remove(first, "delete-nodes")).status, 200);
	assert.equal((await remove(first, "delete-nodes")).status, 404);
	assert.deepEqual(await read(), [[{ sessionId: first }, true]]);
	const batch = await deleteSources(new Request("http://localhost/api/graph/sources", {
		method: "DELETE",
		body: JSON.stringify({ sourceIds: [second, third], folderIds: [], deleteSessions: true }),
	}));
	assert.equal(batch.status, 200);
	const seen = await read();
	assert.equal(seen.length, 3);
	assert.deepEqual(new Set(seen.map(([event]) => event.sessionId)), new Set([first, second, third]));
	assert.ok(seen.every(([, absentAtDelivery]) => absentAtDelivery));
	await host.setEnabled("deletion-proof", false);
	assert.equal((await remove(kept)).status, 200);
	await host.setEnabled("deletion-proof", true);
	assert.deepEqual(await read(), [], "deletions during disable are not replayed");
});
