import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { StoredPluginAgentRecord } from "../src/core/antigravity-resume.ts";
import { createPluginAgentRecordStore } from "../src/store/plugin-agent-records.ts";

function fixture(t: TestContext) {
	const directory = mkdtempSync(join(tmpdir(), "lh-agent-records-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	return directory;
}
function record(extra: Partial<StoredPluginAgentRecord> = {}): StoredPluginAgentRecord {
	return { version: 1, id: "s1", definitionId: "helper", createdAt: "2026-10-31T00:00:00.000Z", updatedAt: "2026-10-31T00:00:00.000Z", messages: [], pending: [], status: "idle", acceptedInputs: [], ...extra };
}

test("store round-trips agent records on a regular directory", t => {
	const root = fixture(t); const directory = join(root, "data", "agents");
	const store = createPluginAgentRecordStore(directory);
	assert(existsSync(directory)); assert(store.resumeNamespace);
	assert.equal(store.get("s1"), null); assert.deepEqual(store.list(), []);
	const first = record(); store.save(first);
	assert.deepEqual(store.get("s1"), first);
	const second = record({ id: "s2", status: "running", updatedAt: "2026-10-31T00:02:00.000Z" });
	store.save(second);
	assert.deepEqual(store.list(), [first, second]);
	assert.deepEqual(readdirSync(directory).sort(), ["s1.json", "s2.json"]);
	store.save({ ...first, status: "interrupted", updatedAt: "2026-10-31T00:03:00.000Z" });
	assert.equal(store.get("s1")?.status, "interrupted");
	assert.deepEqual(readdirSync(directory).sort(), ["s1.json", "s2.json"]);
	for (const id of ["../escape", "with.dot", "", "a".repeat(129)]) {
		assert.throws(() => store.get(id), /Invalid/);
		assert.throws(() => store.save(record({ id })), /Invalid/);
	}
	rmSync(directory, { recursive: true, force: true });
	assert.equal(store.get("s1"), null); assert.deepEqual(store.list(), []);
	store.save(first); assert.deepEqual(store.get("s1"), first);
});

test("symlinked or junctioned agent store directory is rejected and outside stays empty", t => {
	const type = process.platform === "win32" ? "junction" : "dir";
	const base = fixture(t); const outside = join(base, "outside"); mkdirSync(outside);
	const root = join(base, "plugin", "data", "agents"); mkdirSync(join(base, "plugin", "data"), { recursive: true });
	symlinkSync(outside, root, type);
	assert.throws(() => createPluginAgentRecordStore(root), /Unsafe plugin agent store directory/);
	assert.deepEqual(readdirSync(outside), []);

	const base2 = fixture(t); const outside2 = join(base2, "outside"); mkdirSync(outside2);
	const root2 = join(base2, "plugin", "data", "agents");
	const store = createPluginAgentRecordStore(root2); const value = record(); store.save(value);
	rmSync(root2, { recursive: true, force: true });
	symlinkSync(outside2, root2, type);
	assert.throws(() => store.get("s1"), /Unsafe plugin agent store directory/);
	assert.throws(() => store.list(), /Unsafe plugin agent store directory/);
	assert.throws(() => store.save(value), /Unsafe plugin agent store directory/);
	assert.throws(() => store.save(record({ id: "s2" })), /Unsafe plugin agent store directory/);
	assert.deepEqual(readdirSync(outside2), []);
});

test("record-file symlinks are rejected for get, list and save without touching the outside target", t => {
	const base = fixture(t); const directory = join(base, "data", "agents"); const outside = join(base, "outside"); mkdirSync(outside);
	const store = createPluginAgentRecordStore(directory);
	const outsideFile = join(outside, "outside.json");
	const outsideText = `${JSON.stringify(record({ id: "s1" }), null, "\t")}\n`;
	writeFileSync(outsideFile, outsideText);
	const link = join(directory, "s1.json");
	try { symlinkSync(outsideFile, link, "file"); }
	catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (process.platform === "win32" && ["EPERM", "EACCES", "UNKNOWN"].includes(code ?? "")) { t.skip(`file symlinks unavailable: ${code}`); return; }
		throw error;
	}
	assert.throws(() => store.get("s1"), /Unsafe plugin agent record file/);
	assert.throws(() => store.list(), /Unsafe plugin agent record file/);
	assert.throws(() => store.save(record({ id: "s1", updatedAt: "2026-11-01T00:00:00.000Z" })), /Unsafe plugin agent record file/);
	assert.equal(readFileSync(outsideFile, "utf8"), outsideText);
	assert.equal(lstatSync(link).isSymbolicLink(), true);
	assert(!readdirSync(directory).some(name => name.endsWith(".tmp")));
});

test("record paths that are not regular files are rejected for get, list and save", t => {
	const directory = fixture(t); const store = createPluginAgentRecordStore(directory);
	mkdirSync(join(directory, "folder.json"));
	assert.throws(() => store.get("folder"), /Unsafe plugin agent record file/);
	assert.throws(() => store.list(), /Unsafe plugin agent record file/);
	assert.throws(() => store.save(record({ id: "folder" })), /Unsafe plugin agent record file/);
	assert(!readdirSync(directory).some(name => name.endsWith(".tmp")));
});

test("junctioned or directory-symlinked record paths are rejected without writing outside", t => {
	const base = fixture(t); const directory = join(base, "data", "agents"); const outside = join(base, "outside"); mkdirSync(outside);
	const store = createPluginAgentRecordStore(directory);
	const link = join(directory, "s1.json");
	symlinkSync(outside, link, process.platform === "win32" ? "junction" : "dir");
	assert.throws(() => store.get("s1"), /Unsafe plugin agent record file/);
	assert.throws(() => store.list(), /Unsafe plugin agent record file/);
	assert.throws(() => store.save(record({ id: "s1" })), /Unsafe plugin agent record file/);
	assert.deepEqual(readdirSync(outside), []);
	assert.deepEqual(readdirSync(directory), ["s1.json"]);
});
