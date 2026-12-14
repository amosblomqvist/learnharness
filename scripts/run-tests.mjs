#!/usr/bin/env node
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { normalizeConcurrency, oomMessage, parseMemoryMax, probeScope, stopScope, takeScopeResult, wrapCommand } from "./lib/test-memory-cap.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// 1. Data directory isolation: ensure tests never touch or pollute repository data/
const ownTemp = !process.env.LH_DATA_DIR;
const dataDir = process.env.LH_DATA_DIR || fs.mkdtempSync(path.join(os.tmpdir(), "lh-test-data-"));
process.env.LH_DATA_DIR = dataDir;
process.env.NODE_ENV = "test";

// 2. Ensure reasonable heap size for V8 workers (2GB per worker prevents delayed GC ballooning)
const existingNodeOptions = process.env.NODE_OPTIONS || "";
if (!existingNodeOptions.includes("--max-old-space-size")) {
	process.env.NODE_OPTIONS = `${existingNodeOptions} --max-old-space-size=2048`.trim();
}

// 3. Concurrency control: default to 2 workers to prevent CPU fan noise and keep RAM usage under ~3GB.
// Resolved once; exactly one --test-concurrency flag is forwarded, so the memory cap and the runner agree.
const { concurrency: effectiveConcurrency, args: rawArgs } = normalizeConcurrency(process.argv.slice(2), process.env.TEST_CONCURRENCY);

// 4. Test timeout: default to 30s to prevent hung tests from blocking indefinitely
const DEFAULT_TIMEOUT_MS = 30000;
const hasTimeoutArg = rawArgs.some((arg) => arg.startsWith("--test-timeout"));
const timeoutMs = process.env.TEST_TIMEOUT || DEFAULT_TIMEOUT_MS;

const forwardArgs = [`--test-concurrency=${effectiveConcurrency}`];
if (!hasTimeoutArg) {
	forwardArgs.push(`--test-timeout=${timeoutMs}`);
}

const fileArgs = [];
for (const arg of rawArgs) {
	if (arg.startsWith("-")) {
		forwardArgs.push(arg);
	} else {
		fileArgs.push(arg);
	}
}

if (fileArgs.length === 0) {
	const testDir = path.join(ROOT, "tests");
	const allTestFiles = fs
		.readdirSync(testDir)
		.filter((f) => f.endsWith(".test.ts") || f.endsWith(".test.tsx"))
		.sort()
		.map((f) => path.join("tests", f));
	forwardArgs.push(...allTestFiles);
} else {
	forwardArgs.push(...fileArgs);
}

// Run the CLI through node: `.bin/tsx` is a POSIX shim that fails with ENOENT on Windows.
const tsxCli = path.join(ROOT, "node_modules", "tsx", "dist", "cli.mjs");

let cleanedUp = !ownTemp;
function cleanup() {
	if (cleanedUp) return;
	cleanedUp = true;
	try {
		fs.rmSync(dataDir, { recursive: true, force: true });
	} catch {
		/* ignore cleanup failures on shutdown */
	}
}

process.on("exit", () => {
	cleanup();
});

// Keeps failing assert.* calls on DOM nodes from inspecting the whole document graph.
const domSafeAssert = pathToFileURL(path.join(ROOT, "tests", "support", "dom-safe-assert.ts")).href;

const nodeArgs = [tsxCli, "--import", domSafeAssert, "--test", ...forwardArgs];

// 5. Hard memory backstop (Linux): the V8 heap cap above does not cover off-heap allocations.
let command = process.execPath;
let commandArgs = nodeArgs;
const { cap: memoryCap, invalid: capInvalid } = parseMemoryMax(process.env.TEST_MEMORY_MAX, effectiveConcurrency);
let activeCap = null;
let scopeUnit = null;
if (process.platform === "linux" && memoryCap) {
	if (capInvalid) {
		console.error(`run-tests: ignoring invalid TEST_MEMORY_MAX=${process.env.TEST_MEMORY_MAX} (need at least 256M), using ${memoryCap}`);
	}
	if (probeScope(memoryCap)) {
		scopeUnit = `lh-tests-${process.pid}`;
		({ command, args: commandArgs } = wrapCommand(memoryCap, process.execPath, nodeArgs, scopeUnit));
		activeCap = memoryCap;
	} else {
		console.error("run-tests: systemd user scope unavailable, running without a memory cap");
	}
}

const child = spawn(command, commandArgs, {
	cwd: ROOT,
	stdio: "inherit",
	env: process.env,
});

// Stop the whole scope (or the bare child) on SIGINT/SIGTERM, then exit once it is gone.
let pendingSignal = null;
let killTimer = null;
function forward(signal) {
	if (pendingSignal) return;
	pendingSignal = signal;
	if (scopeUnit) stopScope(scopeUnit);
	else child.kill(signal);
	killTimer = setTimeout(() => child.kill("SIGKILL"), 5000);
	killTimer.unref();
}
process.on("SIGINT", () => forward("SIGINT"));
process.on("SIGTERM", () => forward("SIGTERM"));

child.on("exit", (code, signal) => {
	if (killTimer) clearTimeout(killTimer);
	const failed = Boolean(signal) || (code ?? 0) !== 0;
	const scopeResult = scopeUnit ? takeScopeResult(scopeUnit) : null;
	cleanup();
	if (pendingSignal) process.exit(128 + (os.constants.signals[pendingSignal] ?? 1));
	// Only the cgroup OOM killer counts; a plain SIGKILL or exit 137 is not a memory-cap kill.
	if (activeCap && failed && scopeResult === "oom-kill") {
		console.error(oomMessage(activeCap, effectiveConcurrency));
		process.exit(137);
	}
	if (signal) {
		process.exit(128 + (os.constants.signals[signal] ?? 1));
	}
	process.exit(code ?? 0);
});
