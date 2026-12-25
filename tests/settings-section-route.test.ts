import assert from "node:assert/strict";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";

// Isolate all store locations before importing the route. Only synthetic
// settings live here; no real user data is read or written.
const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "lh-settings-route-")));
const home = path.join(root, "home");
const data = path.join(root, "data");
const auth = path.join(root, "auth.json");
const prior = Object.fromEntries(["HOME", "USERPROFILE", "LH_AUTH_FILE", "LH_DATA_DIR"].map((key) => [key, process.env[key]]));
Object.assign(process.env, { HOME: home, USERPROFILE: home, LH_AUTH_FILE: auth, LH_DATA_DIR: data });
await fs.mkdir(home, { recursive: true });
await fs.mkdir(data, { recursive: true });
await fs.writeFile(auth, "{}\n");
const { SETTINGS_FILE } = await import("../config.ts");
const { PUT } = await import("../app/api/settings/[section]/route.ts");
const put = (section: string, body: string) =>
	PUT(new Request(`http://localhost/api/settings/${section}`, { method: "PUT", body, headers: { "Content-Type": "application/json" } }), {
		params: Promise.resolve({ section }),
	});
const stored = (value: unknown) => fs.writeFile(SETTINGS_FILE, JSON.stringify(value));
beforeEach(async () => fs.rm(SETTINGS_FILE, { recursive: true, force: true }));
after(async () => {
	for (const [key, value] of Object.entries(prior)) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	await fs.rm(root, { recursive: true, force: true });
});

describe("PUT /api/settings/[section] section names", () => {
	it("rejects Object.prototype keys like any unknown section and writes nothing", async () => {
		const initial = { version: 1, general: { autoUpdate: true } };
		await stored(initial);
		assert.equal(fsSync.existsSync(SETTINGS_FILE), true);
		for (const section of ["__proto__", "__defineGetter__", "constructor", "toString", "hasOwnProperty"]) {
			const response = await put(section, "{}");
			assert.equal(response.status, 404, section);
			const body = await response.json();
			assert.match(body.error, /unknown settings section/);
			assert.ok(body.supported.includes("general"));
			assert.deepEqual(JSON.parse(await fs.readFile(SETTINGS_FILE, "utf8")), initial, section);
		}
	});

	it("keeps valid section writes working", async () => {
		const response = await put("general", JSON.stringify({ autoUpdate: false }));
		assert.equal(response.status, 200);
		assert.deepEqual(JSON.parse(await fs.readFile(SETTINGS_FILE, "utf8")).general, { autoUpdate: false });
	});
});
