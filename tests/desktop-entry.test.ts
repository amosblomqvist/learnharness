import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";

const require = createRequire(import.meta.url);
const { repointDesktopEntries } = require("../electron/desktop-entry.cjs");

const oldPath = "/home/u/.local/bin/LearnHarness-0.6.1-x86_64.AppImage";
const newPath = "/home/u/.local/bin/LearnHarness-0.7.0-x86_64.AppImage";

function applications(files: Record<string, string>) {
	const dir = join(mkdtempSync(join(tmpdir(), "lh-desktop-entry-")), "applications");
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
		`TryExec=${oldPath}`,
		"Icon=learnharness-0.6.1-x86_64",
		"X-AppImage-Version=0.6.1",
		"",
		"[Desktop Action new]",
		`Exec=${oldPath} --new-window`,
		"",
	].join("\n");
	const dir = applications({ "learnharness.desktop": entry });
	chmodSync(join(dir, "learnharness.desktop"), 0o640);

	assert.deepEqual(repointDesktopEntries({ dir, oldPath, newPath }), [join(dir, "learnharness.desktop")]);
	assert.equal(readFileSync(join(dir, "learnharness.desktop"), "utf8"), [
		"[Desktop Entry]",
		"Name=LearnHarness",
		`Comment=Installed from ${oldPath}`,
		`Exec="${newPath}" --no-sandbox %U`,
		`TryExec=${newPath}`,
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

it("leaves entries for other programs, longer paths and non-desktop files untouched", () => {
	const other = "[Desktop Entry]\nExec=/usr/bin/firefox %u\n";
	const longer = `[Desktop Entry]\nExec=${oldPath}.bak\nTryExec=${oldPath}-old\n`;
	const notes = `Exec=${oldPath}\n`;
	const dir = applications({ "firefox.desktop": other, "backup.desktop": longer, "notes.txt": notes });

	assert.deepEqual(repointDesktopEntries({ dir, oldPath, newPath }), []);
	assert.equal(readFileSync(join(dir, "firefox.desktop"), "utf8"), other);
	assert.equal(readFileSync(join(dir, "backup.desktop"), "utf8"), longer);
	assert.equal(readFileSync(join(dir, "notes.txt"), "utf8"), notes);
});

it("returns nothing when the applications directory does not exist", () => {
	assert.deepEqual(repointDesktopEntries({ dir: join(tmpdir(), "lh-desktop-entry-missing", "applications"), oldPath, newPath }), []);
});
