/**
 * Wave E stage 3 (owner 2026-10-10): demos run in the app's own Chromium
 * via a --browser-service helper (main.cjs boots a hidden window with a CDP
 * port), system Chrome as fallback. These pin the pure halves of that
 * chain: the handshake line parser and the spawn-env sanitizer. The live
 * chain (spawn → connect → pages() → run) is exercised on dev machines,
 * not in the suite.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { describe, it } from "node:test";
import { browserServiceSpawnArgs, browserServiceSpawnEnv, parseBrowserServiceLine } from "../src/agent/subagents/headless.ts";

describe("browser-service helper (pure halves)", () => {
	it("parses the handshake line into a port", () => {
		assert.equal(parseBrowserServiceLine("BROWSER_SERVICE_CDP 54321"), 54321);
	});

	it("rejects non-handshake lines", () => {
		assert.equal(parseBrowserServiceLine("DevTools listening on ws://127.0.0.1:57983/devtools/browser/x"), null);
		assert.equal(parseBrowserServiceLine(""), null);
		assert.equal(parseBrowserServiceLine("BROWSER_SERVICE_CDP 0"), null);
		assert.equal(parseBrowserServiceLine("BROWSER_SERVICE_CDP 99999"), null);
	});

	it("spawn env strips ELECTRON_RUN_AS_NODE — the helper must be a full app", () => {
		const env = browserServiceSpawnEnv({
			ELECTRON_RUN_AS_NODE: "1",
			LH_DEV_URL: "http://localhost:3000",
			PATH: "/usr/bin",
		});
		assert.equal("ELECTRON_RUN_AS_NODE" in env, false);
		assert.equal("LH_DEV_URL" in env, false);
		assert.equal(env.PATH, "/usr/bin");
	});

	it("spawn env never mutates the caller's env object", () => {
		const original = { ELECTRON_RUN_AS_NODE: "1", KEEP: "yes" };
		browserServiceSpawnEnv(original);
		assert.equal(original.ELECTRON_RUN_AS_NODE, "1");
		assert.equal(original.KEEP, "yes");
	});

	it("spawn args always include the isolated --user-data-dir profile for packaged and dev modes", () => {
		const profileDir = path.join("/tmp", "lh-browser-service-abc123");
		assert.deepEqual(browserServiceSpawnArgs(profileDir, true), ["--browser-service", `--user-data-dir=${profileDir}`]);
		const devArgs = browserServiceSpawnArgs(profileDir, false);
		assert.equal(devArgs.length, 3);
		assert.equal(devArgs[1], "--browser-service");
		assert.equal(devArgs[2], `--user-data-dir=${profileDir}`);
		assert.ok(path.isAbsolute(devArgs[0]!), "dev mode prefixes the repo root path");
	});

	it("smoke-demo-runtime uses production browserServiceSpawnArgs and browserServiceSpawnEnv instead of manual --user-data-dir", () => {
		const smokeSource = readFileSync(new URL("../scripts/smoke-demo-runtime.mjs", import.meta.url), "utf8");
		assert.doesNotMatch(smokeSource, /--user-data-dir=\$\{path\.join\(home, "browser-profile"\)\}/);
		assert.match(smokeSource, /\bbrowserServiceSpawnArgs\b/);
		assert.match(smokeSource, /\bbrowserServiceSpawnEnv\b/);
	});
});
