import assert from "node:assert/strict";
import fs from "node:fs";
import { it, type TestContext } from "node:test";
import * as launcher from "../scripts/launch-checkout-desktop.mjs";

const installation = "/opt/learnharness-electron";
const executable = `${installation}/electron`;
const versionFile = `${installation}/version`;
const skip = process.platform !== "linux";

function installedRuntime(t: TestContext, version = "44.9.3", executableMode = 0o750) {
	const directory = { uid: 0, mode: 0o755, isDirectory: () => true, isFile: () => false };
	const binary = { uid: 0, mode: executableMode, isDirectory: () => false, isFile: () => true };
	const entries = new Map([
		["/", directory],
		["/opt", directory],
		[installation, directory],
		[executable, binary],
		[versionFile, { ...binary, mode: 0o644 }],
	]);
	const lstat = fs.lstatSync;
	const readFile = fs.readFileSync;
	const access = fs.accessSync;
	t.mock.method(fs, "lstatSync", (filename: fs.PathLike, options?: fs.StatOptions) =>
		entries.get(String(filename)) ?? lstat(filename, options));
	t.mock.method(fs, "readFileSync", (filename: fs.PathOrFileDescriptor, options?: unknown) =>
		filename === versionFile ? `v${version}\n` : readFile(filename, options as BufferEncoding));
	t.mock.method(fs, "accessSync", (filename: fs.PathLike, mode?: number) => {
		if (filename !== executable) access(filename, mode);
	});
}

it("selects the matching administrator-installed Electron for Linux checkout launches", { skip }, t => {
	installedRuntime(t);
	assert.equal(launcher.findLinuxSystemElectron("44.9.3", ""), executable);
});

it("keeps an explicit Electron override and falls back to bundled Electron when the system runtime is absent", { skip }, t => {
	const lstat = fs.lstatSync;
	const probe = t.mock.method(fs, "lstatSync", (filename: fs.PathLike, options?: fs.StatOptions) =>
		filename === installation ? undefined : lstat(filename, options));
	assert.equal(launcher.findLinuxSystemElectron("44.9.3", "/opt/custom-electron"), undefined);
	assert.equal(probe.mock.callCount(), 0);
	assert.equal(launcher.findLinuxSystemElectron("44.9.3", ""), undefined);
});

it("reports the needed version when the administrator-installed Electron is outdated", { skip }, t => {
	installedRuntime(t, "44.9.2");
	assert.throws(() => launcher.findLinuxSystemElectron("44.9.3", ""), /44\.9\.2.*44\.9\.3.*administrator/);
});

it("rejects a group-writable Electron in the system runtime", { skip }, t => {
	installedRuntime(t, "44.9.3", 0o770);
	assert.throws(() => launcher.findLinuxSystemElectron("44.9.3", ""), /root-owned.*administrator/);
});
