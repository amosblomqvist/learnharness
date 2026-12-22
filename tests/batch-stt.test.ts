import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, test } from "node:test";
import { DICTATION_MAX_PCM_BYTES } from "../src/core/dictation.ts";
import type { DictationSettings } from "../src/core/settings.ts";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lh-batch-stt-"));
const authFile = path.join(tmp, "auth.json");
const hexDiscoveryFile = path.join(tmp, "hex-discovery.json");
process.env.LH_AUTH_FILE = authFile;
process.env.LH_DATA_DIR = path.join(tmp, "data");
process.env.LH_IGNORE_ENV_KEYS = "1";
fs.writeFileSync(authFile, "{}");
const { batchTranscriptionPost } = await import("../src/server/batch-stt.ts");
const { transcribeHex } = await import("../src/server/hex-stt.ts");
const { customSttKeyGet, customSttKeyMutation } = await import("../src/server/custom-stt-key.ts");
const { writeSettings } = await import("../src/store/settings.ts");
const { authStore, writeCustomSttAuth } = await import("../src/store/auth.ts");
const { PUT: putSettings } = await import("../app/api/settings/[section]/route.ts");
const { GET: getSettings } = await import("../app/api/settings/route.ts");
const { SETTINGS_FILE } = await import("../config.ts");

const defaults: Required<DictationSettings> = {
	engine: "openai", language: "en", customBaseUrl: "", customModel: "", groqModel: "whisper-large-v3-turbo", hexModel: "parakeet_unified_en",
};
const pcm = new Uint8Array([0, 0, 1, 128, 255, 127]);
const fakeKeys = { OPENAI_API_KEY: "fake-openai", GROQ_API_KEY: "fake-groq", unknown: { preserve: true } };
const base = "http://localhost:8000/v1";
const custom = { ...defaults, engine: "custom", customBaseUrl: base, customModel: "whisper" } as const;

beforeEach(() => {
	fs.writeFileSync(authFile, JSON.stringify(fakeKeys));
	fs.writeFileSync(hexDiscoveryFile, JSON.stringify({ port: 49731, token: "hex_testtoken123", apiVersion: "2", pid: 4242 }));
	writeSettings({ version: 1, dictation: defaults });
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function recording(config: Required<DictationSettings> = defaults, options: RequestInit = {}) {
	return new Request(`http://localhost/api/stt/transcribe/${config.engine}`, {
		method: "POST", body: pcm, ...options,
		headers: { "content-type": "application/octet-stream", "x-dictation-config": encodeURIComponent(JSON.stringify(config)), ...options.headers },
	});
}
/** A recording whose config header omits one key entirely, as an older client
 *  or another engine's caller would send it. */
function recordingWithout(omitted: string, config: Required<DictationSettings> = defaults, options: RequestInit = {}) {
	const header = { ...config } as Record<string, unknown>;
	delete header[omitted];
	return new Request(`http://localhost/api/stt/transcribe/${config.engine}`, {
		method: "POST", body: pcm, ...options,
		headers: { "content-type": "application/octet-stream", "x-dictation-config": encodeURIComponent(JSON.stringify(header)), ...options.headers },
	});
}
const never = async () => { assert.fail("unexpected transcription"); };
const neverHex: typeof transcribeHex = async () => { assert.fail("unexpected Hex transcription"); };
function deps(fetchFn: typeof fetch = never, local = never, hex: typeof transcribeHex = neverHex) { return { fetchFn, local, hex }; }
/** Inject the real Hex engine against a fake discovery file and transport,
 *  so the fetch stub sees exactly the request Hex would receive. */
function hexWith(fetchFn: typeof fetch): typeof transcribeHex {
	return (audio, model, languageHint, signal, hexDeps) =>
		transcribeHex(audio, model, languageHint, signal, { ...(hexDeps ?? {}), fetchFn, discoveryFile: hexDiscoveryFile });
}
function mutation(method: string, body: object) {
	return customSttKeyMutation(new Request("http://localhost/api/stt/custom-key", {
		method, body: JSON.stringify(body), headers: { "content-type": "application/json" },
	}));
}
const getKey = () => customSttKeyGet(new Request("http://localhost/api/stt/custom-key"));

test("settings reports the live engine choice, without exposing credentials or persisting defaults", async () => {
	writeSettings({ version: 1, dictation: { language: "pl" } });
	const first = await getSettings();
	assert.equal(first.headers.get("cache-control"), "no-store");
	const absent = await first.json();
	assert.equal(absent.dictationEngine, null, "unrelated API keys never select dictation");
	assert.equal(absent.settings.dictation.engine, undefined);
	fs.writeFileSync(authFile, JSON.stringify({ ...fakeKeys, DEEPGRAM_API_KEY: "fake-deepgram" }));
	const legacy = await (await getSettings()).json();
	assert.equal(legacy.dictationEngine, "deepgram");
	assert.equal(legacy.settings.dictation.engine, undefined);
	assert.ok(!JSON.stringify(legacy).includes("fake-deepgram"));
	writeSettings({ version: 1, dictation: { engine: "parakeet" } });
	assert.equal((await (await getSettings()).json()).dictationEngine, "parakeet");
});

test("malformed persisted engine cannot fall back to a legacy Deepgram key", async () => {
	fs.writeFileSync(authFile, JSON.stringify({ ...fakeKeys, DEEPGRAM_API_KEY: "fake-deepgram" }));
	for (const raw of [
		'{', 'null', '[]',
		...([null, [], "parakeet", { engine: null }, { engine: "not-an-engine" }, { engine: 7 }].map(dictation => JSON.stringify({ version: 1, dictation }))),
	]) {
		fs.writeFileSync(SETTINGS_FILE, raw);
		const body = await (await getSettings()).json();
		assert.equal(body.dictationEngine, undefined, `invalid routing: ${raw}`);
	}
	fs.rmSync(SETTINGS_FILE);
	assert.equal((await (await getSettings()).json()).dictationEngine, "deepgram", "genuinely absent settings are legacy eligible");
});

test("unreadable settings cannot fall back to a legacy Deepgram key", async (t) => {
	fs.writeFileSync(authFile, JSON.stringify({ ...fakeKeys, DEEPGRAM_API_KEY: "fake-deepgram" }));
	const read = fs.readFileSync;
	// The independent file-access read succeeds. It must not serve as proof
	// that the subsequent authoritative settings snapshot was readable.
	let settingsReads = 0;
	t.mock.method(fs, "readFileSync", (...args: unknown[]) => {
		if (args[0] === SETTINGS_FILE && ++settingsReads > 1) throw Object.assign(new Error("synthetic unreadable settings"), { code: "EACCES" });
		return Reflect.apply(read, fs, args);
	});
	const body = await (await getSettings()).json();
	assert.equal(body.fileAccessError, undefined);
	assert.equal(body.dictationEngine, undefined);
	assert.equal(body.settings, null);
});

for (const engine of ["openai", "groq", "custom"] as const) {
	test(`${engine} receives one WAV multipart request with correct model/language and own credential`, async () => {
		const config = { ...defaults, ...(engine === "custom" ? custom : {}), engine, language: "pt-BR", groqModel: "whisper-large-v3" } as const;
		writeSettings({ version: 1, dictation: config });
		if (engine === "custom") assert.equal((await mutation("PUT", { baseUrl: base, key: "fake-custom" })).status, 200);
		let calls = 0;
		const result = await batchTranscriptionPost(recording(config), engine, deps(async (url, init) => {
			calls++;
			assert.equal(String(url), engine === "openai" ? "https://api.openai.com/v1/audio/transcriptions" : engine === "groq" ? "https://api.groq.com/openai/v1/audio/transcriptions" : `${base}/audio/transcriptions`);
			assert.equal(init?.redirect, "error");
			assert.equal(init?.method, "POST");
			assert.equal(new Headers(init?.headers).get("authorization"), `Bearer fake-${engine}`);
			const form = init?.body as FormData;
			assert.equal(form.get("model"), engine === "openai" ? "gpt-transcribe" : engine === "groq" ? "whisper-large-v3" : "whisper");
			assert.equal(form.get("language"), "pt");
			assert.equal(form.get("response_format"), "json");
			const file = form.get("file") as File;
			assert.equal(file.type, "audio/wav");
			const wav = Buffer.from(await file.arrayBuffer());
			assert.equal(wav.toString("ascii", 0, 4), "RIFF");
			assert.equal(wav.readUInt32LE(4), 36 + pcm.length);
			assert.equal(wav.toString("ascii", 8, 16), "WAVEfmt ");
			assert.equal(wav.readUInt16LE(20), 1);
			assert.equal(wav.readUInt16LE(22), 1);
			assert.equal(wav.readUInt32LE(24), 16000);
			assert.equal(wav.readUInt16LE(34), 16);
			assert.equal(wav.readUInt32LE(40), pcm.length);
			assert.deepEqual(wav.subarray(44), Buffer.from(pcm));
			return Response.json({ text: "Olá" });
		}));
		assert.equal(calls, 1);
		assert.equal(result.status, 200);
		assert.deepEqual(await result.json(), { text: "Olá" });
	});
}

test("keyless custom and multilingual omit authorization and language; other cloud keys cannot substitute", async () => {
	const config = { ...custom, language: "multi" } as const;
	writeSettings({ version: 1, dictation: config });
	writeCustomSttAuth({ baseUrl: `${base}/another`, key: "wrong-target" });
	let called = false;
	const res = await batchTranscriptionPost(recording(config), "custom", deps(async (_url, init) => {
		called = true;
		assert.equal(new Headers(init?.headers).has("authorization"), false);
		assert.equal((init?.body as FormData).has("language"), false);
		return Response.json({ text: "" });
	}));
	assert.equal(called, true);
	assert.equal(res.status, 200);
});

test("a saved Chinese regional preference is sent only as the generic batch language hint", async () => {
	const config = { ...defaults, language: "zh-HK" } as const;
	writeSettings({ version: 1, dictation: config });
	const res = await batchTranscriptionPost(recording(config), "openai", deps(async (_url, init) => {
		assert.equal((init?.body as FormData).get("language"), "zh");
		return Response.json({ text: "文字" });
	}));
	assert.equal(res.status, 200);
});

test("Parakeet receives unchanged PCM and ignores unrelated language/model settings", async () => {
	const config = { ...defaults, engine: "parakeet" } as const;
	writeSettings({ version: 1, dictation: { ...config, language: "fr", groqModel: "whisper-large-v3" } });
	const res = await batchTranscriptionPost(recording(config), "parakeet", {
		fetchFn: never, hex: neverHex,
		local: async (audio, signal) => {
			assert.equal(signal.aborted, false);
			assert.deepEqual(audio, pcm);
			return "offline text";
		},
	});
	assert.deepEqual(await res.json(), { text: "offline text" });
});

test("Hex receives one authenticated WAV request with model and language, and only the transcript returns", async () => {
	const config = { ...defaults, engine: "hex", hexModel: "parakeet_v3", language: "pt-BR" } as const;
	writeSettings({ version: 1, dictation: config });
	let calls = 0;
	const res = await batchTranscriptionPost(recording(config), "hex", deps(never, never, hexWith(async (url, init) => {
		calls++;
		assert.equal(init?.method, "POST");
		const parsed = new URL(String(url));
		assert.equal(parsed.origin, "http://127.0.0.1:49731");
		assert.equal(parsed.pathname, "/transcriptions");
		assert.equal(parsed.searchParams.get("model"), "parakeet_v3");
		assert.equal(parsed.searchParams.get("language"), "pt");
		const headers = new Headers(init?.headers);
		assert.equal(headers.get("authorization"), "Bearer hex_testtoken123");
		assert.equal(headers.get("content-type"), "audio/wav");
		const body = init?.body instanceof Uint8Array ? init.body : new Uint8Array(await (init!.body as Blob).arrayBuffer());
		assert.equal(headers.get("content-length"), String(body.byteLength));
		assert.equal(Buffer.from(body.subarray(0, 4)).toString("ascii"), "RIFF");
		assert.equal(Buffer.from(body.subarray(8, 12)).toString("ascii"), "WAVE");
		assert.deepEqual(body.subarray(44), new Uint8Array(pcm));
		return Response.json({ transcript: "ola" });
	})));
	assert.equal(calls, 1);
	assert.equal(res.status, 200);
	const text = await res.text();
	assert.deepEqual(JSON.parse(text), { text: "ola" });
	assert.doesNotMatch(text, /hex_testtoken123/);
});

test("Hex multilingual recording omits the language parameter", async () => {
	const config = { ...defaults, engine: "hex", hexModel: "parakeet_v3", language: "multi" } as const;
	writeSettings({ version: 1, dictation: config });
	let seen = "";
	const res = await batchTranscriptionPost(recording(config), "hex", deps(never, never, hexWith(async (url) => {
		seen = String(url);
		return Response.json({ transcript: "hello" });
	})));
	assert.equal(res.status, 200);
	assert.equal(seen, "http://127.0.0.1:49731/transcriptions?model=parakeet_v3");
});

test("a Hex model changed after the recording snapshot is stale, with no Hex call", async () => {
	const config = { ...defaults, engine: "hex", hexModel: "parakeet_v3" } as const;
	writeSettings({ version: 1, dictation: { ...config, hexModel: "parakeet_unified_en" } });
	const res = await batchTranscriptionPost(recording(config), "hex", deps());
	assert.equal(res.status, 409);
});

test("Hex is refused before transport when it is not running or speaks another API version", async () => {
	const config = { ...defaults, engine: "hex" } as const;
	writeSettings({ version: 1, dictation: config });
	let calls = 0;
	const counted = () => hexWith(async () => { calls++; return Response.json({ transcript: "x" }); });
	fs.rmSync(hexDiscoveryFile, { force: true });
	let res = await batchTranscriptionPost(recording(config), "hex", deps(never, never, counted()));
	assert.equal(res.status, 503);
	assert.match((await res.json()).message, /not running/i);
	assert.equal(calls, 0);
	fs.writeFileSync(hexDiscoveryFile, JSON.stringify({ port: 49731, token: "hex_testtoken123", apiVersion: "1", pid: 4242 }));
	res = await batchTranscriptionPost(recording(config), "hex", deps(never, never, counted()));
	assert.equal(res.status, 503);
	assert.match((await res.json()).message, /local API 1/);
	assert.equal(calls, 0);
});

test("Hex upstream failures map to setup or transient statuses and never echo upstream text", async () => {
	const config = { ...defaults, engine: "hex", hexModel: "parakeet_v3" } as const;
	writeSettings({ version: 1, dictation: config });
	const cases = [
		{ code: "unknown-model", upstream: 400, expected: 503, message: /is not available/ },
		{ code: "model-not-ready", upstream: 409, expected: 503, message: /Install/ },
		{ code: "unsupported-model", upstream: 400, expected: 503, message: /does not support/ },
		{ code: "queue-full", upstream: 429, expected: 502, message: /busy/ },
		{ code: "transcription-failed", upstream: 500, expected: 502, message: /could not transcribe/ },
	];
	for (const { code, upstream, expected, message } of cases) {
		let calls = 0;
		const res = await batchTranscriptionPost(recording(config), "hex", deps(never, never, hexWith(async () => {
			calls++;
			return Response.json({ code, error: { code, message: "UPSTREAMSECRET" }, message: "UPSTREAMSECRET" }, { status: upstream });
		})));
		assert.equal(res.status, expected, code);
		assert.equal(calls, 1, code);
		const text = await res.text();
		assert.match(JSON.parse(text).message, message, code);
		assert.doesNotMatch(text, /UPSTREAMSECRET/, code);
	}
});

test("the strict Hex model header applies only to Hex recordings", async () => {
	writeSettings({ version: 1, dictation: defaults });
	let res = await batchTranscriptionPost(recordingWithout("hexModel"), "openai", deps(async () => Response.json({ text: "ok" })));
	assert.equal(res.status, 200);
	assert.deepEqual(await res.json(), { text: "ok" });
	const hexConfig = { ...defaults, engine: "hex", hexModel: "parakeet_v3" } as const;
	writeSettings({ version: 1, dictation: hexConfig });
	res = await batchTranscriptionPost(recordingWithout("hexModel", hexConfig), "hex", deps());
	assert.equal(res.status, 400);
});

test("an empty Hex model snapshot is stale and a non-string one is a malformed recording header", async () => {
	const empty = { ...defaults, engine: "hex", hexModel: "" } as const;
	writeSettings({ version: 1, dictation: empty });
	let res = await batchTranscriptionPost(recording(empty), "hex", deps());
	assert.equal(res.status, 409);
	assert.match((await res.json()).message, /settings changed/);
	const malformed = { ...defaults, engine: "hex", hexModel: 7 as unknown as string } as const;
	res = await batchTranscriptionPost(recording(malformed), "hex", deps());
	assert.equal(res.status, 400);
});

test("cancelling a pending Hex transcription returns 499 and no transcript", async () => {
	const controller = new AbortController();
	const config = { ...defaults, engine: "hex", hexModel: "parakeet_v3" } as const;
	writeSettings({ version: 1, dictation: config });
	let calls = 0;
	const res = await batchTranscriptionPost(recording(config, { signal: controller.signal }), "hex", deps(never, never, hexWith((_url, init) => {
		calls++;
		return new Promise<Response>((_resolve, reject) => {
			init?.signal?.addEventListener("abort", () => reject(new DOMException("The operation was aborted.", "AbortError")), { once: true });
			setTimeout(() => controller.abort(), 0);
		});
	})));
	assert.equal(calls, 1);
	assert.equal(res.status, 499);
	assert.deepEqual(await res.json(), { message: "Dictation cancelled." });
});

test("reject mismatched engine, malformed settings, changed relevant config, and unsupported engine before transport", async () => {
	assert.equal((await batchTranscriptionPost(recording(), "groq", deps())).status, 400);
	assert.equal((await batchTranscriptionPost(recording(), "deepgram", deps())).status, 404);
	assert.equal((await batchTranscriptionPost(recording(defaults, { headers: { "x-dictation-config": "%" } }), "openai", deps())).status, 400);
	assert.equal((await batchTranscriptionPost(recording({ ...defaults, language: "fr" }), "openai", deps())).status, 409);
	assert.equal((await batchTranscriptionPost(recording(custom), "custom", deps())).status, 409);
	writeSettings({ version: 1, dictation: custom });
	assert.equal((await batchTranscriptionPost(recording({ ...custom, customBaseUrl: `${base}/other` }), "custom", deps())).status, 409);
	assert.equal((await batchTranscriptionPost(recording({ ...custom, customModel: "other" }), "custom", deps())).status, 409);
});

test("recheck endpoint after streaming upload, not just at admission", async () => {
	writeSettings({ version: 1, dictation: custom });
	const body = new ReadableStream<Uint8Array>({ pull(controller) {
		writeSettings({ version: 1, dictation: { ...custom, customBaseUrl: `${base}/new` } });
		controller.enqueue(pcm);
		controller.close();
	} });
	const r = recording(custom, { body, duplex: "half" } as RequestInit);
	assert.equal((await batchTranscriptionPost(r, "custom", deps())).status, 409);
});

test("reject empty, odd, oversized, or non-PCM bodies; stream cap works without Content-Length", async () => {
	for (const body of [new Uint8Array(), new Uint8Array(1)]) {
		assert.equal((await batchTranscriptionPost(recording(defaults, { body }), "openai", deps())).status, 400);
	}
	assert.equal((await batchTranscriptionPost(recording(defaults, { headers: { "content-type": "audio/wav" } }), "openai", deps())).status, 415);
	assert.equal((await batchTranscriptionPost(recording(defaults, { headers: { "content-length": String(DICTATION_MAX_PCM_BYTES + 2) } }), "openai", deps())).status, 413);
	let cancelled = false;
	const body = new ReadableStream<Uint8Array>({
		pull(controller) { controller.enqueue(new Uint8Array(DICTATION_MAX_PCM_BYTES + 2)); },
		cancel() { cancelled = true; },
	});
	assert.equal((await batchTranscriptionPost(recording(defaults, { body, duplex: "half" } as RequestInit), "openai", deps())).status, 413);
	assert.equal(cancelled, true);
});

test("missing cloud key fails closed; malformed, oversized and upstream rejected responses never expose raw error", async () => {
	fs.writeFileSync(authFile, "{}");
	assert.equal((await batchTranscriptionPost(recording(), "openai", deps())).status, 503);
	fs.writeFileSync(authFile, JSON.stringify(fakeKeys));
	for (const response of [Response.json({ text: 42 }), new Response("sensitive upstream credential", { status: 401 }), new Response("x".repeat(1024 * 1024 + 1))]) {
		const res = await batchTranscriptionPost(recording(), "openai", deps(async () => response));
		assert.equal(res.status, 502);
		assert.doesNotMatch(await res.text(), /sensitive upstream credential/);
	}
});

test("OpenAI failures distinguish billing, spend, rate limits and model access without exposing upstream details", async () => {
	const cases = [
		{ status: 429, code: "credit_balance_exhausted", type: "insufficient_quota", expected: /credits exhausted/ },
		{ status: 429, code: "organization_spend_limit_exceeded", type: "insufficient_quota", expected: /organization API spend limit/ },
		{ status: 429, code: "project_spend_limit_exceeded", type: "insufficient_quota", expected: /project API spend limit/ },
		{ status: 429, code: "api_key_spend_limit_exceeded", type: "insufficient_quota", expected: /API key spend limit/ },
		{ status: 429, code: "organization_usage_limit_exceeded", type: "insufficient_quota", expected: /approved API usage limit/ },
		{ status: 429, code: "insufficient_quota", expected: /quota exhausted/ },
		{ status: 429, type: "insufficient_quota", expected: /quota exhausted/ },
		{ status: 429, code: "rate_limit_exceeded", expected: /rate limit reached/ },
		{ status: 429, code: "slow_down", type: "rate_limit_error", expected: /Wait before recording again/ },
		{ status: 429, type: "rate_limit_error", expected: /rate limit reached/ },
		{ status: 404, code: "model_not_found", expected: /model is unavailable.*gpt-transcribe/ },
	];
	for (const { status, code, type, expected } of cases) {
		let calls = 0;
		const res = await batchTranscriptionPost(recording(), "openai", deps(async () => {
			calls++;
			return Response.json({ error: { code, type, message: "private account and credential details" } }, { status });
		}));
		assert.equal(res.status, 502);
		assert.equal(calls, 1); // diagnostic only; no retry or alternate model
		const { message } = await res.json();
		assert.match(message, expected);
		assert.match(message, new RegExp(String(status)));
		assert.doesNotMatch(message, /private account and credential details/);
	}
});

test("unknown or malformed 429 diagnostics retain helpful generic guidance; oversized streams are cancelled", async () => {
	let cancelled = false;
	const stream = new ReadableStream<Uint8Array>({
		pull(controller) { controller.enqueue(new Uint8Array(16 * 1024 + 1)); },
		cancel() { cancelled = true; },
	});
	for (const upstream of [
		Response.json({ error: { code: "private unknown code", type: "unknown", message: "private message" } }, { status: 429 }),
		new Response("private malformed diagnostic", { status: 429 }),
		new Response(stream, { status: 429 }),
	]) {
		const res = await batchTranscriptionPost(recording(), "openai", deps(async () => upstream));
		assert.equal(res.status, 502);
		const { message } = await res.json();
		assert.match(message, /429.*credits.*rate limits.*free API tier is not supported/);
		assert.doesNotMatch(message, /private/);
	}
	assert.equal(cancelled, true);
});

test("cancelling while reading OpenAI diagnostic preserves cancellation instead of a transcription failure", async () => {
	const controller = new AbortController();
	let cancelled = false;
	const res = await batchTranscriptionPost(recording(defaults, { signal: controller.signal }), "openai", deps(async () => {
		const body = new ReadableStream<Uint8Array>({ cancel() { cancelled = true; } });
		setTimeout(() => controller.abort(), 0);
		return new Response(body, { status: 429 });
	}));
	assert.equal(res.status, 499);
	assert.equal(cancelled, true);
});

test("OpenAI diagnostic parsing does not change Groq or custom server error behavior", async () => {
	for (const config of [{ ...defaults, engine: "groq" } as const, custom]) {
		writeSettings({ version: 1, dictation: config });
		const res = await batchTranscriptionPost(recording(config), config.engine, deps(async () => Response.json({ error: { code: "credit_balance_exhausted" } }, { status: 429 })));
		assert.equal(res.status, 502);
		assert.deepEqual(await res.json(), { message: `${config.engine === "groq" ? "Groq" : "Custom transcription server"} transcription failed (429).` });
	}
});

test("cancellation interrupts blocked response body and never returns a transcript", async () => {
	const controller = new AbortController();
	let cancelled = false;
	const res = await batchTranscriptionPost(recording(defaults, { signal: controller.signal }), "openai", deps(async () => {
		const body = new ReadableStream<Uint8Array>({ cancel() { cancelled = true; } });
		setTimeout(() => controller.abort(), 0);
		return new Response(body);
	}));
	assert.equal(res.status, 499);
	assert.equal(cancelled, true);
});

test("custom key is bound, hidden from generic inventory, and permanently cleared on settings URL rebind", async () => {
	writeSettings({ version: 1, dictation: custom });
	assert.equal((await mutation("PUT", { baseUrl: `${base}/wrong`, key: "secret" })).status, 409);
	const put = await mutation("PUT", { baseUrl: `${base}/`, key: "secret" });
	assert.deepEqual(await put.json(), { keyPresent: true });
	assert.deepEqual(await getKey().json(), { keyPresent: true });
	assert.deepEqual(authStore.authVars(), { OPENAI_API_KEY: "fake-openai", GROQ_API_KEY: "fake-groq" });
	assert.equal((fs.statSync(authFile).mode & 0o777), 0o600);
	assert.deepEqual(JSON.parse(fs.readFileSync(authFile, "utf8")).unknown, { preserve: true });
	for (const url of [`${base}/other`, base]) {
		assert.equal((await putSettings(new Request("http://localhost/api/settings/dictation", {
			method: "PUT", body: JSON.stringify({ ...custom, customBaseUrl: url }),
		}), { params: Promise.resolve({ section: "dictation" }) })).status, 200);
		assert.deepEqual(await getKey().json(), { keyPresent: false });
	}
	assert.equal((await mutation("PUT", { baseUrl: base, key: "new-secret" })).status, 200);
	assert.equal((await mutation("DELETE", { baseUrl: base })).status, 200);
	assert.deepEqual(await getKey().json(), { keyPresent: false });
});

test("custom credential mutations refuse cross-origin requests and preserve corrupt auth file", async () => {
	writeSettings({ version: 1, dictation: custom });
	const res = await customSttKeyMutation(new Request("http://localhost/api/stt/custom-key", {
		method: "PUT", body: JSON.stringify({ baseUrl: base, key: "secret" }),
		headers: { "content-type": "application/json", origin: "http://evil.example" },
	}));
	assert.equal(res.status, 403);
	fs.writeFileSync(authFile, "{malformed");
	assert.equal((await mutation("PUT", { baseUrl: base, key: "secret" })).status, 500);
	assert.equal(fs.readFileSync(authFile, "utf8"), "{malformed");
});
