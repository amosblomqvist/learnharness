import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, beforeEach, test } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lh-hex-stt-"));
const discoveryFile = path.join(tmp, "hex-discovery.json");
process.env.LH_HEX_DISCOVERY_FILE = discoveryFile;

const DISCOVERY = { port: 49731, token: "hex_testtoken123", apiVersion: "2", pid: 4242 };
const writeDiscovery = (value: object = DISCOVERY) => fs.writeFileSync(discoveryFile, JSON.stringify(value));
writeDiscovery();

const { HexSttError, hexSttStatus, hexSttStatusResponse, transcribeHex } = await import("../src/server/hex-stt.ts");

const originalFetch = globalThis.fetch;
beforeEach(() => writeDiscovery());
afterEach(() => { globalThis.fetch = originalFetch; });
after(() => {
	fs.rmSync(tmp, { recursive: true, force: true });
	delete process.env.LH_HEX_DISCOVERY_FILE;
});

function fakeFetch(reply: (url: string, init?: RequestInit) => Response | Promise<Response>) {
	const calls: { url: string; init?: RequestInit }[] = [];
	const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
		calls.push({ url: String(input), init });
		return reply(String(input), init);
	}) as typeof fetch;
	return { fn, calls };
}

const wavBytes = new Uint8Array([82, 73, 70, 70, 4, 0, 0, 0, 87, 65, 86, 69]);
const audio = () => new Blob([wavBytes], { type: "audio/wav" });

function allKeys(value: unknown): string[] {
	if (Array.isArray(value)) return value.flatMap(allKeys);
	if (value && typeof value === "object") return Object.entries(value).flatMap(([key, inner]) => [key, ...allKeys(inner)]);
	return [];
}

async function hexFailure(promise: Promise<unknown>): Promise<InstanceType<typeof HexSttError>> {
	const error = await promise.then(() => assert.fail("expected rejection"), (failure: unknown) => failure);
	if (!(error instanceof HexSttError)) assert.fail(`expected HexSttError, got ${String(error)}`);
	return error;
}

const failureMessages: { name: string; status: number; body: object; expected: number; message: RegExp }[] = [
	{ name: "401 wins over an upstream code", status: 401, body: { error: { code: "unknown-model", message: "UPSTREAMSECRET" } }, expected: 502, message: /Restart Hex/ },
	{ name: "cancelled", status: 503, body: { error: { code: "cancelled", message: "UPSTREAMSECRET" } }, expected: 502, message: /stopped/ },
	{ name: "model-load-failed", status: 500, body: { code: "model-load-failed", message: "UPSTREAMSECRET" }, expected: 502, message: /could not transcribe/ },
	{ name: "bare 500 with an unknown code", status: 500, body: { code: "mystery", message: "UPSTREAMSECRET" }, expected: 502, message: /could not transcribe/ },
	{ name: "unknown code", status: 418, body: { code: "teapot", message: "UPSTREAMSECRET" }, expected: 502, message: /Hex transcription failed/ },
];

test("status is ready with malformed model entries dropped, and the response never leaks token, port or pid", async () => {
	const { fn, calls } = fakeFetch(() => Response.json({ models: [
		{ id: "parakeet_unified_en", name: "Parakeet Unified EN", installed: true, languages: ["en"], supportsLanguageDetection: false },
		{ id: "parakeet_v3", name: "Parakeet V3", installed: false, languages: ["en", "pl", 7], supportsLanguageDetection: true },
		{ name: "missing id" }, { id: "" }, { id: 42, name: "bad id" }, null, "nonsense",
	] }));
	const status = await hexSttStatus({ fetchFn: fn, discoveryFile });
	assert.equal(status.state, "ready");
	if (status.state !== "ready") return;
	assert.deepEqual(status.models.map(model => model.id), ["parakeet_unified_en", "parakeet_v3"]);
	assert.deepEqual(status.models[1]!.languages, ["en", "pl"], "non-string languages are dropped");
	for (const model of status.models) {
		assert.equal(typeof model.name, "string");
		assert.equal(typeof model.installed, "boolean");
		assert.equal(typeof model.supportsLanguageDetection, "boolean");
	}
	assert.equal(calls.length, 1);
	assert.equal(calls[0]!.init?.method, "GET");
	assert.equal(calls[0]!.init?.redirect, "error");
	assert.equal(calls[0]!.init?.cache, "no-store");
	assert.equal(new URL(calls[0]!.url).origin, "http://127.0.0.1:49731");
	assert.equal(new Headers(calls[0]!.init?.headers).get("authorization"), "Bearer hex_testtoken123");

	const res = await hexSttStatusResponse({ fetchFn: fn, discoveryFile });
	assert.equal(res.status, 200);
	assert.equal(res.headers.get("cache-control"), "no-store");
	const body = await res.json();
	assert.equal(body.state, "ready");
	for (const forbidden of ["token", "port", "pid"]) assert.ok(!allKeys(body).includes(forbidden), forbidden);
	assert.doesNotMatch(JSON.stringify(body), /hex_testtoken123|49731|4242/);
});

test("a missing discovery file is not-running and makes no request", async () => {
	fs.rmSync(discoveryFile, { force: true });
	const { fn, calls } = fakeFetch(() => { assert.fail("must not contact Hex"); });
	assert.deepEqual(await hexSttStatus({ fetchFn: fn, discoveryFile }), { state: "not-running" });
	assert.equal(calls.length, 0);
	const res = await hexSttStatusResponse({ fetchFn: fn, discoveryFile });
	assert.deepEqual(await res.json(), { state: "not-running" });
	assert.equal(calls.length, 0);
});

test("another local API version is incompatible and makes no request", async () => {
	writeDiscovery({ ...DISCOVERY, apiVersion: "9" });
	const { fn, calls } = fakeFetch(() => { assert.fail("must not contact Hex"); });
	assert.deepEqual(await hexSttStatus({ fetchFn: fn, discoveryFile }), { state: "incompatible", apiVersion: "9" });
	assert.equal(calls.length, 0);
});

test("transcribeHex posts the WAV blob to the discovered port and returns the transcript", async () => {
	const { fn, calls } = fakeFetch((_url, init) => {
		assert.equal(init?.method, "POST");
		assert.equal(init?.redirect, "error");
		assert.equal(init?.cache, "no-store");
		const headers = new Headers(init?.headers);
		assert.equal(headers.get("authorization"), "Bearer hex_testtoken123");
		assert.equal(headers.get("content-type"), "audio/wav");
		assert.equal(headers.get("content-length"), String(wavBytes.byteLength));
		return Response.json({ transcript: "ola" });
	});
	assert.equal(await transcribeHex(audio(), "parakeet_v3", "pt", new AbortController().signal, { fetchFn: fn, discoveryFile }), "ola");
	const url = new URL(calls[0]!.url);
	assert.equal(url.origin, "http://127.0.0.1:49731");
	assert.equal(url.pathname, "/transcriptions");
	assert.equal(url.searchParams.get("model"), "parakeet_v3");
	assert.equal(url.searchParams.get("language"), "pt");
});

test("transcribeHex maps a known upstream code to a HexSttError without echoing upstream text", async () => {
	const { fn } = fakeFetch(() => Response.json({ error: { code: "unknown-model", message: "UPSTREAMSECRET" } }, { status: 400 }));
	const error = await transcribeHex(audio(), "gone-model", "en", new AbortController().signal, { fetchFn: fn, discoveryFile })
		.then(() => assert.fail("expected rejection"), (failure: unknown) => failure);
	assert.ok(error instanceof HexSttError);
	assert.equal(error.status, 503);
	assert.match(error.message, /gone-model/);
	assert.doesNotMatch(error.message, /UPSTREAMSECRET/);
});

test("GET /api/stt/hex returns the status document from the default discovery file", async () => {
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		assert.equal(new URL(String(input)).origin, "http://127.0.0.1:49731");
		assert.equal(new Headers(init?.headers).get("authorization"), "Bearer hex_testtoken123");
		return Response.json({ models: [{ id: "parakeet_unified_en", name: "Parakeet Unified EN", installed: true, languages: ["en"], supportsLanguageDetection: false }] });
	}) as typeof fetch;
	const { GET } = await import("../app/api/stt/hex/route.ts");
	const res = await GET();
	const body = await res.json();
	assert.equal(body.state, "ready");
	assert.equal(body.models[0].id, "parakeet_unified_en");
	assert.doesNotMatch(JSON.stringify(body), /hex_testtoken123|49731|4242/);
});

test("status reports unreachable when the model list fails or is unreadable, after one attempt", async () => {
	const cases: { name: string; reply: () => Response | Promise<Response> }[] = [
		{ name: "upstream error", reply: () => new Response("boom", { status: 500 }) },
		{ name: "transport rejection", reply: () => { throw new TypeError("fetch failed"); } },
		{ name: "unparseable body", reply: () => new Response("not json") },
	];
	for (const { name, reply } of cases) {
		const { fn, calls } = fakeFetch(reply);
		assert.deepEqual(await hexSttStatus({ fetchFn: fn, discoveryFile }), { state: "unreachable" }, name);
		assert.equal(calls.length, 1, name);
	}
});

test("unusable discovery documents read as not-running without contacting Hex", async () => {
	const cases: { name: string; raw: string }[] = [
		{ name: "torn JSON", raw: "{" },
		{ name: "top-level array", raw: "[]" },
		{ name: "non-numeric port", raw: JSON.stringify({ ...DISCOVERY, port: "x" }) },
		{ name: "empty token", raw: JSON.stringify({ ...DISCOVERY, token: "" }) },
		{ name: "oversized document with valid fields after the padding", raw: JSON.stringify({ padding: "x".repeat(17 * 1024), ...DISCOVERY }) },
		{ name: "non-string apiVersion", raw: JSON.stringify({ ...DISCOVERY, apiVersion: 2 }) },
	];
	for (const { name, raw } of cases) {
		fs.writeFileSync(discoveryFile, raw);
		const { fn, calls } = fakeFetch(() => { assert.fail("must not contact Hex"); });
		assert.deepEqual(await hexSttStatus({ fetchFn: fn, discoveryFile }), { state: "not-running" }, name);
		assert.equal(calls.length, 0, name);
	}
});

test("parseModels accepts a bare array and fills defaults for missing fields", async () => {
	const { fn } = fakeFetch(() => Response.json([
		{ id: "bare", name: "Bare", installed: "yes", languages: ["en"], supportsLanguageDetection: "yes" },
		{ id: "no-name", supportsLanguageDetection: 1 },
	]));
	const status = await hexSttStatus({ fetchFn: fn, discoveryFile });
	assert.equal(status.state, "ready");
	if (status.state !== "ready") return;
	assert.deepEqual(status.models.map(model => model.id), ["bare", "no-name"]);
	assert.equal(status.models[0]!.installed, false, "non-boolean installed coerces false");
	assert.equal(status.models[0]!.supportsLanguageDetection, false, "non-boolean detection coerces false");
	assert.equal(status.models[1]!.name, "no-name", "a missing name falls back to the id");
	assert.equal(status.models[1]!.supportsLanguageDetection, false);
	for (const model of status.models) assert.equal(typeof model.supportsLanguageDetection, "boolean");
});

test("transcribeHex maps connection refusal to not-running and other transport failures to generic", async () => {
	const refused = Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
	const notRunning = await hexFailure(transcribeHex(audio(), "parakeet_v3", "en", new AbortController().signal, { fetchFn: fakeFetch(() => { throw refused; }).fn, discoveryFile }));
	assert.equal(notRunning.status, 503);
	assert.match(notRunning.message, /not running/i);

	const generic = await hexFailure(transcribeHex(audio(), "parakeet_v3", "en", new AbortController().signal, { fetchFn: fakeFetch(() => Promise.reject(new TypeError("fetch failed"))).fn, discoveryFile }));
	assert.equal(generic.status, 502);
	assert.match(generic.message, /Hex transcription failed/);
});

test("a malformed Hex success body is a generic 502", async () => {
	for (const reply of [() => Response.json({ transcript: 42 }), () => new Response("not json")]) {
		const error = await hexFailure(transcribeHex(audio(), "parakeet_v3", undefined, new AbortController().signal, { fetchFn: fakeFetch(reply).fn, discoveryFile }));
		assert.equal(error.status, 502);
		assert.match(error.message, /Hex transcription failed/);
	}
});

test("queue-full is recognized from a bare error string or a top-level code", async () => {
	for (const body of [{ error: "queue-full" }, { code: "queue-full" }]) {
		const error = await hexFailure(transcribeHex(audio(), "parakeet_v3", "en", new AbortController().signal, { fetchFn: fakeFetch(() => Response.json(body, { status: 429 })).fn, discoveryFile }));
		assert.equal(error.status, 502);
		assert.match(error.message, /busy/);
	}
});

test("upstream status and code combinations map to fixed messages without echoing upstream text", async () => {
	for (const { name, status, body, expected, message } of failureMessages) {
		const error = await hexFailure(transcribeHex(audio(), "parakeet_v3", "en", new AbortController().signal, { fetchFn: fakeFetch(() => Response.json(body, { status })).fn, discoveryFile }));
		assert.equal(error.status, expected, name);
		assert.match(error.message, message, name);
		assert.doesNotMatch(error.message, /UPSTREAMSECRET/, name);
	}
});
