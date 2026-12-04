import assert from "node:assert/strict";
import {
	chmodSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, it } from "node:test";

const require = createRequire(import.meta.url);
const { repointDesktopEntries } = require("../electron/desktop-entry.cjs");
const fs: typeof import("node:fs") = require("node:fs");
const posixOnly = { skip: process.platform === "win32" && "POSIX filesystem semantics" };

const oldPath = "/home/u/.local/bin/LearnHarness-0.6.1-x86_64.AppImage";
const newPath = "/home/u/.local/bin/LearnHarness-0.7.0-x86_64.AppImage";
const roots: string[] = [];
after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function applications(files: Record<string, string>) {
	const root = mkdtempSync(join(tmpdir(), "lh-desktop-entry-"));
	roots.push(root);
	const dir = join(root, "applications");
	mkdirSync(dir);
	for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
	return dir;
}

it("repoints Exec and TryExec at the renamed AppImage and leaves every other line alone", () => {
	const entry = [
		"[Desktop Entry]",
		"Name=LearnHarness",
		`Comment=Installed from ${oldPath}`,
		`Exec="${oldPath}" --no-sandbox %U`,
		`TryExec = ${oldPath}`,
		"Icon=learnharness-0.6.1-x86_64",
		"X-AppImage-Version=0.6.1",
		"",
		"[Desktop Action new]",
		`Exec=${oldPath} --new-window`,
		"",
	].join("\n");
	const dir = applications({ "learnharness.desktop": entry });
	chmodSync(join(dir, "learnharness.desktop"), 0o640);

	assert.deepEqual(repointDesktopEntries({ dir, oldPath, newPath }), { rewritten: [join(dir, "learnharness.desktop")], failed: [] });
	assert.equal(
		readFileSync(join(dir, "learnharness.desktop"), "utf8"),
		[
			"[Desktop Entry]",
			"Name=LearnHarness",
			`Comment=Installed from ${oldPath}`,
			`Exec="${newPath}" --no-sandbox %U`,
			`TryExec = ${newPath}`,
			"Icon=learnharness-0.6.1-x86_64",
			"X-AppImage-Version=0.6.1",
			"",
			"[Desktop Action new]",
			`Exec=${newPath} --new-window`,
			"",
		].join("\n"),
	);
	if (process.platform !== "win32") assert.equal(statSync(join(dir, "learnharness.desktop")).mode & 0o777, 0o640);
	assert.deepEqual(readdirSync(dir), ["learnharness.desktop"], "no temp file left behind");
});

it("leaves entries for other programs, longer paths, symlinks and non-desktop files untouched", posixOnly, () => {
	const other = "[Desktop Entry]\nExec=/usr/bin/firefox %u\n";
	const longer = `[Desktop Entry]\nExec=${oldPath}.bak\nTryExec=${oldPath}-old\n`;
	const notes = `Exec=${oldPath}\n`;
	const linked = `[Desktop Entry]\nExec=${oldPath}\n`;
	const dir = applications({ "firefox.desktop": other, "backup.desktop": longer, "notes.txt": notes, "target.txt": linked });
	symlinkSync(join(dir, "target.txt"), join(dir, "linked.desktop"));
	mkdirSync(join(dir, "directory.desktop"));

	assert.deepEqual(repointDesktopEntries({ dir, oldPath, newPath }), { rewritten: [], failed: [] });
	assert.equal(readFileSync(join(dir, "firefox.desktop"), "utf8"), other);
	assert.equal(readFileSync(join(dir, "backup.desktop"), "utf8"), longer);
	assert.equal(readFileSync(join(dir, "notes.txt"), "utf8"), notes);
	assert.equal(readFileSync(join(dir, "target.txt"), "utf8"), linked);
	assert.ok(lstatSync(join(dir, "linked.desktop")).isSymbolicLink());
	assert.ok(lstatSync(join(dir, "directory.desktop")).isDirectory());
});

it("matches immediate executable tokens only; does not rewrite arguments or unfamiliar groups", () => {
	const cases = [
		`Exec=/prefix${oldPath}`,
		`Exec=/usr/bin/env ${oldPath}`,
		`Exec=/usr/bin/other "${oldPath}"`,
		`Exec=sh -c 'exec ${oldPath}'`,
		`Exec='${oldPath}'`,
		`Exec="${oldPath}.bak"`,
		`Exec=${oldPath}suffix`,
		`Exec="${oldPath}"suffix`,
		`TryExec=${oldPath} --flag`,
		`TryExec="${oldPath}"`,
		`TryExec=/prefix${oldPath}`,
		"[Desktop Action new]",
		`TryExec=${oldPath}`,
		"[Other Group]",
		`Exec=${oldPath}`,
		`TryExec=${oldPath}`,
	];
	const text = [`Exec=${oldPath}`, "[Desktop Entry]", ...cases].join("\n");
	const dir = applications({ "unrelated.desktop": text });
	assert.deepEqual(repointDesktopEntries({ dir, oldPath, newPath }), { rewritten: [], failed: [] });
	assert.equal(readFileSync(join(dir, "unrelated.desktop"), "utf8"), text);
});

it("preserves CRLF, spacing, quotes, exact arguments and missing final newline", () => {
	const old = "/home/u/My Apps/LearnHarness-1.AppImage";
	const next = "/home/u/My Apps/LearnHarness-2.AppImage";
	const text = `[Desktop Entry]\r\nExec =  "${old}" --file "${old}" %U\r\nTryExec = ${old}`;
	const dir = applications({ "entry.desktop": text });
	assert.deepEqual(repointDesktopEntries({ dir, oldPath: old, newPath: next }).rewritten, [join(dir, "entry.desktop")]);
	assert.equal(
		readFileSync(join(dir, "entry.desktop"), "utf8"),
		`[Desktop Entry]\r\nExec =  "${next}" --file "${old}" %U\r\nTryExec = ${next}`,
	);
});

it("leaves unsupported escaped paths and invalid UTF-8 untouched", () => {
	const escaped = String.raw`/home/u/My\sApps/LearnHarness-1.AppImage`;
	const dir = applications({ "escaped.desktop": `[Desktop Entry]\nExec="${escaped}"\n`, "invalid.desktop": "" });
	const invalid = Buffer.concat([Buffer.from(`[Desktop Entry]\nExec=${oldPath}\n# `), Buffer.from([0xff])]);
	writeFileSync(join(dir, "invalid.desktop"), invalid);
	assert.deepEqual(repointDesktopEntries({ dir, oldPath: escaped, newPath }), { rewritten: [], failed: [] });
	assert.deepEqual(repointDesktopEntries({ dir, oldPath, newPath }), { rewritten: [], failed: [] });
	assert.equal(readFileSync(join(dir, "escaped.desktop"), "utf8"), `[Desktop Entry]\nExec="${escaped}"\n`);
	assert.deepEqual(readFileSync(join(dir, "invalid.desktop")), invalid);
});

it("preserves permissions even under a restrictive umask", posixOnly, () => {
	const dir = applications({ "entry.desktop": `[Desktop Entry]\nExec=${oldPath}\n` });
	const file = join(dir, "entry.desktop");
	chmodSync(file, 0o754);
	const previous = process.umask(0o077);
	try {
		assert.deepEqual(repointDesktopEntries({ dir, oldPath, newPath }).rewritten, [file]);
		assert.equal(statSync(file).mode & 0o777, 0o754);
	} finally {
		process.umask(previous);
	}
});

it("a preexisting temporary is left intact if exclusive creation fails", (t) => {
	const text = `[Desktop Entry]\nExec=${oldPath}\n`;
	const dir = applications({ "entry.desktop": text });
	const open = fs.openSync;
	let temporary: string | undefined;
	t.mock.method(
		fs,
		"openSync",
		(file: Parameters<typeof open>[0], flags: Parameters<typeof open>[1], mode?: Parameters<typeof open>[2]) => {
			if (flags === "wx") {
				temporary = String(file);
				writeFileSync(temporary, "unrelated temporary", { flag: "w" });
			}
			return open(file, flags, mode);
		},
	);
	const result = repointDesktopEntries({ dir, oldPath, newPath });
	assert.deepEqual(result.rewritten, []);
	assert.equal(result.failed.length, 1);
	assert.ok(temporary);
	assert.equal(readFileSync(temporary, "utf8"), "unrelated temporary");
	assert.equal(readFileSync(join(dir, "entry.desktop"), "utf8"), text);
});

it("does not overwrite a concurrent edit and removes its own temporary", (t) => {
	const dir = applications({ "entry.desktop": `[Desktop Entry]\nExec=${oldPath}\n` });
	const file = join(dir, "entry.desktop");
	const changed = `[Desktop Entry]\nExec=${oldPath}\nName=Changed by user\n`;
	const chmod = fs.fchmodSync;
	t.mock.method(fs, "fchmodSync", (fd: number, mode: Parameters<typeof chmod>[1]) => {
		chmod(fd, mode);
		writeFileSync(file, changed);
	});
	const result = repointDesktopEntries({ dir, oldPath, newPath });
	assert.deepEqual(result.rewritten, []);
	assert.equal(result.failed.length, 1);
	assert.equal(readFileSync(file, "utf8"), changed);
	assert.deepEqual(readdirSync(dir), ["entry.desktop"]);
});

it("leaves a symlink introduced during preparation untouched", posixOnly, (t) => {
	const text = `[Desktop Entry]\nExec=${oldPath}\n`;
	const dir = applications({ "entry.desktop": text, "target.txt": text });
	const file = join(dir, "entry.desktop");
	const target = join(dir, "target.txt");
	const chmod = fs.fchmodSync;
	t.mock.method(fs, "fchmodSync", (fd: number, mode: Parameters<typeof chmod>[1]) => {
		chmod(fd, mode);
		rmSync(file);
		symlinkSync(target, file);
	});
	const result = repointDesktopEntries({ dir, oldPath, newPath });
	assert.deepEqual(result.rewritten, []);
	assert.equal(result.failed.length, 1);
	assert.ok(lstatSync(file).isSymbolicLink());
	assert.equal(readFileSync(target, "utf8"), text);
	assert.deepEqual(readdirSync(dir).sort(), ["entry.desktop", "target.txt"]);
});

it("does not follow a symlinked applications directory", posixOnly, () => {
	const text = `[Desktop Entry]\nExec=${oldPath}\n`;
	const dir = applications({ "entry.desktop": text });
	const linkedDir = join(dir, "linked-applications");
	symlinkSync(dir, linkedDir);
	assert.deepEqual(repointDesktopEntries({ dir: linkedDir, oldPath, newPath }), { rewritten: [], failed: [] });
	assert.equal(readFileSync(join(dir, "entry.desktop"), "utf8"), text);
});

it("a failed atomic rename preserves the entry and does not stop other repairs", (t) => {
	const text = `[Desktop Entry]\nExec=${oldPath}\n`;
	const dir = applications({ "a-locked.desktop": text, "other.desktop": text });
	const rename = fs.renameSync;
	t.mock.method(fs, "renameSync", (from: Parameters<typeof rename>[0], to: Parameters<typeof rename>[1]) => {
		if (to === join(dir, "a-locked.desktop")) throw new Error("rename failed");
		rename(from, to);
	});
	const result = repointDesktopEntries({ dir, oldPath, newPath });
	assert.deepEqual(result.rewritten, [join(dir, "other.desktop")]);
	assert.equal(result.failed.length, 1);
	assert.equal(readFileSync(join(dir, "a-locked.desktop"), "utf8"), text);
	assert.equal(readFileSync(join(dir, "other.desktop"), "utf8"), `[Desktop Entry]\nExec=${newPath}\n`);
	assert.deepEqual(readdirSync(dir).sort(), ["a-locked.desktop", "other.desktop"]);
});

it(
	"an unreadable entry is reported and does not stop the others from being repointed",
	{ skip: (process.platform === "win32" || process.getuid?.() === 0) && "requires POSIX unprivileged user" },
	() => {
		const entry = `[Desktop Entry]\nExec=${oldPath}\n`;
		const dir = applications({ "a-locked.desktop": entry, "learnharness.desktop": entry });
		chmodSync(join(dir, "a-locked.desktop"), 0o000);

		const result = repointDesktopEntries({ dir, oldPath, newPath });
		assert.deepEqual(result.rewritten, [join(dir, "learnharness.desktop")]);
		assert.deepEqual(result.failed, [`${join(dir, "a-locked.desktop")} (EACCES)`]);
		assert.equal(readFileSync(join(dir, "learnharness.desktop"), "utf8"), `[Desktop Entry]\nExec=${newPath}\n`);
	},
);

it("returns nothing when the applications directory does not exist", () => {
	assert.deepEqual(repointDesktopEntries({ dir: join(tmpdir(), "lh-desktop-entry-missing", "applications"), oldPath, newPath }), {
		rewritten: [],
		failed: [],
	});
});
