import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-settings-store-cache-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { readFileAccessSettings, readSettings, readSettingsSnapshot, writeSettings } = await import("../src/store/settings.ts");

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

describe("settings store stat-validated cache", () => {
	it("caches valid settings, isolates caller mutations, and invalidates on write", () => {
		assert.equal(readSettings(), null);
		assert.deepEqual(readSettingsSnapshot(), { settings: null, dictationRoutingValid: true });
		assert.deepEqual(readFileAccessSettings(), { ok: true, settings: { restricted: false, folders: [] } });

		writeSettings({ version: 1, agent: { fileAccess: { restricted: true, folders: ["/tmp/notes"] } } });

		const snap1 = readSettingsSnapshot();
		assert.equal(snap1.dictationRoutingValid, true);
		assert.deepEqual(snap1.settings?.agent?.fileAccess, { restricted: true, folders: ["/tmp/notes"] });

		// Mutating returned nested arrays must not corrupt cached entries.
		snap1.settings?.agent?.fileAccess?.folders.push("/tmp/corrupted");
		const fa1 = readFileAccessSettings();
		assert.equal(fa1.ok, true);
		if (fa1.ok) fa1.settings.folders.push("/tmp/corrupted-fa");

		const snap2 = readSettingsSnapshot();
		assert.deepEqual(snap2.settings?.agent?.fileAccess, { restricted: true, folders: ["/tmp/notes"] });
		const fa2 = readFileAccessSettings();
		assert.deepEqual(fa2, { ok: true, settings: { restricted: true, folders: ["/tmp/notes"] } });

		writeSettings({ version: 1, agent: { fileAccess: { restricted: false, folders: [] } } });
		assert.deepEqual(readFileAccessSettings(), { ok: true, settings: { restricted: false, folders: [] } });
	});

	it("does not cache JSON parse errors and recovers cleanly once repaired", () => {
		const settingsFile = path.join(TMP_DATA, "settings.json");
		fs.mkdirSync(TMP_DATA, { recursive: true });
		const corrupt = "{corrupt-json!}";
		fs.writeFileSync(settingsFile, corrupt, "utf-8");

		assert.equal(readSettings(), null);
		assert.deepEqual(readSettingsSnapshot(), { settings: null, dictationRoutingValid: false });
		assert.equal(readFileAccessSettings().ok, false);

		// Replace with valid JSON of the exact same byte length and preserve mtime to prove parse errors are not cached.
		const statBefore = fs.statSync(settingsFile);
		const validSameLen = '{"version": 1 }';
		assert.equal(Buffer.byteLength(validSameLen), Buffer.byteLength(corrupt));
		fs.writeFileSync(settingsFile, validSameLen, "utf-8");
		fs.utimesSync(settingsFile, statBefore.atime, statBefore.mtime);

		const recovered = readSettingsSnapshot();
		assert.notEqual(recovered.settings, null);
		assert.equal(recovered.dictationRoutingValid, true);
		assert.equal(readFileAccessSettings().ok, true);
	});
});
