#!/usr/bin/env node
/**
 * Definition-of-done gate for coding agents. Runs six steps in order: typecheck, lint,
 * generated (check:generated), ratchet (check:ratchet), plugins (check:plugins) and tests
 * (test:changed). Runs every step, then exits 1 if any step failed.
 *
 * Usage: npm run verify [-- --skip=<step>[,<step>]] [--full] [--failures-only] [--stream|--no-stream]
 *   --full           run the whole `npm test` instead of `test:changed`
 *   --failures-only  per failing step, print only the useful lines (tsc errors, eslint problems,
 *                    failing tests, ...) instead of the raw tail; falls back to the tail when none found
 *   --stream         pipe each step's output live (grouped with ::group:: when GITHUB_ACTIONS is set,
 *                    else prefixed with `[<step>] `). On by default when env CI is set; --no-stream disables.
 * One run per checkout at a time: a lock in the git dir (see verify-lock.mjs) makes a second run wait.
 * When the wait times out (LH_VERIFY_LOCK_TIMEOUT_MS, default 10 min) it exits with code 3.
 * Exit codes: 0 all steps passed, 1 a step failed, 2 bad argument or lock/IO error (verify did not run), 3 lock wait timed out,
 * 130/143/129 interrupted by SIGINT/SIGTERM/SIGHUP (the running step's process tree is terminated before the lock is released).
 *
 * Output contract (parsed by tools that run verify, keep stable):
 *   `[verify] start <step>`          before each step runs
 *   `--- <step> ---`                 header (preceded by a blank line) of each failing step's output tail
 *   `verify: FAILED|PASSED: ...`     final summary line
 *   `[verify] waiting for lock held by pid N` and exit code 3: another verify holds the lock
 */
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { KILL_FORCED_WAIT_MS, KILL_GRACE_MS } from "./lib/kill-timing.mjs";
import { acquireLock, LOCK_TIMEOUT_CODE, resolveLockPath } from "./verify-lock.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const TAIL_LINES = 60;
const FAILURE_LINES = 40;
const STEPS = [
	{ name: "typecheck", script: "typecheck" },
	{ name: "lint", script: "lint" },
	{ name: "generated", script: "check:generated" },
	{ name: "ratchet", script: "check:ratchet" },
	{ name: "plugins", script: "check:plugins" },
	{ name: "tests", script: "test:changed", fullScript: "test" },
];
const STEP_NAMES = STEPS.map((step) => step.name);
const SKIP_PREFIX = "--skip=";
const IS_WINDOWS = process.platform === "win32";
/** 128 + signal number, the shell convention. */
const SIGNAL_EXIT_CODES = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 };

/** The step process currently running, so a signal can terminate its whole tree. */
let activeChild = null;
/** Set by the signal handler; no further step starts once it is true. */
let stopping = false;

export function parseArgs(argv) {
	const skipped = new Set();
	const options = { full: false, failuresOnly: false, stream: undefined, skipped };
	for (const arg of argv) {
		if (arg === "--full") {
			options.full = true;
			continue;
		}
		if (arg === "--failures-only") {
			options.failuresOnly = true;
			continue;
		}
		if (arg === "--stream" || arg === "--no-stream") {
			options.stream = arg === "--stream";
			continue;
		}
		if (!arg.startsWith(SKIP_PREFIX)) {
			throw new Error(`unknown argument: ${arg} (supported: --skip=<${STEP_NAMES.join("|")}>[,...], --full, --failures-only, --stream, --no-stream)`);
		}
		for (const name of arg.slice(SKIP_PREFIX.length).split(",").map((s) => s.trim()).filter(Boolean)) {
			if (!STEP_NAMES.includes(name)) {
				throw new Error(`unknown step in --skip: ${name} (valid: ${STEP_NAMES.join(", ")})`);
			}
			skipped.add(name);
		}
	}
	return options;
}

/** Streaming is on when requested, else when env CI is set (and not 0/false). */
export function resolveStream(stream, env = process.env) {
	if (stream !== undefined) return stream;
	return env.CI !== undefined && env.CI !== "" && env.CI !== "0" && env.CI !== "false";
}

function lineWriter(prefix) {
	let pending = "";
	return {
		write(text) {
			pending += text;
			const lines = pending.split("\n");
			pending = lines.pop() ?? "";
			for (const line of lines) process.stdout.write(`${prefix}${line}\n`);
		},
		flush() {
			if (pending !== "") process.stdout.write(`${prefix}${pending}\n`);
			pending = "";
		},
	};
}

function runStep(step, full, stream) {
	return new Promise((resolve) => {
		const started = performance.now();
		const chunks = [];
		// On POSIX the step leads its own process group, so a signal handler can kill npm and
		// everything it started (tsc, eslint, node --test) with one kill(-pid).
		const child = spawn("npm", ["run", full && step.fullScript ? step.fullScript : step.script], {
			cwd: ROOT,
			env: process.env,
			shell: IS_WINDOWS,
			detached: !IS_WINDOWS,
		});
		activeChild = child;
		const grouped = stream && process.env.GITHUB_ACTIONS !== undefined && process.env.GITHUB_ACTIONS !== "";
		const prefixer = stream && !grouped ? lineWriter(`[${step.name}] `) : undefined;
		if (grouped) console.log(`::group::${step.name}`);
		const onData = (chunk) => {
			chunks.push(chunk);
			if (!stream) return;
			if (prefixer) prefixer.write(chunk.toString("utf8"));
			else process.stdout.write(chunk);
		};
		child.stdout.on("data", onData);
		child.stderr.on("data", onData);
		const finish = (code, error) => {
			if (activeChild === child) activeChild = null;
			prefixer?.flush();
			if (grouped) console.log("::endgroup::");
			const output = stripVTControlCharacters(Buffer.concat(chunks).toString("utf8"));
			resolve({
				step,
				ok: !error && code === 0,
				seconds: (performance.now() - started) / 1000,
				output: error ? `${output}\n${error.message}` : output,
			});
		};
		child.on("error", (error) => finish(null, error));
		child.on("close", (code) => finish(code, null));
	});
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitUntil(predicate, timeoutMs) {
	const deadline = Date.now() + timeoutMs;
	while (!predicate()) {
		if (Date.now() >= deadline) return false;
		await sleep(50);
	}
	return true;
}

function groupAlive(pgid) {
	try {
		process.kill(-pgid, 0);
		return true;
	} catch (error) {
		return error.code === "EPERM";
	}
}

function signalGroup(pgid, signal) {
	try {
		process.kill(-pgid, signal);
	} catch {
		// ESRCH: the group already exited.
	}
}

/**
 * Stops a step's whole process tree and waits for it to be gone: on POSIX it sends `signal` to the
 * process group, then SIGKILL after KILL_GRACE_MS; on Windows it runs `taskkill /T /F`.
 */
async function terminateTree(child, signal) {
	if (!child?.pid) return;
	if (IS_WINDOWS) {
		const exited = () => child.exitCode !== null || child.signalCode !== null;
		if (exited()) return;
		spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
		await waitUntil(exited, KILL_GRACE_MS);
		return;
	}
	signalGroup(child.pid, signal);
	if (await waitUntil(() => !groupAlive(child.pid), KILL_GRACE_MS)) return;
	signalGroup(child.pid, "SIGKILL");
	await waitUntil(() => !groupAlive(child.pid), KILL_FORCED_WAIT_MS);
}

const NPM_NOISE = /^(?:> |npm (?:error|warn|notice)\b)/;
const nonBlank = (lines) => lines.filter((line) => line.trim() !== "");

export function extractTsc(lines) {
	return lines.filter((line) => /\(\d+,\d+\): error TS\d+/.test(line));
}

export function extractEslint(lines) {
	const out = [];
	let header;
	for (const line of lines) {
		if (/^(?:\/|[A-Za-z]:[\\/])\S/.test(line)) {
			header = line;
		} else if (/^\s+\d+:\d+\s+error\s/.test(line)) {
			if (header !== undefined) out.push(header);
			header = undefined;
			out.push(line);
		} else if (/^✖ \d+ problems?/.test(line)) {
			out.push(line);
		}
	}
	return out;
}

export function extractTests(lines) {
	const failingAt = lines.findIndex((line) => /^✖ failing tests:/.test(line));
	if (failingAt >= 0) return nonBlank(lines.slice(failingAt)).filter((line) => !/^\s+at /.test(line));
	const out = [];
	for (let i = 0; i < lines.length; i++) {
		if (/^\s*(?:✖|not ok)\s/.test(lines[i])) out.push(...nonBlank(lines.slice(i, i + 6)));
	}
	return out;
}

export function extractPlugins(lines) {
	return lines.filter((line) => /FAIL|error/i.test(line) && !NPM_NOISE.test(line));
}

export function extractOwnErrors(lines) {
	return nonBlank(lines).filter((line) => !NPM_NOISE.test(line));
}

export const EXTRACTORS = {
	typecheck: extractTsc,
	lint: extractEslint,
	tests: extractTests,
	plugins: extractPlugins,
	generated: extractOwnErrors,
	ratchet: extractOwnErrors,
};

/** Lines printed for one failing step: its header plus the extracted lines or the raw tail. */
export function formatFailure(result, failuresOnly) {
	const lines = result.output.trimEnd().split("\n");
	const extracted = failuresOnly ? (EXTRACTORS[result.step.name]?.(lines) ?? []) : [];
	const out = [`\n--- ${result.step.name} ---`];
	if (extracted.length > 0) {
		out.push(extracted.slice(0, FAILURE_LINES).join("\n"));
		if (extracted.length > FAILURE_LINES) out.push(`... (${extracted.length - FAILURE_LINES} more lines omitted)`);
		return out;
	}
	const shown = lines.slice(-TAIL_LINES);
	if (lines.length > shown.length) out.push(`... (${lines.length - shown.length} earlier lines omitted)`);
	out.push(shown.join("\n"));
	return out;
}

function printFailure(result, failuresOnly) {
	for (const line of formatFailure(result, failuresOnly)) console.log(line);
}

async function main() {
	let options;
	try {
		options = parseArgs(process.argv.slice(2));
	} catch (error) {
		console.error(`verify: ${error.message}`);
		return 2;
	}
	const { skipped, full, failuresOnly } = options;
	const stream = resolveStream(options.stream);

	let release;
	try {
		release = await acquireLock(resolveLockPath(ROOT));
	} catch (error) {
		if (error.code === LOCK_TIMEOUT_CODE) {
			console.error(`verify: another \`npm run verify\` holds the lock (pid ${error.holderPid}); ${error.message}`);
			return 3;
		}
		console.error(`verify: ${error.message}`);
		return 2;
	}
	const onSignal = async (signal) => {
		if (stopping) return;
		stopping = true;
		await terminateTree(activeChild, signal);
		release();
		process.exit(SIGNAL_EXIT_CODES[signal]);
	};
	for (const signal of Object.keys(SIGNAL_EXIT_CODES)) process.on(signal, onSignal);
	try {
		return await runAll({ skipped, full, failuresOnly, stream });
	} finally {
		release();
	}
}

async function runAll({ skipped, full, failuresOnly, stream }) {
	const started = performance.now();
	const results = [];
	for (const step of STEPS) {
		if (skipped.has(step.name)) {
			console.log(`- ${step.name} (skipped)`);
			continue;
		}
		// The signal handler owns the exit from here: never start a step it would orphan.
		if (stopping) await new Promise(() => {});
		console.log(`[verify] start ${step.name}`);
		const result = await runStep(step, full, stream);
		results.push(result);
		console.log(`${result.ok ? "✓" : "✗"} ${step.name} (${result.seconds.toFixed(1)}s)`);
	}
	// Returning would release the lock while the signal handler is still terminating the last step.
	if (stopping) await new Promise(() => {});

	const failed = results.filter((result) => !result.ok);
	for (const result of failed) {
		printFailure(result, failuresOnly);
	}

	const totalSeconds = ((performance.now() - started) / 1000).toFixed(1);
	const skippedNote = skipped.size > 0 ? `; skipped: ${[...skipped].join(", ")}` : "";
	if (failed.length > 0) {
		const passedCount = results.length - failed.length;
		console.log(
			`\nverify: FAILED: ${failed.map((r) => r.step.name).join(", ")} (${passedCount}/${results.length} steps passed in ${totalSeconds}s${skippedNote})`,
		);
		return 1;
	}
	console.log(`\nverify: PASSED: ${results.length}/${results.length} steps passed in ${totalSeconds}s${skippedNote}`);
	return 0;
}

const isMain = process.argv[1] !== undefined && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
if (isMain) process.exitCode = await main();
