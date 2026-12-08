import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as fsNs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const require = createRequire(import.meta.url);
// Same CJS module object the migration module uses; the ESM namespace is not mockable.
const fs: typeof fsNs = require("node:fs");
const { migrateUserData, prepareUserDataMigration, isUserDataEntry, hasUserData, runUserDataImport } = require("../electron/user-data-migration.cjs");
const identity = require("../electron/app-identity.json");

function tmp(): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), "lh-migrate-"));
}
function write(file: string, body = "x", mode?: number): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, body);
	if (mode !== undefined) fs.chmodSync(file, mode);
}
function seedLegacy(dir: string): void {
	write(path.join(dir, "data", "chats", "a", "chat.json"), "{\"a\":1}");
	write(path.join(dir, "data", "top.txt"), "top");
	write(path.join(dir, "auth.json"), "{}", 0o600);
	write(path.join(dir, "oauth-providers.json"), "{}");
	write(path.join(dir, "chatgpt-credentials.json"), "secret", 0o600);
	write(path.join(dir, "Cache", "c.bin"));
	write(path.join(dir, "Local Storage", "leveldb", "0001.ldb"));
	write(path.join(dir, "logs", "main.log"));
	write(path.join(dir, "Preferences"));
}
function snapshot(dir: string): string[] {
	const out: string[] = [];
	const walk = (d: string) => {
		for (const e of fs.readdirSync(d, { withFileTypes: true })) {
			const p = path.join(d, e.name);
			out.push(path.relative(dir, p) + (e.isFile() ? `:${fs.readFileSync(p, "utf8")}` : ""));
			if (e.isDirectory()) walk(p);
		}
	};
	walk(dir);
	return out.sort();
}
const leftoverStaging = (dir: string) => fs.readdirSync(dir).filter((n) => n.startsWith(".migration-staging-"));

test("app-identity.json has the exact values", () => {
	assert.deepEqual(identity, { dataFolder: "LearnHarness-forked", legacyDataFolder: "LearnHarness" });
});

test("allowlist predicate", () => {
	for (const n of ["data", "auth.json", "oauth-providers.json", "chatgpt-credentials.json", "x-credentials.json"]) assert.equal(isUserDataEntry(n), true, n);
	for (const n of ["Cache", "Preferences", "logs", "-credentials.json", "credentials.json", "data.json", "SingletonLock"]) assert.equal(isUserDataEntry(n), false, n);
});

test("hasUserData ignores junk and missing dirs", () => {
	const d = tmp();
	assert.equal(hasUserData(path.join(d, "nope")), false);
	write(path.join(d, "Preferences"));
	fs.mkdirSync(path.join(d, "Cache"));
	assert.equal(hasUserData(d), false);
	write(path.join(d, "auth.json"));
	assert.equal(hasUserData(d), true);
});

test("a regular file named data does not count as user data", () => {
	const dir = tmp();
	write(path.join(dir, "data"), "not a directory");
	assert.equal(hasUserData(dir), false);
});

function importHarness(legacyDir: string, targetDir: string, choices: number[]) {
	const dialogs: Record<string, unknown>[] = [];
	const logs: string[] = [];
	let quits = 0;
	return {
		dialogs, logs,
		outcome: () => runUserDataImport({ legacyDir, targetDir, showDialog: (options: Record<string, unknown>) => {
			dialogs.push(options);
			const choice = choices.shift();
			assert.notEqual(choice, undefined, "unexpected dialog");
			return choice;
		}, log: (line: string) => logs.push(line), quit: () => quits++ }),
		quits: () => quits,
	};
}

test("user data import: no import needed shows no dialog", () => {
	const legacy = tmp(), target = tmp();
	const h = importHarness(legacy, target, []);
	assert.equal(h.outcome(), "continue");
	assert.deepEqual(h.dialogs, []);
});

test("user data import: Copy succeeds", () => {
	const legacy = tmp(), target = tmp();
	seedLegacy(legacy);
	const h = importHarness(legacy, target, [0]);
	assert.equal(h.outcome(), "continue");
	assert.equal(fs.readFileSync(path.join(target, "data", "top.txt"), "utf8"), "top");
	assert.equal(h.logs[0], "user-data migration: migrated (auth.json, chatgpt-credentials.json, data, oauth-providers.json)");
});

test("migration leaves out the original app's sync state but keeps the rest of data/sync", () => {
	const legacy = tmp(), target = tmp();
	seedLegacy(legacy);
	write(path.join(legacy, "data", "sync", "state.json"), "{\"deviceId\":\"original\"}");
	write(path.join(legacy, "data", "sync", "trusted-plugins.json"), "[]");
	const before = snapshot(legacy);
	assert.equal(migrateUserData({ legacyDir: legacy, targetDir: target }).status, "migrated");
	assert.equal(fs.existsSync(path.join(target, "data", "sync", "state.json")), false);
	assert.equal(fs.readFileSync(path.join(target, "data", "sync", "trusted-plugins.json"), "utf8"), "[]");
	assert.deepEqual(snapshot(legacy), before);
});

test("user data import: Start empty persists by creating target data directory", () => {
	const legacy = tmp(), target = path.join(tmp(), "target");
	seedLegacy(legacy);
	const h = importHarness(legacy, target, [1]);
	assert.equal(h.outcome(), "continue");
	assert.equal(fs.statSync(path.join(target, "data")).isDirectory(), true);
	assert.equal(fs.existsSync(path.join(target, "auth.json")), false);
	assert.equal(prepareUserDataMigration({ legacyDir: legacy, targetDir: target }).reason, "target-has-data");
	assert.deepEqual(h.logs, ["user-data migration: skipped by user"]);
});

test("user data import: Quit writes nothing", () => {
	const legacy = tmp(), target = path.join(tmp(), "target");
	seedLegacy(legacy);
	const h = importHarness(legacy, target, [2]);
	assert.equal(h.outcome(), "quit");
	assert.equal(fs.existsSync(target), false);
	assert.equal(h.quits(), 1);
});

test("user data import: failed Copy shows error and Retry succeeds", () => {
	const legacy = tmp(), target = tmp();
	seedLegacy(legacy);
	const real = fs.renameSync;
	let shouldFail = true;
	const failure = mock.method(fs, "renameSync", (a: fsNs.PathLike, b: fsNs.PathLike) => {
		if (path.basename(String(a)) !== ".migration-in-progress.tmp" && shouldFail) {
			shouldFail = false;
			throw Object.assign(new Error("denied"), { code: "EACCES" });
		}
		return real(a, b);
	});
	const choices = [0, 0];
	let outcome: string;
	try { outcome = runUserDataImport({ legacyDir: legacy, targetDir: target, showDialog: () => choices.shift()!, log: () => {}, quit() {} }); }
	finally { failure.mock.restore(); }
	assert.equal(outcome!, "continue");
	assert.equal(fs.existsSync(path.join(target, "data", "top.txt")), true);
});

test("user data import: failed Copy then Start empty", () => {
	const legacy = tmp(), target = tmp();
	seedLegacy(legacy);
	const real = fs.renameSync;
	const failure = mock.method(fs, "renameSync", (a: fsNs.PathLike, b: fsNs.PathLike) => {
		if (path.basename(String(a)) !== ".migration-in-progress.tmp") throw Object.assign(new Error("denied"), { code: "EACCES" });
		return real(a, b);
	});
	const choices = [0, 1];
	const dialogs: Record<string, unknown>[] = [];
	let outcome: string;
	try { outcome = runUserDataImport({ legacyDir: legacy, targetDir: target, showDialog: (options: Record<string, unknown>) => { dialogs.push(options); return choices.shift()!; }, log() {}, quit() {} }); }
	finally { failure.mock.restore(); }
	assert.equal(outcome!, "continue");
	assert.equal((dialogs[1]!.buttons as string[])[0], "Retry");
	assert.equal(fs.statSync(path.join(target, "data")).isDirectory(), true);
});

test("user data import: failed Copy then Quit", () => {
	const legacy = tmp(), target = tmp();
	seedLegacy(legacy);
	const real = fs.renameSync;
	const failure = mock.method(fs, "renameSync", (a: fsNs.PathLike, b: fsNs.PathLike) => {
		if (path.basename(String(a)) !== ".migration-in-progress.tmp") throw Object.assign(new Error("denied"), { code: "EACCES" });
		return real(a, b);
	});
	let quits = 0;
	let outcome: string;
	const choices = [0, 2];
	try { outcome = runUserDataImport({ legacyDir: legacy, targetDir: target, showDialog: () => choices.shift()!, log() {}, quit() { quits++; } }); }
	finally { failure.mock.restore(); }
	assert.equal(outcome!, "quit");
	assert.equal(quits, 1);
	assert.equal(fs.existsSync(path.join(target, "data")), false);
});

test("user data import: prepare error shows error dialog", () => {
	const legacy = tmp();
	const dialogs: Record<string, unknown>[] = [];
	let quits = 0;
	const outcome = runUserDataImport({ legacyDir: legacy, targetDir: undefined as unknown as string,
		showDialog: (options: Record<string, unknown>) => { dialogs.push(options); return 2; }, log() {}, quit() { quits++; } });
	assert.equal(outcome, "quit");
	assert.equal(quits, 1);
	assert.equal(dialogs[0]!.title, "Import failed");
	assert.deepEqual(dialogs[0]!.buttons, ["Retry", "Start empty", "Quit"]);
});

test("target with data -> skipped, nothing changed", () => {
	const legacy = tmp(), target = tmp();
	seedLegacy(legacy);
	write(path.join(target, "auth.json"), "mine");
	const before = snapshot(target);
	assert.equal(migrateUserData({ legacyDir: legacy, targetDir: target }).status, "skipped-target-has-data");
	assert.deepEqual(snapshot(target), before);
});

test("target with only Chromium junk + legacy data -> migrated; junk not copied; legacy unchanged", () => {
	const legacy = tmp(), target = tmp();
	seedLegacy(legacy);
	write(path.join(target, "Cache", "t.bin"));
	write(path.join(target, "Preferences"), "tp");
	write(path.join(target, "logs", "t.log"));
	const legacyBefore = snapshot(legacy);
	const r = migrateUserData({ legacyDir: legacy, targetDir: target });
	assert.equal(r.status, "migrated");
	assert.deepEqual([...r.copied].sort(), ["auth.json", "chatgpt-credentials.json", "data", "oauth-providers.json"]);
	assert.equal(fs.readFileSync(path.join(target, "Preferences"), "utf8"), "tp");
	assert.equal(fs.existsSync(path.join(target, "Local Storage")), false);
	assert.equal(fs.existsSync(path.join(target, "Cache", "c.bin")), false);
	assert.equal(fs.existsSync(path.join(target, "logs", "main.log")), false);
	assert.equal(fs.readFileSync(path.join(target, "data", "chats", "a", "chat.json"), "utf8"), "{\"a\":1}");
	assert.equal(fs.readFileSync(path.join(target, "data", "top.txt"), "utf8"), "top");
	assert.deepEqual(leftoverStaging(target), []);
	assert.deepEqual(snapshot(legacy), legacyBefore);
});

test("target dir is created when missing", () => {
	const legacy = tmp();
	seedLegacy(legacy);
	const target = path.join(tmp(), "nested", "LearnHarness-forked");
	assert.equal(migrateUserData({ legacyDir: legacy, targetDir: target }).status, "migrated");
	assert.equal(fs.existsSync(path.join(target, "auth.json")), true);
});

test("credential files keep mode 0600", () => {
	if (process.platform === "win32") return; // POSIX modes
	const legacy = tmp(), target = tmp();
	seedLegacy(legacy);
	migrateUserData({ legacyDir: legacy, targetDir: target });
	for (const f of ["chatgpt-credentials.json", "auth.json"]) assert.equal(fs.statSync(path.join(target, f)).mode & 0o777, 0o600, f);
});

test("symlinks inside data/ are preserved as symlinks, not dereferenced", () => {
	if (process.platform === "win32") return; // symlinks
	const legacy = tmp(), target = tmp(), outside = tmp();
	seedLegacy(legacy);
	write(path.join(outside, "secret.txt"), "outside");
	fs.symlinkSync(path.join(outside, "secret.txt"), path.join(legacy, "data", "link"));
	const r = migrateUserData({ legacyDir: legacy, targetDir: target });
	assert.equal(r.status, "migrated");
	assert.equal(fs.lstatSync(path.join(target, "data", "link")).isSymbolicLink(), true);
});

test("legacy without allowlisted entries / missing -> skipped-no-legacy-data", () => {
	const legacy = tmp(), target = tmp();
	write(path.join(legacy, "Cache", "c.bin"));
	write(path.join(legacy, "Preferences"));
	assert.equal(migrateUserData({ legacyDir: legacy, targetDir: target }).status, "skipped-no-legacy-data");
	assert.equal(migrateUserData({ legacyDir: path.join(legacy, "missing"), targetDir: target }).status, "skipped-no-legacy-data");
	assert.deepEqual(fs.readdirSync(target), []);
});

test("copy failure (unreadable file in data/) -> failed, no partial entries, no staging", () => {
	if (process.platform === "win32" || process.getuid?.() === 0) return; // POSIX modes; root bypasses them
	const legacy = tmp(), target = tmp();
	seedLegacy(legacy);
	write(path.join(legacy, "data", "locked.bin"), "x", 0o000);
	const r = migrateUserData({ legacyDir: legacy, targetDir: target });
	assert.equal(r.status, "failed");
	assert.ok(r.error instanceof Error);
	assert.deepEqual(fs.readdirSync(target), []);
});

test("rename failure after some entries renamed -> rolled back", () => {
	const legacy = tmp(), target = tmp();
	seedLegacy(legacy);
	const real = fs.renameSync;
	let calls = 0;
	const m = mock.method(fs, "renameSync", (a: fsNs.PathLike, b: fsNs.PathLike) => {
		if (path.basename(String(a)) === ".migration-in-progress.tmp") return real(a, b);
		if (++calls === 2) throw new Error("boom");
		return real(a, b);
	});
	let r;
	try {
		r = migrateUserData({ legacyDir: legacy, targetDir: target });
	} finally {
		m.mock.restore();
	}
	assert.equal(r.status, "failed");
	assert.equal(r.error.message, "boom");
	assert.equal(calls, 2);
	assert.deepEqual(fs.readdirSync(target), []);
});

test("leftover staging dirs are cleaned, even when skipping", () => {
	const legacy = tmp(), target = tmp();
	seedLegacy(legacy);
	write(path.join(target, ".migration-staging-1-1", "auth.json"));
	assert.equal(migrateUserData({ legacyDir: legacy, targetDir: target }).status, "migrated");
	assert.deepEqual(leftoverStaging(target), []);
	write(path.join(target, ".migration-staging-2-2", "x"));
	migrateUserData({ legacyDir: legacy, targetDir: target });
	assert.deepEqual(leftoverStaging(target), []);
});

test("second run after success -> skipped-target-has-data", () => {
	const legacy = tmp(), target = tmp();
	seedLegacy(legacy);
	assert.equal(migrateUserData({ legacyDir: legacy, targetDir: target }).status, "migrated");
	assert.equal(migrateUserData({ legacyDir: legacy, targetDir: target }).status, "skipped-target-has-data");
});

test("crash mid-rename (sentinel + partial target) -> next run migrates everything fresh", () => {
	const legacy = tmp(), target = tmp();
	seedLegacy(legacy);
	write(path.join(target, ".migration-in-progress"), JSON.stringify(["auth.json"]));
	write(path.join(target, "auth.json"), "partial");
	write(path.join(target, ".migration-staging-9-9", "data", "x"));
	const r = migrateUserData({ legacyDir: legacy, targetDir: target });
	assert.equal(r.status, "migrated");
	assert.ok(r.copied.includes("auth.json") && r.copied.includes("data"));
	assert.equal(fs.readFileSync(path.join(target, "auth.json"), "utf8"), "{}");
	assert.equal(fs.readFileSync(path.join(target, "data", "top.txt"), "utf8"), "top");
	assert.equal(fs.existsSync(path.join(target, ".migration-in-progress")), false);
	assert.deepEqual(leftoverStaging(target), []);
});

test("sentinel alone is not user data and is removed after success", () => {
	const d = tmp();
	write(path.join(d, ".migration-in-progress"), "[]");
	assert.equal(hasUserData(d), false);
	const legacy = tmp(), target = tmp();
	seedLegacy(legacy);
	migrateUserData({ legacyDir: legacy, targetDir: target });
	assert.equal(fs.existsSync(path.join(target, ".migration-in-progress")), false);
	assert.equal(fs.existsSync(path.join(target, ".migration-in-progress.tmp")), false);
});

test("sentinel never removes unlisted or non-allowlisted names", () => {
	const legacy = tmp(), target = tmp();
	write(path.join(legacy, "auth.json"), "{}");
	write(path.join(target, "Preferences"), "keep");
	write(path.join(target, ".migration-in-progress"), JSON.stringify(["Preferences", "../x"]));
	assert.equal(migrateUserData({ legacyDir: legacy, targetDir: target }).status, "migrated");
	assert.equal(fs.readFileSync(path.join(target, "Preferences"), "utf8"), "keep");
});

test("destination collision -> failed, pre-existing entry untouched, nothing else left", () => {
	const legacy = tmp(), target = tmp();
	write(path.join(legacy, "auth.json"), "{}");
	write(path.join(legacy, "oauth-providers.json"), "{}");
	const real = fs.renameSync;
	const m = mock.method(fs, "renameSync", (a: fsNs.PathLike, b: fsNs.PathLike) => {
		if (path.basename(String(b)) === "auth.json") write(path.join(target, "oauth-providers.json"), "mine");
		return real(a, b);
	});
	let r;
	try {
		r = migrateUserData({ legacyDir: legacy, targetDir: target });
	} finally {
		m.mock.restore();
	}
	assert.equal(r.status, "failed");
	assert.equal(fs.readFileSync(path.join(target, "oauth-providers.json"), "utf8"), "mine");
	assert.equal(fs.existsSync(path.join(target, "auth.json")), false);
	assert.deepEqual(leftoverStaging(target), []);
	assert.equal(fs.existsSync(path.join(target, ".migration-in-progress")), false);
});

test("case-insensitive collision is detected", () => {
	const legacy = tmp(), target = tmp();
	write(path.join(legacy, "auth.json"), "{}");
	write(path.join(legacy, "oauth-providers.json"), "{}");
	const real = fs.renameSync;
	const m = mock.method(fs, "renameSync", (a: fsNs.PathLike, b: fsNs.PathLike) => {
		if (path.basename(String(b)) === "auth.json") write(path.join(target, "OAuth-Providers.JSON"), "mine");
		return real(a, b);
	});
	let r;
	try {
		r = migrateUserData({ legacyDir: legacy, targetDir: target });
	} finally {
		m.mock.restore();
	}
	assert.equal(r.status, "failed");
	assert.equal(fs.readFileSync(path.join(target, "OAuth-Providers.JSON"), "utf8"), "mine");
	assert.equal(fs.existsSync(path.join(target, "auth.json")), false);
});

test("allowlist is case-insensitive; hasUserData sees AUTH.json / Data", () => {
	for (const n of ["AUTH.json", "Data", "OAuth-Providers.json", "X-Credentials.JSON"]) assert.equal(isUserDataEntry(n), true, n);
	const d = tmp();
	write(path.join(d, "AUTH.json"));
	assert.equal(hasUserData(d), true);
	const e = tmp();
	fs.mkdirSync(path.join(e, "Data"));
	assert.equal(hasUserData(e), true);
});

test("staged names keep legacy casing", () => {
	const legacy = tmp(), target = tmp();
	write(path.join(legacy, "Auth.json"), "{}");
	const r = migrateUserData({ legacyDir: legacy, targetDir: target });
	assert.deepEqual(r.copied, ["Auth.json"]);
	assert.equal(fs.existsSync(path.join(target, "Auth.json")), true);
});

test("read-only dir in staging is cleaned after forced rename failure", () => {
	if (process.platform === "win32" || process.getuid?.() === 0) return; // POSIX modes; root bypasses them
	const legacy = tmp(), target = tmp();
	seedLegacy(legacy);
	write(path.join(legacy, "data", "ro", "f.txt"));
	fs.chmodSync(path.join(legacy, "data", "ro"), 0o555);
	try {
		const real = fs.renameSync;
		const m = mock.method(fs, "renameSync", (a: fsNs.PathLike, b: fsNs.PathLike) => {
			if (path.basename(String(a)) === ".migration-in-progress.tmp") return real(a, b);
			throw new Error("boom");
		});
		let r;
		try {
			r = migrateUserData({ legacyDir: legacy, targetDir: target });
		} finally {
			m.mock.restore();
		}
		assert.equal(r.status, "failed");
		assert.deepEqual(leftoverStaging(target), []);
	} finally {
		fs.chmodSync(path.join(legacy, "data", "ro"), 0o755);
	}
});

test("sentinel removal failure after successful renames -> still migrated, never rolled back or wiped later", () => {
	const legacy = tmp(), target = tmp();
	seedLegacy(legacy);
	const real = fs.rmSync;
	const m = mock.method(fs, "rmSync", (p: fsNs.PathLike, o?: fsNs.RmOptions) => {
		if (path.basename(String(p)) === ".migration-in-progress") throw new Error("EBUSY");
		return real(p, o);
	});
	let r;
	try {
		r = migrateUserData({ legacyDir: legacy, targetDir: target });
	} finally {
		m.mock.restore();
	}
	assert.equal(m.mock.callCount() > 0, true);
	assert.equal(r.status, "migrated");
	for (const n of ["data", "auth.json", "oauth-providers.json", "chatgpt-credentials.json"]) assert.equal(fs.existsSync(path.join(target, n)), true, n);
	assert.deepEqual(leftoverStaging(target), []);
	write(path.join(target, "data", "new.txt"), "new");
	assert.equal(migrateUserData({ legacyDir: legacy, targetDir: target }).status, "skipped-target-has-data");
	assert.equal(fs.readFileSync(path.join(target, "data", "new.txt"), "utf8"), "new");
	assert.equal(fs.readFileSync(path.join(target, "auth.json"), "utf8"), "{}");
});

test("leftover sentinel without staging dir removes nothing and is deleted", () => {
	const legacy = tmp(), target = tmp();
	write(path.join(target, "auth.json"), "mine");
	write(path.join(target, ".migration-in-progress"), JSON.stringify(["auth.json"]));
	assert.equal(migrateUserData({ legacyDir: legacy, targetDir: target }).status, "skipped-target-has-data");
	assert.equal(fs.readFileSync(path.join(target, "auth.json"), "utf8"), "mine");
	assert.equal(fs.existsSync(path.join(target, ".migration-in-progress")), false);
});

test("legacy Data/ directory is migrated with its casing", () => {
	const legacy = tmp(), target = tmp();
	write(path.join(legacy, "Data", "f.txt"), "f");
	const r = migrateUserData({ legacyDir: legacy, targetDir: target });
	assert.equal(r.status, "migrated");
	assert.deepEqual(r.copied, ["Data"]);
	assert.equal(fs.readFileSync(path.join(target, "Data", "f.txt"), "utf8"), "f");
});

test("a regular file named data/Data in legacy is not copied", () => {
	for (const n of ["data", "Data"]) {
		const legacy = tmp(), target = tmp();
		write(path.join(legacy, n), "file");
		assert.equal(migrateUserData({ legacyDir: legacy, targetDir: target }).status, "skipped-no-legacy-data", n);
		assert.deepEqual(fs.readdirSync(target), [], n);
	}
});

test("commit neutralizes sentinel before staging removal: staging left behind never causes committed entries to be deleted", () => {
	const legacy = tmp(), target = tmp();
	seedLegacy(legacy);
	const real = fs.rmSync;
	const m = mock.method(fs, "rmSync", (p: fsNs.PathLike, o?: fsNs.RmOptions) => {
		if (path.basename(String(p)).startsWith(".migration-staging-")) throw new Error("EBUSY");
		return real(p, o);
	});
	try {
		assert.equal(migrateUserData({ legacyDir: legacy, targetDir: target }).status, "migrated");
	} finally {
		m.mock.restore();
	}
	assert.equal(leftoverStaging(target).length, 1);
	const sentinel = path.join(target, ".migration-in-progress");
	assert.equal(fs.existsSync(sentinel) ? fs.readFileSync(sentinel, "utf8") : "[]", "[]");
	write(path.join(target, "data", "new.txt"), "new");
	assert.equal(migrateUserData({ legacyDir: legacy, targetDir: target }).status, "skipped-target-has-data");
	for (const n of ["data", "auth.json", "oauth-providers.json", "chatgpt-credentials.json"]) assert.equal(fs.existsSync(path.join(target, n)), true, n);
	assert.equal(fs.readFileSync(path.join(target, "data", "new.txt"), "utf8"), "new");
});

test("neutralized sentinel + leftover staging + committed entries -> nothing deleted", () => {
	const legacy = tmp(), target = tmp();
	write(path.join(target, "auth.json"), "mine");
	write(path.join(target, ".migration-in-progress"), "[]");
	write(path.join(target, ".migration-staging-1-1", "x"));
	assert.equal(migrateUserData({ legacyDir: legacy, targetDir: target }).status, "skipped-target-has-data");
	assert.equal(fs.readFileSync(path.join(target, "auth.json"), "utf8"), "mine");
	assert.deepEqual(leftoverStaging(target), []);
});

function withPlatform<T>(platform: string, fn: () => T): T {
	const original = Object.getOwnPropertyDescriptor(process, "platform")!;
	Object.defineProperty(process, "platform", { ...original, value: platform });
	try {
		return fn();
	} finally {
		Object.defineProperty(process, "platform", original);
	}
}

function failRenameTimes(times: number, code: string) {
	const real = fs.renameSync;
	let failures = 0;
	const m = mock.method(fs, "renameSync", (a: fsNs.PathLike, b: fsNs.PathLike) => {
		if (path.basename(String(a)) !== ".migration-in-progress.tmp" && failures < times) {
			failures++;
			throw Object.assign(new Error(code), { code });
		}
		return real(a, b);
	});
	return { m, failures: () => failures };
}

test("win32: transient EBUSY on rename is retried and migration succeeds", () => {
	const legacy = tmp(), target = tmp();
	seedLegacy(legacy);
	const f = failRenameTimes(1, "EBUSY");
	try {
		const r = withPlatform("win32", () => migrateUserData({ legacyDir: legacy, targetDir: target }));
		assert.equal(r.status, "migrated");
	} finally {
		f.m.mock.restore();
	}
	assert.equal(f.failures(), 1);
	assert.equal(fs.existsSync(path.join(target, "auth.json")), true);
});

test("win32: persistent EPERM gives up after 5 attempts -> failed", () => {
	const legacy = tmp(), target = tmp();
	seedLegacy(legacy);
	const f = failRenameTimes(Infinity, "EPERM");
	let r;
	try {
		r = withPlatform("win32", () => migrateUserData({ legacyDir: legacy, targetDir: target }));
	} finally {
		f.m.mock.restore();
	}
	assert.equal(r.status, "failed");
	assert.equal(f.failures(), 5);
});

test("win32: non-transient error code is not retried", () => {
	const legacy = tmp(), target = tmp();
	seedLegacy(legacy);
	const f = failRenameTimes(Infinity, "ENOENT");
	let r;
	try {
		r = withPlatform("win32", () => migrateUserData({ legacyDir: legacy, targetDir: target }));
	} finally {
		f.m.mock.restore();
	}
	assert.equal(r.status, "failed");
	assert.equal(f.failures(), 1);
});

test("non-win32: EBUSY on rename is not retried", () => {
	const legacy = tmp(), target = tmp();
	seedLegacy(legacy);
	const f = failRenameTimes(Infinity, "EBUSY");
	let r;
	try {
		r = withPlatform("linux", () => migrateUserData({ legacyDir: legacy, targetDir: target }));
	} finally {
		f.m.mock.restore();
	}
	assert.equal(r.status, "failed");
	assert.equal(f.failures(), 1);
});

test("prepare: legacy data + empty target -> needed, nothing copied", () => {
	const legacy = tmp(), target = tmp();
	seedLegacy(legacy);
	assert.deepEqual(prepareUserDataMigration({ legacyDir: legacy, targetDir: target }), { needed: true });
	assert.deepEqual(fs.readdirSync(target), []);
});

test("prepare: target has data -> not needed", () => {
	const legacy = tmp(), target = tmp();
	seedLegacy(legacy);
	write(path.join(target, "auth.json"), "mine");
	assert.deepEqual(prepareUserDataMigration({ legacyDir: legacy, targetDir: target }), { needed: false, reason: "target-has-data" });
});

test("prepare: no legacy data (or missing target dir) -> not needed", () => {
	const legacy = tmp(), target = path.join(tmp(), "missing");
	write(path.join(legacy, "Cache", "c.bin"));
	assert.deepEqual(prepareUserDataMigration({ legacyDir: legacy, targetDir: target }), { needed: false, reason: "no-legacy-data" });
	assert.equal(fs.existsSync(target), false);
});

test("prepare: performs crash recovery and copies nothing", () => {
	const legacy = tmp(), target = tmp();
	seedLegacy(legacy);
	write(path.join(target, ".migration-in-progress"), JSON.stringify(["auth.json"]));
	write(path.join(target, "auth.json"), "partial");
	write(path.join(target, ".migration-staging-9-9", "data", "x"));
	assert.deepEqual(prepareUserDataMigration({ legacyDir: legacy, targetDir: target }), { needed: true });
	assert.deepEqual(fs.readdirSync(target), []);
	assert.equal(migrateUserData({ legacyDir: legacy, targetDir: target }).status, "migrated");
});
