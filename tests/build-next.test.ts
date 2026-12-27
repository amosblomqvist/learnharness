import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { buildNext } from "../scripts/build-next.mjs";

/** Runs the wrapper against a stand-in for Next's CLI. */
function build(source: string, args: string[] = [], nodeOptions?: string, node?: string) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-build-next-")), saved = process.env.NODE_OPTIONS;
	const next = path.join(root, "next.cjs"), out = path.join(root, "out.json");
	fs.writeFileSync(next, `const out = ${JSON.stringify(out)};\n${source}`);
	if (nodeOptions === undefined) delete process.env.NODE_OPTIONS; else process.env.NODE_OPTIONS = nodeOptions;
	try {
		const code = buildNext(args, { next, ...(node ? { node } : {}) });
		return { code, seen: fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, "utf8")) : undefined };
	} finally {
		if (saved === undefined) delete process.env.NODE_OPTIONS; else process.env.NODE_OPTIONS = saved;
		fs.rmSync(root, { recursive: true, force: true });
	}
}
// Like Next's type check: a child that gets the environment but none of our Node flags.
const report = `
const child = require("node:child_process").spawnSync(process.execPath, ["-p", "JSON.stringify({ options: process.env.NODE_OPTIONS, heap: require('node:v8').getHeapStatistics().heap_size_limit / 1048576 })"], { env: process.env, encoding: "utf8" });
require("node:fs").writeFileSync(out, JSON.stringify({ args: process.argv.slice(2), ...JSON.parse(child.stdout) }));`;

test("the heap limit reaches a process Next starts, and extra arguments reach next build", () => {
	const { code, seen } = build(report, ["--debug", "a b"]);
	assert.equal(code, 0);
	assert.deepEqual(seen.args, ["build", "--debug", "a b"]);
	assert.equal(seen.options, "--max-old-space-size=4096");
	assert.ok(seen.heap >= 4096, String(seen.heap));
});

test("a limit the caller already set wins, and their other options stay", () => {
	const { seen } = build(report, [], "--no-warnings --max-old-space-size=1000");
	assert.equal(seen.options, "--max-old-space-size=4096 --no-warnings --max-old-space-size=1000");
	assert.ok(seen.heap >= 1000 && seen.heap < 2000, String(seen.heap));
});

test("the script still runs next build through a linked checkout", () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-build-next-")), link = path.join(root, "link");
	try {
		fs.symlinkSync(path.resolve(import.meta.dirname, ".."), link, "junction");
		const result = spawnSync(process.execPath, [path.join(link, "scripts", "build-next.mjs"), "--help"], { encoding: "utf8" });
		assert.equal(result.status, 0, result.stderr);
		assert.match(result.stdout, /Usage: next build/);
	} finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("a failed, killed or unstartable build never looks like a pass", t => {
	const errors = t.mock.method(console, "error", () => {});
	assert.equal(build("process.exit(7);").code, 7);
	assert.equal(errors.mock.callCount(), 0);
	assert.notEqual(build(`process.kill(process.pid, "SIGKILL"); setInterval(() => {}, 1000);`).code, 0);
	assert.equal(build("", [], undefined, path.join(os.tmpdir(), "lh-no-such-node")).code, 1);
	assert.match(String(errors.mock.calls.at(-1)?.arguments[0]), /could not run next build/);
});
