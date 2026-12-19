/** Execute the real helper entry with fake Electron; no display or user profile. */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import * as os from "node:os";
import path, { dirname } from "node:path";
import { Readable } from "node:stream";
import { describe, it } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { stopBrowserService } from "../scripts/smoke-demo-runtime.mjs";

const mainFile = fileURLToPath(new URL("../electron/main.cjs", import.meta.url));
const mainSource = readFileSync(mainFile, "utf8");
const requireMain = createRequire(mainFile);

function helperFixture(
	connected = true,
	channel = true,
	options: { argv?: string[]; failReadiness?: Error } = {},
) {
	let allowAppReady!: () => void;
	const appReady = new Promise<void>((resolve) => { allowAppReady = resolve; });
	let allowReadiness!: () => void;
	const readiness = new Promise<void>((resolve) => { allowReadiness = resolve; });
	const state = {
		quits: 0, exits: [] as number[], windows: 0, readinessCalls: 0, stdinReads: 0,
		signal: undefined as AbortSignal | undefined,
		switches: [] as [string, string | undefined][],
		userDataPaths: [] as string[],
		createdTempDirs: [] as string[],
		whenReadyCalled: false,
		setPathBeforeReady: [] as boolean[],
		switchBeforeReady: [] as [string, boolean][],
	};
	const logs: string[] = [];
	const errors: string[] = [];
	// Match Electron 44's Windows override, not a native pipe.
	const stdin = new Readable({ read() {} });
	stdin.push(null);
	const process = Object.assign(new EventEmitter(), {
		platform: "win32", argv: options.argv ?? ["electron", "--browser-service"], env: {},
		connected, channel: channel ? {} : undefined,
	});
	Object.defineProperty(process, "stdin", { get() { state.stdinReads++; return stdin; } });
	const app = Object.assign(new EventEmitter(), {
		setName() {},
		setPath(name: string, value: string) {
			if (name === "userData") {
				state.userDataPaths.push(value);
				state.setPathBeforeReady.push(!state.whenReadyCalled);
			}
		},
		commandLine: {
			appendSwitch(name: string, value?: string) {
				state.switches.push([name, value]);
				state.switchBeforeReady.push([name, !state.whenReadyCalled]);
			},
		},
		whenReady: () => { state.whenReadyCalled = true; return appReady; },
		quit() { state.quits++; }, exit(code: number) { state.exits.push(code); },
	});
	class FakeWindow {
		constructor() { state.windows++; }
		async loadURL(url: string) { assert.equal(url, "about:blank"); }
	}
	const net = {
		createServer: () => Object.assign(new EventEmitter(), {
			listen(_port: number, _host: string, callback: () => void) { callback(); },
			address: () => ({ port: 54321 }), close(callback: () => void) { callback(); },
		}),
	};
	const fsProxy = {
		...fs,
		mkdtempSync(prefix: string) {
			const dir = fs.mkdtempSync(prefix);
			state.createdTempDirs.push(dir);
			return dir;
		},
	};
	const waitForBrowserService = (_port: number, { signal }: { signal: AbortSignal }) => {
		state.readinessCalls++;
		state.signal = signal;
		if (options.failReadiness) return Promise.reject(options.failReadiness);
		return new Promise<void>((resolve, reject) => {
			if (signal.aborted) return reject(signal.reason);
			signal.addEventListener("abort", () => reject(signal.reason), { once: true });
			readiness.then(resolve);
		});
	};
	runInNewContext(mainSource, {
		require: (id: string) => id === "electron" ? { app, BrowserWindow: FakeWindow }
			: id === "node:net" ? net
			: id === "node:fs" ? fsProxy
			: id === "./browser-service-readiness.cjs" ? { waitForBrowserService }
			: requireMain(id),
		process, __dirname: dirname(mainFile), AbortController,
		console: { log: (line: string) => logs.push(line), error: (...parts: unknown[]) => errors.push(parts.join(" ")) },
	}, { filename: mainFile });
	return {
		state, logs, errors, stdin, process, app, allowAppReady, allowReadiness,
		disconnect() { process.connected = false; process.emit("disconnect"); },
		cleanupTempDirs() {
			for (const dir of state.createdTempDirs) {
				try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
			}
		},
	};
}

describe("browser-service IPC-owned lifetime", () => {
	it("ignores synthetic Windows stdin EOF while IPC remains connected", async () => {
		const helper = helperFixture();
		try {
			helper.stdin.resume();
			await turn();
			assert.equal(helper.stdin.readableEnded, true);
			assert.equal(helper.state.stdinReads, 0);
			assert.equal(helper.state.quits, 0);
			helper.allowAppReady();
			await turn();
			assert.equal(helper.state.readinessCalls, 1);
			assert.equal(helper.state.signal?.aborted, false);
			helper.allowReadiness();
			await turn();
			assert.deepEqual(helper.logs, ["BROWSER_SERVICE_CDP 54321"]);
			assert.deepEqual(helper.state.exits, []);
			helper.disconnect();
			assert.equal(helper.state.quits, 1);
		} finally { helper.cleanupTempDirs(); }
	});

	it("disconnect during readiness aborts it, quits once, and never announces", async () => {
		const helper = helperFixture();
		try {
			helper.allowAppReady();
			await turn();
			assert.equal(helper.state.readinessCalls, 1);
			helper.disconnect();
			helper.disconnect();
			await turn();
			assert.equal(helper.state.signal?.aborted, true);
			assert.equal(helper.state.quits, 1);
			assert.deepEqual(helper.logs, []);
			assert.deepEqual(helper.errors, []);
			assert.deepEqual(helper.state.exits, []);
			assert.equal(helper.state.stdinReads, 0);
		} finally { helper.cleanupTempDirs(); }
	});

	it("owns disconnect before app.whenReady resolves", async () => {
		const helper = helperFixture();
		try {
			helper.disconnect();
			await turn();
			assert.equal(helper.state.quits, 1);
			assert.equal(helper.state.windows, 0);
			assert.deepEqual(helper.logs, []);
		} finally { helper.cleanupTempDirs(); }
	});

	it("fails closed without both a connected IPC channel and connection state, creating zero temp dirs", async () => {
		for (const [connected, channel] of [[false, false], [true, false], [false, true]]) {
			const helper = helperFixture(connected, channel);
			try {
				await turn();
				assert.deepEqual(helper.state.exits, [1]);
				assert.match(helper.errors.join("\n"), /requires connected parent IPC/);
				assert.equal(helper.state.windows, 0);
				assert.equal(helper.state.readinessCalls, 0);
				assert.equal(helper.state.stdinReads, 0);
				assert.equal(helper.process.listenerCount("disconnect"), 0);
				assert.equal(helper.state.createdTempDirs.length, 0, "must not create a fallback profile before the IPC gate");
				assert.equal(helper.process.listenerCount("exit"), 0);
				assert.equal(helper.app.listenerCount("will-quit"), 0);
			} finally { helper.cleanupTempDirs(); }
		}
	});

	it("creates an isolated fallback profile after the IPC gate, keeps it alive after handshake, and cleans it on will-quit/exit", async () => {
		const helper = helperFixture();
		try {
			helper.allowAppReady();
			await turn();
			helper.allowReadiness();
			await turn();
			assert.deepEqual(helper.logs, ["BROWSER_SERVICE_CDP 54321"]);
			assert.equal(helper.state.createdTempDirs.length, 1);
			const dir = helper.state.createdTempDirs[0]!;
			assert.ok(path.resolve(dir).startsWith(path.resolve(os.tmpdir())));
			assert.ok(path.basename(dir).startsWith("lh-bs-"));
			assert.deepEqual(helper.state.userDataPaths, [dir]);
			assert.deepEqual(helper.state.setPathBeforeReady, [true]);
			assert.ok(
				helper.state.switches.some(([k, v]) => k === "user-data-dir" && v === dir),
				"must pass fallback profile dir via app.commandLine.appendSwitch",
			);
			assert.ok(
				helper.state.switchBeforeReady.some(([k, before]) => k === "user-data-dir" && before === true),
				"user-data-dir switch must land before app.whenReady()",
			);
			// Critical: startup IIFE has returned, Chromium is still live — dir MUST stay alive!
			assert.equal(fs.existsSync(dir), true, "fallback profile dir must remain alive after startup handshake");
			helper.app.emit("will-quit");
			assert.equal(fs.existsSync(dir), false, "will-quit must clean up fallback profile dir");
		} finally { helper.cleanupTempDirs(); }
	});

	it("does not create a fallback profile when --user-data-dir= is already supplied on argv", async () => {
		const explicitDir = path.join(os.tmpdir(), "lh-explicit-profile-test");
		const helper = helperFixture(true, true, { argv: ["electron", "--browser-service", `--user-data-dir=${explicitDir}`] });
		try {
			helper.allowAppReady();
			await turn();
			helper.allowReadiness();
			await turn();
			assert.deepEqual(helper.logs, ["BROWSER_SERVICE_CDP 54321"]);
			assert.equal(helper.state.createdTempDirs.length, 0);
			assert.deepEqual(helper.state.userDataPaths, []);
			assert.equal(helper.state.switches.some(([k]) => k === "user-data-dir"), false);
		} finally { helper.cleanupTempDirs(); }
	});

	it("cleans up the fallback profile in catch when startup readiness fails", async () => {
		const helper = helperFixture(true, true, { failReadiness: new Error("readiness boom") });
		try {
			helper.allowAppReady();
			await turn();
			await turn();
			assert.deepEqual(helper.state.exits, [1]);
			assert.equal(helper.state.createdTempDirs.length, 1);
			assert.equal(fs.existsSync(helper.state.createdTempDirs[0]!), false, "catch branch must clean fallback dir before app.exit(1)");
		} finally { helper.cleanupTempDirs(); }
	});

	it("falls back to process exit cleanup when will-quit is skipped", async () => {
		const helper = helperFixture();
		try {
			helper.allowAppReady();
			await turn();
			helper.allowReadiness();
			await turn();
			const dir = helper.state.createdTempDirs[0]!;
			assert.equal(fs.existsSync(dir), true);
			helper.process.emit("exit", 0);
			assert.equal(fs.existsSync(dir), false, "process.once('exit') must clean up fallback dir when will-quit does not fire");
		} finally { helper.cleanupTempDirs(); }
	});
});

describe("browser-service probe cleanup", () => {
	it("requests IPC disconnect and accepts actual exit without a close event", async () => {
		const helper = Object.assign(new EventEmitter(), {
			pid: 123, connected: true, exitCode: null as number | null, signalCode: null,
			disconnect() {
				helper.connected = false;
				queueMicrotask(() => { helper.exitCode = 0; helper.emit("exit", 0, null); });
			},
		});
		assert.deepEqual(await stopBrowserService(helper), { code: 0, signal: null, requested: true });
		assert.equal(helper.listenerCount("exit"), 0);
		assert.equal(helper.listenerCount("error"), 0);
	});

	it("does not label an already-exited helper as parent-requested shutdown", async () => {
		const helper = { pid: 123, connected: false, exitCode: 0, signalCode: null,
			disconnect() { assert.fail("must not request shutdown after early exit"); } };
		assert.deepEqual(await stopBrowserService(helper), { code: 0, signal: null, requested: false });
	});
});
