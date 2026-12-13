import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { after, test, type TestContext } from "node:test";

const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "lh-grep-early-")));
const home = path.join(root, "home");
const env = { HOME: home, USERPROFILE: home, LH_DATA_DIR: path.join(root, "data"), LH_AUTH_FILE: path.join(root, "auth.json") };
const prior = new Map(Object.keys(env).map(key => [key, process.env[key]]));
Object.assign(process.env, env);
await fs.mkdir(home);
after(async () => {
	for (const [key, value] of prior) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	await fs.rm(root, { recursive: true, force: true });
});
const { grepTool } = await import("../src/agent/tools/grep.ts");
const { setFileAccessPolicy } = await import("../src/agent/tools/file-access.ts");
const { WALK_TIMEOUT_MS } = await import("../src/agent/tools/fs-shared.ts");

async function tree(name: string, branches: number) {
	const folder = path.join(home, name);
	await fs.mkdir(folder);
	for (let i = 0; i < branches; i++) {
		const dir = path.join(folder, `Branch-${branches - i}`);
		await fs.mkdir(dir);
		await fs.writeFile(path.join(dir, "notes.md"), "Préface\r\nneedle on a line\r\nTail");
	}
	return folder;
}

const matches = async (input: { path?: string; pattern?: string; limit?: number; context?: number; glob?: string }, signal?: AbortSignal) => {
	const result = await grepTool.execute!("test", { pattern: "needle", literal: true, ...input }, signal);
	assert.equal(typeof result.details, "string");
	return result.details as string;
};
const relative = (folder: string, name: string) => path.relative(folder, name).split(path.sep).join("/");

/** Test-only I/O observation; never substitute fabricated tree ordering. */
function intercept(t: TestContext, method: "readdir" | "readFile" | "stat",
	wrap: (name: unknown, forward: () => Promise<unknown>) => Promise<unknown>) {
	const original = Reflect.get(fs, method) as (...args: unknown[]) => Promise<unknown>;
	Reflect.set(fs, method, (...args: unknown[]) => wrap(args[0], () => Reflect.apply(original, fs, args)));
	syncBuiltinESMExports();
	t.after(() => {
		Reflect.set(fs, method, original);
		syncBuiltinESMExports();
	});
}

test("a saturated search never walks the remaining directory siblings", async t => {
	const folder = await tree("limited", 12);
	const visited: string[] = [];
	intercept(t, "readdir", (name, forward) => {
		if (typeof name === "string" && (name === folder || name.startsWith(folder + path.sep))) visited.push(name);
		return forward();
	});
	const output = await matches({ path: folder, context: 1, limit: 1, glob: "*.md" });
	const result = relative(folder, path.join(visited[1]!, "notes.md"));
	assert.equal(output, [
		`${result}-1- Préface`, `${result}:2: needle on a line`, `${result}-3- Tail`,
		"", "[1 matches limit reached]",
	].join("\n"));
	assert.equal(visited.length, 2, "only root and whichever child was visited first");
});

test("no-hit search still walks every eligible sibling", async t => {
	const folder = await tree("no-hit", 6);
	const visited: string[] = [];
	intercept(t, "readdir", (name, forward) => {
		if (typeof name === "string" && (name === folder || name.startsWith(folder + path.sep))) visited.push(name);
		return forward();
	});
	assert.equal(await matches({ path: folder, pattern: "not in this file", limit: 1 }), "No matches found");
	assert.equal(visited.length, 7);
});

test("aborting between files yields the same partial result contract", async t => {
	const folder = await tree("mid-scan-abort", 5);
	const read: string[] = [];
	const controller = new AbortController();
	intercept(t, "readFile", async (name, forward) => {
		if (typeof name === "string" && name.startsWith(folder + path.sep)) {
			read.push(relative(folder, name));
			if (read.length === 2) { controller.abort(); throw new Error("cancelled fixture I/O"); }
		}
		return forward();
	});
	const output = await matches({ path: folder }, controller.signal);
	assert.equal(read.length, 2);
	assert.equal(output, `${read[0]}:2: needle on a line\n\n[search aborted — partial results]`);
});

test("walking and scanning do not consume one another's time budgets", async t => {
	const folder = await tree("separate-budgets", 5);
	let now = 100;
	const read: string[] = [];
	t.mock.method(Date, "now", () => now);
	intercept(t, "readdir", async (name, forward) => {
		const entries = await forward();
		if (name === folder) now += 7_000;
		return entries;
	});
	intercept(t, "readFile", (name, forward) => {
		if (typeof name === "string" && name.startsWith(folder + path.sep)) {
			read.push(relative(folder, name));
			now += 6_000;
		}
		return forward();
	});
	const output = await matches({ path: folder });
	assert.equal(read.length, 2);
	assert.equal(output, read.map(name => `${name}:2: needle on a line`).join("\n") +
		"\n\n[search timed out after 10s — partial results, narrow the directory]");
});

test("a walk that times out before a candidate is read still reports no matches", async t => {
	const folder = await tree("walk-budget", 3);
	let now = 100;
	t.mock.method(Date, "now", () => now);
	intercept(t, "readdir", async (name, forward) => {
		const entries = await forward();
		if (name === folder) now += WALK_TIMEOUT_MS + 1;
		return entries;
	});
	assert.equal(await matches({ path: folder }), "Search timed out after 10s with no matches yet. Narrow the search to a subdirectory.");
});

test("restricted multi-root search still validates later roots before its first read", async t => {
	const a = await tree("union-a", 2);
	const b = await tree("union-b", 2);
	setFileAccessPolicy(() => ({ restricted: true, folders: [a, b] }));
	t.after(() => { setFileAccessPolicy(() => ({ restricted: false, folders: [] })); });
	intercept(t, "stat", async (name, forward) => {
		if (name === b) throw new Error("unmounted fixture");
		return forward();
	});
	await assert.rejects(() => matches({ limit: 1 }), { message: `Path not found: ${b}` });
});
