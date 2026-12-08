/**
 * verify.mjs tests: pure parts (argument parsing, failure extractors, failure printing), one real
 * run with a fast step that fails (ratchet with an unresolvable base), and signal handling against
 * a copy of verify.mjs whose steps are long-running fake scripts, plus one round trip of that run through
 * the stop gate's parser.
 */
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test, { after } from "node:test";
import { sessionStart, statePath, stopCheck } from "../scripts/hooks/core/stop-gate.mjs";
import { EXTRACTORS, extractEslint, extractTests, extractTsc, formatFailure, parseArgs, resolveStream } from "../scripts/verify.mjs";

type StepResult = { step: { name: string }; output: string };
const parseArgsTyped = parseArgs as (argv: string[]) => { full: boolean; failuresOnly: boolean; stream: boolean | undefined; skipped: Set<string> };
const resolveStreamTyped = resolveStream as (stream: boolean | undefined, env: Record<string, string>) => boolean;
const formatFailureTyped = formatFailure as (result: StepResult, failuresOnly: boolean) => string[];
const extractTscTyped = extractTsc as (lines: string[]) => string[];
const extractEslintTyped = extractEslint as (lines: string[]) => string[];
const extractTestsTyped = extractTests as (lines: string[]) => string[];
const extractors = EXTRACTORS as Record<string, (lines: string[]) => string[]>;
const stopCheckTyped = stopCheck as (input: { sessionId: string; cwd: string; verifyCommand?: string[]; verifyTimeoutMs?: number }) => Promise<{ action: string; reason?: string; message?: string }>;

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const IS_WINDOWS = process.platform === "win32";
const tmpDirs: string[] = [];
const sessions: string[] = [];

after(() => {
	for (const id of sessions) fs.rmSync((statePath as (id: string) => string)(id), { force: true });
	for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true });
});

function makeTmpDir(prefix: string): string {
	const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
	tmpDirs.push(dir);
	return dir;
}

function pidAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

async function waitFor(predicate: () => boolean, timeoutMs: number): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!predicate()) {
		if (Date.now() >= deadline) throw new Error(`condition not met within ${timeoutMs}ms`);
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}

test("parseArgs handles flags, skip lists and rejects unknown input", () => {
	const options = parseArgsTyped(["--full", "--failures-only", "--stream", "--skip=lint,tests", "--skip=plugins"]);
	assert.equal(options.full, true);
	assert.equal(options.failuresOnly, true);
	assert.equal(options.stream, true);
	assert.deepEqual([...options.skipped].sort(), ["lint", "plugins", "tests"]);
	assert.equal(parseArgsTyped(["--no-stream"]).stream, false);
	assert.equal(parseArgsTyped([]).stream, undefined);
	assert.throws(() => parseArgsTyped(["--bogus"]), /unknown argument/);
	assert.throws(() => parseArgsTyped(["--skip=nope"]), /unknown step/);
});

test("resolveStream follows the flag, then env CI", () => {
	assert.equal(resolveStreamTyped(undefined, {}), false);
	assert.equal(resolveStreamTyped(undefined, { CI: "true" }), true);
	assert.equal(resolveStreamTyped(undefined, { CI: "0" }), false);
	assert.equal(resolveStreamTyped(false, { CI: "true" }), false);
	assert.equal(resolveStreamTyped(true, {}), true);
});

test("extractors pick the useful lines from canned tsc, eslint and node:test output", () => {
	const tsc = ["> tsc", "src/a.ts(3,5): error TS2322: Type 'string' is not assignable to type 'number'.", "noise", "src/b.ts(1,1): error TS1005: ';' expected."];
	assert.deepEqual(extractTscTyped(tsc), [tsc[1], tsc[3]]);

	const eslint = ["/repo/src/a.ts", "  3:5  error  Unexpected any  no-explicit-any", "  4:1  warning  meh  some-rule", "/repo/src/clean.ts", "✖ 2 problems (1 error, 1 warning)"];
	assert.deepEqual(extractEslintTyped(eslint), ["/repo/src/a.ts", eslint[1], eslint[4]]);

	const tests = ["✔ ok test", "", "✖ failing tests:", "", "test at tests/a.test.ts:1:1", "✖ broken (2ms)", "  AssertionError: nope", "      at foo (file.ts:1:1)"];
	const out = extractTestsTyped(tests);
	assert.ok(out.includes("✖ failing tests:"));
	assert.ok(out.includes("  AssertionError: nope"));
	assert.ok(!out.some((line) => /^\s+at /.test(line)));

	assert.deepEqual(extractors.ratchet!(["> x", "npm error boom", "check-ratchet: bad base"]), ["check-ratchet: bad base"]);
});

test("formatFailure prints extracted lines with --failures-only and falls back to the raw tail", () => {
	const output = ["noise one", "src/a.ts(3,5): error TS2322: bad", "noise two"].join("\n");
	assert.deepEqual(formatFailureTyped({ step: { name: "typecheck" }, output }, true), ["\n--- typecheck ---", "src/a.ts(3,5): error TS2322: bad"]);

	const plain = Array.from({ length: 100 }, (_, i) => `line-${i}`).join("\n");
	const raw = formatFailureTyped({ step: { name: "typecheck" }, output: plain }, true) as [string, string, string];
	assert.equal(raw[0], "\n--- typecheck ---");
	assert.equal(raw[1], "... (40 earlier lines omitted)");
	assert.match(raw[2], /^line-40\n/);
	assert.match(raw[2], /line-99$/);

	const full = formatFailureTyped({ step: { name: "typecheck" }, output }, false);
	assert.equal(full[1], output);
});

test("a real verify run reports a failing step and exits 1", () => {
	const dir = makeTmpDir("lh-verify-test-");
	const result = spawnSync(
		process.execPath,
		[path.join(REPO_ROOT, "scripts", "verify.mjs"), "--failures-only", "--no-stream", "--skip=typecheck,lint,generated,plugins,tests"],
		{
			cwd: REPO_ROOT,
			encoding: "utf8",
			env: { ...process.env, LH_RATCHET_BASE: "lh-verify-test-no-such-ref", LH_VERIFY_LOCK_FILE: path.join(dir, "verify.lock") },
		},
	);
	assert.equal(result.status, 1, result.stdout + result.stderr);
	assert.match(result.stdout, /\[verify\] start ratchet\n/);
	assert.match(result.stdout, /--- ratchet ---\ncheck-ratchet: base ref does not resolve to a merge-base with HEAD: lh-verify-test-no-such-ref/);
	assert.match(result.stdout, /verify: FAILED: ratchet \(0\/1 steps passed in [\d.]+s; skipped: typecheck, lint, generated, plugins, tests\)/);
	assert.equal(fs.existsSync(path.join(dir, "verify.lock")), false);
});

/**
 * Copies verify.mjs into a temp checkout whose `typecheck` script starts a node process that writes
 * its pid and runs forever (optionally ignoring SIGINT/SIGTERM), sends `signal` to verify once that
 * process is up, and returns what is left afterwards.
 */
async function interruptVerify(signal: "SIGINT" | "SIGTERM" | "SIGHUP", ignoreSignals: boolean) {
	const dir = makeTmpDir("lh-verify-signal-");
	fs.mkdirSync(path.join(dir, "scripts", "lib"), { recursive: true });
	for (const file of ["verify.mjs", "verify-lock.mjs", "lib/kill-timing.mjs"]) fs.copyFileSync(path.join(REPO_ROOT, "scripts", file), path.join(dir, "scripts", file));
	const pidFile = path.join(dir, "sleeper.pid");
	const lockFile = path.join(dir, "verify.lock");
	const ignore = ignoreSignals ? `process.on("SIGINT", () => {}); process.on("SIGTERM", () => {});` : "";
	fs.writeFileSync(
		path.join(dir, "sleeper.mjs"),
		`import * as fs from "node:fs";\n${ignore}\nfs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));\nsetInterval(() => {}, 1000);\n`,
	);
	fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "lh-verify-signal", private: true, scripts: { typecheck: "node sleeper.mjs" } }));

	const verify = spawn(process.execPath, [path.join(dir, "scripts", "verify.mjs"), "--no-stream", "--skip=lint,generated,ratchet,plugins,tests"], {
		cwd: dir,
		env: { ...process.env, LH_VERIFY_LOCK_FILE: lockFile },
		stdio: "ignore",
	});
	const exited = new Promise<number | null>((resolve) => verify.on("exit", (code) => resolve(code)));
	await waitFor(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, "utf8") !== "", 20_000);
	const sleeperPid = Number(fs.readFileSync(pidFile, "utf8"));
	assert.ok(pidAlive(sleeperPid), "fake step should be running");
	assert.ok(fs.existsSync(lockFile), "verify should hold the lock while a step runs");
	verify.kill(signal);
	const code = await exited;
	const sleeperAlive = pidAlive(sleeperPid);
	if (sleeperAlive) process.kill(sleeperPid, "SIGKILL");
	return { code, sleeperAlive, lockLeft: fs.existsSync(lockFile) };
}

test("SIGTERM kills the running step's process tree before releasing the lock", async () => {
	if (IS_WINDOWS) return;
	const { code, sleeperAlive, lockLeft } = await interruptVerify("SIGTERM", false);
	assert.equal(code, 143);
	assert.equal(sleeperAlive, false, "step process should be gone when verify exits");
	assert.equal(lockLeft, false, "lock should be released");
});

test("SIGHUP kills the running step's process tree and exits 129", async () => {
	if (IS_WINDOWS) return;
	const { code, sleeperAlive, lockLeft } = await interruptVerify("SIGHUP", false);
	assert.equal(code, 129);
	assert.equal(sleeperAlive, false, "step process should be gone when verify exits");
	assert.equal(lockLeft, false, "lock should be released");
});

test("SIGINT escalates to SIGKILL when the step ignores the signal", async () => {
	if (IS_WINDOWS) return;
	const { code, sleeperAlive, lockLeft } = await interruptVerify("SIGINT", true);
	assert.equal(code, 130);
	assert.equal(sleeperAlive, false, "step process should be gone when verify exits");
	assert.equal(lockLeft, false, "lock should be released");
});

test("a signal keeps the lock until processes that outlive the step are gone", async () => {
	if (IS_WINDOWS) return;
	const dir = makeTmpDir("lh-verify-straggler-");
	fs.mkdirSync(path.join(dir, "scripts", "lib"), { recursive: true });
	for (const file of ["verify.mjs", "verify-lock.mjs", "lib/kill-timing.mjs"]) fs.copyFileSync(path.join(REPO_ROOT, "scripts", file), path.join(dir, "scripts", file));
	const pidFile = path.join(dir, "straggler.pid");
	const lockFile = path.join(dir, "verify.lock");
	fs.writeFileSync(
		path.join(dir, "straggler.mjs"),
		`import * as fs from "node:fs";\nprocess.on("SIGTERM", () => {});\nfs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));\nsetInterval(() => {}, 1000);\n`,
	);
	fs.writeFileSync(path.join(dir, "step.mjs"), `import { spawn } from "node:child_process";\nspawn(process.execPath, ["straggler.mjs"], { stdio: "ignore" });\nsetInterval(() => {}, 1000);\n`);
	fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "lh-verify-straggler", private: true, scripts: { typecheck: "node step.mjs" } }));

	const verify = spawn(process.execPath, [path.join(dir, "scripts", "verify.mjs"), "--no-stream", "--skip=lint,generated,ratchet,plugins,tests"], {
		cwd: dir,
		env: { ...process.env, LH_VERIFY_LOCK_FILE: lockFile },
		stdio: "ignore",
	});
	const exited = new Promise<number | null>((resolve) => verify.on("exit", (code) => resolve(code)));
	await waitFor(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, "utf8") !== "", 20_000);
	const stragglerPid = Number(fs.readFileSync(pidFile, "utf8"));
	verify.kill("SIGTERM");
	await waitFor(() => !fs.existsSync(lockFile), 20_000);
	const aliveAtRelease = pidAlive(stragglerPid);
	if (aliveAtRelease) process.kill(stragglerPid, "SIGKILL");
	assert.equal(await exited, 143);
	assert.equal(aliveAtRelease, false, "lock was released while a step process was still running");
});

test("real verify run round-trips through the stop gate parser", async () => {
	const dir = makeTmpDir("lh-verify-test-");
	const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
	git("init", "-q", "-b", "main");
	git("config", "user.email", "t@example.com");
	git("config", "user.name", "t");
	git("config", "commit.gpgsign", "false");
	fs.writeFileSync(path.join(dir, "a.ts"), "export const a = 1;\n");
	git("add", "-A");
	git("commit", "-q", "-m", "init");
	fs.mkdirSync(path.join(dir, "node_modules", ".bin"), { recursive: true });
	fs.appendFileSync(path.join(dir, ".git", "info", "exclude"), "node_modules/\n");
	const sessionId = `verify-test-${process.pid}-${Math.random().toString(36).slice(2)}`;
	sessions.push(sessionId);
	(sessionStart as (input: { sessionId: string; cwd: string }) => void)({ sessionId, cwd: dir });
	fs.writeFileSync(path.join(dir, "a.ts"), "export const a = 2;\n");

	const previousBase = process.env.LH_RATCHET_BASE;
	process.env.LH_RATCHET_BASE = "lh-verify-test-no-such-ref";
	const previousLock = process.env.LH_VERIFY_LOCK_FILE;
	process.env.LH_VERIFY_LOCK_FILE = path.join(dir, "verify.lock");
	try {
		const verifyCommand = [process.execPath, path.join(REPO_ROOT, "scripts", "verify.mjs"), "--failures-only", "--no-stream", "--skip=typecheck,lint,generated,plugins,tests"];
		const result = await stopCheckTyped({ sessionId, cwd: dir, verifyCommand, verifyTimeoutMs: 60_000 });
		assert.equal(result.action, "block", result.reason ?? result.message);
		const reason = result.reason ?? "";
		assert.match(reason, /--- ratchet ---\ncheck-ratchet: base ref does not resolve to a merge-base with HEAD: lh-verify-test-no-such-ref/);
		assert.match(reason, /verify: FAILED: ratchet \(0\/1 steps passed in [\d.]+s; skipped: typecheck, lint, generated, plugins, tests\)/);
	} finally {
		if (previousBase === undefined) delete process.env.LH_RATCHET_BASE;
		else process.env.LH_RATCHET_BASE = previousBase;
		if (previousLock === undefined) delete process.env.LH_VERIFY_LOCK_FILE;
		else process.env.LH_VERIFY_LOCK_FILE = previousLock;
	}
});
