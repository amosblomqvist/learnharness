/**
 * Empty environment variables are absent, matching pi-ai's truthy env-key
 * reads: an empty OPENAI_API_KEY must not shadow a valid file key, an
 * empty-only GROQ_API_KEY must not mark the provider present, and an empty
 * CUSTOM_OPENAI_API_KEY must not own the custom endpoint's key. Isolated in
 * its own process like fresh-env-keys.test.ts because boot snapshots env.
 * Throwaway values only — never real secrets.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, test } from "node:test";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-empty-env-keys-"));
const authFile = path.join(scratch, "auth.json");
const settingsFile = path.join(scratch, "settings.json");
const bindingId = "a".repeat(32);
const baseUrl = "http://old/v1";
const OPENAI_FILE = "sk-file-openai-valid-0123456789";
const CUSTOM_FILE = "custom-file-key";
const binding = { version: 1, id: bindingId, authMode: "apiKey", baseUrl, fileKeyBaseUrl: baseUrl };

function seedAuth(extra: Record<string, unknown> = {}) {
	fs.writeFileSync(authFile, JSON.stringify({
		OPENAI_API_KEY: OPENAI_FILE,
		CUSTOM_OPENAI_API_KEY: CUSTOM_FILE,
		__learnharness_custom_provider_binding: JSON.stringify(binding),
		...extra,
	}));
}
function seedSettings() {
	fs.writeFileSync(settingsFile, JSON.stringify({
		version: 1,
		customProvider: { baseUrl, authMode: "apiKey", credentialBindingId: bindingId, models: [{ id: "m" }] },
	}));
}
seedAuth();
seedSettings();

const originalEnv = process.env;
const originalFetch = globalThis.fetch;
process.env = {
	...(originalEnv.NODE_TEST_CONTEXT ? { NODE_TEST_CONTEXT: originalEnv.NODE_TEST_CONTEXT } : {}),
	...(originalEnv.NODE_OPTIONS ? { NODE_OPTIONS: originalEnv.NODE_OPTIONS } : {}),
	NODE_ENV: "test",
	HOME: scratch,
	LH_DATA_DIR: scratch,
	LH_AUTH_FILE: authFile,
	OPENAI_API_KEY: "",
	GROQ_API_KEY: "",
	CUSTOM_OPENAI_API_KEY: "",
};

// Boot after the empty env setup: snapshot + fill-gap run at import.
const keys = await import("../src/server/keys.ts");
const { authEnvRecord } = await import("../src/core/auth-env.ts");
const { CUSTOM_PROVIDER } = await import("../src/core/auth-keys.ts");
const { customAuthState } = await import("../src/server/custom-provider-auth.ts");
const { readCustomAuth } = await import("../src/store/auth.ts");
const route = await import("../app/api/custom-provider/route.ts");

const boot = {
	openaiEnv: process.env.OPENAI_API_KEY,
	customEnv: process.env.CUSTOM_OPENAI_API_KEY,
	realEnvHasOpenai: authEnvRecord().realEnv.has("OPENAI_API_KEY"),
	realEnvHasCustom: authEnvRecord().realEnv.has(CUSTOM_PROVIDER.envVar),
};

const get = (inspect = false) => route.GET(new Request(`http://localhost/api/custom-provider${inspect ? "?authMode=apiKey" : ""}`));
function post(body: unknown) {
	const etag = get().headers.get("etag")!;
	return route.POST(new Request("http://localhost/api/custom-provider", {
		method: "POST",
		headers: { origin: "http://localhost", "content-type": "application/json", "if-match": etag },
		body: JSON.stringify(body),
	}));
}

beforeEach(() => {
	fs.rmSync(scratch, { recursive: true, force: true });
	fs.mkdirSync(scratch, { recursive: true });
	seedAuth();
	seedSettings();
	process.env.OPENAI_API_KEY = "";
	process.env.GROQ_API_KEY = "";
	process.env.CUSTOM_OPENAI_API_KEY = "";
	globalThis.fetch = originalFetch;
});

after(() => {
	process.env = originalEnv;
	globalThis.fetch = originalFetch;
	fs.rmSync(scratch, { recursive: true, force: true });
});

test("empty OPENAI_API_KEY at boot is not real env and the file key is reflected live", () => {
	assert.equal(boot.realEnvHasOpenai, false);
	assert.equal(boot.openaiEnv, OPENAI_FILE, "fill-gap reflects the file key over the empty env");
	assert.equal(keys.keyValue("OPENAI_API_KEY"), OPENAI_FILE);
	const row = keys.keyStatuses().find((r) => r.id === "OPENAI_API_KEY")!;
	assert.equal(row.present, true);
	assert.equal(row.source, "file");
	assert.equal(row.shadowedByEnv, false);
	assert.equal(row.masked, `…${OPENAI_FILE.slice(-4)} (${OPENAI_FILE.length} chars)`);
});

test("keyValue falls back to the file for an empty live env and keeps non-empty env precedence", () => {
	assert.equal(keys.keyValue("OPENAI_API_KEY"), OPENAI_FILE);
	process.env.OPENAI_API_KEY = "sk-env-live-value-0123456789";
	assert.equal(keys.keyValue("OPENAI_API_KEY"), "sk-env-live-value-0123456789");
});

test("empty-only GROQ_API_KEY is absent for presence and status rows", () => {
	assert.equal(keys.keyValue("GROQ_API_KEY"), undefined);
	assert.equal(keys.providerKeyPresent("groq"), false);
	assert.equal(keys.keyStatuses().some((row) => row.id === "GROQ_API_KEY"), false);
	const projected = keys.resolveKeyStatuses(
		{},
		{ GROQ_API_KEY: "" },
		new Set(["GROQ_API_KEY"]),
		new Set(["GROQ_API_KEY"]),
	);
	assert.equal(projected.some((row) => row.id === "GROQ_API_KEY"), false);
});

test("resolveKeyStatuses ignores empty env values while preserving file fallback and env shadow", () => {
	const emptyOnly = keys.resolveKeyStatuses(
		{},
		{ DEEPGRAM_API_KEY: "" },
		new Set(["DEEPGRAM_API_KEY"]),
	);
	const deepgram = emptyOnly.find((row) => row.id === "DEEPGRAM_API_KEY")!;
	assert.equal(deepgram.present, false);
	assert.equal(deepgram.source, "none");
	assert.equal(deepgram.masked, null);
	assert.equal(deepgram.shadowedByEnv, false);

	const fileRow = keys.resolveKeyStatuses(
		{ OPENAI_API_KEY: OPENAI_FILE },
		{ OPENAI_API_KEY: "" },
		new Set(["OPENAI_API_KEY"]),
		new Set(["OPENAI_API_KEY"]),
	).find((row) => row.id === "OPENAI_API_KEY")!;
	assert.equal(fileRow.present, true);
	assert.equal(fileRow.source, "file");
	assert.equal(fileRow.shadowedByEnv, false);
	assert.equal(fileRow.masked, `…${OPENAI_FILE.slice(-4)} (${OPENAI_FILE.length} chars)`);

	const envValue = "sk-env-shadowing-0123456789";
	const envRow = keys.resolveKeyStatuses(
		{ OPENAI_API_KEY: OPENAI_FILE },
		{ OPENAI_API_KEY: envValue },
		new Set(["OPENAI_API_KEY"]),
		new Set(["OPENAI_API_KEY"]),
	).find((row) => row.id === "OPENAI_API_KEY")!;
	assert.equal(envRow.present, true);
	assert.equal(envRow.source, "env");
	assert.equal(envRow.shadowedByEnv, true);
	assert.equal(envRow.masked, `…${envValue.slice(-4)} (${envValue.length} chars)`);
});

test("empty CUSTOM_OPENAI_API_KEY reports the file key and file ownership, not env", () => {
	assert.equal(boot.realEnvHasCustom, false);
	assert.equal(boot.customEnv, CUSTOM_FILE, "fill-gap reflected the file key over the empty env");
	const state = customAuthState(true);
	assert.equal(state.readable, true);
	assert.equal(state.source, "file");
	assert.equal(state.key, CUSTOM_FILE);
	assert.equal(state.fileKey, CUSTOM_FILE);
	assert.equal(state.binding?.id, bindingId);
	const row = keys.keyStatuses().find((r) => r.id === CUSTOM_PROVIDER.envVar)!;
	assert.equal(row.present, true);
	assert.equal(row.source, "file");
	assert.equal(row.shadowedByEnv, false);
	assert.equal(row.masked, "••••");
});

test("custom endpoint GET reports file source and POST reuses the file-bound key with empty env", async () => {
	const body = await (await get(true)).json();
	assert.equal(body.keyPresent, true);
	assert.equal(body.keySource, "file");
	assert.equal(body.keyReuseRequired, false);

	const requests: { url: string; authorization: string | null }[] = [];
	globalThis.fetch = async (url, init) => {
		requests.push({ url: String(url), authorization: new Headers(init?.headers).get("authorization") });
		return Response.json({ data: [{ id: "m" }] });
	};
	const res = await post({ baseUrl, authMode: "apiKey" });
	assert.equal(res.status, 200);
	assert.equal(requests.length, 1);
	assert.equal(requests[0]!.authorization, `Bearer ${CUSTOM_FILE}`);
	assert.equal(customAuthState(true).source, "file");
	assert.equal(readCustomAuth().fileKey(), CUSTOM_FILE);
});

test("custom endpoint POST reuses the file key at a new URL with explicit consent under empty env", async () => {
	const requests: string[] = [];
	globalThis.fetch = async (_url, init) => {
		requests.push(new Headers(init?.headers).get("authorization") ?? "");
		return Response.json({ data: [{ id: "m" }] });
	};
	const res = await post({ baseUrl: "http://new/v1", authMode: "apiKey", reuseKey: true });
	assert.equal(res.status, 200);
	assert.deepEqual(requests, [`Bearer ${CUSTOM_FILE}`]);
	const state = customAuthState(true);
	assert.equal(state.source, "file");
	assert.equal(state.key, CUSTOM_FILE);
	assert.equal(state.binding?.fileKeyBaseUrl, "http://new/v1");
});

test("custom endpoint POST saves a supplied key when env is empty and preserves unrelated auth entries", async () => {
	fs.writeFileSync(authFile, JSON.stringify({ FUTURE_PLANS_TOKEN: "keep-me" }));
	const none = customAuthState(true);
	assert.equal(none.source, "none");
	assert.equal(none.key, undefined);
	assert.equal((await (await get(true)).json()).keySource, "none");

	const requests: string[] = [];
	globalThis.fetch = async (_url, init) => {
		requests.push(new Headers(init?.headers).get("authorization") ?? "");
		return Response.json({ data: [{ id: "m" }] });
	};
	const res = await post({ baseUrl, authMode: "apiKey", key: "supplied-custom-key" });
	assert.equal(res.status, 200);
	assert.deepEqual(requests, ["Bearer supplied-custom-key"]);
	const stored = JSON.parse(fs.readFileSync(authFile, "utf8"));
	assert.equal(stored.FUTURE_PLANS_TOKEN, "keep-me");
	assert.equal(stored[CUSTOM_PROVIDER.envVar], "supplied-custom-key");
	const state = customAuthState(true);
	assert.equal(state.source, "file");
	assert.equal(state.key, "supplied-custom-key");
});
