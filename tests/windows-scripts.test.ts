import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { describe, it } from "node:test";
import { buildTestRunnerArgs, discoverTestFiles } from "../scripts/run-tests.mjs";
import { parseDevFreshArgs } from "../scripts/dev-fresh.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");

describe("cross-platform Windows scripts and Node pinning", () => {
	it("package.json declares Node >=24 engines matching .nvmrc and cross-platform scripts", () => {
		const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")) as {
			engines?: { node?: string };
			scripts: Record<string, string>;
		};
		assert.equal(pkg.engines?.node, ">=24");
		assert.equal(fs.readFileSync(path.join(ROOT, ".nvmrc"), "utf8").trim(), "24");
		assert.equal(pkg.scripts.test, "node scripts/run-tests.mjs");
		assert.equal(pkg.scripts["desktop:dev"], "node scripts/desktop-dev.mjs");
		assert.equal(pkg.scripts["dev:fresh"], "node scripts/dev-fresh.mjs");
		assert.equal(pkg.scripts["desktop:dist:win"], "node scripts/desktop-dist-win.mjs");
	});

	it("run-tests discovers top-level test files in sorted POSIX order and respects explicit targets", () => {
		const files = discoverTestFiles(ROOT);
		assert.ok(files.includes("tests/windows-scripts.test.ts"));
		assert.ok(files.every((f) => /^tests\/[^/\\]+\.test\.tsx?$/.test(f)));

		const autoArgs = buildTestRunnerArgs(["--test-reporter=dot"], ROOT);
		assert.equal(autoArgs[0], "--import");
		assert.equal(autoArgs[1], "tsx");
		assert.equal(autoArgs[2], "--test");
		assert.equal(autoArgs[3], "--test-reporter=dot");
		assert.ok(autoArgs.includes("tests/windows-scripts.test.ts"));

		const targeted = buildTestRunnerArgs(["tests/browser-api-access.test.ts"], ROOT);
		assert.deepEqual(targeted, ["--import", "tsx", "--test", "tests/browser-api-access.test.ts"]);
	});

	it("dev-fresh argument parser enforces reserved ports, numeric --port, --keep, and --help", () => {
		assert.deepEqual(parseDevFreshArgs([]), { help: false, port: 3005, keep: false });
		assert.deepEqual(parseDevFreshArgs(["--port", "3010", "--keep"]), { help: false, port: 3010, keep: true });
		assert.deepEqual(parseDevFreshArgs(["--port=3020"]), { help: false, port: 3020, keep: false });
		assert.deepEqual(parseDevFreshArgs(["--help"]), { help: true, port: 3005, keep: false });

		assert.throws(() => parseDevFreshArgs(["--port", "3000"]), /standing assignment/);
		assert.throws(() => parseDevFreshArgs(["--port", "abc"]), /must be a number/);
		assert.throws(() => parseDevFreshArgs(["--unknown"]), /unknown flag/);

		const helpRun = spawnSync(process.execPath, [path.join(ROOT, "scripts", "dev-fresh.mjs"), "--help"], {
			encoding: "utf8",
		});
		assert.equal(helpRun.status, 0);
		assert.match(helpRun.stdout, /THE EXACT NEW-USER SIMULATOR/);
	});
});
