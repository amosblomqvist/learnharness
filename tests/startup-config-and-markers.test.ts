import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import nextConfig from "../next.config.ts";
import { MAX_IMPORT_BODY_BYTES } from "../lib/notes-import-limits.ts";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-startup-markers-"));
process.env.LH_DATA_DIR = TMP_DATA;
process.env.LH_AUTH_FILE = path.join(TMP_DATA, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

describe("S1: Next.js config disables eager route preloading", () => {
	it("sets experimental.preloadEntriesOnStart to false while preserving proxyClientMaxBodySize", () => {
		assert.equal(nextConfig.experimental?.preloadEntriesOnStart, false);
		assert.equal(nextConfig.experimental?.proxyClientMaxBodySize, MAX_IMPORT_BODY_BYTES);
	});
});

describe("S5: lightweight startup timing markers", () => {
	it("instrumentation.register emits relative +Xms markers when NEXT_RUNTIME=nodejs and NODE_ENV!=test, and stays quiet in test", async (t) => {
		const { register } = await import("../instrumentation.ts");
		const origRuntime = process.env.NEXT_RUNTIME;
		const origNodeEnv = process.env.NODE_ENV;
		const logged: string[] = [];
		t.mock.method(console, "log", (...args: unknown[]) => {
			logged.push(args.map(String).join(" "));
		});
		t.after(() => {
			if (origRuntime === undefined) delete process.env.NEXT_RUNTIME;
			else process.env.NEXT_RUNTIME = origRuntime;
			if (origNodeEnv === undefined) delete (process.env as Record<string, string | undefined>).NODE_ENV;
			else (process.env as Record<string, string | undefined>).NODE_ENV = origNodeEnv;
		});

		// Under NODE_ENV=test, zero startup markers are emitted.
		process.env.NEXT_RUNTIME = "nodejs";
		(process.env as Record<string, string | undefined>).NODE_ENV = "test";
		await register();
		assert.equal(logged.filter((line) => line.startsWith("[startup]")).length, 0);

		// Under NODE_ENV=production, all 4 instrumentation markers emit with relative +Xms only.
		logged.length = 0;
		(process.env as Record<string, string | undefined>).NODE_ENV = "production";
		await register();
		const startupLines = logged.filter((line) => line.startsWith("[startup]"));
		const expectedLabels = [
			"instrumentation start",
			"model-catalog ready",
			"plugins ready",
			"instrumentation done",
		];
		assert.equal(startupLines.length, expectedLabels.length, `expected 4 startup markers, got: ${JSON.stringify(startupLines)}`);
		for (let i = 0; i < expectedLabels.length; i++) {
			assert.match(
				startupLines[i]!,
				new RegExp(`^\\[startup\\] ${expectedLabels[i]} \\(\\+\\d+ms\\)$`),
				`marker ${i} must use static label + relative +Xms with zero paths or URLs`,
			);
		}
	});

	it("electron/main.cjs logs abort-safe relative +Xms startup markers for all readiness stages", () => {
		const source = fs.readFileSync(path.resolve("electron/main.cjs"), "utf8");
		for (const marker of [
			"startup: server spawned (+",
			"startup: first HTTP ready (+",
			"startup: subscriptions ready (+",
			"startup: server ready (+",
			"startup: renderer loaded (+",
		]) {
			assert.ok(source.includes(marker), `electron/main.cjs must log "${marker}"`);
		}
		// Readiness markers must guard against aborted startup.
		assert.match(source, /if\s*\(!startup\.signal\.aborted\)\s*log\(`startup: first HTTP ready/);
		assert.match(source, /if\s*\(!startup\.signal\.aborted\)\s*log\(`startup: subscriptions ready/);
	});
});
