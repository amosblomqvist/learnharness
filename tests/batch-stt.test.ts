import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, test } from "node:test";
import { DICTATION_MAX_PCM_BYTES } from "../src/core/dictation.ts";
import type { DictationSettings } from "../src/core/settings.ts";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lh-batch-stt-"));
const authFile = path.join(tmp, "auth.json");
process.env.LH_AUTH_FILE = authFile;
process.env.LH_DATA_DIR = path.join(tmp, "data");
process.env.LH_IGNORE_ENV_KEYS = "1";
fs.writeFileSync(authFile, "{}");
const { batchTranscriptionPost } = await import("../src/server/batch-stt.ts");
const { customSttKeyGet, customSttKeyMutation } = await import("../src/server/custom-stt-key.ts");
const { writeSettings } = await import("../src/store/settings.ts");
const { authStore, writeCustomSttAuth } = await import("../src/store/auth.ts");
const { PUT: putSettings } = await import("../app/api/settings/[section]/route.ts");
const { GET: getSettings } = await import("../app/api/settings/route.ts");
const { SETTINGS_FILE } = await import("../config.ts");

const defaults: Required<DictationSettings> = {
	engine: "openai", language: "en", customBaseUrl: "", customModel: "", groqModel: "whisper-large-v3-turbo",
};
const pcm = new Uint8Array([0, 0, 1, 128, 255, 127]);
const fakeKeys = { OPENAI_API_KEY: "fake-openai", GROQ_API_KEY: "fake-groq", unknown: { preserve: true } };
const base = "http://localhost:8000/v1";
const custom = { ...defaults, engine: "custom", customBaseUrl: base, customModel: "whisper" } as const;

beforeEach(() => {
	fs.writeFileSync(authFile, JSON.stringify(fakeKeys));
	writeSettings({ version: 1, dictation: defaults });
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function recording(config: Required<DictationSettings> = defaults, options: RequestInit = {}) {
	return new Request(`http://localhost/api/stt/transcribe/${config.engine}`, {
		method: "POST", body: pcm, ...options,
		headers: { "content-type": "application/octet-stream", "x-dictation-config": encodeURIComponent(JSON.stringify(config)), ...options.headers },
	});
}
const never = async () => { assert.fail("unexpected transcription"); };
function deps(fetchFn: typeof fetch = never, local = never) { return { fetchFn, local }; }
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

test("custom dictation strips one leading Qwen3-ASR wrapper with or without a language hint", async () => {
	const prefix = "language Russian<asr_text>";
	for (const [language, customModel, text] of [
		["multi", "qwen3-asr", " \tПривет! 👋 e\u0301\r\n "],
		["ru", "local-alias", `${prefix}Привет`],
		["ru", "qwen3-asr", ""],
	] as const) {
		const config = { ...custom, language, customModel };
		writeSettings({ version: 1, dictation: config });
		const res = await batchTranscriptionPost(recording(config), "custom", deps(async () => Response.json({ text: prefix + text })));
		assert.equal(res.status, 200);
		assert.deepEqual(await res.json(), { text });
	}
});

test("custom dictation strips the Qwen3-ASR silence wrapper without discarding any suffix", async () => {
	writeSettings({ version: 1, dictation: custom });
	for (const text of ["", " \t\r\n", " Unrecognized words\n"]) {
		const res = await batchTranscriptionPost(recording(custom), "custom", deps(async () => Response.json({ text: `language None<asr_text>${text}` })));
		assert.equal(res.status, 200);
		assert.deepEqual(await res.json(), { text });
	}
});

test("custom dictation preserves text that does not start with the exact canonical wrapper", async () => {
	writeSettings({ version: 1, dictation: custom });
	for (const text of [
		"language learning", "language learning<asr_text>is fun", "language Esperanto<asr_text>hello",
		"Say language English<asr_text>hello", " language English<asr_text>hello", "<asr_text>hello",
		"language English<asr_text", "Language English<asr_text>hello", "language english<asr_text>hello",
		"language  English<asr_text>hello", "language English <asr_text>hello", "language English\r\n<asr_text>hello",
		"language <asr_text>hello", "language   <asr_text>hello", "language notes\nexample<asr_text>hello",
		"<|en|> [BLANK_AUDIO]",
	]) {
		const res = await batchTranscriptionPost(recording(custom), "custom", deps(async () => Response.json({ text })));
		assert.equal(res.status, 200);
		assert.deepEqual(await res.json(), { text });
	}
});

test("OpenAI and Groq transcripts are not stripped of Qwen3-ASR markers", async () => {
	const text = "language English<asr_text>hello";
	for (const engine of ["openai", "groq"] as const) {
		const config = { ...defaults, engine };
		writeSettings({ version: 1, dictation: config });
		const res = await batchTranscriptionPost(recording(config), engine, deps(async () => Response.json({ text })));
		assert.deepEqual(await res.json(), { text });
	}
});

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
		fetchFn: never,
		local: async (audio, signal) => {
			assert.equal(signal.aborted, false);
			assert.deepEqual(audio, pcm);
			return "language English<asr_text>offline text";
		},
	});
	assert.deepEqual(await res.json(), { text: "language English<asr_text>offline text" });
});

test("TinyASR receives the recording's language, and a language changed since is refused", async () => {
	const config = { ...defaults, engine: "tinyasr", language: "fa" } as const;
	writeSettings({ version: 1, dictation: config });
	const local = async (_audio: Uint8Array, _signal: AbortSignal, language?: string) => `heard ${language}`;
	const res = await batchTranscriptionPost(recording(config), "tinyasr", { fetchFn: never, local });
	assert.deepEqual(await res.json(), { text: "heard fa" });
	writeSettings({ version: 1, dictation: { ...config, language: "en" } });
	assert.equal((await batchTranscriptionPost(recording(config), "tinyasr", { fetchFn: never, local })).status, 409);
});

test("a live piece returns the text so far; only TinyASR takes one, and only its last may be empty", async () => {
	const config = { ...defaults, engine: "tinyasr", language: "fa" } as const;
	writeSettings({ version: 1, dictation: config });
	const post = (live: string, options: { body?: Uint8Array<ArrayBuffer>; settings?: typeof defaults; engine?: string } = {}) => {
		const request = recording(options.settings ?? config, options.body ? { body: options.body } : undefined);
		const headers = new Headers(request.headers); headers.set("x-dictation-live", live);
		return batchTranscriptionPost(new Request(request, { headers }), options.engine ?? "tinyasr", {
			fetchFn: never, local: async () => assert.fail("not a whole recording"),
			live: async (_audio, _signal, language, piece) => ({ text: `${language} ${piece.offset}`, settled: 2, until: 0 }),
		});
	};
	const piece = { id: "a-1", offset: 5, last: false };
	assert.deepEqual(await (await post(JSON.stringify(piece))).json(), { text: "fa 5", settled: 2, until: 0 });
	const empty = new Uint8Array();
	assert.equal((await post(JSON.stringify(piece), { body: empty })).status, 400);
	assert.equal((await post(JSON.stringify({ ...piece, last: true }), { body: empty })).status, 200);
	for (const bad of ["{", "null", "{}", JSON.stringify({ ...piece, id: "a b" }), JSON.stringify({ ...piece, offset: -1 }), JSON.stringify({ ...piece, last: 1 }),
		JSON.stringify({ ...piece, offset: DICTATION_MAX_PCM_BYTES / 2 + 1 }), JSON.stringify({ ...piece, pad: "x".repeat(20_000) })]) assert.equal((await post(bad)).status, 400, bad);
	writeSettings({ version: 1, dictation: { ...defaults, engine: "openai" } });
	assert.equal((await post(JSON.stringify(piece), { settings: { ...defaults, engine: "openai" } as never, engine: "openai" })).status, 400);
});

test("a language TinyASR lacks is refused before its audio is read", async () => {
	for (const language of ["multi", "ca"] as const) {
		const config = { ...defaults, engine: "tinyasr", language } as const;
		writeSettings({ version: 1, dictation: config });
		const request = recording(config);
		assert.equal((await batchTranscriptionPost(request, "tinyasr", deps())).status, 400);
		assert.equal(request.bodyUsed, false);
	}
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
