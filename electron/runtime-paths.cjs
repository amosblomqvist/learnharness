"use strict";
/** Runtime path overrides for the Electron desktop shell.
 *
 * All relative path overrides MUST be resolved against the shell's working
 * directory before startServer() spawns the Next.js standalone server with
 * `cwd: path.dirname(serverEntry())`, otherwise the shell and child server
 * would interpret the same relative path against different directories. */
const fs = require("node:fs");
const path = require("node:path");

function resolveAuthFile({ env = process.env, userData, cwd = process.cwd() }) {
	return env.LH_AUTH_FILE ? path.resolve(cwd, env.LH_AUTH_FILE) : path.join(userData, "auth.json");
}

function resolveDataDir({ env = process.env, userData, cwd = process.cwd() }) {
	return env.LH_DATA_DIR ? path.resolve(cwd, env.LH_DATA_DIR) : path.join(userData, "data");
}

function resolveServerEntry({ env = process.env, appDir, resourcesPath, cwd = process.cwd(), existsSync = fs.existsSync }) {
	if (env.LH_SERVER_ENTRY) {
		const override = path.resolve(cwd, env.LH_SERVER_ENTRY);
		if (existsSync(override)) return override;
	}
	const local = path.join(appDir, ".next", "standalone", "server.js");
	if (existsSync(local)) return local;
	// extraResources ships the whole .next payload under server/standalone/
	// (copied from .next with an explicit filter — see electron-builder.yml).
	return path.join(resourcesPath, "server", "standalone", "server.js");
}

function resolveNodeBin({ env = process.env, execPath = process.execPath, cwd = process.cwd() }) {
	const override = env.NODE_BIN;
	if (!override) return execPath;
	// Bare command names (e.g. "node") must keep PATH lookup; relative paths
	// with a separator are resolved now before startServer() changes cwd.
	return /[\\/]/.test(override) ? path.resolve(cwd, override) : override;
}

module.exports = { resolveAuthFile, resolveDataDir, resolveServerEntry, resolveNodeBin };
