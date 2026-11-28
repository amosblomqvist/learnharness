/**
 * USERDATA MIGRATION (college brand wave, 2026-11-28): the desktop app was
 * renamed "LearnHarness" → "Study", and Electron derives the userData folder
 * from the app name — so an existing install would start empty. On launch,
 * when the new folder holds no app data yet and the old one exists, copy the
 * old folder over ONCE. The old folder is never modified or deleted.
 *
 * Skipped while copying: Chromium's single-instance lock files and
 * regenerable caches (they are machine/session-specific and can be large).
 */
const fs = require("node:fs");
const path = require("node:path");

/** Top-level entries never copied (lock files + regenerable caches). */
const SKIP = new Set([
	"SingletonLock",
	"SingletonSocket",
	"SingletonCookie",
	"lockfile",
	"Cache",
	"Code Cache",
	"GPUCache",
	"DawnCache",
	"DawnGraphiteCache",
	"DawnWebGPUCache",
	"GrShaderCache",
	"ShaderCache",
	"Crashpad",
]);

/** Marker written after a migration so it never runs twice. */
const MARKER = ".migrated-from-learnharness";

/** True when `dir` already holds this app's data (records or credentials). */
function hasAppData(dir, fsImpl = fs) {
	return fsImpl.existsSync(path.join(dir, "data")) || fsImpl.existsSync(path.join(dir, "auth.json")) || fsImpl.existsSync(path.join(dir, MARKER));
}

/**
 * Copy `from` into `to` once. Returns "migrated", "skipped-existing" (the new
 * folder already has data) or "skipped-missing" (nothing to migrate).
 */
function migrateUserData(from, to, fsImpl = fs) {
	if (path.resolve(from) === path.resolve(to)) return "skipped-missing";
	if (hasAppData(to, fsImpl)) return "skipped-existing";
	if (!fsImpl.existsSync(from) || !hasAppData(from, fsImpl)) return "skipped-missing";
	fsImpl.mkdirSync(to, { recursive: true });
	for (const name of fsImpl.readdirSync(from)) {
		if (SKIP.has(name)) continue;
		fsImpl.cpSync(path.join(from, name), path.join(to, name), { recursive: true, errorOnExist: false, force: false });
	}
	fsImpl.writeFileSync(path.join(to, MARKER), `${new Date().toISOString()} ${from}\n`);
	return "migrated";
}

module.exports = { migrateUserData, hasAppData, MARKER, SKIP };
