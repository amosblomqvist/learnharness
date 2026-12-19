/** The REAL main-process log() and uncaughtException handler against a stdout
 *  pipe whose reader has gone (#1512): a child Node runs electron/main.cjs with
 *  fake Electron and its real process, console and stdout. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";

const mainFile = fileURLToPath(new URL("../electron/main.cjs", import.meta.url));

// Loads main.cjs as the desktop-dev-startup fixture does (no single-instance
// lock, so main() never runs), then logs twice in separate ticks: the second
// failed write is the one Node reports as an unhandled 'error' event.
const child = String.raw`
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");
const { runInNewContext } = require("node:vm");
const [mainFile, userData] = process.argv.slice(1);
const app = Object.assign(new EventEmitter(), {
	setName() {}, getPath: () => userData, setPath() {}, requestSingleInstanceLock: () => false, quit() {},
});
const context = {
	require: (id) => id === "electron" ? { app } : createRequire(mainFile)(id),
	process, console, __dirname: path.dirname(mainFile), AbortController, URL,
};
runInNewContext(fs.readFileSync(mainFile, "utf8"), context, { filename: mainFile });
context.log("first line");
setTimeout(() => context.log("second line"), 20);
setTimeout(() => process.exit(0), 200);
`;

it("keeps logging to main.log, without an uncaught EPIPE loop, after stdout's reader exits", async () => {
	const userData = mkdtempSync(path.join(tmpdir(), "lh-main-log-"));
	try {
		const proc = spawn(process.execPath, ["-e", child, mainFile, userData], { stdio: ["ignore", "pipe", "pipe"] });
		proc.stdout.destroy(); // the launcher that owned stdout is gone
		let stderr = "";
		proc.stderr.on("data", (chunk) => { stderr += chunk; });
		// The loop can starve the child's exit timer, so bound the wait.
		const killer = setTimeout(() => proc.kill("SIGKILL"), 3000);
		const [code, signal] = await new Promise<[number | null, string | null]>((resolve) => proc.once("exit", (c, s) => resolve([c, s])));
		clearTimeout(killer);
		const lines = readFileSync(path.join(userData, "logs", "main.log"), "utf8").split("\n").filter(Boolean);
		assert.equal(lines.filter((line) => line.includes("uncaught:")).length, 0, `uncaught errors were logged:\n${lines.slice(0, 3).join("\n")}`);
		assert.deepEqual(lines.map((line) => line.replace(/^\[[^\]]+\] /, "")), ["first line", "second line"]);
		assert.deepEqual([code, signal], [0, null], stderr);
	} finally {
		rmSync(userData, { recursive: true, force: true });
	}
});
