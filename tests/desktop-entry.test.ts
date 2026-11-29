import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, it } from "node:test";

const require = createRequire(import.meta.url);
const { repointDesktopEntries } = require("../electron/desktop-entry.cjs");

const oldPath = "/home/u/.local/bin/LearnHarness-0.6.1-x86_64.AppImage";
const newPath = "/home/u/.local/bin/LearnHarness-0.7.0-x86_64.AppImage";
const roots: string[] = [];
after(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });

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
	assert.equal(readFileSync(join(dir, "learnharness.desktop"), "utf8"), [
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
	].join("\n"));
	assert.equal(statSync(join(dir, "learnharness.desktop")).mode & 0o777, 0o640);
	assert.deepEqual(readdirSync(dir), ["learnharness.desktop"], "no temp file left behind");
});

it("leaves entries for other programs, longer paths, symlinks and non-desktop files untouched", () => {
	const other = "[Desktop Entry]\nExec=/usr/bin/firefox %u\n";
	const longer = `[Desktop Entry]\nExec=${oldPath}.bak\nTryExec=${oldPath}-old\n`;
	const notes = `Exec=${oldPath}\n`;
	const linked = `[Desktop Entry]\nExec=${oldPath}\n`;
	const dir = applications({ "firefox.desktop": other, "backup.desktop": longer, "notes.txt": notes, "target.txt": linked });
	symlinkSync(join(dir, "target.txt"), join(dir, "linked.desktop"));

	assert.deepEqual(repointDesktopEntries({ dir, oldPath, newPath }), { rewritten: [], failed: [] });
	assert.equal(readFileSync(join(dir, "firefox.desktop"), "utf8"), other);
	assert.equal(readFileSync(join(dir, "backup.desktop"), "utf8"), longer);
	assert.equal(readFileSync(join(dir, "notes.txt"), "utf8"), notes);
	assert.equal(readFileSync(join(dir, "target.txt"), "utf8"), linked);
});

it("an unreadable entry is reported and does not stop the others from being repointed", { skip: process.getuid?.() === 0 && "root reads 000 files" }, () => {
	const entry = `[Desktop Entry]\nExec=${oldPath}\n`;
	const dir = applications({ "a-locked.desktop": entry, "learnharness.desktop": entry });
	chmodSync(join(dir, "a-locked.desktop"), 0o000);

	const result = repointDesktopEntries({ dir, oldPath, newPath });
	assert.deepEqual(result.rewritten, [join(dir, "learnharness.desktop")]);
	assert.deepEqual(result.failed, [`${join(dir, "a-locked.desktop")} (EACCES)`]);
	assert.equal(readFileSync(join(dir, "learnharness.desktop"), "utf8"), `[Desktop Entry]\nExec=${newPath}\n`);
});

it("returns nothing when the applications directory does not exist", () => {
	assert.deepEqual(repointDesktopEntries({ dir: join(tmpdir(), "lh-desktop-entry-missing", "applications"), oldPath, newPath }), { rewritten: [], failed: [] });
});
