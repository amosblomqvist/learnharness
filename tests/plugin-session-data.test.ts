import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { createPluginSessionData, deletePluginSessionData } from "../src/store/plugin-session-data.ts";

function fixture(t: TestContext) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-plugin-session-data-"));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const community = path.join(root, "plugins");
	const core = { directory: path.join(root, "core-plugin-data"), ids: ["bundled"] };
	const sessions = new Set(["chat_a", "chat_b"]);
	let active = true;
	function service(id: string) {
		const data = core.ids.includes(id) ? path.join(core.directory, id) : path.join(community, id, "data");
		fs.mkdirSync(data, { recursive: true });
		const api = createPluginSessionData(community, id, core, () => {
			if (!active) throw new Error("Inactive activation");
		}, sessionId => sessions.has(sessionId));
		const file = (id: string) => path.join(data, "session-data", "session-" + id + ".json");
		return { api, data, file };
	}
	return { root, community, core, sessions, service, deactivate() { active = false; } };
}

test("session data is synchronous, plugin-owned, finite JSON on live sessions", t => {
	const f = fixture(t);
	const { api } = f.service("example");
	const other = f.service("other").api;
	assert.equal(api.read("chat_a"), undefined);
	assert.equal(api.delete("chat_a"), undefined);
	assert.equal(api.write("chat_a", { list: [0, false, null, "value"] }), undefined);
	assert.deepEqual(api.read("chat_a"), { list: [0, false, null, "value"] });
	assert.equal(other.read("chat_a"), undefined);
	assert.equal(api.read("chat_b"), undefined);
	assert.throws(() => api.write("chat_a", Number.NaN), /finite JSON/);
	assert.throws(() => api.write("chat_a", { get bad(): string { throw new Error("Getter called"); } }), /JSON properties/);
	assert.deepEqual(api.read("chat_a"), { list: [0, false, null, "value"] });
	assert.equal(api.write("chat_a", null), undefined);
	assert.equal(api.read("chat_a"), null);
	assert.equal(api.delete("chat_a"), undefined);
	assert.equal(api.read("chat_a"), undefined);
	assert.throws(() => api.read("../chat_a"), /Invalid session id/);
	f.sessions.delete("chat_a");
	assert.throws(() => api.read("chat_a"), /Unknown session/);
	assert.throws(() => api.write("chat_a", true), /Unknown session/);
	assert.throws(() => api.delete("chat_a"), /Unknown session/);
	f.deactivate();
	assert.throws(() => api.read("chat_b"), /Inactive/);
	assert.throws(() => api.write("chat_b", true), /Inactive/);
	assert.throws(() => api.delete("chat_b"), /Inactive/);
});

test("confirmed deletion sweeps disabled data without loading plugin code", t => {
	const f = fixture(t);
	const bundled = f.service("bundled");
	const inactive = f.service("inactive");
	bundled.api.write("chat_a", ["core"]);
	inactive.api.write("chat_a", ["community"]);
	inactive.api.write("chat_b", ["keep"]);
	const temp = inactive.file("chat_a") + ".tmp-11111111-2222-4333-8444-555555555555";
	const foreign = inactive.file("chat_a") + ".tmp-user-backup";
	fs.writeFileSync(temp, "unfinished");
	fs.writeFileSync(foreign, "keep");
	const code = path.join(f.community, "inactive", "dist");
	fs.mkdirSync(code);
	fs.writeFileSync(path.join(code, "backend.cjs"), "throw new Error('disabled backend ran')");
	f.sessions.delete("chat_a");
	f.deactivate();
	deletePluginSessionData(f.community, "chat_a", f.core);
	assert.equal(fs.existsSync(bundled.file("chat_a")), false);
	assert.equal(fs.existsSync(inactive.file("chat_a")), false);
	assert.equal(fs.existsSync(temp), false);
	assert.equal(fs.readFileSync(foreign, "utf8"), "keep");
	assert.equal(fs.existsSync(inactive.file("chat_b")), true);
	assert.equal(fs.existsSync(path.join(code, "backend.cjs")), true);
});

test("linked directories, hard-linked records and foreign records are left in place", t => {
	const f = fixture(t);
	const linked = f.service("linked");
	const hardlinked = f.service("hardlinked");
	const foreign = f.service("foreign");
	const normal = f.service("normal");
	const external = path.join(f.root, "external");
	fs.mkdirSync(external);
	const outsideFile = path.join(external, path.basename(linked.file("chat_a")));
	const outsideText = JSON.stringify({ version: 1, pluginId: "linked", sessionId: "chat_a", value: 42 });
	fs.writeFileSync(outsideFile, outsideText);
	fs.symlinkSync(external, path.dirname(linked.file("chat_a")), process.platform === "win32" ? "junction" : "dir");
	hardlinked.api.write("chat_a", 1);
	fs.unlinkSync(hardlinked.file("chat_a"));
	fs.linkSync(outsideFile, hardlinked.file("chat_a"));
	foreign.api.write("chat_a", 1);
	fs.writeFileSync(foreign.file("chat_a"), outsideText);
	normal.api.write("chat_a", 1);
	for (const { api } of [linked, hardlinked]) {
		assert.throws(() => api.read("chat_a"), /Unsafe plugin session data/);
		assert.throws(() => api.write("chat_a", null), /Unsafe plugin session data/);
		assert.throws(() => api.delete("chat_a"), /Unsafe plugin session data/);
	}
	assert.throws(() => deletePluginSessionData(f.community, "chat_a", f.core), {
		name: "AggregateError",
		message: /^(?=.*plugin foreign)(?=.*plugin hardlinked)(?=.*plugin linked)/,
	});
	assert.equal(fs.readFileSync(outsideFile, "utf8"), outsideText);
	assert.equal(fs.readFileSync(foreign.file("chat_a"), "utf8"), outsideText);
	assert.equal(fs.existsSync(linked.file("chat_a")), true);
	assert.equal(fs.existsSync(hardlinked.file("chat_a")), true);
	assert.equal(fs.existsSync(normal.file("chat_a")), false);
});

test("session records return independent snapshots and late saves cannot revive a deletion", async t => {
	const f = fixture(t);
	const { api, file } = f.service("example");
	const source = { notes: ["saved"] };
	api.write("chat_a", source);
	source.notes[0] = "changed";
	const first = api.read("chat_a");
	assert.deepEqual(first, { notes: ["saved"] });
	if (first && typeof first === "object" && "notes" in first && Array.isArray(first.notes)) first.notes.push("changed");
	assert.deepEqual(api.read("chat_a"), { notes: ["saved"] });
	api.write("chat_b", "keep");
	const delayedSave = Promise.resolve().then(() => api.write("chat_a", source));
	f.sessions.delete("chat_a");
	deletePluginSessionData(f.community, "chat_a", f.core);
	await assert.rejects(delayedSave, /Unknown session/);
	assert.equal(fs.existsSync(file("chat_a")), false);
	assert.equal(api.read("chat_b"), "keep");
});

test("incompatible or incomplete session records are not overwritten or discarded", t => {
	const { api, file } = fixture(t).service("example");
	api.write("chat_a", "saved");
	for (const text of [
		'{"version":',
		JSON.stringify({ version: 2, pluginId: "example", sessionId: "chat_a", value: 42 }),
		JSON.stringify({ version: 1, pluginId: "example", sessionId: "chat_a" }),
		JSON.stringify({ version: 1, pluginId: "example", sessionId: "chat_b", value: 42 }),
	]) {
		fs.writeFileSync(file("chat_a"), text);
		assert.throws(() => api.read("chat_a"));
		assert.throws(() => api.write("chat_a", "replacement"));
		assert.throws(() => api.delete("chat_a"));
		assert.equal(fs.readFileSync(file("chat_a"), "utf8"), text);
	}
});

test("session records reject oversize and deeply nested writes without changing the saved value", t => {
	const { api } = fixture(t).service("example");
	api.write("chat_a", "keep");
	assert.throws(() => api.write("chat_a", "\\".repeat(7 * 1024 * 1024)), /exceeds 12 MiB/);
	let deep: import("../src/core/plugins.ts").JsonValue = 1;
	for (let i = 0; i < 256; i++) deep = [deep];
	assert.throws(() => api.write("chat_a", deep), /nesting exceeds 64/);
	assert.equal(api.read("chat_a"), "keep");
});
