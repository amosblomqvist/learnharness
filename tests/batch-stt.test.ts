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
	engine: "openai", language: "en", customBaseUrl: "", customModel: "", groqModel: "whisper-large-v3-turbo", mimoLanguage: "auto",
};
const pcm = new Uint8Array([0, 0, 1, 128, 255, 127]);
const modelKeys = {
	OPENAI_API_KEY: "fake-openai", GROQ_API_KEY: "fake-groq",
	DEEPSEEK_API_KEY: "fake-deepseek", XIAOMI_API_KEY: "x".repeat(16),
};
const fakeKeys = { ...modelKeys, unknown: { preserve: true } };
const deepseek = { ...defaults, engine: "deepseek", language: "zh-HK" } as const;
const mimo = { ...defaults, engine: "mimo", language: "pl" } as const;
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

test("DeepSeek accepts 120 seconds as a single WAV field and detects language independently of saved hints", async () => {
	writeSettings({ version: 1, dictation: { ...deepseek, language: "fr" } });
	const audio = new Uint8Array(120 * 16_000 * 2);
	audio.set(pcm, audio.length - pcm.length);
	let calls = 0;
	const res = await batchTranscriptionPost(recording(deepseek, { body: audio }), "deepseek", deps(async (url, init) => {
		calls++;
		assert.equal(String(url), "https://api.deepseek.com/v1/tools/asr");
		assert.equal(init?.method, "POST");
		assert.equal(init?.redirect, "error");
		assert.equal(new Headers(init?.headers).get("authorization"), `Bearer ${modelKeys.DEEPSEEK_API_KEY}`);
		const form = init?.body as FormData;
		assert.deepEqual([...form.keys()], ["file"]);
		const file = form.get("file") as File;
		assert.equal(file.type, "audio/wav");
		assert.equal(file.size, 44 + audio.length);
		const wav = Buffer.from(await file.arrayBuffer());
		assert.equal(wav.toString("ascii", 0, 4), "RIFF");
		assert.equal(wav.readUInt16LE(22), 1);
		assert.equal(wav.readUInt32LE(24), 16_000);
		assert.equal(wav.readUInt16LE(34), 16);
		assert.deepEqual(wav.subarray(44), Buffer.from(audio));
		return Response.json({ request_id: "request", text: "上海今天天气怎么样？", duration_ms: 120_000 });
	}));
	assert.equal(calls, 1);
	assert.equal(res.status, 200);
	assert.deepEqual(await res.json(), { text: "上海今天天气怎么样？" });
});

test("DeepSeek rejects one extra sample and requires the model key even when a search key exists", async () => {
	writeSettings({ version: 1, dictation: deepseek });
	const oversized = recording(deepseek, { body: new Uint8Array((120 * 16_000 + 1) * 2) });
	assert.equal((await batchTranscriptionPost(oversized, "deepseek", deps())).status, 413);
	fs.writeFileSync(authFile, JSON.stringify({ DEEPSEEK_SEARCH_API_KEY: "search-key", GROQ_API_KEY: "groq-key" }));
	const res = await batchTranscriptionPost(recording(deepseek), "deepseek", deps());
	assert.equal(res.status, 503);
	assert.match((await res.json()).message, /DeepSeek.*API key/);
});

test("DeepSeek failures identify the provider error without exposing the response body", async () => {
	writeSettings({ version: 1, dictation: deepseek });
	for (const [status, reason] of [
		[400, /format/], [401, /API key/], [408, /upload timed out/], [413, /8 MiB/],
		[429, /concurrent request/], [503, /busy/], [504, /transcription timed out/],
	] as const) {
		const res = await batchTranscriptionPost(recording(deepseek), "deepseek", deps(async () => new Response("private details", { status })));
		assert.equal(res.status, 502);
		const { message } = await res.json();
		assert.match(message, reason);
		assert.match(message, new RegExp(`DeepSeek.*${status}`));
		assert.doesNotMatch(message, /private details/);
	}
});

test("MiMo sends one Base64 WAV to chat completions with the Xiaomi key and selected ASR language", async () => {
	for (const mimoLanguage of ["auto", "zh", "en"] as const) {
		const config = { ...mimo, mimoLanguage };
		writeSettings({ version: 1, dictation: { ...config, language: "fr" } });
		const calls: Parameters<typeof fetch>[] = [];
		const res = await batchTranscriptionPost(recording(config), "mimo", deps(async (...args) => {
			calls.push(args);
			return Response.json({ choices: [{ message: { content: "你好，世界！" } }] });
		}));
		assert.equal(calls.length, 1);
		const [url, init] = calls[0]!;
		assert.equal(String(url), "https://api.xiaomimimo.com/v1/chat/completions");
		assert.equal(init?.method, "POST");
		assert.equal(init?.redirect, "error");
		const headers = new Headers(init?.headers);
		assert.equal(headers.get("api-key"), modelKeys.XIAOMI_API_KEY);
		assert.equal(headers.has("authorization"), false);
		assert.equal(headers.get("content-type"), "application/json");
		const body = JSON.parse(init?.body as string);
		assert.equal(body.model, "mimo-v2.5-asr");
		assert.equal(body.stream, false);
		assert.deepEqual(body.asr_options, { language: mimoLanguage });
		const data = body.messages[0].content[0].input_audio.data;
		assert.deepEqual(body.messages, [{ role: "user", content: [{ type: "input_audio", input_audio: { format: "wav", data } }] }]);
		const wav = Buffer.from(data, "base64");
		assert.equal(wav.toString("ascii", 0, 4), "RIFF");
		assert.deepEqual(wav.subarray(44), Buffer.from(pcm));
		assert.equal(res.status, 200);
		assert.deepEqual(await res.json(), { text: "你好，世界！" });
	}
});

test("MiMo applies its 10 MB Base64 limit to the whole WAV including the header", async () => {
	writeSettings({ version: 1, dictation: { engine: "mimo" } });
	const request = (bytes: number) => recording(mimo, { body: new Uint8Array(bytes) });
	const res = await batchTranscriptionPost(request(7_499_956), "mimo", deps(async (_url, init) => {
		const body = JSON.parse(init?.body as string);
		assert.equal(body.messages[0].content[0].input_audio.data.length, 10_000_000);
		return Response.json({ choices: [{ message: { content: "" } }] });
	}));
	assert.equal(res.status, 200);
	assert.equal((await batchTranscriptionPost(request(7_499_958), "mimo", deps())).status, 413);
});

test("MiMo rejects changed or invalid language, missing Xiaomi key and malformed chat responses", async () => {
	writeSettings({ version: 1, dictation: mimo });
	const changed = recording({ ...mimo, mimoLanguage: "zh" });
	assert.equal((await batchTranscriptionPost(changed, "mimo", deps())).status, 409);
	const invalid = encodeURIComponent(JSON.stringify({ ...mimo, mimoLanguage: "de" }));
	const malformed = recording(mimo, { headers: { "x-dictation-config": invalid } });
	assert.equal((await batchTranscriptionPost(malformed, "mimo", deps())).status, 400);
	const res = await batchTranscriptionPost(recording(mimo), "mimo", deps(async () => Response.json({ text: "wrong response shape" })));
	assert.equal(res.status, 502);
	fs.writeFileSync(authFile, JSON.stringify({ XIAOMI_TOKEN_PLAN_CN_API_KEY: "plan-only" }));
	assert.equal((await batchTranscriptionPost(recording(mimo), "mimo", deps())).status, 503);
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
			return "offline text";
		},
	});
	assert.deepEqual(await res.json(), { text: "offline text" });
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
	assert.deepEqual(authStore.authVars(), modelKeys);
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
