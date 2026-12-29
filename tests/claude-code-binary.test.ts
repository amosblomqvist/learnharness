/**
 * Claude Code binary lookup (src/agent/claude-code/binary.ts).
 *
 * The packaged desktop app often starts with a minimal PATH, so lookup falls
 * back to the standard install locations. A fake isExecutable set stands in
 * for the filesystem.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { resolveClaudeBinaries, resolveClaudeBinary } from "../src/agent/claude-code/binary.ts";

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

test("relative Windows PATH entries are fixed to an absolute discovery identity", () => {
	assert.equal(resolveClaudeBinary({ env: { PATH: ".\\bin" }, platform: "win32", homeDir: "C:\\Users\\u", cwd: "C:\\server",
		isExecutable: (candidate) => candidate === "C:\\server\\bin\\claude.exe",
	}), "C:\\server\\bin\\claude.exe");
});

test("returns null when every location misses", () => {
	assert.equal(resolveWith([], { PATH: "/usr/bin:/bin" }), null);
});

test("POSIX returns all hits in order, preserving case and removing duplicates", () => {
	const expected = ["/Tools/claude", "/tools/claude", `${HOME}/.local/bin/claude`, "/usr/local/bin/claude"];
	assert.deepEqual(resolveClaudeBinaries({
		env: { PATH: `/Tools:/tools:/Tools:${HOME}/.local/bin` },
		platform: "linux", homeDir: HOME, isExecutable: (p) => expected.includes(p),
	}), expected);
});

test("Windows Path fallback deduplicates case-insensitively and preserves precedence", () => {
	const homeDir = "C:\\Users\\u";
	const expected = [
		"C:\\Tools\\claude.exe",
		`${homeDir}\\.local\\bin\\claude.exe`,
		`${homeDir}\\.claude\\local\\claude.exe`,
		"D:\\Local\\Microsoft\\WinGet\\Links\\claude.exe",
		"D:\\Scoop\\shims\\claude.exe",
		"D:\\npm\\claude.exe",
		"D:\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe",
	];
	const env = { Path: "C:\\Tools;c:\\tools", LOCALAPPDATA: "D:\\Local", SCOOP: "D:\\Scoop", npm_config_prefix: "D:\\npm" };
	const lookup = { env, platform: "win32" as const, homeDir,
		isExecutable: (p: string) => expected.some((hit) => hit.toLowerCase() === p.toLowerCase()) };
	assert.deepEqual(resolveClaudeBinaries(lookup), expected);
	assert.deepEqual(resolveClaudeBinaries({ ...lookup, env: { ...env, PATH: "" } }), expected.slice(1));
});

test("Windows discovers default WinGet Links and Scoop shims off PATH", () => {
	const homeDir = "C:\\Users\\u";
	const winGet = `${homeDir}\\AppData\\Local\\Microsoft\\WinGet\\Links\\claude.exe`;
	const scoop = `${homeDir}\\scoop\\shims\\claude.exe`;
	assert.equal(resolveWith([winGet, scoop], {}, "win32", homeDir), winGet);
	assert.equal(resolveWith([scoop], {}, "win32", homeDir), scoop);
});

test("Windows install roots fall back to home when unset, empty or not fully qualified", () => {
	const homeDir = "C:\\Users\\u";
	const expected = [
		`${homeDir}\\AppData\\Local\\Microsoft\\WinGet\\Links\\claude.exe`,
		`${homeDir}\\scoop\\shims\\claude.exe`,
	];
	for (const root of [undefined, "", "relative", "D:relative", "\\root-relative"]) {
		const checked: string[] = [];
		assert.deepEqual(resolveClaudeBinaries({
			env: { LOCALAPPDATA: root, SCOOP: root }, platform: "win32", homeDir, cwd: "D:\\server",
			isExecutable: (candidate) => { checked.push(candidate); return expected.includes(candidate); },
		}), expected);
		assert.deepEqual(checked.filter((candidate) => candidate.includes("WinGet") || candidate.endsWith("\\shims\\claude.exe")), expected);
	}
});

test("single-binary lookup stops checking directories at the first hit", () => {
	const checked: string[] = [];
	const binary = "/local/bin/claude";
	assert.equal(resolveClaudeBinary({
		env: { PATH: "/missing:/local/bin:/trailing" },
		platform: "linux", homeDir: HOME,
		isExecutable: (candidate) => {
			checked.push(candidate);
			return candidate === binary;
		},
	}), binary);
	assert.deepEqual(checked, ["/missing/claude", binary]);
});

test("a configured path is the only candidate; PATH and known dirs are not searched", () => {
	const installed = ["/opt/claude/bin/claude", "/usr/bin/claude", `${HOME}/.local/bin/claude`];
	const lookup = (configuredPath: string, executables = installed) => resolveClaudeBinaries({
		env: { PATH: "/usr/bin" }, platform: "linux", homeDir: HOME, configuredPath, isExecutable: (p) => executables.includes(p),
	});
	assert.deepEqual(lookup("/opt/claude/bin/claude"), ["/opt/claude/bin/claude"]);
	// Missing or not executable: no silent fallback to discovered installs.
	assert.deepEqual(lookup("/opt/claude/bin/missing"), []);
	// Relative paths would resolve differently for the probe and the model launch.
	assert.deepEqual(lookup("opt/claude/bin/claude", [...installed, "/opt/claude/bin/opt/claude/bin/claude"]), []);
	assert.deepEqual(lookup("~/.local/bin/claude"), []);
	// Empty means discovery, unchanged.
	assert.deepEqual(lookup(""), ["/usr/bin/claude", `${HOME}/.local/bin/claude`]);
});

test("a configured Windows path must be fully qualified", () => {
	const lookup = (configuredPath: string) => resolveClaudeBinary({
		env: { PATH: "C:\\bin" }, platform: "win32", homeDir: "C:\\Users\\u", cwd: "D:\\server", configuredPath,
		isExecutable: (p) => p.toLowerCase().endsWith("claude.exe"),
	});
	assert.equal(lookup("C:\\Tools\\Claude\\claude.exe"), "C:\\Tools\\Claude\\claude.exe");
	assert.equal(lookup("\\\\server\\share\\claude.exe"), "\\\\server\\share\\claude.exe");
	for (const relative of ["\\Tools\\claude.exe", "C:Tools\\claude.exe", "claude.exe"]) assert.equal(lookup(relative), null);
});
