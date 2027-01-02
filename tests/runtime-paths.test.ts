import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { after, it } from "node:test";

const require = createRequire(import.meta.url);
const {
	resolveAuthFile,
	resolveDataDir,
	resolveServerEntry,
	resolveNodeBin,
} = require("../electron/runtime-paths.cjs");

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-runtime-paths-"));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

it("resolves default and overridden LH_DATA_DIR / LH_AUTH_FILE paths against the shell cwd", () => {
	const userData = path.join(scratch, "userData");
	const cwd = path.join(scratch, "launch-dir");

	assert.equal(resolveDataDir({ env: {}, userData, cwd }), path.join(userData, "data"));
	assert.equal(resolveAuthFile({ env: {}, userData, cwd }), path.join(userData, "auth.json"));

	// Empty overrides behave as unset.
	assert.equal(resolveDataDir({ env: { LH_DATA_DIR: "" }, userData, cwd }), path.join(userData, "data"));
	assert.equal(resolveAuthFile({ env: { LH_AUTH_FILE: "" }, userData, cwd }), path.join(userData, "auth.json"));

	// Absolute overrides stay absolute.
	const absData = path.join(scratch, "abs-data");
	const absAuth = path.join(scratch, "abs-auth.json");
	assert.equal(resolveDataDir({ env: { LH_DATA_DIR: absData }, userData, cwd }), absData);
	assert.equal(resolveAuthFile({ env: { LH_AUTH_FILE: absAuth }, userData, cwd }), absAuth);

	// Relative overrides are resolved to absolute paths so child server spawn
	// with cwd = path.dirname(serverEntry()) cannot diverge from Electron's cwd.
	const relData = resolveDataDir({ env: { LH_DATA_DIR: "./portable/data" }, userData, cwd });
	const relAuth = resolveAuthFile({ env: { LH_AUTH_FILE: "../shared/auth.json" }, userData, cwd });
	assert.equal(path.isAbsolute(relData), true);
	assert.equal(path.isAbsolute(relAuth), true);
	assert.equal(relData, path.resolve(cwd, "./portable/data"));
	assert.equal(relAuth, path.resolve(cwd, "../shared/auth.json"));
});

it("resolves LH_SERVER_ENTRY overrides (including relative paths) with local and packaged fallbacks", () => {
	const cwd = path.join(scratch, "cwd");
	const appDir = path.join(scratch, "app");
	const resourcesPath = path.join(scratch, "resources");

	const customServer = path.join(cwd, "custom", "server.js");
	fs.mkdirSync(path.dirname(customServer), { recursive: true });
	fs.writeFileSync(customServer, "");

	const localServer = path.join(appDir, ".next", "standalone", "server.js");
	fs.mkdirSync(path.dirname(localServer), { recursive: true });
	fs.writeFileSync(localServer, "");

	// Relative LH_SERVER_ENTRY resolves to an absolute path so startServer()
	// can use path.dirname(entry) as cwd and pass entry as the script arg.
	const resolvedOverride = resolveServerEntry({
		env: { LH_SERVER_ENTRY: "./custom/server.js" },
		appDir,
		resourcesPath,
		cwd,
	});
	assert.equal(path.isAbsolute(resolvedOverride), true);
	assert.equal(resolvedOverride, customServer);

	// Non-existent LH_SERVER_ENTRY falls back to local standalone server.
	assert.equal(
		resolveServerEntry({
			env: { LH_SERVER_ENTRY: "./custom/missing.js" },
			appDir,
			resourcesPath,
			cwd,
		}),
		localServer,
	);

	// When neither override nor local standalone exists, falls back to extraResources.
	assert.equal(
		resolveServerEntry({
			env: {},
			appDir: path.join(scratch, "no-local-build"),
			resourcesPath,
			cwd,
		}),
		path.join(resourcesPath, "server", "standalone", "server.js"),
	);
});

it("resolves NODE_BIN overrides while preserving bare PATH lookups", () => {
	const cwd = path.join(scratch, "cwd");
	const execPath = "/usr/bin/electron";

	assert.equal(resolveNodeBin({ env: {}, execPath, cwd }), execPath);
	assert.equal(resolveNodeBin({ env: { NODE_BIN: "" }, execPath, cwd }), execPath);

	// Bare command names stay unresolved so spawn() resolves them via PATH.
	assert.equal(resolveNodeBin({ env: { NODE_BIN: "node" }, execPath, cwd }), "node");

	// Absolute and relative paths with separators resolve to absolute paths.
	const absNode = path.join(scratch, "bin", "node");
	assert.equal(resolveNodeBin({ env: { NODE_BIN: absNode }, execPath, cwd }), absNode);

	const relNode = resolveNodeBin({ env: { NODE_BIN: "./bin/node" }, execPath, cwd });
	assert.equal(path.isAbsolute(relNode), true);
	assert.equal(relNode, path.resolve(cwd, "./bin/node"));
});
