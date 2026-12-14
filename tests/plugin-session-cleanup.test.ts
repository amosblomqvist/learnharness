import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, it } from "node:test";
import { createPluginSessionCleanup } from "../src/store/plugin-session-cleanup.ts";
import { deletePluginSessionData } from "../src/store/plugin-session-data.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-session-cleanup-"));
process.env.LH_DATA_DIR = root;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
const { DELETE } = await import("../app/api/chats/[id]/route.ts");
const { DELETE: deleteSources } = await import("../app/api/graph/sources/route.ts");
const { DELETE: deleteFolder } = await import("../app/api/graph/sources/folders/[id]/route.ts");
const { stores } = await import("../src/server/stores.ts");
const { PATHS } = await import("../config.ts");

beforeEach(() => {
	fs.rmSync(root, { force: true, recursive: true });
	fs.mkdirSync(root);
	fs.writeFileSync(process.env.LH_AUTH_FILE!, "{}");
});
after(() => fs.rmSync(root, { force: true, recursive: true }));

const request = (id: string, mode = "preserve-graph") => DELETE(new Request("http://localhost/api/chats/" + id + "?mode=" + mode, { method: "DELETE" }), { params: Promise.resolve({ id }) });
const community = path.join(root, "plugins");
const receipts = path.join(root, "private-plugin-session-cleanup");
const receipt = (id: string) => path.join(receipts, "deleted-" + id + ".json");
const native = (id: string) => path.join(PATHS.chats, id + ".json");
const reopen = () => createPluginSessionCleanup(PATHS, id => deletePluginSessionData(community, id));

function seed(id: string, pluginId = "disabled") {
	const dir = path.join(community, pluginId, "data", "session-data");
	fs.mkdirSync(dir, { recursive: true });
	const file = path.join(dir, "session-" + id + ".json");
	const valid = JSON.stringify({ version: 1, sessionId: id, pluginId, value: "private sheet" });
	const save = () => fs.writeFileSync(file, valid);
	const corrupt = () => fs.writeFileSync(file, '{"unrelated":true}');
	save();
	return { file, save, corrupt, valid };
}

function pending() {
	const { id } = stores.chatStore.createChat("synthetic");
	const data = seed(id);
	assert.ok(reopen().removeAndConfirm(id, "preserve-graph", () => stores.chatStore.deleteChat(id)));
	// Simulate an interruption before the returned sweep is called.
	return { id, ...data };
}

it("retry after partial cleanup purges only the repaired disabled record, once, without changing graph or jobs", async t => {
	t.mock.method(console, "error", () => {});
	const { id } = stores.chatStore.createChat("retry");
	const good = seed(id, "good"), bad = seed(id), other = seed("not_deleted");
	bad.corrupt();
	stores.graphStore.appendNode({ id: "kept", name: "test", statement: "test", createdAt: "now", aliases: [], provenance: [{ chatId: id, messageId: "m" }] });
	const graph = stores.graphStore.readNodes();
	const failure = await request(id);
	assert.equal(failure.status, 500);
	assert.equal((await failure.json()).code, "plugin_session_data_cleanup_failed");
	assert.equal(stores.chatStore.getChat(id), null);
	assert.equal(fs.existsSync(good.file), false);
	assert.equal(fs.readFileSync(bad.file, "utf8"), '{"unrelated":true}');
	assert.doesNotMatch(fs.readFileSync(receipt(id), "utf8"), /private sheet/);
	assert.equal((await request(id)).status, 500, "an invalid record is still refused");
	bad.save();
	assert.equal((await request(id, "delete-nodes")).status, 409);
	assert.equal(fs.existsSync(bad.file), true);
	const unlink = t.mock.method(stores.chatStore, "deleteChat", () => { throw new Error("chat replay"); });
	const jobs = t.mock.method(stores.jobStore, "deleteJobsForChat", () => { throw new Error("job replay"); });
	const success = await request(id);
	assert.equal(success.status, 200);
	const body = await success.json();
	assert.equal(body.jobsRemoved, 0);
	assert.deepEqual(body.stats, { nodesRemoved: 0, chainsRemoved: 0, coverageRemoved: 0, checkpointsRemoved: 0 });
	assert.deepEqual(stores.graphStore.readNodes(), graph);
	assert.equal(unlink.mock.callCount() + jobs.mock.callCount(), 0);
	assert.equal(fs.existsSync(receipt(id)), false);
	assert.equal(fs.existsSync(bad.file), false);
	assert.equal(fs.readFileSync(other.file, "utf8"), other.valid);
	assert.equal((await request(id)).status, 404, "finished receipts aren't reusable");
});

it("external removal and failed native deletion never authorize plugin cleanup", async t => {
	const { id } = stores.chatStore.createChat("keep");
	const data = seed(id);
	const stub = t.mock.method(stores.chatStore, "deleteChat", () => false);
	assert.equal((await request(id)).status, 500);
	stub.mock.restore();
	assert.equal(fs.existsSync(receipt(id)), false);
	assert.ok(stores.chatStore.deleteChat(id)); // out-of-band unlink, not this route
	assert.equal((await request(id)).status, 404);
	reopen().recover();
	assert.equal(fs.readFileSync(data.file, "utf8"), data.valid);
});

it("restart replays only complete matching receipts; one bad record cannot block another", t => {
	t.mock.method(console, "error", () => {});
	const broken = pending(), good = pending(), temp = pending(), wrong = pending(), unknown = seed("external");
	broken.corrupt();
	fs.renameSync(receipt(temp.id), receipt(temp.id) + ".tmp-foo");
	fs.copyFileSync(receipt(good.id), receipt(wrong.id));
	assert.doesNotThrow(() => reopen().recover());
	assert.equal(fs.existsSync(good.file), false);
	assert.equal(fs.existsSync(receipt(good.id)), false);
	for (const item of [broken, wrong, temp, unknown]) assert.equal(fs.existsSync(item.file), true);
	assert.equal(fs.existsSync(receipt(broken.id)), true);
	broken.save();
	reopen().recover();
	assert.equal(fs.existsSync(broken.file), false);
});

it("restored or unreadable native files retire the old receipt even if getChat returns null", async () => {
	for (const value of ["{", '{"version":999}', JSON.stringify({ id: "restored", messages: [] })]) {
		const { id, file, valid } = pending();
		fs.writeFileSync(native(id), value);
		assert.equal((await request(id)).status, 409);
		assert.equal(fs.readFileSync(native(id), "utf8"), value);
		assert.equal(fs.readFileSync(file, "utf8"), valid);
		assert.equal(fs.existsSync(receipt(id)), false);
		fs.unlinkSync(native(id)); // an external deletion cannot revive the old authority
		reopen().recover();
		assert.equal((await request(id)).status, 404);
		assert.equal(fs.readFileSync(file, "utf8"), valid);
	}
});

it("missing or retargeted chat storage and hard-linked receipts fail closed without blocking startup", t => {
	t.mock.method(console, "error", () => {});
	const { id, file, valid } = pending();
	const original = path.join(root, "original");
	fs.renameSync(PATHS.chats, original);
	reopen().recover();
	assert.equal(fs.readFileSync(file, "utf8"), valid);
	fs.mkdirSync(PATHS.chats);
	reopen().recover();
	assert.equal(fs.readFileSync(file, "utf8"), valid);
	fs.rmdirSync(PATHS.chats);
	fs.renameSync(original, PATHS.chats);
	const link = path.join(root, "extra");
	fs.linkSync(receipt(id), link);
	reopen().recover();
	assert.equal(fs.readFileSync(file, "utf8"), valid);
	fs.unlinkSync(link);
	reopen().recover();
	assert.equal(fs.existsSync(file), false);
});

it("an actual fresh plugin bootstrap cleans just this profile's receipt across a shared-chat junction", () => {
	const shared = path.join(root, "shared");
	fs.mkdirSync(shared);
	fs.symlinkSync(shared, PATHS.chats, process.platform === "win32" ? "junction" : "dir");
	const entry = pending(), external = seed("deleted_elsewhere");
	const run = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
		"const { initializePlugins } = await import('./src/server/plugins.ts'); await initializePlugins();"], {
		env: { PATH: process.env.PATH, HOME: root, USERPROFILE: root, NODE_ENV: "test",
			LH_SHARED_LEARNING_DATA: "1", LH_DATA_DIR: root, LH_AUTH_FILE: process.env.LH_AUTH_FILE },
		encoding: "utf8", timeout: 30000,
	});
	assert.equal(run.status, 0, run.stderr);
	assert.equal(fs.existsSync(entry.file), false);
	assert.equal(fs.existsSync(receipt(entry.id)), false);
	assert.equal(fs.readFileSync(external.file, "utf8"), external.valid);
	assert.deepEqual(fs.readdirSync(shared), [], "no private receipts leak into the shared chat directory");
});

it("a failed receipt reservation leaves the native record in place", async t => {
	t.mock.method(console, "error", () => {});
	const { id } = stores.chatStore.createChat("disk full");
	const data = seed(id);
	const fail = t.mock.method(fs, "fsyncSync", () => { throw Object.assign(new Error("synthetic disk full"), { code: "ENOSPC" }); });
	const result = await request(id);
	fail.mock.restore();
	assert.equal(result.status, 500);
	assert.equal((await result.json()).code, "session_delete_failed");
	assert.ok(stores.chatStore.getChat(id));
	assert.equal(fs.existsSync(receipt(id)), false);
	assert.equal(fs.readFileSync(data.file, "utf8"), data.valid);
	assert.equal((await request(id)).status, 200);
});

it("a native callback that never confirms deletion cannot publish a receipt", () => {
	const { id } = stores.chatStore.createChat("unknown outcome");
	const data = seed(id);
	assert.throws(() => reopen().removeAndConfirm(id, "preserve-graph", () => {
		stores.chatStore.deleteChat(id);
		throw new Error("interrupted");
	}), /interrupted/);
	assert.equal(fs.existsSync(receipt(id)), false);
	reopen().recover();
	assert.equal(fs.readFileSync(data.file, "utf8"), data.valid);
});

it("a one-off Windows publication error still leaves a valid retry on partial purge", async t => {
	t.mock.method(console, "error", () => {});
	const { id } = stores.chatStore.createChat("transient rename");
	const data = seed(id);
	data.corrupt();
	let injected = false;
	const rename = fs.renameSync;
	t.mock.method(fs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
		if (String(to) === receipt(id) && !injected) {
			injected = true;
			throw Object.assign(new Error("transient busy"), { code: "EBUSY" });
		}
		return rename(from, to);
	});
	assert.equal((await request(id)).status, 500);
	assert.equal(injected, true);
	assert.equal(fs.existsSync(receipt(id)), true);
	data.save();
	assert.equal((await request(id)).status, 200);
	assert.equal(fs.existsSync(data.file), false);
});

it("startup limits each batch without dropping remaining receipts", () => {
	const batch = Array.from({ length: 19 }, () => pending());
	reopen().recover();
	assert.equal(batch.filter(item => fs.existsSync(item.file)).length, 3);
	reopen().recover();
	assert.equal(batch.some(item => fs.existsSync(item.file)), false);
});
