import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-settings-first-write-"));
process.env.LH_DATA_DIR = directory;
process.env.LH_AUTH_FILE = path.join(directory, "auth.json");
process.env.LH_IGNORE_ENV_KEYS = "1";
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");

const { CURRENT_SETTINGS_VERSION } = await import("../src/core/settings.ts");
const { readSettings } = await import("../src/store/settings.ts");
const { PUT } = await import("../app/api/settings/[section]/route.ts");

after(() => fs.rmSync(directory, { recursive: true, force: true }));

test("a fresh install's first section PUT stores the current settings version", async () => {
	assert.equal(readSettings(), null);
	const response = await PUT(
		new Request("http://localhost/api/settings/general", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ autoUpdate: false }) }),
		{ params: Promise.resolve({ section: "general" }) },
	);
	assert.equal(response.status, 200);
	assert.equal(CURRENT_SETTINGS_VERSION, 2);
	assert.equal((await response.json()).settings.version, 2);
	assert.equal(readSettings()?.version, 2);
});
