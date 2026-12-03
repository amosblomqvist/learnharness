/**
 * The plugin learning data as the server wires it: a named project reads that
 * project's graph directory (the default project's stays data/graph), no project
 * means the registry's current one, and an id that is well formed but not in
 * the registry is refused. Real fs stores under an isolated LH_DATA_DIR.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "lh-plugin-project-"));
process.env.LH_DATA_DIR = TMP;
process.env.LH_AUTH_FILE = path.join(TMP, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");

const { graphPaths } = await import("../config.ts");
const { projectStore } = await import("../src/store/projects.ts");
const { graphStoreFor } = await import("../src/server/stores.ts");
const { createServerLearningData } = await import("../src/server/plugins.ts");

after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const B = "p-bbbbbbbbbbbb";
const MISSING = "p-cccccccccccc";
const stamp = "2026-01-01T00:00:00.000Z";
const registry = (current: string) => ({ version: 1 as const, current, projects: [{ id: B, name: "B", instructions: "", createdAt: stamp, updatedAt: stamp }] });
const node = (id: string) => ({ id, name: id, statement: id, aliases: [], createdAt: stamp, provenance: [{ chatId: "chat_a", messageId: "m" }] });

describe("plugin learning data on the real stores", () => {
	projectStore.write(registry("default"));
	graphStoreFor("default").appendNode(node("in-default"));
	graphStoreFor(B).appendNode(node("in-b"));
	const learning = createServerLearningData();
	const ids = (projectId?: string) => learning.readGraphFile("nodes.jsonl", projectId).map((n) => n.id);

	it("reads each project from its own directory and follows the current project when none is named", () => {
		assert.ok(fs.existsSync(path.join(TMP, "graph")), "the default project stays at data/graph");
		assert.ok(graphPaths(B).dir.includes(path.join("projects", B)));
		assert.deepEqual(ids(), ["in-default"]);
		assert.deepEqual(ids("default"), ["in-default"]);
		assert.deepEqual(ids(B), ["in-b"]);
		assert.deepEqual(learning.graph(B).propositions.map((n) => n.id), ["in-b"]);
		projectStore.write(registry(B));
		assert.deepEqual(ids(), ["in-b"], "the current project is resolved per call");
		assert.deepEqual(learning.graph().propositions.map((n) => n.id), ["in-b"]);
		assert.equal(learning.currentProjectId(), B, "so is the current project's id");
		projectStore.write(registry("default"));
		assert.equal(learning.currentProjectId(), "default");
	});

	it("refuses a project that is not registered and a malformed id", () => {
		assert.throws(() => learning.graph(MISSING), /Unknown project/);
		assert.throws(() => learning.readGraphFile("nodes.jsonl", MISSING), /Unknown project/);
		assert.throws(() => learning.readGraphFile("format.json", MISSING), /Unknown project/);
		assert.throws(() => learning.graph("../x"), /Invalid project/);
	});

	it("applies the format guard of the project that is read", () => {
		assert.deepEqual(learning.readGraphFile("format.json", B), { version: 1 }, "the first write stamped project B's own directory");
		fs.writeFileSync(graphPaths(B).format, JSON.stringify({ version: 999 }));
		assert.throws(() => learning.readGraphFile("format.json", B), /format version 999/);
		assert.deepEqual(ids("default"), ["in-default"], "another project is unaffected");
	});
});
