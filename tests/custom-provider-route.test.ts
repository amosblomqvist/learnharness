/**
 * POST /api/custom-provider — the connect policy around manually typed model
 * ids (the pure pieces live in custom-endpoint.test.ts):
 *   1. Typed ids make a FAILED probe survivable, but never a rejected key.
 *   2. A failed probe never shrinks the snapshot it already stored: that prune
 *      would take the model metadata and the user's pins with it.
 *   3. A successful probe with no models still needs at least one typed id.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";
import type { CustomProviderSettings } from "../src/core/settings.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-custom-route-"));
process.env.LH_DATA_DIR = dir;
process.env.LH_AUTH_FILE = path.join(dir, "auth.json");
const SETTINGS_FILE = path.join(dir, "settings.json");

const realFetch = globalThis.fetch;
after(() => {
	globalThis.fetch = realFetch;
	fs.rmSync(dir, { recursive: true, force: true });
	delete process.env.LH_DATA_DIR;
	delete process.env.LH_AUTH_FILE;
});

type Route = typeof import("../app/api/custom-provider/route.ts");
let route: Route;
before(async () => {
	route = await import("../app/api/custom-provider/route.ts");
});

const BASE = "http://h/v1";
/** A connected endpoint with two discovered models, a pin on each, one typed id. */
const CONNECTED = {
	version: 1,
	customProvider: {
		baseUrl: BASE,
		authMode: "keyless",
		models: [{ id: "disc-1", context: 131072 }, { id: "disc-2" }],
		overrides: { "disc-1": { context: 200000 }, "disc-2": { maxTokens: 8192 } },
		manualModels: ["m1"],
	},
};

function seed(record: unknown): void {
	fs.writeFileSync(SETTINGS_FILE, JSON.stringify(record, null, "\t"), "utf-8");
}

function stored(): { customProvider?: CustomProviderSettings } {
	return JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf-8"));
}

function answerWith(status: number, statusText: string, body?: unknown): void {
	globalThis.fetch = (async () => (body === undefined ? new Response("nope", { status, statusText }) : Response.json(body))) as typeof fetch;
}

function post(payload: unknown): Promise<Response> {
	return route.POST(
		new Request("http://localhost/api/custom-provider", {
			method: "POST",
			headers: { "content-type": "application/json", origin: "http://localhost", "if-match": route.GET(new Request("http://localhost/api/custom-provider")).headers.get("etag")! },
			body: JSON.stringify({ authMode: payload && typeof payload === "object" && "key" in payload ? "apiKey" : "keyless", ...payload as object }),
		}),
	);
}

describe("POST /api/custom-provider — typed ids and a failed probe", () => {
	it("a transient failure keeps the stored models, their metadata, and their pins", async () => {
		seed(CONNECTED);
		answerWith(503, "Service Unavailable");

		const res = await post({ baseUrl: BASE, manualModels: "m1" });
		assert.equal(res.status, 200);

		const cp = stored().customProvider;
		assert.deepEqual(cp?.models?.map((m) => m.id), ["disc-1", "disc-2", "m1"]);
		assert.deepEqual(cp?.models?.[0], { id: "disc-1", context: 131072 }, "detected metadata survives");
		assert.deepEqual(cp?.overrides, CONNECTED.customProvider.overrides, "the prune must not fire on a failed probe");
		assert.deepEqual(cp?.manualModels, ["m1"]);
	});

	it("a rejected key fails the connect even when ids are typed", async () => {
		seed(CONNECTED);
		answerWith(401, "Unauthorized");
		const before = stored();

		const res = await post({ baseUrl: BASE, key: "sk-abcdefghijk", manualModels: "m1" });
		assert.equal(res.status, 502);
		assert.deepEqual(stored(), before, "nothing is stored on an auth failure");
	});

	it("a new endpoint with no model list starts from the typed ids alone", async () => {
		seed(CONNECTED);
		answerWith(404, "Not Found");

		const res = await post({ baseUrl: "http://other/v1", manualModels: "y, x" });
		assert.equal(res.status, 200);

		const cp = stored().customProvider;
		assert.deepEqual(cp?.models?.map((m) => m.id), ["x", "y"], "the previous endpoint's models do not follow the URL");
		assert.equal(cp?.overrides, undefined, "no pin survives a list the old pins do not belong to");
		assert.deepEqual(cp?.manualModels, ["y", "x"], "the typed order is kept as typed");
	});

	it("no model list and no typed ids still refuses, with the hint", async () => {
		answerWith(404, "Not Found");

		const res = await post({ baseUrl: BASE });
		assert.equal(res.status, 502);
		const body = (await res.json()) as { error: string };
		assert.match(body.error, /404/);
		assert.match(body.error, /add model IDs manually/);
	});

	it("reconnecting refreshes nested limits in storage and GET without replacing user pins", async () => {
		seed(CONNECTED);
		answerWith(200, "OK", { data: [
			{ id: "disc-1", reasoning: true, limit: { context: 1050000, input: 922000, output: 128000 } },
			{ id: "disc-2", limit: { context: 65536, output: 16384 } },
		] });
		const res = await post({ baseUrl: BASE, manualModels: "disc-1, m1" });
		assert.equal(res.status, 200);
		const models = [
			{ id: "disc-1", reasoning: true, context: 1050000, maxTokens: 128000 },
			{ id: "disc-2", context: 65536, maxTokens: 16384 },
			{ id: "m1" },
		];
		assert.deepEqual((await res.json()).models, models);
		const cp = stored().customProvider!;
		assert.deepEqual(cp.models, models);
		assert.deepEqual(cp.overrides, CONNECTED.customProvider.overrides);
		const get = await route.GET(new Request("http://localhost/api/custom-provider")).json();
		assert.deepEqual(get.models, models);
		assert.deepEqual(get.overrides, CONNECTED.customProvider.overrides);
		// Build from the persisted snapshot: pins win per field, while the
		// unpinned fields use rediscovered values and manual-only ids stay at defaults.
		const { buildOpenAiCompatibleProvider } = await import("../src/server/custom-provider.ts");
		const registered = buildOpenAiCompatibleProvider({ baseUrl: BASE, models: cp.models!, overrides: cp.overrides }).getModels();
		assert.deepEqual(registered.map((model) => [model.id, model.contextWindow, model.maxTokens]), [
			["disc-1", 200000, 128000], ["disc-2", 65536, 8192], ["m1", 8192, 4096],
		]);
	});

	it("an endpoint that lists zero models is refused, not connected", async () => {
		seed({ version: 1 });
		answerWith(200, "OK", { data: [] });

		const res = await post({ baseUrl: BASE });
		assert.equal(res.status, 502);
		assert.match(((await res.json()) as { error: string }).error, /No models found/);
		assert.deepEqual(stored(), { version: 1 }, "nothing is saved");
	});

	it("an empty model list without typed ids leaves the existing connection unchanged", async () => {
		seed(CONNECTED);
		answerWith(200, "OK", { data: [] });

		const res = await post({ baseUrl: BASE });
		assert.equal(res.status, 502);
		assert.deepEqual(stored(), CONNECTED, "models and pins survive the refused edit");
	});

	it("an empty model list with typed ids connects using those ids", async () => {
		seed({ version: 1 });
		answerWith(200, "OK", { data: [] });

		const res = await post({ baseUrl: BASE, manualModels: "m1, m2" });
		assert.equal(res.status, 200);
		const models = [{ id: "m1" }, { id: "m2" }];
		assert.deepEqual((await res.json()).models, models);
		assert.deepEqual(stored().customProvider?.models, models);
		assert.deepEqual(stored().customProvider?.manualModels, ["m1", "m2"]);
	});

	it("a working probe merges the typed ids and keeps discovered metadata", async () => {
		seed(CONNECTED);
		answerWith(200, "OK", { data: [{ id: "disc-1", context_length: 65536 }] });

		const res = await post({ baseUrl: BASE, manualModels: "disc-1, m2" });
		assert.equal(res.status, 200);

		const cp = stored().customProvider;
		assert.deepEqual(cp?.models?.map((m) => m.id), ["disc-1", "m2"]);
		assert.deepEqual(cp?.models?.[0], { id: "disc-1", context: 65536 }, "discovery is not replaced by a bare typed id");
		assert.deepEqual(cp?.overrides, { "disc-1": { context: 200000 } }, "pins follow the ids this connect offers");
		assert.deepEqual(cp?.manualModels, ["disc-1", "m2"]);
	});
});
