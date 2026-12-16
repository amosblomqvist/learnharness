import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { after, test } from "node:test";

const directory = mkdtempSync(join(tmpdir(), "lh-cli-route-"));
process.env.LH_DATA_DIR = join(directory, "data");
process.env.LH_AUTH_FILE = join(directory, "auth.json");
const { localCliResponse } = await import("../src/server/local-cli.ts");
const { settingsStore } = await import("../src/store/settings.ts");
after(() => rmSync(directory, { recursive: true, force: true }));
function request(body: unknown, headers: Record<string, string> = {}) {
	return new Request("http://localhost:3000/api/local-cli/codex-cli", { method: "PUT", headers: { "Content-Type": "application/json", "x-learnharness-local-cli": "1", origin: "http://localhost:3000", ...headers }, body: JSON.stringify(body) });
}

test("CLI settings require same-origin intent before saving or probing", async () => {
	assert.equal((await localCliResponse(request({ enabled: true, options: {} }, { origin: "https://other.test" }), "codex-cli")).status, 403);
	assert.equal((await localCliResponse(new Request("http://localhost:3000/api/local-cli/codex-cli"), "codex-cli")).status, 403);
	assert.equal(settingsStore.readSettings(), null);
});

test("CLI options persist without credentials and disconnect preserves other settings", async () => {
	settingsStore.writeSettings({ version: 1, general: { autoUpdate: false } });
	const options = { executable: join(directory, "missing-codex"), modelIds: ["explicit-version"], nativeTools: false };
	const connected = await localCliResponse(request({ enabled: true, options }), "codex-cli");
	assert.equal(connected.status, 200);
	const body = await connected.json();
	assert.match(body.error, /executable not found/i);
	assert.equal(body.enabled, true, "failed readiness is distinct from saved opt-in");
	assert.equal(body.binary, null);
	assert.deepEqual(settingsStore.readSettings()?.localCli?.["codex-cli"], options);
	const disconnected = await localCliResponse(request({ enabled: false, options }), "codex-cli");
	assert.equal((await disconnected.json()).status, "Disconnected");
	assert.equal(settingsStore.readSettings()?.codexCli?.enabled, false);
	assert.deepEqual(settingsStore.readSettings()?.general, { autoUpdate: false });
});

test("unsupported native settings and shell command text do not change configuration", async () => {
	const before = settingsStore.readSettings();
	for (const options of [{ executable: "codex --flag" }, { nativeTools: "yes" }, { permissionMode: "acceptEdits" }, { args: ["--bad"] }]) {
		const response = await localCliResponse(request({ enabled: true, options }), "codex-cli");
		assert.equal(response.status, 400);
		assert.deepEqual(settingsStore.readSettings(), before);
	}
});
