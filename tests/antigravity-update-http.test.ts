import assert from "node:assert/strict";
import { test } from "node:test";
import { antigravityUpdateResponse, type AntigravityUpdateManager } from "../src/server/antigravity.ts";
import { parseAntigravitySettingsBody } from "../src/server/settings-body.ts";
import { sanitizeUserSettings } from "../src/core/settings.ts";
import type { AntigravityStatus } from "../src/core/contracts/antigravity.ts";

function request(headers: Record<string, string> = {}, method = "POST") {
	return new Request("http://localhost:3000/api/antigravity/update", {
		method, headers: { "x-learnharness-antigravity": "1", ...headers },
	});
}

test("update endpoint rejects unsafe and disabled requests without invoking the updater", async () => {
	const updates = { startUpdate: () => assert.fail("must not update") } as unknown as AntigravityUpdateManager;
	for (const headers of [{ origin: "https://example.com" }, { "sec-fetch-site": "cross-site" }, { "x-learnharness-antigravity": "" }] as Record<string, string>[]) {
		const result = await antigravityUpdateResponse(request(headers), { enabled: () => true, updates });
		assert.equal(result.status, 403);
	}
	assert.equal((await antigravityUpdateResponse(request(), { enabled: () => false, updates })).status, 403);
	assert.equal((await antigravityUpdateResponse(request({}, "GET"), { enabled: () => true, updates })).status, 405);
});

test("manual update refuses installation overlap and reports a busy process without retrying", async () => {
	let starts = 0;
	const updates = { startUpdate: () => { starts++; return { started: false, reason: "busy" }; } } as unknown as AntigravityUpdateManager;
	const deps = { enabled: () => true, updates, installing: () => true };
	assert.equal((await antigravityUpdateResponse(request(), deps)).status, 409);
	assert.equal(starts, 0);
	const response = await antigravityUpdateResponse(request(), { ...deps, installing: () => false });
	assert.equal(response.status, 409);
	assert.match((await response.json()).error, /in use/);
	assert.equal(starts, 1);
});

test("accepted manual update returns fresh status and does not become an automatic request", async () => {
	const updates = { startUpdate: (options: { automatic: boolean }) => {
		assert.equal(options.automatic, false);
		return { started: true };
	} } as unknown as AntigravityUpdateManager;
	const response = await antigravityUpdateResponse(request(), {
		enabled: () => true, installing: () => false, updates,
		inspect: async () => ({ updates: { busy: true } }) as AntigravityStatus,
	});
	assert.equal(response.status, 202);
	assert.equal((await response.json()).updates.busy, true);
	assert.equal(response.headers.get("cache-control"), "no-store");
});

test("auto-update, telemetry, ackContextPreloading, and autoRetryEmptyResponses options persist and reject non-boolean input", () => {
	assert.deepEqual(
		parseAntigravitySettingsBody({
			enabled: true,
			autoUpdate: false,
			disableTelemetry: false,
			ackContextPreloading: true,
			autoRetryEmptyResponses: true,
		}),
		{
			ok: true,
			settings: {
				enabled: true,
				autoUpdate: false,
				disableTelemetry: false,
				ackContextPreloading: true,
				autoRetryEmptyResponses: true,
			},
		},
	);
	assert.equal(parseAntigravitySettingsBody({ autoUpdate: "false" }).ok, false);
	assert.equal(parseAntigravitySettingsBody({ disableTelemetry: "false" }).ok, false);
	assert.equal(parseAntigravitySettingsBody({ ackContextPreloading: "true" }).ok, false);
	assert.equal(parseAntigravitySettingsBody({ autoRetryEmptyResponses: "true" }).ok, false);
	assert.equal(sanitizeUserSettings({ version: 1, antigravity: { enabled: true, autoUpdate: false } })?.antigravity?.autoUpdate, false);
	assert.equal(sanitizeUserSettings({ version: 1, antigravity: { enabled: true, autoUpdate: "false" } })?.antigravity?.autoUpdate, undefined);
	assert.equal(sanitizeUserSettings({ version: 1, antigravity: { enabled: true, disableTelemetry: false } })?.antigravity?.disableTelemetry, false);
	assert.equal(sanitizeUserSettings({ version: 1, antigravity: { enabled: true, disableTelemetry: "false" } })?.antigravity?.disableTelemetry, undefined);
	assert.equal(sanitizeUserSettings({ version: 1, antigravity: { enabled: true, ackContextPreloading: true } })?.antigravity?.ackContextPreloading, true);
	assert.equal(sanitizeUserSettings({ version: 1, antigravity: { enabled: true, ackContextPreloading: "true" } })?.antigravity?.ackContextPreloading, undefined);
	assert.equal(sanitizeUserSettings({ version: 1, antigravity: { enabled: true, autoRetryEmptyResponses: true } })?.antigravity?.autoRetryEmptyResponses, true);
	assert.equal(sanitizeUserSettings({ version: 1, antigravity: { enabled: true, autoRetryEmptyResponses: "true" } })?.antigravity?.autoRetryEmptyResponses, undefined);
});

test("an inaccessible update state is reported as unavailable, not an unsupported installation", async () => {
	const updates = { startUpdate: () => ({ started: false, reason: "unavailable" }) } as unknown as AntigravityUpdateManager;
	const response = await antigravityUpdateResponse(request(), { enabled: () => true, installing: () => false, updates });
	assert.equal(response.status, 503);
	assert.match((await response.json()).error, /update state/);
});
