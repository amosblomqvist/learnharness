/** The REAL main-process log() and uncaughtException handler against a stdout
 *  pipe whose reader has gone (#1512): a child Node runs electron/main.cjs with
 *  fake Electron and its real process, console and stdout. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

const mainFile = fileURLToPath(new URL("../electron/main.cjs", import.meta.url));

// The fake app declines the single-instance lock, so main() never starts.
// errorMonitor observes a real stream error without handling it for log().
const child = String.raw`
const { EventEmitter, errorMonitor } = require("node:events");
const fs = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");
const { runInNewContext } = require("node:vm");
const [mainFile, userData] = process.argv.slice(1);
const app = Object.assign(new EventEmitter(), {
	setName() {}, getPath: () => userData, setPath() {}, requestSingleInstanceLock: () => false, quit() {},
	// The i18n wave pins --lang at startup (main.cjs app.commandLine.appendSwitch);
	// the sandbox stub needs the surface or the boot line throws before the lock.
	commandLine: { appendSwitch() {} },
});
let mirrors = 0;
const requireMain = createRequire(mainFile);
const context = {
	require: (id) => id === "electron" ? { app } : requireMain(id),
	process, console: { log(line) { mirrors++; console.log(line); } },
	__dirname: path.dirname(mainFile), AbortController, URL,
};
runInNewContext(fs.readFileSync(mainFile, "utf8"), context, { filename: mainFile });
process.stdout.once(errorMonitor, (error) => {
	setImmediate(() => {
		context.log("second line");
		process.stderr.write(error.code + "; mirrors: " + mirrors + "\n", () => process.disconnect());
	});
});
process.once("message", () => context.log("first line"));
`;

it("keeps logging to main.log, without an uncaught EPIPE loop, after stdout's reader exits", async () => {
	const userData = mkdtempSync(path.join(tmpdir(), "lh-main-log-"));
	try {
		const proc = spawn(process.execPath, ["-e", child, mainFile, userData], { stdio: ["ignore", "pipe", "pipe", "ipc"] });
		const done = once(proc, "close");
		// A broken implementation can starve the child's event loop.
		const killer = setTimeout(() => proc.kill("SIGKILL"), 5000);
		try {
			const { stdout, stderr: stderrPipe } = proc;
			assert.ok(stdout && stderrPipe, "logging child needs piped stdout and stderr");
			let stderr = "";
			let sendError: Error | null = null;
			stderrPipe.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
			// Start writing only once the parent's read handle is closed.
			stdout.once("close", () => {
				if (proc.connected) proc.send("write", (error) => {
					if (!error) return;
					sendError = error;
					proc.kill("SIGKILL");
				});
			});
			stdout.destroy();
			const outcome = await done;
			assert.ifError(sendError);
			assert.deepEqual(outcome, [0, null], stderr || "logging child did not exit cleanly");
			assert.equal(stderr, "EPIPE; mirrors: 1\n", "the first write failed and no second mirror was attempted");
			const lines = readFileSync(path.join(userData, "logs", "main.log"), "utf8").trimEnd().split("\n");
			assert.deepEqual(lines.map((line) => line.replace(/^\[[^\]]+\] /, "")), ["first line", "second line"]);
		} finally {
			clearTimeout(killer);
			if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL");
			await done.catch(() => {}); // Also own cleanup if pipe setup failed.
		}
	} finally {
		rmSync(userData, { recursive: true, force: true });
	}
});

it("keeps the healthy mirror and records unexpected stdout and unrelated uncaught errors", () => {
	const stdout = new EventEmitter();
	const runtime = Object.assign(new EventEmitter(), { argv: [], env: {} });
	let stdoutReads = 0;
	Object.defineProperty(runtime, "stdout", { get() { stdoutReads++; return stdout; } });
	const file: string[] = [], mirrored: string[] = [];
	const requireMain = createRequire(mainFile);
	const app = { setName() {}, getPath: () => "/fixture", requestSingleInstanceLock: () => false, quit() {}, commandLine: { appendSwitch() {} } };
	const context = {
		require: (id: string) => id === "electron" ? { app } : id === "node:fs"
			? { mkdirSync() {}, appendFileSync: (_: string, line: string) => file.push(line) }
			: requireMain(id),
		process: runtime, console: { log: (line: string) => mirrored.push(line) }, __dirname: path.dirname(mainFile),
	};
	runInNewContext(readFileSync(mainFile, "utf8"), context, { filename: mainFile });
	assert.equal(stdoutReads, 0, "loading the shell does not touch stdout before the logger is used");
	const log = runInNewContext("log", context) as (line: string) => void;
	log("healthy mirror");
	stdout.emit("error", Object.assign(new Error("stdout storage full"), { code: "ENOSPC" }));
	stdout.emit("error", Object.assign(new Error("stdout reader gone"), { code: "EPIPE" }));
	runtime.emit("uncaughtException", Object.assign(new Error("a different pipe broke"), { code: "EPIPE" }));
	log("file only");
	assert.deepEqual(mirrored.map((line) => line.replace(/^\[lh [^\]]+\] /, "")), ["healthy mirror"]);
	assert.deepEqual(file.map((line) => line.slice(line.indexOf("] ") + 2).split("\n", 1)[0]), [
		"healthy mirror",
		"stdout failed: Error: stdout storage full",
		"uncaught: Error: a different pipe broke",
		"file only",
	]);
});
