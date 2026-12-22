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
	assert.equal(new URL(calls[0]!.url).origin, "http://127.0.0.1:49731");
	assert.equal(new Headers(calls[0]!.init?.headers).get("authorization"), "Bearer hex_testtoken123");

	const res = await hexSttStatusResponse({ fetchFn: fn, discoveryFile });
	assert.equal(res.status, 200);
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
