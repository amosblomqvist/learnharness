/**
 * The app's toolchain PATH (src/core/toolchain-path.ts, src/server/runtime-path.ts).
 *
 * A desktop launch starts the app with launchd's minimal PATH, so the
 * learner's own tools are missing from every child process the app starts
 * (issue #1011). The toolchain path puts the standard install locations
 * first, then the launch PATH.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";

import { knownToolchainDirs, toolchainPath } from "../src/core/toolchain-path.ts";
import { applyToolchainPath } from "../src/server/runtime-path.ts";

const HOME = "/home/u";

function posix(env: Record<string, string | undefined> = {}, homeDir = HOME) {
	return knownToolchainDirs({ env, platform: "linux", homeDir });
}

test("the POSIX install locations keep their order", () => {
	const dirs = posix();
	assert.equal(dirs[0], `${HOME}/.local/bin`);
	assert.equal(dirs[1], `${HOME}/.claude/local`);
	assert.equal(dirs[2], `${HOME}/.npm-global/bin`);
	assert.equal(dirs[3], "/opt/homebrew/bin");
	assert.equal(dirs[4], "/usr/local/bin");
	assert.ok(dirs.includes(`${HOME}/.nix-profile/bin`), "the Nix profile is a known location");
	assert.ok(dirs.includes("/run/current-system/sw/bin"), "the Nix system packages are a known location");
});

test("npm's global bin follows npm_config_prefix when set", () => {
	assert.equal(posix({ npm_config_prefix: "/opt/npm" })[2], "/opt/npm/bin");
});

test("the per-user Nix profile is skipped when USER is unset", () => {
	assert.ok(!posix({}).includes("/etc/profiles/per-user/u/bin"));
	assert.ok(posix({ USER: "u" }).includes("/etc/profiles/per-user/u/bin"));
});

test("the Windows install locations keep their order", () => {
	const home = "C:\\Users\\u";
	const dirs = knownToolchainDirs({ env: { APPDATA: `${home}\\AppData\\Roaming` }, platform: "win32", homeDir: home });
	assert.deepEqual(dirs, [
		`${home}\\.local\\bin`,
		`${home}\\.claude\\local`,
		`${home}\\AppData\\Local\\Microsoft\\WinGet\\Links`,
		`${home}\\scoop\\shims`,
		`${home}\\AppData\\Roaming\\npm`,
		`${home}\\AppData\\Roaming\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin`,
	]);
});

test("the Windows install roots follow LOCALAPPDATA and SCOOP when they are fully qualified", () => {
	const home = "C:\\Users\\u";
	const dirs = knownToolchainDirs({
		env: { LOCALAPPDATA: "D:\\Local", SCOOP: "D:\\Scoop" }, platform: "win32", homeDir: home,
	});
	assert.ok(dirs.includes("D:\\Local\\Microsoft\\WinGet\\Links"), "WinGet's link directory is a known location");
	assert.ok(dirs.includes("D:\\Scoop\\shims"), "Scoop's shims are a known location");
});

test("a Windows install root that is not fully qualified falls back to the home", () => {
	const home = "C:\\Users\\u";
	for (const root of [undefined, "", "relative", "D:relative", "\\root-relative"]) {
		const dirs = knownToolchainDirs({ env: { LOCALAPPDATA: root, SCOOP: root }, platform: "win32", homeDir: home });
		assert.ok(dirs.includes(`${home}\\AppData\\Local\\Microsoft\\WinGet\\Links`), "WinGet falls back to the home");
		assert.ok(dirs.includes(`${home}\\scoop\\shims`), "Scoop falls back to the home");
	}
});

test("the toolchain path puts the learner's own tools before the system ones", () => {
	const dirs = toolchainPath({ env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin" }, platform: "linux", homeDir: HOME }).split(":");
	assert.ok(dirs.indexOf("/opt/homebrew/bin") < dirs.indexOf("/usr/bin"), "Homebrew comes before /usr/bin");
	assert.ok(dirs.indexOf("/usr/bin") < dirs.length - 1, "the launch PATH is kept");
});

test("a terminal launch keeps its own tools in front of the install locations", () => {
	// A launch from a terminal already puts the learner's tools first; the
	// install locations must not shadow them.
	const dirs = toolchainPath({ env: { PATH: "/home/u/bin:/opt/homebrew/bin:/usr/bin:/bin" }, platform: "linux", homeDir: HOME }).split(":");
	assert.equal(dirs[0], "/home/u/bin", "the launch's own entry stays in front");
	assert.ok(dirs.indexOf("/opt/homebrew/bin") < dirs.indexOf("/usr/bin"), "the install locations still come before the system's");
});

test("a launch PATH that starts with the system's directories is read as a desktop launch", () => {
	// The rule keys on the FIRST system directory: everything from there on is
	// the system's own tail, so the install locations come in front of it.
	const dirs = toolchainPath({ env: { PATH: "/usr/bin:/home/u/bin" }, platform: "linux", homeDir: HOME }).split(":");
	assert.ok(dirs.indexOf("/opt/homebrew/bin") < dirs.indexOf("/usr/bin"), "the install locations come first");
	assert.ok(dirs.indexOf("/home/u/bin") > dirs.indexOf("/opt/homebrew/bin"), "the launch's own entry keeps its place after the system's start");
});

test("the toolchain path keeps every launch entry, without repeats", () => {
	const dirs = toolchainPath({ env: { PATH: "/usr/local/bin:/usr/bin" }, platform: "linux", homeDir: HOME }).split(":");
	assert.equal(dirs.filter((dir) => dir === "/usr/local/bin").length, 1, "a known directory is not repeated");
	assert.ok(dirs.includes("/usr/bin"), "the launch PATH is kept");
});

test("the toolchain path is empty-safe without a launch PATH", () => {
	const dirs = toolchainPath({ env: {}, platform: "linux", homeDir: HOME }).split(":");
	assert.ok(dirs.includes("/opt/homebrew/bin"), "the known locations are still there");
});

test("a tool in the learner's own install directory is found by a child process", () => {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "lh-toolchain-"));
	try {
		const bin = path.join(home, ".local", "bin");
		fs.mkdirSync(bin, { recursive: true });
		fs.writeFileSync(path.join(bin, "lh-demo-tool"), "#!/bin/sh\necho found\n", { mode: 0o755 });
		// The launch PATH alone cannot see the tool — this is the bug.
		const launch = spawnSync("lh-demo-tool", { env: { PATH: "/usr/bin:/bin", NODE_ENV: "test" }, encoding: "utf8" });
		assert.notEqual(launch.status, 0, "the tool is invisible without the toolchain path");
		// With the toolchain path the same child process finds it.
		const toolchain = toolchainPath({ env: { PATH: "/usr/bin:/bin" }, platform: "linux", homeDir: home });
		const found = spawnSync("lh-demo-tool", { env: { PATH: toolchain, NODE_ENV: "test" }, encoding: "utf8" });
		assert.equal(found.stdout.trim(), "found");
	} finally {
		fs.rmSync(home, { recursive: true, force: true });
	}
});

test("the server sets its own PATH to the toolchain path", () => {
	const original = process.env.PATH;
	try {
		const applied = applyToolchainPath();
		assert.equal(process.env.PATH, applied, "the environment carries the toolchain path");
		const dirs = applied.split(path.delimiter);
		assert.ok(dirs.includes("/opt/homebrew/bin"), "the learner's own tools are on the path");
		assert.ok(dirs.includes(original!.split(path.delimiter)[0]!), "the launch PATH is kept");
	} finally {
		process.env.PATH = original;
	}
});
