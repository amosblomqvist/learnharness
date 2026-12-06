"use strict";
/** One-time copy of the user's real data from the legacy userData folder into
 * the forked one. Pure and synchronous: no logging, never throws, never
 * modifies the legacy dir. Only allowlisted top-level entries are copied;
 * Chromium state (Cache, Local Storage, Preferences, logs, ...) is ignored.
 * A sentinel file marks the rename phase so a crash mid-way is repaired on the next run. */
const fs = require("node:fs");
const path = require("node:path");

const STAGING_PREFIX = ".migration-staging-";
const SENTINEL = ".migration-in-progress";
const EXACT_ENTRIES = new Set(["data", "auth.json", "oauth-providers.json"]);
// Paths inside data/ left out of the copy. The sync state holds the original
// app's deviceId and Drive folder; the fork starts with fresh sync state.
const EXCLUDED_DATA_PATHS = [["sync", "state.json"]];

function isUserDataEntry(name) {
	const lower = name.toLowerCase();
	return EXACT_ENTRIES.has(lower) || (lower.endsWith("-credentials.json") && lower.length > "-credentials.json".length);
}

function listUserDataEntries(dir) {
	try {
		return fs.readdirSync(dir).filter((name) => {
			if (!isUserDataEntry(name)) return false;
			try {
				const st = fs.lstatSync(path.join(dir, name));
				return name.toLowerCase() === "data" ? st.isDirectory() : st.isFile();
			} catch {
				return false;
			}
		});
	} catch {
		return [];
	}
}

function hasUserData(dir) {
	return listUserDataEntries(dir).length > 0;
}

function chmodTree(p) {
	let st;
	try {
		st = fs.lstatSync(p);
	} catch {
		return;
	}
	if (!st.isDirectory()) return;
	try {
		fs.chmodSync(p, 0o700);
	} catch {
		return;
	}
	let names = [];
	try {
		names = fs.readdirSync(p);
	} catch {
		/* best effort */
	}
	for (const n of names) chmodTree(path.join(p, n));
}

function removeQuietly(p) {
	const rm = () => fs.rmSync(p, { recursive: true, force: true });
	try {
		rm();
	} catch (error) {
		if (process.platform === "win32" || !error || (error.code !== "EACCES" && error.code !== "EPERM")) return;
		chmodTree(p);
		try {
			rm();
		} catch {
			/* best effort */
		}
	}
}

function hasStaging(targetDir) {
	try {
		return fs.readdirSync(targetDir).some((n) => n.startsWith(STAGING_PREFIX));
	} catch {
		return false;
	}
}

/** The sentinel is neutralized before staging is removed on completion, so a leftover staging dir with a live sentinel proves a crash mid-rename. */
function recoverInterrupted(targetDir) {
	const sentinel = path.join(targetDir, SENTINEL);
	let listed;
	try {
		listed = JSON.parse(fs.readFileSync(sentinel, "utf8"));
	} catch (error) {
		if (error && error.code === "ENOENT") return;
		listed = [];
	}
	if (Array.isArray(listed) && hasStaging(targetDir)) {
		for (const name of listed) {
			if (typeof name === "string" && name === path.basename(name) && isUserDataEntry(name)) removeQuietly(path.join(targetDir, name));
		}
	}
	removeQuietly(sentinel);
}

function writeSentinel(targetDir, names) {
	const tmpFile = path.join(targetDir, `${SENTINEL}.tmp`);
	fs.writeFileSync(tmpFile, JSON.stringify(names));
	fs.renameSync(tmpFile, path.join(targetDir, SENTINEL));
}

function removeSentinel(targetDir) {
	const sentinel = path.join(targetDir, SENTINEL);
	const rm = () => fs.rmSync(sentinel, { force: true });
	try {
		rm();
		return;
	} catch {
		/* retry below */
	}
	try {
		if (process.platform !== "win32") fs.chmodSync(sentinel, 0o600);
		rm();
		return;
	} catch {
		/* neutralize below */
	}
	try {
		fs.writeFileSync(sentinel, "[]");
	} catch {
		/* best effort: migration is already committed */
	}
}

function cleanLeftoverStaging(targetDir) {
	let names;
	try {
		names = fs.readdirSync(targetDir);
	} catch {
		return;
	}
	for (const name of names) if (name.startsWith(STAGING_PREFIX)) removeQuietly(path.join(targetDir, name));
}

const RENAME_RETRIES = 5;
const RENAME_RETRY_DELAY_MS = 100;

function sleepSync(ms) {
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Windows AV/indexers transiently lock freshly written files; retry only there and only for EPERM/EBUSY. */
function renameWithRetry(from, to) {
	for (let attempt = 1; ; attempt++) {
		try {
			fs.renameSync(from, to);
			return;
		} catch (error) {
			const transient = process.platform === "win32" && error && (error.code === "EPERM" || error.code === "EBUSY");
			if (!transient || attempt >= RENAME_RETRIES) throw error;
			sleepSync(RENAME_RETRY_DELAY_MS);
		}
	}
}

function recover(targetDir) {
	recoverInterrupted(targetDir);
	cleanLeftoverStaging(targetDir);
}

/** Crash recovery plus the checks that decide whether a migration is needed. Never throws, copies nothing. */
function prepareUserDataMigration({ legacyDir, targetDir }) {
	try {
		recover(targetDir);
		if (hasUserData(targetDir)) return { needed: false, reason: "target-has-data" };
		if (!hasUserData(legacyDir)) return { needed: false, reason: "no-legacy-data" };
		return { needed: true };
	} catch (error) {
		return { needed: false, reason: "error", error: error instanceof Error ? error : new Error(String(error)) };
	}
}

function migrateUserData({ legacyDir, targetDir }) {
	const renamed = [];
	let staging = null;
	let sentinelWritten = false;
	try {
		recover(targetDir);
		if (hasUserData(targetDir)) return { status: "skipped-target-has-data" };
		if (!hasUserData(legacyDir)) return { status: "skipped-no-legacy-data" };

		fs.mkdirSync(targetDir, { recursive: true });
		staging = path.join(targetDir, `${STAGING_PREFIX}${process.pid}-${Date.now()}`);
		fs.mkdirSync(staging, { recursive: true, mode: 0o700 });

		const entries = listUserDataEntries(legacyDir);
		for (const name of entries) {
			const src = path.join(legacyDir, name);
			const dest = path.join(staging, name);
			const st = fs.lstatSync(src);
			if (name.toLowerCase() === "data" ? !st.isDirectory() : !st.isFile()) continue;
			fs.cpSync(src, dest, { recursive: true, verbatimSymlinks: true, dereference: false, preserveTimestamps: true });
			if (st.isFile()) fs.chmodSync(dest, st.mode & 0o777);
			if (st.isDirectory()) for (const rel of EXCLUDED_DATA_PATHS) fs.rmSync(path.join(dest, ...rel), { force: true });
		}
		const copied = fs.readdirSync(staging);
		if (copied.length === 0) return { status: "skipped-no-legacy-data" };
		writeSentinel(targetDir, copied);
		sentinelWritten = true;
		for (const name of copied) {
			const lower = name.toLowerCase();
			if (fs.readdirSync(targetDir).some((n) => n.toLowerCase() === lower)) {
				throw new Error(`target already contains "${name}"`);
			}
			renameWithRetry(path.join(staging, name), path.join(targetDir, name));
			renamed.push(name);
		}
		// Neutralize the sentinel before staging: staging left behind with a live sentinel would make recovery delete committed entries.
		removeSentinel(targetDir);
		removeQuietly(staging);
		staging = null;
		return { status: "migrated", copied };
	} catch (error) {
		for (const name of renamed) removeQuietly(path.join(targetDir, name));
		if (sentinelWritten) removeQuietly(path.join(targetDir, SENTINEL));
		return { status: "failed", error: error instanceof Error ? error : new Error(String(error)) };
	} finally {
		if (staging) removeQuietly(staging);
	}
}

const IMPORT_DIALOG = {
	type: "question",
	title: "Import data from LearnHarness",
	message: "Data from the original LearnHarness app was found.",
	detail: "Close the original LearnHarness app first, then choose Copy. Your chats, settings and sign-ins are copied into this app; the original app's folder is not modified. Start empty skips the import permanently.",
	buttons: ["Copy", "Start empty", "Quit"],
	defaultId: 0,
	cancelId: 2,
	noLink: true,
};

function importErrorDialog(error) {
	return {
		type: "error",
		title: "Import failed",
		message: "Importing data from the original LearnHarness app failed.",
		detail: `${error.message}\n\nRetry tries again now. Start empty skips the import permanently. Quit closes the app without changes; you will be asked again at the next launch.`,
		buttons: ["Retry", "Start empty", "Quit"],
		defaultId: 0,
		cancelId: 2,
		noLink: true,
	};
}

function runUserDataImport({ legacyDir, targetDir, showDialog, log, quit }) {
	const paths = { legacyDir, targetDir };
	const skip = () => {
		try {
			fs.mkdirSync(path.join(targetDir, "data"), { recursive: true });
		} catch (error) {
			log(`user-data migration: could not create empty data directory: ${error.message}`);
		}
		log("user-data migration: skipped by user");
		return "continue";
	};
	const quitForUser = () => {
		log("user-data migration: quit by user");
		quit();
		return "quit";
	};
	const recordMigration = (result) => {
		const details = result.status === "migrated" ? ` (${result.copied.join(", ")})` : result.status === "failed" ? `: ${result.error.message}` : "";
		log(`user-data migration: ${result.status}${details}`);
	};
	const showFailure = (error, preparationFailed = false) => {
		if (preparationFailed) log(`user-data migration: prepare failed: ${error.message}`);
		return showDialog(importErrorDialog(error));
	};

	let preparation = prepareUserDataMigration(paths);
	if (preparation.reason === "error") {
		let choice = showFailure(preparation.error, true);
		while (choice === 0) {
			preparation = prepareUserDataMigration(paths);
			if (preparation.reason === "error") {
				choice = showFailure(preparation.error, true);
				continue;
			}
			if (!preparation.needed) return "continue";
			const result = migrateUserData(paths);
			recordMigration(result);
			if (result.status !== "failed") return "continue";
			choice = showFailure(result.error);
		}
		return choice === 1 ? skip() : quitForUser();
	}
	if (!preparation.needed) return "continue";
	const choice = showDialog(IMPORT_DIALOG);
	if (choice === 1) return skip();
	if (choice !== 0) return quitForUser();
	const result = migrateUserData(paths);
	recordMigration(result);
	if (result.status !== "failed") return "continue";
	let retryChoice = showFailure(result.error);
	while (retryChoice === 0) {
		preparation = prepareUserDataMigration(paths);
		if (preparation.reason === "error") {
			retryChoice = showFailure(preparation.error, true);
			continue;
		}
		if (!preparation.needed) return "continue";
		const retryResult = migrateUserData(paths);
		recordMigration(retryResult);
		if (retryResult.status !== "failed") return "continue";
		retryChoice = showFailure(retryResult.error);
	}
	return retryChoice === 1 ? skip() : quitForUser();
}

module.exports = { migrateUserData, prepareUserDataMigration, isUserDataEntry, hasUserData, runUserDataImport };
