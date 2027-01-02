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

for (const mode of ["direct", "directory", "directory after misses"] as const) {
	test(`abort wins over the last successful read (${mode})`, async t => {
		const folder = path.join(home, `last-abort-${mode.replace(" ", "-")}`);
		await fs.mkdir(folder);
		const count = mode === "directory after misses" ? 5 : 1;
		for (let i = 0; i < count; i++) await fs.writeFile(path.join(folder, `${i}.txt`), "original text");
		const abort = new AbortController();
		let reads = 0;
		intercept(t, "readFile", async (name, forward) => {
			const content = await forward();
			if (typeof name !== "string" || !name.startsWith(folder + path.sep) || ++reads < count) return content;
			// A read can resolve as the request is cancelled; never project its bytes.
			abort.abort();
			return "needle returned after abort\n";
		});
		assert.equal(await matches({ path: mode === "direct" ? path.join(folder, "0.txt") : folder }, abort.signal),
			"Search aborted before any results.");
		assert.equal(reads, count);
	});
}

for (const mode of ["direct", "directory", "multi-root"] as const) {
	for (const text of ["needle", "not a match"] as const) {
		test(`a completed search is not a timeout, even when its final read crosses the deadline (${mode}, ${text})`, async t => {
			const folder = path.join(home, `last-budget-${mode}-${text.replaceAll(" ", "-")}`);
			await fs.mkdir(folder);
			const file = path.join(folder, "notes.txt");
			await fs.writeFile(file, text);
			if (mode === "multi-root") {
				const empty = path.join(home, `${path.basename(folder)}-empty`);
				await fs.mkdir(empty);
				setFileAccessPolicy(() => ({ restricted: true, folders: [empty, folder] }));
				t.after(() => setFileAccessPolicy(() => ({ restricted: false, folders: [] })));
			}
			let now = 100;
			t.mock.method(Date, "now", () => now);
			intercept(t, "readFile", async (name, forward) => {
				const content = await forward();
				if (name === file) now += WALK_TIMEOUT_MS + 1;
				return content;
			});
			const label = mode === "multi-root" ? file : "notes.txt";
			assert.equal(await matches({ path: mode === "direct" ? file : mode === "directory" ? folder : undefined }),
				text === "needle" ? `${label}:1: needle` : "No matches found");
		});
	}
}

test("multi-root search stops before a queued candidate if the scan budget ran out", async t => {
	const a = await tree("queued-budget-a", 1);
	const b = await tree("queued-budget-b", 1);
	const first = path.join(a, "Branch-1", "notes.md");
	setFileAccessPolicy(() => ({ restricted: true, folders: [a, b] }));
	t.after(() => setFileAccessPolicy(() => ({ restricted: false, folders: [] })));
	let now = 100;
	const reads: string[] = [];
	t.mock.method(Date, "now", () => now);
	intercept(t, "readFile", async (name, forward) => {
		const content = await forward();
		if (typeof name === "string" && (name.startsWith(a + path.sep) || name.startsWith(b + path.sep))) {
			reads.push(name);
			now += WALK_TIMEOUT_MS + 1;
		}
		return content;
	});
	assert.equal(await matches({}), `${first}:2: needle on a line\n\n[search timed out after 10s — partial results, narrow the directory]`);
	assert.deepEqual(reads, [first]);
});

test("glob-excluded files remaining after a slow final candidate do not cause a timeout", async t => {
	const folder = await tree("last-glob-candidate", 3);
	const siblings = await fs.readdir(folder);
	const first = path.join(folder, siblings[0]!, "notes.md");
	const eligible = path.join(folder, siblings[0]!, "only.txt");
	await fs.rename(first, eligible);
	let now = 100;
	t.mock.method(Date, "now", () => now);
	intercept(t, "readFile", async (name, forward) => {
		const content = await forward();
		if (name === eligible) now += WALK_TIMEOUT_MS + 1;
		return content;
	});
	assert.equal(await matches({ path: folder, glob: "*.txt" }), `${relative(folder, eligible)}:2: needle on a line`);
});

for (const mode of ["direct", "directory", "directory after misses"] as const) {
	test(`the final read that supplies all requested matches is not a partial timeout (${mode})`, async t => {
		const folder = path.join(home, `limit-and-budget-${mode.replace(" ", "-")}`);
		await fs.mkdir(folder);
		// Cover a late limit as well as a hit on the first candidate.
		const finalRead = mode === "directory after misses" ? 5 : 1;
		for (let i = 0; i < finalRead; i++) await fs.writeFile(path.join(folder, `${i}.txt`), "no match");
		let now = 100;
		let reads = 0;
		let last = "";
		t.mock.method(Date, "now", () => now);
		intercept(t, "readFile", async (name, forward) => {
			const content = await forward();
			if (typeof name !== "string" || !name.startsWith(folder + path.sep) || ++reads !== finalRead) return content;
			last = path.basename(name);
			now += WALK_TIMEOUT_MS + 1;
			return "needle\ncontext";
		});
		const output = await matches({ path: mode === "direct" ? path.join(folder, "0.txt") : folder, limit: 1, context: 1 });
		assert.equal(reads, finalRead);
		assert.equal(output, `${last}:1: needle\n${last}-2- context\n\n[1 matches limit reached]`);
	});
}

test("a sparse search reads each file once and keeps real depth-first encounter order", async t => {
	const folder = await tree("sparse", 13);
	const siblings = await fs.readdir(folder);
	const ordered = siblings.map(name => path.join(folder, name, "notes.md"));
	const hitIndexes = [4, 8, 12];
	for (const [i, file] of ordered.entries()) {
		await fs.writeFile(file, hitIndexes.includes(i) ? `needle ${i}\n` : "no match\n");
	}
	const reads: string[] = [];
	intercept(t, "readFile", (name, forward) => {
		if (typeof name === "string" && name.startsWith(folder + path.sep)) reads.push(name);
		return forward();
	});
	assert.equal(await matches({ path: folder, context: 0 }), hitIndexes.map(i => `${relative(folder, ordered[i]!)}:1: needle ${i}`).join("\n"));
	assert.deepEqual(reads, ordered);
});

test("restricted multi-root search keeps configured root order across the final partial read", async t => {
	const a = await tree("union-ordered-a", 1);
	const b = await tree("union-ordered-b", 1);
	const first = path.join(b, "Branch-1", "notes.md");
	const last = path.join(a, "Branch-1", "notes.md");
	setFileAccessPolicy(() => ({ restricted: true, folders: [b, a] }));
	t.after(() => { setFileAccessPolicy(() => ({ restricted: false, folders: [] })); });
	const controller = new AbortController();
	const reads: string[] = [];
	intercept(t, "readFile", async (name, forward) => {
		const content = await forward();
		if (name === first || name === last) reads.push(name);
		if (name === last) controller.abort();
		return content;
	});
	assert.equal(await matches({}, controller.signal),
		`${first}:2: needle on a line\n\n[search aborted — partial results]`);
	assert.deepEqual(reads, [first, last]);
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

test("a real scan timeout stops at the next unscanned candidate", async t => {
	const folder = await tree("timeout-next-candidate", 12);
	let now = 100;
	let reads = 0;
	const visited: string[] = [];
	t.mock.method(Date, "now", () => now);
	intercept(t, "readdir", (name, forward) => {
		if (typeof name === "string" && (name === folder || name.startsWith(folder + path.sep))) visited.push(name);
		return forward();
	});
	intercept(t, "readFile", (name, forward) => {
		if (typeof name === "string" && name.startsWith(folder + path.sep)) {
			reads++;
			if (reads === 4) now += WALK_TIMEOUT_MS + 1;
		}
		return forward();
	});
	assert.equal(
		await matches({ path: folder, pattern: "not in this file" }),
		"Search timed out after 10s with no matches yet. Narrow the search to a subdirectory.",
	);
	assert.equal(reads, 4);
	assert.equal(visited.length, 6, "discover the first unscanned candidate, without reading it or walking later siblings");
});

test("skipped binary files do not disable early stopping", async t => {
	const folder = path.join(home, "leading-binaries");
	await fs.mkdir(folder);
	const body = Array.from({ length: 15 }, () => "needle on a line").join("\n");
	for (let i = 1; i <= 12; i++) {
		const dir = path.join(folder, `Branch-${i}`);
		await fs.mkdir(dir);
		for (let j = 0; j < 10; j++) {
			await fs.writeFile(path.join(dir, `00-bin-${j}.dat`), Buffer.from([0, 1, 2, 3]));
		}
		await fs.writeFile(path.join(dir, "notes.md"), body);
	}
	const visited: string[] = [];
	intercept(t, "readdir", (name, forward) => {
		if (typeof name === "string" && (name === folder || name.startsWith(folder + path.sep))) visited.push(name);
		return forward();
	});
	const output = await matches({ path: folder, limit: 45 });
	assert.ok(output.endsWith("\n\n[45 matches limit reached]"));
	assert.equal(visited.length, 4);
});

for (const misses of [1, 5, 33]) {
	test(`a match after ${misses} misses still avoids walking the remaining siblings`, async t => {
		const folder = await tree(`late-hit-${misses}`, misses + 8);
		const siblings = await fs.readdir(folder);
		const ordered = siblings.map(name => path.join(folder, name, "notes.md"));
		for (const file of ordered.slice(0, misses)) await fs.writeFile(file, "no match");
		const visited: string[] = [];
		intercept(t, "readdir", (name, forward) => {
			if (typeof name === "string" && (name === folder || name.startsWith(folder + path.sep))) visited.push(name);
			return forward();
		});
		assert.equal(await matches({ path: folder, limit: 1 }),
			`${relative(folder, ordered[misses]!)}:2: needle on a line\n\n[1 matches limit reached]`);
		assert.equal(visited.length, misses + 2, "visit only the root, misses, and the matching sibling");
	});
}
