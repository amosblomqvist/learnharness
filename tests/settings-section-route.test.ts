import assert from "node:assert/strict";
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
const prior = Object.fromEntries(["HOME", "USERPROFILE", "LH_AUTH_FILE", "LH_DATA_DIR", "LH_IGNORE_ENV_KEYS"].map((key) => [key, process.env[key]]));
Object.assign(process.env, { HOME: home, USERPROFILE: home, LH_AUTH_FILE: auth, LH_DATA_DIR: data, LH_IGNORE_ENV_KEYS: "1" });
await fs.mkdir(home, { recursive: true });
await fs.mkdir(data, { recursive: true });
await fs.writeFile(auth, "{}\n");
const { SETTINGS_FILE } = await import("../config.ts");
const { PUT } = await import("../app/api/settings/[section]/route.ts");
const put = (section: string, body: unknown) =>
	PUT(new Request(`http://localhost/api/settings/${section}`, {
		method: "PUT",
		body: JSON.stringify(body),
		headers: { "Content-Type": "application/json" },
	}), { params: Promise.resolve({ section }) });
const stored = (value: unknown) => fs.writeFile(SETTINGS_FILE, JSON.stringify(value));
const readFile = () => fs.readFile(SETTINGS_FILE, "utf8");
const glm = { provider: "openrouter", id: "z-ai/glm-5.3-flash" };
beforeEach(async () => fs.rm(SETTINGS_FILE, { recursive: true, force: true }));
after(async () => {
	for (const [key, value] of Object.entries(prior)) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	await fs.rm(root, { recursive: true, force: true });
});

describe("PUT /api/settings/agent catalog and state validation", () => {
	it("rejects unknown providers, missing models, and invalid thinking levels without touching the file", async () => {
		const initial = { version: 1, general: { autoUpdate: true }, agent: { workerRequestConcurrency: 4 } };
		await stored(initial);
		const before = await readFile();
		const cases: Array<[unknown, RegExp]> = [
			[{ models: { researcher: { model: { provider: "nope", id: "x" } } } }, /Unknown provider "nope"/],
			[{ models: { researcher: { model: { provider: "openai", id: "no-such-model" } } } }, /No model "no-such-model" in the openai catalog/],
			[{ models: { researcher: { thinkingLevel: "banana" } } }, /researcher\.thinkingLevel must be one of/],
		];
		for (const [body, pattern] of cases) {
			const response = await put("agent", body);
			assert.equal(response.status, 400, JSON.stringify(body));
			const result = await response.json();
			assert.match(result.error, pattern);
			assert.equal(await readFile(), before);
		}
	});

	it("persists a valid override and clamps its level against the override model", async () => {
		const response = await put("agent", { models: { researcher: { model: glm, thinkingLevel: "xhigh" } } });
		assert.equal(response.status, 200, await response.clone().text());
		const persisted = JSON.parse(await readFile());
		assert.deepEqual(persisted.agent.models, { researcher: { model: glm, thinkingLevel: "max" } });
		assert.deepEqual((await response.json()).settings.agent.models, persisted.agent.models);
	});

	it("clamps a bare role level against the slot the role draws from", async () => {
		await stored({ version: 1, models: { cheap: { model: glm } } });
		const response = await put("agent", { models: { researcher: { thinkingLevel: "xhigh" } } });
		assert.equal(response.status, 200, await response.clone().text());
		const persisted = JSON.parse(await readFile());
		assert.deepEqual(persisted.agent.models, { researcher: { thinkingLevel: "max" } });
		assert.deepEqual(persisted.models, { cheap: { model: glm } });
	});

	it("lets an unchanged saved unavailable pin pass so the rest of the section stays editable", async () => {
		const savedPin = { provider: "disconnected-subscription", id: "retained-model" };
		await stored({
			version: 1,
			agent: {
				workerRequestConcurrency: 2,
				models: { researcher: { model: savedPin, thinkingLevel: "high" }, auditor: { model: savedPin } },
			},
		});
		const response = await put("agent", {
			workerRequestConcurrency: 3,
			models: {
				researcher: { model: savedPin, thinkingLevel: "low" },
				auditor: { model: savedPin },
				extractor: { model: glm, thinkingLevel: "high" },
			},
		});
		assert.equal(response.status, 200, await response.clone().text());
		const persisted = JSON.parse(await readFile());
		assert.deepEqual(persisted.agent, {
			workerRequestConcurrency: 3,
			models: {
				researcher: { model: savedPin, thinkingLevel: "low" },
				auditor: { model: savedPin },
				extractor: { model: glm, thinkingLevel: "high" },
			},
		});
	});

	it("still rejects replacing a saved pin or copying it to another role", async () => {
		const savedPin = { provider: "disconnected-subscription", id: "retained-model" };
		await stored({ version: 1, agent: { models: { researcher: { model: savedPin } } } });
		const before = await readFile();
		for (const body of [
			{ models: { researcher: { model: savedPin }, auditor: { model: savedPin } } },
			{ models: { researcher: { model: { provider: savedPin.provider, id: "other" } } } },
		]) {
			const response = await put("agent", body);
			assert.equal(response.status, 400, JSON.stringify(body));
			assert.equal(await readFile(), before);
		}
		assert.equal((await put("agent", { models: { researcher: { model: savedPin } } })).status, 200);
	});
});
