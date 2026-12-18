import assert from "node:assert/strict";
import * as fs from "node:fs";
import { describe, it } from "node:test";
import { createLocalTranscriber } from "../src/server/local-stt/runtime.ts";
import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";

describe("desktop background processes on Windows", () => {
	it("local-stt runtime passes windowsHide: true to fork", async () => {
		let seenOpts: Record<string, unknown> | undefined;
		class StubChild extends EventEmitter {
			send(msg: { id: number }, done: (err: Error | null) => void) {
				done(null);
				queueMicrotask(() => this.emit("message", { id: msg.id, text: "ok" }));
			}
			kill() {
				queueMicrotask(() => {
					this.emit("exit", 0, null);
					this.emit("close", 0, null);
				});
				return true;
			}
		}
		const transcriber = createLocalTranscriber({
			forkImpl(_path, _args, opts) {
				seenOpts = opts as Record<string, unknown>;
				return new StubChild() as unknown as ChildProcess;
			},
		});
		const text = await transcriber.transcribe("model", new Uint8Array([0, 1]), new AbortController().signal);
		assert.equal(text, "ok");
		assert.equal(seenOpts?.windowsHide, true, "local-stt fork must set windowsHide: true");
		await transcriber.stop();
	});

	it("electron/main.cjs startServer, headless.ts browserServiceProc, and session-query runtime set windowsHide: true", () => {
		const mainSrc = fs.readFileSync(new URL("../electron/main.cjs", import.meta.url), "utf8");
		const startServerBlock = mainSrc.slice(mainSrc.indexOf("function startServer"), mainSrc.indexOf("serverProcess = child;"));
		assert.match(startServerBlock, /windowsHide:\s*true/, "electron/main.cjs startServer spawn must include windowsHide: true");

		const headlessSrc = fs.readFileSync(new URL("../src/agent/subagents/headless.ts", import.meta.url), "utf8");
		const browserSpawnBlock = headlessSrc.slice(
			headlessSrc.indexOf("proc = spawn("),
			headlessSrc.indexOf("browserServiceProc = proc;"),
		);
		assert.match(browserSpawnBlock, /windowsHide:\s*true/, "headless.ts browserServiceProc spawn must include windowsHide: true");

		const sessionQuerySrc = fs.readFileSync(new URL("../src/server/session-query/runtime.ts", import.meta.url), "utf8");
		const sessionQueryForkBlock = sessionQuerySrc.slice(
			sessionQuerySrc.indexOf("const child = fork("),
			sessionQuerySrc.indexOf("let pending:"),
		);
		assert.match(sessionQueryForkBlock, /windowsHide:\s*true/, "session-query/runtime.ts fork must include windowsHide: true");
	});
});
