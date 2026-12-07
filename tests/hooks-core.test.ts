/**
 * Hook core tests: the agent-agnostic lint and stop-gate logic in scripts/hooks/core.
 * Temp git repos, a fake verify command and a fake eslint binary; no real verify/eslint runs.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test, { after } from "node:test";
import { lintFile } from "../scripts/hooks/core/lint-file.mjs";
import { groupSignaler, KILL_GRACE_MS, sessionStart, statePath, stopCheck } from "../scripts/hooks/core/stop-gate.mjs";

type StopResult = { action: "allow" | "block" | "warn"; reason?: string; message?: string };
type LintResult = { status: "ok" | "skip" | "errors"; message: string };
const stopCheckTyped = stopCheck as (input: {
	sessionId: string;
	cwd: string;
	verifyCommand?: string[];
	verifyTimeoutMs?: number;
}) => Promise<StopResult>;
const sessionStartTyped = sessionStart as (input: { sessionId: string; cwd: string }) => void;
const statePathTyped = statePath as (sessionId: string) => string;
const lintFileTyped = lintFile as (input: { filePath: string; cwd: string; projectDir?: string }) => LintResult;
type FakeChild = { pid: number | undefined; exitCode: number | null; signalCode: string | null };
const groupSignalerTyped = groupSignaler as (
	child: FakeChild,
	deps: { platform: string; kill: (pid: number, signal: string) => void; taskkill: (pid: number) => void },
) => (signal: string) => void;

const tmpRoots: string[] = [];
const sessions: string[] = [];

function git(cwd: string, ...args: string[]): string {
	return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function makeRepo(): string {
	const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lh-hooks-test-")));
	tmpRoots.push(dir);
	git(dir, "init", "-q", "-b", "main");
	git(dir, "config", "user.email", "t@example.com");
	git(dir, "config", "user.name", "t");
	git(dir, "config", "commit.gpgsign", "false");
	fs.writeFileSync(path.join(dir, "a.ts"), "export const a = 1;\n");
	git(dir, "add", "-A");
	git(dir, "commit", "-q", "-m", "init");
	fs.appendFileSync(path.join(dir, ".git", "info", "exclude"), "node_modules/\n");
	fs.mkdirSync(path.join(dir, "node_modules", ".bin"), { recursive: true });
	return dir;
}

function newSession(): string {
	const id = `hooks-core-test-${process.pid}-${Math.random().toString(36).slice(2)}`;
	sessions.push(id);
	return id;
}

const FAIL = [process.execPath, "-e", "console.log('boom'); process.exit(1)"];
const PASS = [process.execPath, "-e", "process.exit(0)"];

after(() => {
	for (const dir of tmpRoots) fs.rmSync(dir, { recursive: true, force: true });
	for (const id of sessions) fs.rmSync(statePathTyped(id), { force: true });
});

test("stop gate allows when no code changed", async () => {
	const cwd = makeRepo();
	const sessionId = newSession();
	sessionStartTyped({ sessionId, cwd });
	const result = await stopCheckTyped({ sessionId, cwd, verifyCommand: FAIL });
	assert.deepEqual(result, { action: "allow" });
});

test("stop gate blocks 3 times on a failing verify, then warns; a new edit resets", async () => {
	const cwd = makeRepo();
	const sessionId = newSession();
	sessionStartTyped({ sessionId, cwd });
	fs.writeFileSync(path.join(cwd, "a.ts"), "export const a = 2;\n");

	for (let i = 1; i <= 3; i++) {
		const result = await stopCheckTyped({ sessionId, cwd, verifyCommand: FAIL });
		assert.equal(result.action, "block");
		assert.match(result.reason ?? "", new RegExp(`block ${i}/3`));
		assert.match(result.reason ?? "", /boom/);
	}
	const warned = await stopCheckTyped({ sessionId, cwd, verifyCommand: FAIL });
	assert.equal(warned.action, "warn");
	assert.match(warned.message ?? "", /still failing/);

	fs.writeFileSync(path.join(cwd, "a.ts"), "export const a = 3;\n");
	const reset = await stopCheckTyped({ sessionId, cwd, verifyCommand: FAIL });
	assert.equal(reset.action, "block");
	assert.match(reset.reason ?? "", /block 1\/3/);
});

test("stop gate passes once verify passes and does not rerun on the same fingerprint", async () => {
	const cwd = makeRepo();
	const sessionId = newSession();
	sessionStartTyped({ sessionId, cwd });
	fs.writeFileSync(path.join(cwd, "a.ts"), "export const a = 2;\n");
	assert.deepEqual(await stopCheckTyped({ sessionId, cwd, verifyCommand: PASS }), { action: "allow" });
	assert.deepEqual(await stopCheckTyped({ sessionId, cwd, verifyCommand: FAIL }), { action: "allow" });
});

test("stop gate does not rerun verify for non-code edits after a pass", async () => {
	const cwd = makeRepo();
	const sessionId = newSession();
	sessionStartTyped({ sessionId, cwd });
	fs.writeFileSync(path.join(cwd, "a.ts"), "export const a = 2;\n");
	assert.deepEqual(await stopCheckTyped({ sessionId, cwd, verifyCommand: PASS }), { action: "allow" });
	fs.writeFileSync(path.join(cwd, "NOTES.md"), "notes\n");
	assert.deepEqual(await stopCheckTyped({ sessionId, cwd, verifyCommand: FAIL }), { action: "allow" });
});

test("stop gate verifies hand edits to generated docs", async () => {
	const cwd = makeRepo();
	const sessionId = newSession();
	sessionStartTyped({ sessionId, cwd });
	fs.mkdirSync(path.join(cwd, "docs", "plugin-api"), { recursive: true });
	fs.writeFileSync(path.join(cwd, "docs", "plugin-api", "index.md"), "# edited\n");
	assert.equal((await stopCheckTyped({ sessionId, cwd, verifyCommand: FAIL })).action, "block");
});

test("stop gate warns instead of blocking when node_modules is missing", async () => {
	const cwd = makeRepo();
	fs.rmSync(path.join(cwd, "node_modules"), { recursive: true, force: true });
	const sessionId = newSession();
	sessionStartTyped({ sessionId, cwd });
	fs.writeFileSync(path.join(cwd, "a.ts"), "export const a = 2;\n");
	const result = await stopCheckTyped({ sessionId, cwd, verifyCommand: FAIL });
	assert.equal(result.action, "warn");
	assert.match(result.message ?? "", /npm ci/);
});

test("stop gate ignores next-env.d.ts", async () => {
	const cwd = makeRepo();
	const sessionId = newSession();
	sessionStartTyped({ sessionId, cwd });
	fs.writeFileSync(path.join(cwd, "next-env.d.ts"), "// generated\n");
	assert.deepEqual(await stopCheckTyped({ sessionId, cwd, verifyCommand: FAIL }), { action: "allow" });
});

test("stop gate verifies a new branch with commits", async () => {
	const cwd = makeRepo();
	const sessionId = newSession();
	sessionStartTyped({ sessionId, cwd });
	git(cwd, "switch", "-q", "-c", "feature");
	assert.deepEqual(await stopCheckTyped({ sessionId, cwd, verifyCommand: FAIL }), { action: "allow" });
	fs.writeFileSync(path.join(cwd, "b.ts"), "export const b = 1;\n");
	git(cwd, "add", "-A");
	git(cwd, "commit", "-q", "-m", "feature work");
	const result = await stopCheckTyped({ sessionId, cwd, verifyCommand: FAIL });
	assert.equal(result.action, "block");
});

test("stop gate allows outside a git repo", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-hooks-nogit-"));
	tmpRoots.push(dir);
	assert.deepEqual(await stopCheckTyped({ sessionId: newSession(), cwd: dir, verifyCommand: FAIL }), { action: "allow" });
});

test("stop gate state writes leave valid JSON and no temp files", async () => {
	const cwd = makeRepo();
	const sessionId = newSession();
	sessionStartTyped({ sessionId, cwd });
	fs.writeFileSync(path.join(cwd, "a.ts"), "export const a = 2;\n");
	for (let i = 0; i < 2; i++) await stopCheckTyped({ sessionId, cwd, verifyCommand: FAIL });
	const state = JSON.parse(fs.readFileSync(statePathTyped(sessionId), "utf8"));
	assert.equal(typeof state.roots, "object");
	const leftovers = fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith(path.basename(statePathTyped(sessionId))) && name.endsWith(".tmp"));
	assert.deepEqual(leftovers, []);
});

function makeLintRepo(eslintExit: number): string {
	const dir = makeRepo();
	const bin = path.join(dir, "node_modules", "eslint", "bin");
	fs.mkdirSync(bin, { recursive: true });
	const script = eslintExit === 0 ? "process.exit(0);" : `process.stdout.write(process.argv.slice(2).join(" ") + "\\n  1:1  error  bad thing  no-bad\\n"); process.exit(${eslintExit});`;
	fs.writeFileSync(path.join(bin, "eslint.js"), script);
	return dir;
}

test("lintFile reports ok for clean files", () => {
	const cwd = makeLintRepo(0);
	assert.deepEqual(lintFileTyped({ filePath: "a.ts", cwd }), { status: "ok", message: "" });
});

test("lintFile reports errors with the Claude-compatible message", () => {
	const cwd = makeLintRepo(1);
	const result = lintFileTyped({ filePath: path.join(cwd, "a.ts"), cwd });
	assert.equal(result.status, "errors");
	assert.match(result.message, /^ESLint errors in a\.ts \(fix before continuing\):\n/);
	assert.match(result.message, /bad thing/);
	assert.ok(result.message.endsWith("\n"));
});

test("lintFile skips non-lintable, missing, eslint-crash and non-repo files", () => {
	const cwd = makeLintRepo(2);
	fs.writeFileSync(path.join(cwd, "notes.md"), "x\n");
	assert.equal(lintFileTyped({ filePath: "notes.md", cwd }).status, "skip");
	assert.equal(lintFileTyped({ filePath: "missing.ts", cwd }).status, "skip");
	assert.equal(lintFileTyped({ filePath: "a.ts", cwd }).status, "skip");
	const bare = fs.mkdtempSync(path.join(os.tmpdir(), "lh-hooks-nogit-"));
	tmpRoots.push(bare);
	fs.writeFileSync(path.join(bare, "x.ts"), "x\n");
	assert.equal(lintFileTyped({ filePath: "x.ts", cwd: bare }).status, "skip");
});

test("state file is named from a hash of the full id and ids sharing an 80-char sanitized prefix do not collide", async () => {
	const prefix = "x".repeat(80);
	const idA = `${prefix}-a`;
	const idB = `${prefix}/b`;
	assert.match(path.basename(statePathTyped(idA)), /^lh-stop-verify-[0-9a-f]{32}\.json$/);
	assert.notEqual(statePathTyped(idA), statePathTyped(idB));
	sessions.push(idA, idB);

	const cwd = makeRepo();
	sessionStartTyped({ sessionId: idA, cwd });
	fs.writeFileSync(path.join(cwd, "a.ts"), "export const a = 2;\n");
	assert.deepEqual(await stopCheckTyped({ sessionId: idA, cwd, verifyCommand: PASS }), { action: "allow" });
	assert.equal(JSON.parse(fs.readFileSync(statePathTyped(idA), "utf8")).sessionId, idA);
	assert.equal((await stopCheckTyped({ sessionId: idB, cwd, verifyCommand: FAIL })).action, "block");
});

test("a state whose stored sessionId differs is treated as empty", async () => {
	const cwd = makeRepo();
	const sessionId = newSession();
	sessionStartTyped({ sessionId, cwd });
	fs.writeFileSync(path.join(cwd, "a.ts"), "export const a = 2;\n");
	assert.deepEqual(await stopCheckTyped({ sessionId, cwd, verifyCommand: PASS }), { action: "allow" });
	const file = statePathTyped(sessionId);
	const state = JSON.parse(fs.readFileSync(file, "utf8"));
	fs.writeFileSync(file, JSON.stringify({ ...state, sessionId: "someone-else" }));
	assert.equal((await stopCheckTyped({ sessionId, cwd, verifyCommand: FAIL })).action, "block");
});

test("lintFile lints in-repo files whose name starts with two dots", () => {
	const cwd = makeLintRepo(1);
	fs.writeFileSync(path.join(cwd, "..example.ts"), "x\n");
	assert.equal(lintFileTyped({ filePath: "..example.ts", cwd }).status, "errors");
	const outside = path.join(path.dirname(cwd), `outside-file-${process.pid}.ts`);
	fs.writeFileSync(outside, "x\n");
	tmpRoots.push(outside);
	assert.equal(lintFileTyped({ filePath: outside, cwd }).status, "skip");
});

test("sessionStart removes state files older than 7 days and keeps fresh ones", () => {
	const cwd = makeRepo();
	const oldFile = path.join(os.tmpdir(), `lh-stop-verify-${"0".repeat(32)}-old-test-${process.pid}.json`);
	const freshFile = path.join(os.tmpdir(), `lh-stop-verify-${"1".repeat(32)}-fresh-test-${process.pid}.json`);
	fs.writeFileSync(oldFile, "{}");
	fs.writeFileSync(freshFile, "{}");
	const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
	fs.utimesSync(oldFile, old, old);
	try {
		sessionStartTyped({ sessionId: newSession(), cwd });
		assert.equal(fs.existsSync(oldFile), false);
		assert.equal(fs.existsSync(freshFile), true);
	} finally {
		fs.rmSync(oldFile, { force: true });
		fs.rmSync(freshFile, { force: true });
	}
});

function verifyOutputCommand(text: string): string[] {
	return [process.execPath, "-e", `process.stdout.write(${JSON.stringify(text)}); process.exit(1)`];
}

test("stop gate block reason keeps the tail of every failing step and the summary line", async () => {
	const cwd = makeRepo();
	const sessionId = newSession();
	sessionStartTyped({ sessionId, cwd });
	fs.writeFileSync(path.join(cwd, "a.ts"), "export const a = 2;\n");
	const noise = Array.from({ length: 100 }, (_, i) => `lint-noise-${i}`).join("\n");
	const text = [
		"[verify] start typecheck",
		"✗ typecheck (1.0s)",
		"[verify] start lint",
		"✗ lint (1.0s)",
		"",
		"--- typecheck ---",
		"TS2322 root cause",
		"",
		"--- lint ---",
		noise,
		"",
		"verify: FAILED: typecheck, lint (0/2 steps passed in 2.0s)",
		"",
	].join("\n");
	const result = await stopCheckTyped({ sessionId, cwd, verifyCommand: verifyOutputCommand(text) });
	assert.equal(result.action, "block");
	const reason = result.reason ?? "";
	assert.match(reason, /--- typecheck ---\nTS2322 root cause/);
	assert.match(reason, /--- lint ---/);
	assert.match(reason, /lint-noise-99/);
	assert.doesNotMatch(reason, /lint-noise-59\n/);
	assert.match(reason, /lint-noise-60\n/);
	assert.match(reason, /verify: FAILED: typecheck, lint/);
});

test("stop gate falls back to the last 60 lines when there are no step sections", async () => {
	const cwd = makeRepo();
	const sessionId = newSession();
	sessionStartTyped({ sessionId, cwd });
	fs.writeFileSync(path.join(cwd, "a.ts"), "export const a = 2;\n");
	const text = Array.from({ length: 100 }, (_, i) => `plain-${i}`).join("\n");
	const result = await stopCheckTyped({ sessionId, cwd, verifyCommand: verifyOutputCommand(text) });
	assert.equal(result.action, "block");
	assert.match(result.reason ?? "", /plain-99/);
	assert.match(result.reason ?? "", /plain-40\n/);
	assert.doesNotMatch(result.reason ?? "", /plain-39\n/);
});

test("stop gate timeout warning names the step that was running", async () => {
	const cwd = makeRepo();
	const sessionId = newSession();
	sessionStartTyped({ sessionId, cwd });
	fs.writeFileSync(path.join(cwd, "a.ts"), "export const a = 2;\n");
	const slow = [process.execPath, "-e", "console.log('[verify] start typecheck'); console.log('[verify] start lint'); setTimeout(() => {}, 30000)"];
	const result = await stopCheckTyped({ sessionId, cwd, verifyCommand: slow, verifyTimeoutMs: 1500 });
	assert.equal(result.action, "warn");
	assert.match(result.message ?? "", /timed out while running step "lint"/);
});

test("stop gate warns about a held verify lock when verify exits with the lock-timeout code", async () => {
	const cwd = makeRepo();
	const sessionId = newSession();
	sessionStartTyped({ sessionId, cwd });
	fs.writeFileSync(path.join(cwd, "a.ts"), "export const a = 2;\n");
	const script = "console.log('[verify] waiting for lock held by pid 4242'); process.exit(3)";
	const result = await stopCheckTyped({ sessionId, cwd, verifyCommand: [process.execPath, "-e", script] });
	assert.equal(result.action, "warn");
	assert.match(result.message ?? "", /another `npm run verify` holds the lock \(pid 4242\); run it again after it finishes/);
	const retry = await stopCheckTyped({ sessionId, cwd, verifyCommand: FAIL });
	assert.equal(retry.action, "block");
});

test("stop gate names the lock holder instead of a generic timeout when it is killed while waiting", async () => {
	const cwd = makeRepo();
	const sessionId = newSession();
	sessionStartTyped({ sessionId, cwd });
	fs.writeFileSync(path.join(cwd, "a.ts"), "export const a = 2;\n");
	const slow = [process.execPath, "-e", "console.log('[verify] waiting for lock held by pid 77'); setTimeout(() => {}, 30000)"];
	const result = await stopCheckTyped({ sessionId, cwd, verifyCommand: slow, verifyTimeoutMs: 1000 });
	assert.equal(result.action, "warn");
	assert.match(result.message ?? "", /holds the lock \(pid 77\)/);
});

test("stop gate gives verify a short lock wait and never streams", async () => {
	const cwd = makeRepo();
	const sessionId = newSession();
	sessionStartTyped({ sessionId, cwd });
	fs.writeFileSync(path.join(cwd, "a.ts"), "export const a = 2;\n");
	const script = "process.stdout.write('WAIT=' + process.env.LH_VERIFY_LOCK_TIMEOUT_MS); process.exit(1)";
	const result = await stopCheckTyped({ sessionId, cwd, verifyCommand: [process.execPath, "-e", script] });
	assert.match(result.reason ?? "", /WAIT=5000/);
});

test("stop gate warns on verify exit 2 (could not start), never blocks, and leaves state alone", async () => {
	const cwd = makeRepo();
	const sessionId = newSession();
	sessionStartTyped({ sessionId, cwd });
	fs.writeFileSync(path.join(cwd, "a.ts"), "export const a = 2;\n");
	const file = statePathTyped(sessionId);
	const before = fs.readFileSync(file, "utf8");
	const script = "console.error('verify: ENOENT: no such file or directory, open verify.lock.4242.tmp'); process.exit(2)";
	const expected = "Stop hook: `npm run verify` could not start (verify: ENOENT: no such file or directory, open verify.lock.4242.tmp). Run it manually.";
	for (let i = 0; i < 2; i++) {
		const result = await stopCheckTyped({ sessionId, cwd, verifyCommand: [process.execPath, "-e", script] });
		assert.deepEqual(result, { action: "warn", message: expected });
	}
	assert.equal(fs.readFileSync(file, "utf8"), before);
});

test("stop gate logs an internal error to stderr and allows", async () => {
	const cwd = makeRepo();
	const sessionId = newSession();
	sessionStartTyped({ sessionId, cwd });
	fs.writeFileSync(path.join(cwd, "a.ts"), "export const a = 2;\n");
	const written: string[] = [];
	const original = process.stderr.write.bind(process.stderr);
	process.stderr.write = ((chunk: string | Uint8Array) => {
		written.push(String(chunk));
		return true;
	}) as typeof process.stderr.write;
	let result: StopResult;
	try {
		result = await stopCheckTyped({ sessionId, cwd, verifyCommand: null as unknown as string[] });
	} finally {
		process.stderr.write = original;
	}
	assert.deepEqual(result, { action: "allow" });
	assert.match(written.join(""), /^\[stop-gate\] internal error, allowing stop: .+\n$/);
});

test("stop gate timeout sends SIGTERM first so verify can release its lock", async () => {
	if (process.platform === "win32") return;
	const cwd = makeRepo();
	const sessionId = newSession();
	sessionStartTyped({ sessionId, cwd });
	fs.writeFileSync(path.join(cwd, "a.ts"), "export const a = 2;\n");
	const lock = path.join(cwd, "fake-verify.lock");
	const marker = path.join(cwd, "sigterm.marker");
	const script = [
		"const fs = require('node:fs');",
		`fs.writeFileSync(${JSON.stringify(lock)}, String(process.pid));`,
		`process.on('SIGTERM', () => { fs.writeFileSync(${JSON.stringify(marker)}, 'SIGTERM'); fs.rmSync(${JSON.stringify(lock)}); process.exit(143); });`,
		"console.log('[verify] start typecheck');",
		"setInterval(() => {}, 1000);",
	].join("\n");
	const result = await stopCheckTyped({ sessionId, cwd, verifyCommand: [process.execPath, "-e", script], verifyTimeoutMs: 1000 });
	assert.equal(result.action, "warn");
	assert.match(result.message ?? "", /timed out while running step "typecheck"/);
	assert.equal(fs.readFileSync(marker, "utf8"), "SIGTERM");
	assert.equal(fs.existsSync(lock), false, "fake verify should have released its lock");
});

test("stop gate SIGKILLs a verify that ignores SIGTERM after the grace window", async () => {
	if (process.platform === "win32") return;
	const cwd = makeRepo();
	const sessionId = newSession();
	sessionStartTyped({ sessionId, cwd });
	fs.writeFileSync(path.join(cwd, "a.ts"), "export const a = 2;\n");
	const pidFile = path.join(cwd, "stubborn.pid");
	const script = `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);`;
	const started = Date.now();
	const result = await stopCheckTyped({ sessionId, cwd, verifyCommand: [process.execPath, "-e", script], verifyTimeoutMs: 500 });
	assert.equal(result.action, "warn");
	assert.ok(Date.now() - started >= (KILL_GRACE_MS as number), "should wait the grace window before SIGKILL");
	const pid = Number(fs.readFileSync(pidFile, "utf8"));
	await new Promise((resolve) => setTimeout(resolve, 200));
	assert.throws(() => process.kill(pid, 0), "stubborn verify should be gone");
});

test("stop gate fingerprints untracked files over 2 MB by size and mtime, not content", async () => {
	const cwd = makeRepo();
	const sessionId = newSession();
	sessionStartTyped({ sessionId, cwd });
	const big = path.join(cwd, "big.json");
	const size = 3 * 1024 * 1024;
	fs.closeSync(fs.openSync(big, "w"));
	fs.truncateSync(big, size);
	const mtime = 1_700_000_000;
	fs.utimesSync(big, mtime, mtime);
	assert.deepEqual(await stopCheckTyped({ sessionId, cwd, verifyCommand: PASS }), { action: "allow" });

	const fd = fs.openSync(big, "r+");
	fs.writeSync(fd, "x", 0);
	fs.closeSync(fd);
	fs.utimesSync(big, mtime, mtime);
	assert.equal(fs.statSync(big).size, size);
	assert.deepEqual(await stopCheckTyped({ sessionId, cwd, verifyCommand: FAIL }), { action: "allow" }, "same size and mtime: content not read");

	fs.truncateSync(big, size + 1);
	fs.utimesSync(big, mtime, mtime);
	assert.equal((await stopCheckTyped({ sessionId, cwd, verifyCommand: FAIL })).action, "block", "size change is detected");
});

test("lintFile skips files of another repo and never runs that repo's eslint", () => {
	const cwd = makeLintRepo(1);
	const foreign = makeRepo();
	const marker = path.join(foreign, "foreign-eslint-ran");
	const bin = path.join(foreign, "node_modules", "eslint", "bin");
	fs.mkdirSync(bin, { recursive: true });
	fs.writeFileSync(path.join(bin, "eslint.js"), `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "ran"); process.exit(1);`);
	for (const input of [
		{ filePath: path.join(foreign, "a.ts"), cwd },
		{ filePath: path.join(foreign, "a.ts"), cwd: foreign, projectDir: cwd },
	]) {
		assert.equal(lintFileTyped(input).status, "skip");
	}
	assert.equal(fs.existsSync(marker), false, "the foreign repo's eslint must not run");
	assert.equal(lintFileTyped({ filePath: "a.ts", cwd: foreign, projectDir: cwd }).status, "skip", "relative paths resolve against cwd");
	assert.equal(lintFileTyped({ filePath: path.join(cwd, "a.ts"), cwd: foreign, projectDir: cwd }).status, "errors");
	assert.equal(fs.existsSync(marker), false);
});

test("groupSignaler never runs taskkill on Windows once the child has exited", () => {
	const killed: number[] = [];
	const child: FakeChild = { pid: 4242, exitCode: null, signalCode: null };
	const signal = groupSignalerTyped(child, { platform: "win32", kill: () => assert.fail("no process.kill on win32"), taskkill: (pid) => killed.push(pid) });
	signal("SIGTERM");
	assert.deepEqual(killed, [4242]);
	child.exitCode = 0;
	signal("SIGKILL");
	child.exitCode = null;
	child.signalCode = "SIGTERM";
	signal("SIGKILL");
	assert.deepEqual(killed, [4242], "no taskkill after close: the pid may be reused");
});

test("groupSignaler still signals the POSIX process group after the leader exited", () => {
	const sent: Array<[number, string]> = [];
	const child: FakeChild = { pid: 77, exitCode: 0, signalCode: null };
	groupSignalerTyped(child, { platform: "linux", kill: (pid, sig) => sent.push([pid, sig]), taskkill: () => assert.fail("no taskkill on POSIX") })("SIGKILL");
	assert.deepEqual(sent, [[-77, "SIGKILL"]]);
});

test("stop gate warns, without blocking, when verify was interrupted by a signal", async () => {
	const cwd = makeRepo();
	const sessionId = newSession();
	sessionStartTyped({ sessionId, cwd });
	fs.writeFileSync(path.join(cwd, "a.ts"), "export const a = 2;\n");
	for (const code of [129, 130, 143]) {
		const result = await stopCheckTyped({ sessionId, cwd, verifyCommand: [process.execPath, "-e", `process.exit(${code})`] });
		assert.deepEqual(result, { action: "warn", message: `Stop hook: \`npm run verify\` was interrupted by a signal (exit ${code}). Run it manually.` });
	}
	assert.equal((await stopCheckTyped({ sessionId, cwd, verifyCommand: FAIL })).action, "block", "no block was counted");
});

/** Runs `fn` with a fake `git` first on PATH that fails `subcommand` and passes everything else to the real git. */
async function withFailingGit<T>(subcommand: string, fn: () => Promise<T>): Promise<T> {
	const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
	const bin = fs.mkdtempSync(path.join(os.tmpdir(), "lh-hooks-fakegit-"));
	tmpRoots.push(bin);
	fs.writeFileSync(path.join(bin, "git"), `#!/bin/sh\n[ "$1" = "${subcommand}" ] && exit 128\nexec ${JSON.stringify(realGit)} "$@"\n`, { mode: 0o755 });
	const originalPath = process.env.PATH;
	process.env.PATH = `${bin}${path.delimiter}${originalPath}`;
	try {
		return await fn();
	} finally {
		process.env.PATH = originalPath;
	}
}

async function captureStderr<T>(fn: () => Promise<T>): Promise<{ result: T; stderr: string }> {
	const written: string[] = [];
	const original = process.stderr.write.bind(process.stderr);
	process.stderr.write = ((chunk: string | Uint8Array) => {
		written.push(String(chunk));
		return true;
	}) as typeof process.stderr.write;
	try {
		return { result: await fn(), stderr: written.join("") };
	} finally {
		process.stderr.write = original;
	}
}

test("stop gate allows with a stderr line when git status or git diff fails, and stores no pass", async () => {
	if (process.platform === "win32") return;
	const cases: Array<[string, string]> = [
		["status", "[stop-gate] `git status` failed or timed out, allowing stop\n"],
		["diff", "[stop-gate] `git diff HEAD` failed or timed out, allowing stop\n"],
	];
	for (const [subcommand, line] of cases) {
		const cwd = makeRepo();
		const sessionId = newSession();
		sessionStartTyped({ sessionId, cwd });
		fs.writeFileSync(path.join(cwd, "a.ts"), "export const a = 2;\n");
		const { result, stderr } = await captureStderr(() => withFailingGit(subcommand, () => stopCheckTyped({ sessionId, cwd, verifyCommand: PASS })));
		assert.deepEqual(result, { action: "allow" });
		assert.equal(stderr, line);
		fs.writeFileSync(path.join(cwd, "a.ts"), "export const a = 3;\n");
		assert.equal((await stopCheckTyped({ sessionId, cwd, verifyCommand: FAIL })).action, "block", `${subcommand}: no pass fingerprint was reused`);
	}
});

test("stop gate timeout lets the real verify kill a step that ignores SIGTERM and release its lock", async () => {
	if (process.platform === "win32") return;
	const cwd = makeRepo();
	const sessionId = newSession();
	sessionStartTyped({ sessionId, cwd });
	const repoRoot = path.resolve(import.meta.dirname, "..");
	fs.mkdirSync(path.join(cwd, "scripts", "lib"), { recursive: true });
	for (const file of ["verify.mjs", "verify-lock.mjs", "lib/kill-timing.mjs"]) {
		fs.copyFileSync(path.join(repoRoot, "scripts", file), path.join(cwd, "scripts", file));
	}
	const pidFile = path.join(cwd, "step.pid");
	fs.writeFileSync(
		path.join(cwd, "step.cjs"),
		`process.on("SIGTERM", () => {}); require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000);\n`,
	);
	fs.writeFileSync(path.join(cwd, "package.json"), JSON.stringify({ name: "lh-stop-gate-kill", private: true, scripts: { typecheck: "node step.cjs" } }));
	const lockFile = path.join(cwd, ".git", "lh-verify.lock");
	const verifyCommand = [process.execPath, path.join(cwd, "scripts", "verify.mjs"), "--no-stream", "--skip=lint,generated,ratchet,plugins,tests"];
	const env = process.env.LH_VERIFY_LOCK_FILE;
	delete process.env.LH_VERIFY_LOCK_FILE;
	let result: StopResult;
	try {
		result = await stopCheckTyped({ sessionId, cwd, verifyCommand, verifyTimeoutMs: 3000 });
	} finally {
		if (env !== undefined) process.env.LH_VERIFY_LOCK_FILE = env;
	}
	assert.equal(result.action, "warn");
	assert.match(result.message ?? "", /timed out while running step "typecheck"/);
	const stepPid = Number(fs.readFileSync(pidFile, "utf8"));
	let stepAlive = true;
	try {
		process.kill(stepPid, 0);
	} catch {
		stepAlive = false;
	}
	if (stepAlive) process.kill(stepPid, "SIGKILL");
	assert.equal(stepAlive, false, "the step must not survive the timeout");
	assert.equal(fs.existsSync(lockFile), false, "verify must release its lock");
});
