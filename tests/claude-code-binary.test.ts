/**
 * Claude Code binary lookup (src/agent/claude-code/binary.ts).
 *
 * The packaged desktop app often starts with a minimal PATH, so lookup falls
 * back to the standard install locations. A fake isExecutable set stands in
 * for the filesystem.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { resolveClaudeBinary } from "../src/agent/claude-code/binary.ts";

const HOME = "/home/u";

function resolveWith(executables: string[], env: Record<string, string> = {}, platform: NodeJS.Platform = "linux", homeDir = HOME) {
	const found = new Set(executables);
	return resolveClaudeBinary({ env, platform, homeDir, isExecutable: (p) => found.has(p) });
}

test("prefers PATH hit", () => {
	const binary = resolveWith(["/usr/bin/claude", `${HOME}/.local/bin/claude`], { PATH: "/opt/x:/usr/bin" });
	assert.equal(binary, "/usr/bin/claude");
});

test("falls back to ~/.local/bin when PATH misses", () => {
	const binary = resolveWith([`${HOME}/.local/bin/claude`, "/usr/local/bin/claude"], { PATH: "/usr/bin" });
	assert.equal(binary, `${HOME}/.local/bin/claude`);
});

test("checks ~/.claude/local, npm global bin, /opt/homebrew/bin, /usr/local/bin in that order", () => {
	const all = [`${HOME}/.claude/local/claude`, `${HOME}/.npm-global/bin/claude`, "/opt/homebrew/bin/claude", "/usr/local/bin/claude"];
	for (let i = 0; i < all.length; i++) {
		assert.equal(resolveWith(all.slice(i), { PATH: "" }), all[i]);
	}
});

test("checks Nix profile dirs after the other known dirs, in per-user, ~/.nix-profile, system order", () => {
	const all = ["/usr/local/bin/claude", "/etc/profiles/per-user/u/bin/claude", `${HOME}/.nix-profile/bin/claude`, "/run/current-system/sw/bin/claude"];
	for (let i = 0; i < all.length; i++) {
		assert.equal(resolveWith(all.slice(i), { PATH: "", USER: "u" }), all[i]);
	}
});

test("skips the per-user Nix profile when USER is unset", () => {
	assert.equal(resolveWith(["/etc/profiles/per-user/u/bin/claude"], { PATH: "" }), null);
});

test("npm global bin follows npm_config_prefix when set", () => {
	const binary = resolveWith(["/opt/npm/bin/claude", `${HOME}/.npm-global/bin/claude`], { npm_config_prefix: "/opt/npm" });
	assert.equal(binary, "/opt/npm/bin/claude");
});

test("windows finds native claude.exe and does not advertise unsupported .cmd-only installs", () => {
	const winHome = "C:\\Users\\u";
	const env = { PATH: "C:\\tools;C:\\bin", APPDATA: `${winHome}\\AppData\\Roaming` };
	assert.equal(resolveWith(["C:\\bin\\claude.cmd"], env, "win32", winHome), null);
	assert.equal(resolveWith(["C:\\bin\\claude.exe"], env, "win32", winHome), "C:\\bin\\claude.exe");
	assert.equal(resolveWith([`${winHome}\\.local\\bin\\claude.exe`], env, "win32", winHome), `${winHome}\\.local\\bin\\claude.exe`);
	assert.equal(
		resolveWith([`${winHome}\\AppData\\Roaming\\npm\\claude.cmd`], env, "win32", winHome),
		null,
	);
	assert.equal(resolveWith(["C:\\bin\\claude"], env, "win32", winHome), null);
});

test("windows finds the native claude.exe inside a global npm install, behind its .cmd shim", () => {
	const winHome = "C:\\Users\\u";
	const npmPrefix = `${winHome}\\AppData\\Roaming\\npm`;
	const packaged = `${npmPrefix}\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe`;
	const env = { PATH: "C:\\bin", APPDATA: `${winHome}\\AppData\\Roaming` };
	assert.equal(resolveWith([`${npmPrefix}\\claude.cmd`, packaged], env, "win32", winHome), packaged);
	assert.equal(resolveWith([packaged], { PATH: env.PATH }, "win32", winHome), packaged);
	// A custom npm prefix moves the package with it.
	const custom = "D:\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe";
	assert.equal(resolveWith([packaged, custom], { ...env, npm_config_prefix: "D:\\npm" }, "win32", winHome), custom);
	// A claude.exe directly on PATH or in an existing known dir still wins.
	assert.equal(resolveWith([packaged, "C:\\bin\\claude.exe"], env, "win32", winHome), "C:\\bin\\claude.exe");
	assert.equal(resolveWith([packaged, `${winHome}\\.local\\bin\\claude.exe`], env, "win32", winHome), `${winHome}\\.local\\bin\\claude.exe`);
	assert.equal(resolveWith([packaged, `${npmPrefix}\\claude.exe`], env, "win32", winHome), `${npmPrefix}\\claude.exe`);
});

test("windows prefers claude.exe anywhere over claude.cmd, which Node cannot spawn without a shell", () => {
	const winHome = "C:\\Users\\u";
	const env = { PATH: "C:\\bin", APPDATA: `${winHome}\\AppData\\Roaming` };
	const executables = ["C:\\bin\\claude.cmd", `${winHome}\\.local\\bin\\claude.exe`];
	assert.equal(resolveWith(executables, env, "win32", winHome), `${winHome}\\.local\\bin\\claude.exe`);
});

test("windows finds the native claude.exe inside an npm global install next to the .cmd shim", () => {
	const winHome = "C:\\Users\\u";
	const pkgExe = (prefix: string) => `${prefix}\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe`;
	const env = { PATH: "C:\\tools;C:\\nvm4w\\nodejs", APPDATA: `${winHome}\\AppData\\Roaming` };
	// nvm-windows prefix on PATH
	assert.equal(resolveWith(["C:\\nvm4w\\nodejs\\claude.cmd", pkgExe("C:\\nvm4w\\nodejs")], env, "win32", winHome), pkgExe("C:\\nvm4w\\nodejs"));
	// default npm prefix under APPDATA, not on PATH
	assert.equal(resolveWith([pkgExe(`${winHome}\\AppData\\Roaming\\npm`)], { PATH: "" }, "win32", winHome), pkgExe(`${winHome}\\AppData\\Roaming\\npm`));
	// npm_config_prefix override
	assert.equal(resolveWith([pkgExe("D:\\npm")], { PATH: "", npm_config_prefix: "D:\\npm" }, "win32", winHome), pkgExe("D:\\npm"));
});

test("windows prefers a directly installed claude.exe anywhere over an npm package exe", () => {
	const winHome = "C:\\Users\\u";
	const env = { PATH: "C:\\nvm4w\\nodejs", APPDATA: `${winHome}\\AppData\\Roaming` };
	const pkg = "C:\\nvm4w\\nodejs\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe";
	assert.equal(resolveWith([pkg, `${winHome}\\.local\\bin\\claude.exe`], env, "win32", winHome), `${winHome}\\.local\\bin\\claude.exe`);
});

test("posix lookup does not probe npm package internals", () => {
	assert.equal(resolveWith(["/usr/bin/node_modules/@anthropic-ai/claude-code/bin/claude"], { PATH: "/usr/bin" }), null);
});

test("relative Windows PATH entries are fixed to an absolute discovery identity", () => {
	assert.equal(resolveClaudeBinary({ env: { PATH: ".\\bin" }, platform: "win32", homeDir: "C:\\Users\\u", cwd: "C:\\server",
		isExecutable: (candidate) => candidate === "C:\\server\\bin\\claude.exe",
	}), "C:\\server\\bin\\claude.exe");
});

test("returns null when every location misses", () => {
	assert.equal(resolveWith([], { PATH: "/usr/bin:/bin" }), null);
});
