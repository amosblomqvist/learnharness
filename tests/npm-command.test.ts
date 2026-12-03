import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveNpmCommand, withoutServerSettings } from "../src/server/npm-command.ts";

const PROGRAM = "C:\\Program Files\\nodejs";
const cli = (dir: string) => `${dir}\\node_modules\\npm\\bin\\npm-cli.js`;
const standard = (dir: string) => [`${dir}\\node.exe`, `${dir}\\npm.cmd`, cli(dir)];

function lookup(pathDirs: string[], files: string[], env: Record<string, string> = {}) {
	const present = new Set(files.map((file) => file.toLowerCase()));
	return resolveNpmCommand({
		// "Path" is the usual spelling on Windows.
		env: { Path: pathDirs.join(";"), ...env },
		platform: "win32",
		isFile: (file) => present.has(file.toLowerCase()),
	});
}

describe("resolveNpmCommand", () => {
	it("runs plain npm on macOS and Linux", () => {
		for (const platform of ["darwin", "linux"] as const) {
			assert.deepEqual(resolveNpmCommand({ env: {}, platform, isFile: () => false }), { command: "npm", prefixArgs: [] });
		}
	});

	it("runs npm-cli.js with the adjacent node.exe in the installer, nvm-windows, fnm, and scoop layouts", () => {
		for (const dir of [
			PROGRAM,
			"C:\\nvm4w\\nodejs",
			"C:\\Users\\Ann Lee\\AppData\\Local\\fnm_multishells\\123_456",
			"C:\\Users\\Ann Lee\\scoop\\apps\\nodejs\\current",
		]) {
			assert.deepEqual(lookup(["C:\\Windows", dir], standard(dir)), { command: `${dir}\\node.exe`, prefixArgs: [cli(dir)] });
		}
	});

	it("accepts quoted PATH entries", () => {
		assert.equal(lookup([`"${PROGRAM}"`], standard(PROGRAM))?.command, `${PROGRAM}\\node.exe`);
	});

	it("takes node.exe from elsewhere in PATH for npm's global prefix", () => {
		const prefix = "C:\\Users\\a\\AppData\\Roaming\\npm";
		assert.deepEqual(lookup([prefix, PROGRAM], [`${prefix}\\npm.cmd`, cli(prefix), `${PROGRAM}\\node.exe`]), {
			command: `${PROGRAM}\\node.exe`, prefixArgs: [cli(prefix)],
		});
	});

	it("runs an executable npm shim directly", () => {
		const bin = "C:\\Users\\a\\AppData\\Local\\Volta\\bin";
		assert.deepEqual(lookup([bin], [`${bin}\\npm.exe`, `${bin}\\node.exe`]), { command: `${bin}\\npm.exe`, prefixArgs: [] });
	});

	it("runs Volta's .cmd shims through volta.exe", () => {
		const install = "C:\\Program Files\\Volta";
		for (const [bin, env] of [
			["C:\\Users\\a\\AppData\\Local\\Volta\\bin", {}],
			["D:\\tools\\v\\bin", { Volta_Home: "D:\\tools\\v" }],
		] as const) {
			assert.deepEqual(lookup([bin, install], [`${bin}\\npm.cmd`, `${install}\\volta.exe`], env), {
				command: `${install}\\volta.exe`, prefixArgs: ["run", "npm"],
			});
		}
	});

	it("returns null when there is nothing it can run without a shell", () => {
		assert.equal(lookup([PROGRAM], []), null);
		assert.equal(lookup(["C:\\other"], ["C:\\other\\npm.cmd"]), null);
		// npm without any node.exe.
		assert.equal(lookup([PROGRAM], [cli(PROGRAM)]), null);
	});

	it("ignores relative PATH entries, which would resolve inside the plugin", () => {
		assert.equal(lookup([".", "bin"], [".\\npm.exe", "npm.exe", "bin\\npm.exe"]), null);
	});
});

describe("withoutServerSettings", () => {
	const system = {
		Path: "x", PATHEXT: "x", SystemRoot: "x", ComSpec: "x", APPDATA: "x", USERPROFILE: "x", TEMP: "x",
	};
	const hidden = { lh_fixture: "x", Electron_Fixture: "x", __next_fixture: "x", Node_Env: "x", Port: "x", HostName: "x" };

	it("matches in any case on Windows and keeps the system variables", () => {
		assert.deepEqual(withoutServerSettings({ ...system, ...hidden } as unknown as NodeJS.ProcessEnv, "win32"), system);
	});

	it("is case-sensitive elsewhere", () => {
		const env = { ...hidden, LH_FIXTURE: "x" } as unknown as NodeJS.ProcessEnv;
		assert.deepEqual(withoutServerSettings(env, "linux"), hidden);
	});
});
