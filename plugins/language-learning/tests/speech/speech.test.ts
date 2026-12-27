import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createSpeechCache, type SpeechCache } from "../../src/speech/engine/cache.ts";
import { createElevenLabsProvider, readLineTimings } from "../../src/speech/engine/elevenlabs.ts";
import { dialogueLimit, generationTimeoutMs, maxAudioBytes } from "../../src/speech/engine/limits.ts";
import { chooseModel, type DialogueAudio, type ModelInfo, type SpeechAudio, type TtsProvider } from "../../src/speech/engine/provider.ts";
import { createDialogueService, createGenerationRunner, createSpeechService, dialogueCacheKey, parseDialogueRequest, parseSpeechRequest, speechCacheKey, type SpeechSelection } from "../../src/speech/engine/service.ts";

/** A recorded ElevenLabs reply from tests/fixtures/elevenlabs/. */
async function recorded(name: string): Promise<Response> {
  const file = fileURLToPath(new URL(`./fixtures/elevenlabs/${name}.json`, import.meta.url));
  const fixture = JSON.parse(await fs.readFile(file, "utf8")) as { status: number; contentType: string; body: unknown };
  return new Response(JSON.stringify(fixture.body), { status: fixture.status, headers: { "content-type": fixture.contentType } });
}
const replying = (name: string) => createElevenLabsProvider({ fetch: () => recorded(name) });
const key = (text: string) => createHash("sha256").update(text).digest("hex");
async function directory(t: { after(fn: () => Promise<unknown>): unknown }) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "lh-listening-speech-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}
const model: ModelInfo = { id: "eleven_flash_v2_5", label: "Flash v2.5", maxTextLength: 40, languages: ["en", "zh"] };
const audio: SpeechAudio = { audio: new Uint8Array([0xff, 0xfb, 1, 2]), mimeType: "audio/mpeg" };
function memoryCache(): SpeechCache {
  const map = new Map<string, SpeechAudio & { segments?: ({ start: number; end: number } | null)[] }>();
  return { get: async k => map.get(k) ?? null, put: async (k, bytes, mimeType, segments) => { map.set(k, { audio: bytes, mimeType, ...(segments ? { segments } : {}) }); } };
}
function fakeProvider(synthesize: TtsProvider["synthesize"]): TtsProvider {
  return { ...createElevenLabsProvider({ fetch: async () => { throw new Error("no network"); } }), synthesize };
}
function selection(provider: TtsProvider, overrides: Partial<SpeechSelection> = {}): () => SpeechSelection {
  return () => ({ provider, voiceId: "voice", modelId: model.id, model, ...overrides });
}

// ── cache ────────────────────────────────────────────────────────────────────

test("cache survives restart, verifies checksum and rejects unsafe keys", async t => {
  const dir = await directory(t), cache = createSpeechCache({ directory: dir });
  await cache.put(key("tea"), new Uint8Array([1, 2, 3]), "audio/mpeg");
  const restarted = createSpeechCache({ directory: dir });
  assert.deepEqual([...(await restarted.get(key("tea")))!.audio], [1, 2, 3]);
  await fs.writeFile(path.join(dir, `${key("tea")}.mp3`), new Uint8Array([3, 2, 1]));
  assert.equal(await restarted.get(key("tea")), null);
  await assert.rejects(cache.get("../../other"));
});

test("LRU accounts for metadata, touches entries and evicts the oldest", async t => {
  const dir = await directory(t), cache = createSpeechCache({ directory: dir, maxBytes: 1300 });
  const bytes = new Uint8Array(400);
  await cache.put(key("a"), bytes, "audio/mpeg"); await cache.put(key("b"), bytes, "audio/mpeg");
  assert.ok(await cache.get(key("a")));
  await cache.put(key("c"), bytes, "audio/mpeg");
  assert.equal(await cache.get(key("b")), null); assert.ok(await cache.get(key("a"))); assert.ok(await cache.get(key("c")));
  const size = (await Promise.all((await fs.readdir(dir)).map(async n => (await fs.stat(path.join(dir, n))).size))).reduce((a, b) => a + b, 0);
  assert.ok(size <= 1300);
});

test("startup cleans interrupted commits; simultaneous writes serialize", async t => {
  const dir = await directory(t);
  await fs.writeFile(path.join(dir, `${key("orphan")}.mp3`), "orphan");
  await fs.writeFile(path.join(dir, `${key("temp")}.json.1234.tmp`), "partial");
  const cache = createSpeechCache({ directory: dir });
  await Promise.all([1, 2, 3].map(n => cache.put(key("same"), new Uint8Array([n]), "audio/mpeg")));
  assert.deepEqual([...(await cache.get(key("same")))!.audio], [3]);
  assert.deepEqual((await fs.readdir(dir)).sort(), [`${key("same")}.json`, `${key("same")}.mp3`].sort());
});

test("valid JSON with invalid metadata is cleaned as a miss", async t => {
  const dir = await directory(t), identity = key("bad metadata");
  await fs.writeFile(path.join(dir, `${identity}.json`), "null");
  await fs.writeFile(path.join(dir, `${identity}.mp3`), "bad");
  assert.equal(await createSpeechCache({ directory: dir }).get(identity), null);
  assert.deepEqual(await fs.readdir(dir), []);
});

test("one entry that can't be read is skipped at startup; the rest of the cache keeps working", async t => {
  const dir = await directory(t), cache = createSpeechCache({ directory: dir });
  await cache.put(key("tea"), new Uint8Array([1, 2, 3]), "audio/mpeg");
  // Reading it fails with EISDIR: stands in for EACCES, EPERM or a lock.
  await fs.mkdir(path.join(dir, `${key("stuck")}.json`));
  const restarted = createSpeechCache({ directory: dir });
  assert.deepEqual([...(await restarted.get(key("tea")))!.audio], [1, 2, 3]);
  await restarted.put(key("coffee"), new Uint8Array([4]), "audio/mpeg");
  assert.deepEqual([...(await restarted.get(key("coffee")))!.audio], [4]);
  assert.ok((await fs.stat(path.join(dir, `${key("stuck")}.json`))).isDirectory(), "left in place, not deleted");
  let calls = 0;
  const speech = createSpeechService({ cache: createSpeechCache({ directory: dir }), selection: selection(fakeProvider(async () => { calls++; return audio; })), key: () => "k" });
  for (let i = 0; i < 3; i++) await speech({ text: "hello", language: "en" });
  assert.equal(calls, 1, "replays hit the cache");
});

// ── limits and request parsing ───────────────────────────────────────────────

test("audio and timeout limits scale with text length", () => {
  assert.equal(maxAudioBytes("a"), 3 * 1024 * 1024);
  assert.equal(maxAudioBytes("a".repeat(40_000)), 42 * 1024 * 1024);
  assert.equal(generationTimeoutMs("a"), 50_000);
  assert.equal(generationTimeoutMs("a".repeat(40_000)), 830_000);
  assert.equal(maxAudioBytes("𠮷".repeat(1000)), maxAudioBytes("a".repeat(1000)), "counts code points, not UTF-16 units");
});

test("request keeps script and punctuation, normalizes layout whitespace and checks the language when given", () => {
  assert.deepEqual(parseSpeechRequest({ text: "  你好，\n 世界！ ", language: "zh" }), { text: "你好， 世界！", language: "zh" });
  assert.deepEqual(parseSpeechRequest({ text: "Olá", language: "pt-BR" }), { text: "Olá", language: "pt" }, "providers and the cache get the base code");
  assert.deepEqual(parseSpeechRequest({ text: "Hola", language: "ES" }), { text: "Hola", language: "es" });
  assert.deepEqual(parseSpeechRequest({ text: "  你好 means\n hello " }), { text: "你好 means hello" }, "Read aloud sends no language");
  for (const input of [null, [], {}, { text: "x", language: null }, { text: "x", language: 7 }, { text: "x", language: "" }, { text: "x", language: "en us" }, { text: " \n", language: "en" }, { text: "\u0000", language: "en" }]) {
    assert.throws(() => parseSpeechRequest(input), /invalid|empty|control/);
  }
});

test("spoken text needs at least one letter or digit", () => {
  for (const text of [String.fromCharCode(0x200b), String.fromCharCode(0x200b, 0x200b), "?!", "..."]) {
    assert.throws(() => parseSpeechRequest({ text, language: "en" }), { code: "invalid_request", message: "The spoken text has no letters or digits." }, JSON.stringify(text));
  }
  for (const text of ["42", "你好", "¿Dónde?"]) assert.equal(parseSpeechRequest({ text, language: "en" }).text, text);
});

test("cache key separates provider, model, voice, language and text", () => {
  const base = { provider: "elevenlabs", modelId: "m", voiceId: "v", language: "zh", text: "茶" };
  const keys = new Set([base, { ...base, provider: "other" }, { ...base, modelId: "n" }, { ...base, voiceId: "w" }, { ...base, language: "ja" }, { ...base, text: "茶。" }].map(speechCacheKey));
  assert.equal(keys.size, 6);
});

test("a request without a language keys the cache as auto, apart from every language", () => {
  const base = { provider: "elevenlabs", modelId: "m", voiceId: "v", text: "茶" };
  assert.equal(speechCacheKey(base), speechCacheKey({ ...base, language: "auto" }));
  assert.notEqual(speechCacheKey(base), speechCacheKey({ ...base, language: "zh" }));
});

// ── service ──────────────────────────────────────────────────────────────────

test("without a language the model's language list is not checked and the provider gets no language", async () => {
  const requests: Parameters<TtsProvider["synthesize"]>[0][] = [];
  const cache = memoryCache();
  const service = createSpeechService({ cache, selection: selection(fakeProvider(async request => { requests.push(request); return audio; })), key: () => "secret" });
  assert.equal((await service({ text: "konnichiwa" })).cache, "miss", "ja is not in the model's list, but no language was asked for");
  assert.equal(requests.length, 1);
  assert.equal("language" in requests[0]!, false);
  assert.ok(await cache.get(speechCacheKey({ provider: "elevenlabs", modelId: model.id, voiceId: "voice", language: "auto", text: "konnichiwa" })), "saved under the auto key");
  assert.equal((await service({ text: "konnichiwa" })).cache, "hit");
  await assert.rejects(service({ text: "a".repeat(41) }), { code: "text_too_long" });
  assert.equal(requests.length, 1);
});

test("identical concurrent requests generate once and cached audio works without a key", async () => {
  let calls = 0, apiKey: string | undefined = "secret";
  const provider = fakeProvider(async () => { calls++; await new Promise(r => setTimeout(r, 5)); return audio; });
  const service = createSpeechService({ cache: memoryCache(), selection: selection(provider), key: () => apiKey });
  await Promise.all([service({ text: "hello", language: "en" }), service({ text: "hello", language: "en" })]);
  assert.equal(calls, 1);
  apiKey = undefined;
  assert.equal((await service({ text: "hello", language: "en" })).cache, "hit");
  assert.equal(calls, 1);
  await assert.rejects(service({ text: "goodbye", language: "en" }), { code: "key_missing" });
});

test("languages the model doesn't list never reach the provider; cached audio still plays", async () => {
  let calls = 0;
  const cache = memoryCache();
  const service = createSpeechService({ cache, selection: selection(fakeProvider(async () => { calls++; return audio; })), key: () => "secret" });
  await assert.rejects(service({ text: "konnichiwa", language: "ja" }), { code: "unsupported_language", message: /Flash v2\.5 doesn't support this language \(ja\)/ });
  assert.equal(calls, 0);
  await cache.put(speechCacheKey({ provider: "elevenlabs", modelId: model.id, voiceId: "voice", language: "ja", text: "konnichiwa" }), audio.audio, audio.mimeType);
  assert.equal((await service({ text: "konnichiwa", language: "ja" })).cache, "hit");
  assert.equal(calls, 0);
});

test("not ready without a voice or a matching model snapshot; text limit follows the model", async () => {
  const provider = fakeProvider(async () => audio);
  const run = (overrides: Partial<SpeechSelection>, text = "hello") => createSpeechService({ cache: memoryCache(), selection: selection(provider, overrides), key: () => "k" })({ text, language: "en" });
  await assert.rejects(run({ voiceId: " " }), { code: "not_ready" });
  await assert.rejects(run({ model: undefined }), { code: "not_ready" });
  await assert.rejects(run({ modelId: "another" }), { code: "not_ready" });
  await assert.rejects(run({}, "a".repeat(41)), { code: "text_too_long" });
  assert.equal((await run({}, "a".repeat(40))).cache, "miss");
});

test("failure is not cached; disk failure does not discard generated audio", async () => {
  let calls = 0;
  const provider = fakeProvider(async () => { if (++calls === 1) throw new Error("fail"); return audio; });
  const service = createSpeechService({ cache: memoryCache(), selection: selection(provider), key: () => "k" });
  await assert.rejects(service({ text: "tea", language: "en" }));
  assert.equal((await service({ text: "tea", language: "en" })).cache, "miss");
  assert.equal(calls, 2);
  const noDisk = createSpeechService({ cache: { get: async () => { throw Error("disk"); }, put: async () => { throw Error("disk"); } }, selection: selection(fakeProvider(async () => audio)), key: () => "k" });
  assert.ok((await noDisk({ text: "tea", language: "en" })).warning);
});

test("distinct generation is bounded while same-text callers can join", async () => {
  let done!: (value: SpeechAudio) => void;
  const provider = fakeProvider(() => new Promise(r => { done = r; }));
  const service = createSpeechService({ cache: memoryCache(), selection: selection(provider), key: () => "k", maxConcurrent: 1 });
  const first = service({ text: "tea", language: "en" }); await new Promise(r => setTimeout(r, 0));
  const joined = service({ text: "tea", language: "en" });
  await assert.rejects(service({ text: "rice", language: "en" }), { code: "busy" });
  done(audio); await Promise.all([first, joined]);
});

// ── ElevenLabs ───────────────────────────────────────────────────────────────

test("ElevenLabs sends the key only to the fixed endpoint with language_code, returns bytes and maps errors", async () => {
  let seenUrl = "", seen: RequestInit | undefined;
  const provider = createElevenLabsProvider({ fetch: async (url, init) => { seenUrl = String(url); seen = init; return new Response(new Uint8Array(audio.audio), { headers: { "content-type": "audio/mpeg" } }); } });
  const result = await provider.synthesize({ text: "茶", language: "zh", voiceId: "test voice", model, apiKey: "secret" });
  assert.deepEqual([...result.audio], [...audio.audio]);
  assert.equal(seenUrl, "https://api.elevenlabs.io/v1/text-to-speech/test%20voice?output_format=mp3_44100_128");
  assert.equal((seen!.headers as Record<string, string>)["xi-api-key"], "secret");
  assert.equal(seen!.redirect, "error");
  assert.deepEqual(JSON.parse(seen!.body as string), { text: "茶", model_id: model.id, language_code: "zh" });
  await provider.synthesize({ text: "茶", language: "zh", voiceId: "v", model: { ...model, id: "eleven_multilingual_v2" }, apiKey: "k" });
  assert.equal("language_code" in JSON.parse(seen!.body as string), false, "multilingual v2 does not take language_code");
  await provider.synthesize({ text: "你好 means hello", voiceId: "v", model, apiKey: "k" });
  assert.deepEqual(JSON.parse(seen!.body as string), { text: "你好 means hello", model_id: model.id }, "no language: no language_code, so ElevenLabs detects it");
  for (const [status, code] of [[401, "auth_failed"], [403, "auth_failed"], [402, "payment_required"], [404, "voice_unavailable"], [429, "rate_limited"], [500, "provider_failed"]] as const) {
    const failing = createElevenLabsProvider({ fetch: async () => new Response("PRIVATE PROVIDER DETAILS", { status }) });
    await assert.rejects(failing.synthesize({ text: "x", language: "en", voiceId: "v", model, apiKey: "k" }), (error: Error & { code?: string }) => error.code === code && !error.message.includes("PRIVATE"));
  }
});

test("ElevenLabs rejects non-audio, oversized and unreachable responses, and times out", async () => {
  const request = { text: "x", language: "en", voiceId: "v", model, apiKey: "k" };
  const json = createElevenLabsProvider({ fetch: async () => new Response("{}", { headers: { "content-type": "application/json" } }) });
  await assert.rejects(json.synthesize(request), { code: "invalid_audio" });
  const mislabeled = createElevenLabsProvider({ fetch: async () => new Response("{\"error\":1}", { headers: { "content-type": "audio/mpeg" } }) });
  await assert.rejects(mislabeled.synthesize(request), { code: "invalid_audio" });
  const huge = createElevenLabsProvider({ fetch: async () => new Response(new Uint8Array(4), { headers: { "content-type": "audio/mpeg", "content-length": String(maxAudioBytes("x") + 1) } }) });
  await assert.rejects(huge.synthesize(request), { code: "invalid_audio" });
  const offline = createElevenLabsProvider({ fetch: async () => { throw new TypeError("fetch failed"); } });
  await assert.rejects(offline.synthesize(request), { code: "provider_failed" });
  const slow = createElevenLabsProvider({ timeoutMs: () => 5, fetch: () => new Promise(() => {}) });
  await assert.rejects(slow.synthesize(request), { code: "timeout" });
});

test("ElevenLabs model list keeps usable text-to-speech models with limits and base languages", async () => {
  let seenUrl = "", seen: RequestInit | undefined;
  const provider = createElevenLabsProvider({ fetch: async (url, init) => { seenUrl = String(url); seen = init; return Response.json([
    { model_id: "eleven_flash_v2_5", name: "Eleven Flash v2.5", can_do_text_to_speech: true, requires_alpha_access: false, maximum_text_length_per_request: 40000, languages: [{ language_id: "en", name: "English" }, { language_id: "zh", name: "Chinese" }, { language_id: "pt-BR", name: "Portuguese" }, { language_id: "en", name: "dup" }] },
    { model_id: "alpha", name: "Alpha", can_do_text_to_speech: true, requires_alpha_access: true, maximum_text_length_per_request: 100, languages: [] },
    { model_id: "sts", name: "Speech to speech", can_do_text_to_speech: false, maximum_text_length_per_request: 100, languages: [] },
    { model_id: "broken", name: "Broken", can_do_text_to_speech: true, languages: [] },
  ]); } });
  assert.deepEqual(await provider.listModels("secret"), [{ id: "eleven_flash_v2_5", label: "Eleven Flash v2.5", maxTextLength: 40000, languages: ["en", "pt", "zh"] }]);
  assert.equal(seenUrl, "https://api.elevenlabs.io/v1/models");
  assert.equal((seen!.headers as Record<string, string>)["xi-api-key"], "secret");
  const denied = createElevenLabsProvider({ fetch: async () => new Response("no", { status: 401 }) });
  await assert.rejects(denied.listModels("k"), { code: "auth_failed", message: "ElevenLabs rejected the API key. Check the key in Text-to-speech settings." });
});

test("ElevenLabs names the key permission a restricted key is missing, without showing its reply", async () => {
  await assert.rejects(replying("missing-permission").listModels("k"), (error: Error & { code?: string }) =>
    error.code === "auth_failed" && error.message.includes('"Models: Read"') && !error.message.includes("user_read"));
  await assert.rejects(replying("missing-permission").synthesize({ text: "x", language: "en", voiceId: "v", model, apiKey: "k" }), (error: Error & { code?: string }) =>
    error.code === "auth_failed" && error.message.includes('"Text to Speech"') && !error.message.includes("user_read"));
});

test("ElevenLabs JSON replies are read only up to a limit", async () => {
  const request = { text: "x", language: "en", voiceId: "v", model, apiKey: "k" };
  // A stream with no Content-Length, so only the streaming limit can stop it.
  const stream = (text: string) => new ReadableStream<Uint8Array>({
    pull(controller) { controller.enqueue(new TextEncoder().encode(text)); controller.close(); },
  });
  const hugeError = JSON.stringify({ detail: { status: "quota_exceeded", padding: "x".repeat(70 * 1024) } });
  const errorReply = createElevenLabsProvider({ fetch: async () => new Response(stream(hugeError), { status: 401, headers: { "content-type": "application/json" } }) });
  const failure = await errorReply.synthesize(request).then(() => new Error("resolved"), (error: Error & { code?: string }) => error);
  console.log("70 KiB error reply ->", (failure as { code?: string }).code);
  assert.equal((failure as { code?: string }).code, "auth_failed", "past 64 KiB the status is not read; the HTTP code decides");
  const entry = { model_id: "eleven_flash_v2_5", name: "Flash", can_do_text_to_speech: true, maximum_text_length_per_request: 500, languages: [{ language_id: "en" }] };
  const hugeList = JSON.stringify(Array.from({ length: 20_000 }, () => entry));
  assert.ok(hugeList.length > 2 * 1024 * 1024);
  const listReply = createElevenLabsProvider({ fetch: async () => new Response(stream(hugeList), { status: 200, headers: { "content-type": "application/json" } }) });
  const listFailure = await listReply.listModels("k").then(() => new Error("resolved"), (error: Error) => error);
  console.log("2+ MiB model list ->", listFailure.message);
  assert.equal(listFailure.message, "ElevenLabs returned an unreadable model list.");
});

test("ElevenLabs replies recorded from the real service map to readable errors", async () => {
  const rejected = { code: "auth_failed", message: "ElevenLabs rejected the API key. Check the key in Text-to-speech settings." };
  const request = { text: "x", language: "en", voiceId: "v", model, apiKey: "k" };
  await assert.rejects(replying("invalid-api-key").listModels("k"), rejected, "a malformed key comes back as 400");
  await assert.rejects(replying("invalid-api-key").synthesize(request), rejected);
  await assert.rejects(replying("revoked-api-key").listModels("k"), rejected);
  await assert.rejects(replying("quota-exceeded").synthesize(request), { code: "quota_exceeded", message: "Your ElevenLabs credits are used up. Add credits or wait for your quota to reset, then try again." });
  await assert.rejects(replying("unknown-voice").synthesize(request), { code: "voice_unavailable" });
  await assert.rejects(replying("unknown-model").synthesize(request), { code: "model_unavailable", message: "ElevenLabs no longer offers the saved model. Open Text-to-speech settings, reload the model list and choose a model again." });
  const quotaAs400 = createElevenLabsProvider({ fetch: async () => { const reply = await recorded("quota-exceeded"); return new Response(reply.body, { status: 400, headers: reply.headers }); } });
  await assert.rejects(quotaAs400.synthesize(request), { code: "quota_exceeded" }, "ElevenLabs documents quota_exceeded as 400 or 401");
});

test("ElevenLabs recorded model list keeps the text-to-speech models with their limits", async () => {
  const models = await replying("models").listModels("k");
  const flash = models.find(entry => entry.id === "eleven_flash_v2_5");
  assert.ok(flash && flash.maxTextLength > 0 && flash.languages.includes("en") && flash.languages.includes("zh"));
  assert.equal(models.some(entry => entry.id.includes("_sts_")), false, "speech-to-speech models are left out");
  for (const entry of models) assert.ok(entry.languages.every(language => /^[a-z]{2,3}$/.test(language)), entry.id);
});

test("ElevenLabs cancels a running request when the plugin ends, without calling it a timeout", async () => {
  let seen: AbortSignal | undefined;
  const hanging = createElevenLabsProvider({ fetch: (_url, init) => { seen = init!.signal!; return new Promise(() => {}); } });
  const lifetime = new AbortController();
  const pending = hanging.synthesize({ text: "x", language: "en", voiceId: "v", model, apiKey: "k", lifetime: lifetime.signal });
  await new Promise(r => setTimeout(r, 0));
  const reason = new Error("Text-to-speech is disabled.");
  lifetime.abort(reason);
  await assert.rejects(pending, error => error === reason);
  assert.equal(seen!.aborted, true, "the fetch itself is aborted");
  await assert.rejects(hanging.listModels("k", lifetime.signal), error => error === reason, "an ended lifetime refuses new requests");
  const finished = createElevenLabsProvider({ fetch: async () => new Response(new Uint8Array(audio.audio), { headers: { "content-type": "audio/mpeg" } }) });
  const open = new AbortController();
  assert.ok(await finished.synthesize({ text: "x", language: "en", voiceId: "v", model, apiKey: "k", lifetime: open.signal }));
  open.abort();
});

test("the speech service passes its lifetime to the provider", async () => {
  let seen: AbortSignal | undefined;
  const lifetime = new AbortController();
  const provider = fakeProvider(async request => { seen = request.lifetime; return audio; });
  await createSpeechService({ cache: memoryCache(), selection: selection(provider), key: () => "k", lifetime: lifetime.signal })({ text: "tea", language: "en" });
  assert.equal(seen, lifetime.signal);
});

test("readiness, key shape and default model choice", () => {
  const provider = createElevenLabsProvider();
  assert.equal(provider.isReady({ voiceId: "v", modelId: model.id, model }, true), true);
  assert.equal(provider.isReady({ voiceId: "v", modelId: model.id, model }, false), false);
  assert.equal(provider.isReady({ voiceId: " ", modelId: model.id, model }, true), false);
  assert.equal(provider.isReady({ voiceId: "v", modelId: model.id }, true), false);
  assert.equal(provider.isReady({ voiceId: "v", modelId: "other", model }, true), false);
  assert.equal(provider.validateKeyShape("sk_" + "a".repeat(40)), undefined);
  for (const bad of ["", "short", "has space in it but long enough", "a".repeat(201), "ключ".repeat(10)]) assert.ok(provider.validateKeyShape(bad), bad);
  const other: ModelInfo = { ...model, id: "other" };
  assert.equal(chooseModel([other, model], "other", model.id), other, "keeps the saved model");
  assert.equal(chooseModel([other, model], "gone", model.id), model, "falls back to the preferred default");
  assert.equal(chooseModel([other], "gone", model.id), other, "otherwise the first");
  assert.equal(chooseModel([], "gone", model.id), undefined);
});

test("a generation slot is freed once the provider answers, before the disk write", async () => {
  const writes: (() => void)[] = [];
  const slowDisk: SpeechCache = { get: async () => null, put: () => new Promise<void>(r => { writes.push(r); }) };
  const service = createSpeechService({ cache: slowDisk, selection: selection(fakeProvider(async () => audio)), key: () => "k", maxConcurrent: 1 });
  const first = service({ text: "tea", language: "en" });
  await new Promise(r => setTimeout(r, 0));
  const second = service({ text: "rice", language: "en" });
  await new Promise(r => setTimeout(r, 0));
  assert.equal(writes.length, 2, "both reached the disk write");
  for (const finish of writes) finish();
  assert.equal((await first).cache, "miss");
  assert.equal((await second).cache, "miss", "not busy while the first one is only being saved");
});

// ── voices and dialogue models (v0.2.0) ───────────────────────────────────────

test("ElevenLabs lists voices across up to three pages, sorted by name, with string labels only", async () => {
  const urls: string[] = [];
  const page = (names: string[], next?: string) => Response.json({
    voices: names.map(name => ({ voice_id: `id-${name}`, name, labels: { gender: "female", age: 30, accent: "" }, category: "premade" })),
    has_more: next !== undefined, ...(next ? { next_page_token: next } : {}),
  });
  const pages = [page(["Zoe", "Ana"], "t1"), page(["Ana", "Mia"], "t2"), page(["Bo"], "t3"), page(["Never"])];
  const provider = createElevenLabsProvider({ fetch: async url => { urls.push(String(url)); return pages.shift()!; } });
  const voices = await provider.listVoices("secret");
  assert.deepEqual(voices.map(voice => voice.name), ["Ana", "Bo", "Mia", "Zoe"], "deduplicated and sorted");
  assert.deepEqual(voices[0], { voiceId: "id-Ana", name: "Ana", labels: { gender: "female" } });
  assert.deepEqual(urls, [
    "https://api.elevenlabs.io/v2/voices?page_size=100",
    "https://api.elevenlabs.io/v2/voices?page_size=100&next_page_token=t1",
    "https://api.elevenlabs.io/v2/voices?page_size=100&next_page_token=t2",
  ], "stops after three pages");
  const broken = createElevenLabsProvider({ fetch: async () => Response.json({ items: [] }) });
  await assert.rejects(broken.listVoices("k"), { code: "provider_failed" });
});

test("ElevenLabs checks one Voice ID and names \"Voices: Read\" when the key lacks it", async () => {
  let seenUrl = "";
  const provider = createElevenLabsProvider({ fetch: async url => { seenUrl = String(url); return Response.json({ voice_id: "abc", name: "Rachel", labels: { accent: "american" } }); } });
  assert.deepEqual(await provider.getVoice("k", "a b"), { voiceId: "abc", name: "Rachel", labels: { accent: "american" } });
  assert.equal(seenUrl, "https://api.elevenlabs.io/v1/voices/a%20b");
  const missing = createElevenLabsProvider({ fetch: async () => new Response("PRIVATE", { status: 404 }) });
  await assert.rejects(missing.getVoice("k", "x"), (error: Error & { code?: string }) => error.code === "voice_not_found" && !error.message.includes("PRIVATE"));
  const denied = createElevenLabsProvider({ fetch: async () => Response.json({ detail: { status: "missing_permissions", message: "PRIVATE voices_read" } }, { status: 401 }) });
  for (const call of [() => denied.getVoice("k", "x"), () => denied.listVoices("k")]) {
    await assert.rejects(call(), (error: Error & { code?: string; missingPermission?: string }) =>
      error.code === "auth_failed" && error.missingPermission === "Voices: Read" && error.message.includes('"Voices: Read"') && !error.message.includes("PRIVATE"));
  }
});

test("a voice ElevenLabs can't find points to My Voices, since a Voice Library voice and a typo get the same reply", async () => {
  const failure = await replying("unsaved-library-voice").getVoice("k", "x").then(() => new Error("resolved"), (error: Error) => error);
  console.log("message:", failure.message);
  assert.equal(failure.message, "ElevenLabs can't find this voice in your account. If it's from the Voice Library, add it to My Voices in ElevenLabs first, then paste the ID again. Otherwise, check that you copied the whole Voice ID.");
});

test("a Voice ID check tells an unknown voice from a key problem in recorded replies", async () => {
  for (const name of ["unknown-voice", "unsaved-library-voice"]) await assert.rejects(replying(name).getVoice("k", "x"), { code: "voice_not_found" }, name);
  await assert.rejects(replying("invalid-api-key").getVoice("k", "x"), { code: "auth_failed" }, "a 400 for a malformed key is not an unknown voice");
  await assert.rejects(replying("quota-exceeded").listVoices("k"), { code: "quota_exceeded" });
});

test("only Eleven v3 and v4 models voice dialogues; v4 is preferred", () => {
  const provider = createElevenLabsProvider();
  const as = (id: string): ModelInfo => ({ ...model, id });
  for (const id of ["eleven_v4", "eleven_v3", "eleven_v4_turbo"]) assert.equal(provider.isDialogueModel(as(id)), true, id);
  for (const id of ["eleven_flash_v2_5", "eleven_multilingual_v2", "eleven_v30", "eleven_v4x", "eleven_v3_conversational", "eleven_v4_conversational"]) assert.equal(provider.isDialogueModel(as(id)), false, id);
  assert.equal(provider.preferredDialogueModel, "eleven_v4");
});

// ── dialogue speech (v0.2.0) ──────────────────────────────────────────────────

const v4: ModelInfo = { id: "eleven_v4", label: "Eleven v4", maxTextLength: 5000, languages: ["en", "es"] };
const twoLines = [{ text: "¿Vienes?", voiceId: "a" }, { text: "Uf, tengo trabajo…", voiceId: "b" }];
const timedSegments = [
  { voice_id: "a", start_time_seconds: 0, end_time_seconds: 0.9, character_start_index: 0, character_end_index: 8, dialogue_input_index: 0 },
  { voice_id: "b", start_time_seconds: 1.0, end_time_seconds: 1.6, character_start_index: 0, character_end_index: 3, dialogue_input_index: 1 },
  { voice_id: "b", start_time_seconds: 1.7, end_time_seconds: 2.4, character_start_index: 4, character_end_index: 18, dialogue_input_index: 1 },
];
const dialogueAudio: DialogueAudio = { ...audio, segments: [{ start: 0, end: 0.9 }, { start: 1, end: 2.4 }] };

test("line timings take the earliest start and latest end per line; a line without one gets null", () => {
  assert.deepEqual(readLineTimings(timedSegments, 2), [{ start: 0, end: 0.9 }, { start: 1, end: 2.4 }]);
  assert.deepEqual(readLineTimings([...timedSegments, { dialogue_input_index: 9, start_time_seconds: 0, end_time_seconds: 1 }, "junk"], 2), [{ start: 0, end: 0.9 }, { start: 1, end: 2.4 }], "unknown indexes are ignored");
  assert.deepEqual(readLineTimings([
    { dialogue_input_index: 0, start_time_seconds: 0.5, end_time_seconds: 2 },
    { dialogue_input_index: 1, start_time_seconds: 0.2, end_time_seconds: 3 },
  ], 2), [{ start: 0.5, end: 2 }, { start: 0.5, end: 3 }], "a line never starts before the previous one");
  assert.deepEqual(readLineTimings(timedSegments.slice(0, 1), 2), [{ start: 0, end: 0.9 }, null], "a missing line keeps the audio usable");
  assert.deepEqual(readLineTimings([{ ...timedSegments[0], start_time_seconds: Number.NaN }, timedSegments[1]], 2), [null, { start: 1, end: 1.6 }]);
  assert.deepEqual(readLineTimings([{ ...timedSegments[0], end_time_seconds: -1 }, timedSegments[1]], 2), [null, { start: 1, end: 1.6 }]);
  assert.deepEqual(readLineTimings([timedSegments[0], { ...timedSegments[1], start_time_seconds: 1, end_time_seconds: 1 }], 2), [{ start: 0, end: 0.9 }, null]);
  assert.deepEqual(readLineTimings("nope", 2), [null, null]);
});

test("ElevenLabs voices a dialogue in one timestamped request and maps its errors", async () => {
  let seenUrl = "", seen: RequestInit | undefined;
  const reply = (body: unknown, status = 200) => async (url: string | URL | Request, init?: RequestInit) => { seenUrl = String(url); seen = init; return Response.json(body, { status }); };
  const ok = { audio_base64: Buffer.from(audio.audio).toString("base64"), voice_segments: timedSegments, alignment: { characters: [] } };
  const provider = createElevenLabsProvider({ fetch: reply(ok) });
  const result = await provider.synthesizeDialogue({ lines: twoLines, language: "es", model: v4, apiKey: "secret" });
  assert.deepEqual([...result.audio], [...audio.audio]);
  assert.deepEqual(result.segments, [{ start: 0, end: 0.9 }, { start: 1, end: 2.4 }]);
  assert.equal(seenUrl, "https://api.elevenlabs.io/v1/text-to-dialogue/with-timestamps?output_format=mp3_44100_128");
  assert.equal((seen!.headers as Record<string, string>)["xi-api-key"], "secret");
  assert.equal(seen!.redirect, "error");
  assert.deepEqual(JSON.parse(seen!.body as string), { inputs: [{ text: "¿Vienes?", voice_id: "a" }, { text: "Uf, tengo trabajo…", voice_id: "b" }], model_id: "eleven_v4", language_code: "es" });
  const request = { lines: twoLines, language: "es", model: v4, apiKey: "k" };
  await assert.rejects(createElevenLabsProvider({ fetch: reply({ voice_segments: timedSegments }) }).synthesizeDialogue(request), { code: "invalid_audio" });
  await assert.rejects(createElevenLabsProvider({ fetch: reply({ ...ok, audio_base64: Buffer.from("{}").toString("base64") }) }).synthesizeDialogue(request), { code: "invalid_audio" }, "not MP3");
  assert.deepEqual((await createElevenLabsProvider({ fetch: reply({ ...ok, voice_segments: timedSegments.slice(0, 1) }) }).synthesizeDialogue(request)).segments, [{ start: 0, end: 0.9 }, null], "a line without timing keeps the dialogue");
  await assert.rejects(createElevenLabsProvider({ fetch: async () => new Response("not json") }).synthesizeDialogue(request), { code: "invalid_audio" });
  await assert.rejects(createElevenLabsProvider({ fetch: async () => new Response("PRIVATE", { status: 404 }) }).synthesizeDialogue(request),
    (error: Error & { code?: string }) => error.code === "voice_unavailable" && error.message.includes("dialogue voices") && !error.message.includes("PRIVATE"));
  await assert.rejects(createElevenLabsProvider({ fetch: async () => Response.json({ detail: { status: "missing_permissions", message: "PRIVATE" } }, { status: 403 }) }).synthesizeDialogue(request),
    (error: Error & { code?: string }) => error.code === "auth_failed" && error.message.includes('"Text to Speech"'));
  const huge = createElevenLabsProvider({ fetch: async () => new Response("{}", { headers: { "content-length": String(10 * 1024 * 1024) } }) });
  await assert.rejects(huge.synthesizeDialogue(request), { code: "invalid_audio" });
});

test("cache keeps line timings; invalid saved timings are a miss", async t => {
  const dir = await directory(t), cache = createSpeechCache({ directory: dir });
  await cache.put(key("dialogue"), new Uint8Array([1, 2]), "audio/mpeg", dialogueAudio.segments);
  const restarted = createSpeechCache({ directory: dir });
  assert.deepEqual((await restarted.get(key("dialogue")))!.segments, dialogueAudio.segments);
  assert.equal("segments" in (await (await cache.put(key("single"), new Uint8Array([1]), "audio/mpeg"), cache.get(key("single"))))!, false);
  await assert.rejects(cache.put(key("bad"), new Uint8Array([1]), "audio/mpeg", [{ start: 1, end: 0.5 }]));
  await cache.put(key("gap"), new Uint8Array([1]), "audio/mpeg", [{ start: 0, end: 1 }, null, { start: 2, end: 3 }]);
  assert.deepEqual((await createSpeechCache({ directory: dir }).get(key("gap")))!.segments, [{ start: 0, end: 1 }, null, { start: 2, end: 3 }]);
  const meta = path.join(dir, `${key("dialogue")}.json`);
  const entry = JSON.parse(await fs.readFile(meta, "utf8"));
  await fs.writeFile(meta, JSON.stringify({ ...entry, segments: [{ start: 2, end: 3 }, { start: 1, end: 4 }] }));
  assert.equal(await createSpeechCache({ directory: dir }).get(key("dialogue")), null);
});

test("dialogue keys never collide with single-voice keys, which stay as in v0.1.0", () => {
  assert.equal(speechCacheKey({ provider: "elevenlabs", modelId: "eleven_flash_v2_5", voiceId: "voice", language: "es", text: "hola" }),
    "e72fef9047d2c0f5600edb8519b570f6ea63e247e0af30bcf02d058d617b319b", "v0.1.0 cache entries stay valid");
  const base = { provider: "elevenlabs", modelId: "eleven_v4", language: "es", lines: twoLines };
  const keyOf = dialogueCacheKey(base);
  assert.match(keyOf, /^[a-f0-9]{64}$/);
  for (const changed of [{ ...base, modelId: "eleven_v3" }, { ...base, language: "en" }, { ...base, lines: [twoLines[0]!, { ...twoLines[1]!, voiceId: "c" }] }, { ...base, lines: [twoLines[1]!, twoLines[0]!] }]) {
    assert.notEqual(dialogueCacheKey(changed), keyOf);
  }
});

test("dialogue requests need 2+ lines with voices, one language and readable text", () => {
  assert.deepEqual(parseDialogueRequest({ lines: [{ text: " a\n b ", voiceId: " v1 " }, { text: "c", voiceId: "v2" }], language: "pt-BR" }),
    { lines: [{ text: "a b", voiceId: "v1" }, { text: "c", voiceId: "v2" }], language: "pt" });
  for (const bad of [null, { lines: twoLines }, { lines: twoLines.slice(0, 1), language: "es" }, { lines: [{ text: "a" }, { text: "b", voiceId: "v" }], language: "es" },
    { lines: [{ text: "a", voiceId: "bad\u0001" }, { text: "b", voiceId: "v" }], language: "es" }, { lines: [{ text: " ", voiceId: "v" }, { text: "b", voiceId: "v" }], language: "es" }]) {
    assert.throws(() => parseDialogueRequest(bad), { code: "invalid_request" });
  }
});

test("dialogue service: needs a v3/v4 snapshot, enforces the length limit, caches and joins identical requests", async () => {
  const calls: unknown[] = [];
  const base = createElevenLabsProvider({ fetch: async () => { throw new Error("no network"); } });
  const provider: TtsProvider = { ...base, synthesizeDialogue: async request => { calls.push(request); await new Promise(resolve => setTimeout(resolve, 5)); return dialogueAudio; } };
  const cache = memoryCache();
  let apiKey: string | undefined = "k";
  let selected = { provider, modelId: v4.id, model: v4 as ModelInfo | undefined };
  const service = createDialogueService({ cache, selection: () => selected, key: () => apiKey });
  const request = { lines: twoLines, language: "es" };
  const [one, two] = await Promise.all([service(request), service(request)]);
  assert.equal(calls.length, 1, "joined");
  assert.deepEqual(one.segments, dialogueAudio.segments);
  assert.equal(one.cache, "miss");
  assert.equal(two.cache, "miss");
  apiKey = undefined;
  assert.equal((await service(request)).cache, "hit", "cached dialogues play without a key");
  await assert.rejects(service({ lines: [{ text: "x".repeat(1999), voiceId: "a" }, { text: "yy", voiceId: "b" }], language: "es" }), { code: "text_too_long" });
  assert.equal(dialogueLimit({ maxTextLength: 800 }), 800, "a smaller model limit wins");
  selected = { provider, modelId: "eleven_flash_v2_5", model: { ...v4, id: "eleven_flash_v2_5" } };
  await assert.rejects(service(request), { code: "not_ready" });
  selected = { provider, modelId: v4.id, model: undefined };
  await assert.rejects(service(request), { code: "not_ready" });
});

test("dialogue languages the model doesn't list never reach the provider; cached dialogues still play", async () => {
  const base = createElevenLabsProvider({ fetch: async () => { throw new Error("no network"); } });
  let generated = 0;
  const provider: TtsProvider = { ...base, synthesizeDialogue: async () => { generated++; return dialogueAudio; } };
  const cache = memoryCache();
  const service = createDialogueService({ cache, selection: () => ({ provider, modelId: v4.id, model: v4 }), key: () => "k" });
  const request = { lines: twoLines, language: "zu" };
  const failure = await service(request).catch((error: unknown) => error);
  console.log("dialogue in zu:", (failure as Error).message ?? failure, "| provider calls:", generated);
  assert.equal((failure as { code?: string }).code, "unsupported_language");
  assert.equal(generated, 0);
  await cache.put(dialogueCacheKey({ provider: "elevenlabs", modelId: v4.id, language: "zu", lines: twoLines }), dialogueAudio.audio, dialogueAudio.mimeType, dialogueAudio.segments);
  assert.equal((await service(request)).cache, "hit");
});

test("a cached dialogue clip without matching line timings is generated again", async () => {
  const base = createElevenLabsProvider({ fetch: async () => { throw new Error("no network"); } });
  let generated = 0;
  const provider: TtsProvider = { ...base, synthesizeDialogue: async () => { generated++; return dialogueAudio; } };
  const cache = memoryCache();
  const identity = dialogueCacheKey({ provider: "elevenlabs", modelId: v4.id, language: "es", lines: twoLines });
  await cache.put(identity, audio.audio, "audio/mpeg");
  const service = createDialogueService({ cache, selection: () => ({ provider, modelId: v4.id, model: v4 }), key: () => "k" });
  assert.equal((await service({ lines: twoLines, language: "es" })).cache, "miss");
  assert.equal(generated, 1);
});

test("one generation limit covers listening and dialogue audio together", async () => {
  const base = createElevenLabsProvider({ fetch: async () => { throw new Error("no network"); } });
  const release: (() => void)[] = [];
  const hold = <T>(value: T) => new Promise<T>(resolve => release.push(() => resolve(value)));
  const provider: TtsProvider = { ...base, synthesize: () => hold(audio), synthesizeDialogue: () => hold(dialogueAudio) };
  const runner = createGenerationRunner(2);
  const speech = createSpeechService({ cache: memoryCache(), selection: selection(provider), key: () => "k", runner });
  const dialogue = createDialogueService({ cache: memoryCache(), selection: () => ({ provider, modelId: v4.id, model: v4 }), key: () => "k", runner });
  const first = speech({ text: "uno", language: "en" });
  const second = dialogue({ lines: twoLines, language: "es" });
  await new Promise(resolve => setTimeout(resolve, 0));
  await assert.rejects(dialogue({ lines: [twoLines[1]!, twoLines[0]!], language: "es" }), { code: "busy" });
  await assert.rejects(speech({ text: "dos", language: "en" }), { code: "busy" });
  release.forEach(fn => fn());
  await Promise.all([first, second]);
  assert.equal((await speech({ text: "uno", language: "en" })).cache, "hit");
});

test("the dialogue service and provider cancel with the plugin's lifetime", async () => {
  let seen: AbortSignal | undefined;
  const hanging = createElevenLabsProvider({ fetch: (_url, init) => { seen = init!.signal!; return new Promise(() => {}); } });
  const lifetime = new AbortController();
  const v4: ModelInfo = { ...model, id: "eleven_v4", maxTextLength: 1000 };
  const pending = hanging.synthesizeDialogue({ lines: [{ text: "a", voiceId: "v1" }, { text: "b", voiceId: "v2" }], language: "en", model: v4, apiKey: "k", lifetime: lifetime.signal });
  await new Promise(r => setTimeout(r, 0));
  const reason = new Error("Text-to-speech is disabled.");
  lifetime.abort(reason);
  await assert.rejects(pending, error => error === reason);
  assert.equal(seen!.aborted, true);
});

// ── regenerate ───────────────────────────────────────────────────────────────

const tick = () => new Promise(resolve => setTimeout(resolve, 0));
/** Waits until `ok` holds: a request reaches the provider only after its cache look, which takes several IO turns with
 * the real file cache. */
const until = async (ok: () => boolean) => { while (!ok()) await tick(); };

test("cache: overwriting a key replaces the clip and keeps size accounting and eviction right", async t => {
  const dir = await directory(t), cache = createSpeechCache({ directory: dir, maxBytes: 1300 });
  const bytes = (fill: number) => new Uint8Array(400).fill(fill);
  await cache.put(key("a"), bytes(1), "audio/mpeg");
  // Counted twice, "a" would not leave room for "b" and one of them would be evicted.
  for (const fill of [2, 3, 4]) await cache.put(key("a"), bytes(fill), "audio/mpeg");
  await cache.put(key("b"), bytes(9), "audio/mpeg");
  assert.equal((await cache.get(key("a")))!.audio[0], 4, "the newest take wins");
  assert.ok(await cache.get(key("b")));
  assert.deepEqual((await fs.readdir(dir)).sort(), [`${key("a")}.json`, `${key("a")}.mp3`, `${key("b")}.json`, `${key("b")}.mp3`].sort(), "one file pair per key");
  const restarted = createSpeechCache({ directory: dir, maxBytes: 1300 });
  assert.equal((await restarted.get(key("a")))!.audio[0], 4, "the overwrite survives a restart");
  await cache.put(key("c"), bytes(5), "audio/mpeg");
  assert.equal(await cache.get(key("a")), null, "eviction still removes the least recently used clip");
});

test("requests accept regenerate: true only", () => {
  assert.deepEqual(parseSpeechRequest({ text: "hi", language: "en", regenerate: true }), { text: "hi", language: "en", regenerate: true });
  assert.deepEqual(parseDialogueRequest({ lines: twoLines, language: "es", regenerate: true }), { lines: twoLines, language: "es", regenerate: true });
  for (const regenerate of [false, "true", 1, null, {}]) {
    assert.throws(() => parseSpeechRequest({ text: "hi", language: "en", regenerate }), { code: "invalid_request" }, JSON.stringify(regenerate));
    assert.throws(() => parseDialogueRequest({ lines: twoLines, language: "es", regenerate }), { code: "invalid_request" }, JSON.stringify(regenerate));
  }
});

test("regenerate skips the cache, overwrites the clip, and later requests get the new take", async () => {
  let take = 0, apiKey: string | undefined = "k";
  const provider = fakeProvider(async () => ({ audio: new Uint8Array([0xff, 0xfb, ++take]), mimeType: "audio/mpeg" }));
  const service = createSpeechService({ cache: memoryCache(), selection: selection(provider), key: () => apiKey });
  const request = { text: "hello", language: "en" };
  assert.equal((await service(request)).audio[2], 1);
  const fresh = await service({ ...request, regenerate: true });
  assert.equal(fresh.cache, "miss");
  assert.equal(fresh.audio[2], 2, "a new generation, not the saved clip");
  const after = await service(request);
  assert.equal(after.cache, "hit");
  assert.equal(after.audio[2], 2, "the new take replaced the old one");
  apiKey = undefined;
  await assert.rejects(service({ ...request, regenerate: true }), { code: "key_missing" }, "regenerating always needs a key");
  assert.equal((await service(request)).audio[2], 2, "cached audio still plays without a key");
});

test("regenerate requests share one generation and never join a normal request in flight", async () => {
  const release: (() => void)[] = [];
  let take = 0;
  const provider = fakeProvider(() => { const value = ++take; return new Promise(resolve => release.push(() => resolve({ audio: new Uint8Array([0xff, 0xfb, value]), mimeType: "audio/mpeg" }))); });
  const service = createSpeechService({ cache: memoryCache(), selection: selection(provider), key: () => "k", maxConcurrent: 3 });
  const request = { text: "hello", language: "en" };
  const normal = service(request);
  await until(() => take >= 1);
  const [first, second] = [service({ ...request, regenerate: true }), service({ ...request, regenerate: true })];
  await until(() => take >= 2);
  assert.equal(take, 2, "one normal and one shared regenerate generation");
  release.forEach(fn => fn());
  assert.equal((await normal).audio[2], 1);
  assert.equal((await first).audio[2], 2);
  assert.equal((await second).audio[2], 2);
});

test("dialogue regenerate skips the cache and overwrites the clip with its new line timings", async () => {
  const base = createElevenLabsProvider({ fetch: async () => { throw new Error("no network"); } });
  let take = 0;
  const provider: TtsProvider = { ...base, synthesizeDialogue: async () => { take++; return { ...dialogueAudio, audio: new Uint8Array([0xff, 0xfb, take]), segments: [{ start: 0, end: take }, { start: take, end: take + 1 }] }; } };
  let apiKey: string | undefined = "k";
  const service = createDialogueService({ cache: memoryCache(), selection: () => ({ provider, modelId: v4.id, model: v4 }), key: () => apiKey });
  const request = { lines: twoLines, language: "es" };
  await service(request);
  const [one, two] = await Promise.all([service({ ...request, regenerate: true }), service({ ...request, regenerate: true })]);
  assert.equal(take, 2, "two regenerate clicks share one generation");
  assert.equal(one.cache, "miss");
  assert.deepEqual(two.segments, [{ start: 0, end: 2 }, { start: 2, end: 3 }]);
  const after = await service(request);
  assert.equal(after.cache, "hit");
  assert.equal(after.audio[2], 2);
  assert.deepEqual(after.segments, [{ start: 0, end: 2 }, { start: 2, end: 3 }], "line timings come with the new take");
  apiKey = undefined;
  await assert.rejects(service({ ...request, regenerate: true }), { code: "key_missing" });
});

test("a dialogue regenerate never joins a normal dialogue request in flight", async () => {
  const base = createElevenLabsProvider({ fetch: async () => { throw new Error("no network"); } });
  const release: (() => void)[] = [];
  let take = 0;
  const provider: TtsProvider = { ...base, synthesizeDialogue: () => { const value = ++take; return new Promise(resolve => release.push(() => resolve({ ...dialogueAudio, audio: new Uint8Array([0xff, 0xfb, value]) }))); } };
  const service = createDialogueService({ cache: memoryCache(), selection: () => ({ provider, modelId: v4.id, model: v4 }), key: () => "k" });
  const normal = service({ lines: twoLines, language: "es" });
  await until(() => take >= 1);
  const fresh = service({ lines: twoLines, language: "es", regenerate: true });
  await until(() => take >= 2);
  assert.equal(take, 2);
  release.forEach(fn => fn());
  assert.equal((await normal).audio[2], 1);
  assert.equal((await fresh).audio[2], 2);
});

test("a normal generation that a regenerate overtook doesn't overwrite the new take, but still returns its audio", async () => {
  const release = new Map<number, () => void>();
  let take = 0;
  const provider = fakeProvider(() => { const value = ++take; return new Promise(resolve => release.set(value, () => resolve({ audio: new Uint8Array([0xff, 0xfb, value]), mimeType: "audio/mpeg" }))); });
  const cache = memoryCache();
  const service = createSpeechService({ cache, selection: selection(provider), key: () => "k" });
  const request = { text: "hello", language: "en" };
  const normal = service(request);
  await until(() => take >= 1);
  const fresh = service({ ...request, regenerate: true });
  await until(() => take >= 2);
  release.get(2)!();
  assert.equal((await fresh).audio[2], 2);
  release.get(1)!();
  assert.equal((await normal).audio[2], 1, "the normal caller still gets its audio");
  const saved = await service(request);
  assert.equal(saved.cache, "hit");
  assert.equal(saved.audio[2], 2, "the cache keeps the take the learner asked for");
});

test("the same holds for dialogues: an overtaken normal generation never replaces the new take", async () => {
  const base = createElevenLabsProvider({ fetch: async () => { throw new Error("no network"); } });
  const release = new Map<number, () => void>();
  let take = 0;
  const provider: TtsProvider = { ...base, synthesizeDialogue: () => { const value = ++take; return new Promise(resolve => release.set(value, () => resolve({ ...dialogueAudio, audio: new Uint8Array([0xff, 0xfb, value]) }))); } };
  const service = createDialogueService({ cache: memoryCache(), selection: () => ({ provider, modelId: v4.id, model: v4 }), key: () => "k" });
  const normal = service({ lines: twoLines, language: "es" });
  await until(() => take >= 1);
  const fresh = service({ lines: twoLines, language: "es", regenerate: true });
  await until(() => take >= 2);
  release.get(2)!(); await fresh;
  release.get(1)!(); await normal;
  assert.equal((await service({ lines: twoLines, language: "es" })).audio[2], 2);
});

test("a failed regenerate doesn't cost the normal save; one still running wins by saving last", async () => {
  const pending = new Map<number, { resolve(value: SpeechAudio): void; reject(error: Error): void }>();
  let take = 0;
  const provider = fakeProvider(() => { const value = ++take; return new Promise((resolve, reject) => pending.set(value, { resolve, reject })); });
  const cache = memoryCache();
  const service = createSpeechService({ cache, selection: selection(provider), key: () => "k" });
  const savedTake = async (text: string) => (await cache.get(speechCacheKey({ provider: "elevenlabs", modelId: model.id, voiceId: "voice", language: "en", text })))?.audio[2];
  const bytes = (value: number): SpeechAudio => ({ audio: new Uint8Array([0xff, 0xfb, value]), mimeType: "audio/mpeg" });
  const first = service({ text: "one", language: "en" });
  await until(() => take >= 1);
  const failing = service({ text: "one", language: "en", regenerate: true });
  await until(() => take >= 2);
  pending.get(2)!.reject(new Error("provider failed"));
  await assert.rejects(failing);
  pending.get(1)!.resolve(bytes(1)); await first;
  assert.equal(await savedTake("one"), 1, "the normal take was saved");

  const second = service({ text: "two", language: "en" });
  await until(() => take >= 3);
  const running = service({ text: "two", language: "en", regenerate: true });
  await until(() => take >= 4);
  pending.get(3)!.resolve(bytes(3)); await second;
  pending.get(4)!.resolve(bytes(4)); await running;
  assert.equal(await savedTake("two"), 4, "the regenerate saved last, so its take wins");
});

// ── An overtaken normal generation never replaces the new take ──────────

/** Serializes writes like cache.ts (one promise chain), but the test can hold the next write. */
function holdingCache() {
  const map = new Map<string, { audio: Uint8Array; segments?: ({ start: number; end: number } | null)[] }>();
  const holds: (() => void)[] = [];
  let holdNext = false;
  let tail: Promise<unknown> = Promise.resolve();
  const cache: SpeechCache = {
    get: async k => { const entry = map.get(k); return entry ? { audio: entry.audio, mimeType: "audio/mpeg", ...(entry.segments ? { segments: entry.segments } : {}) } : null; },
    put: (k, bytes, _mimeType, segments) => {
      const hold = holdNext; holdNext = false;
      const result = tail.then(async () => { if (hold) await new Promise<void>(resolve => holds.push(resolve)); map.set(k, { audio: bytes, ...(segments ? { segments } : {}) }); });
      tail = result.catch(() => {});
      return result;
    },
  };
  return { cache, map, holdNextWrite: () => { holdNext = true; }, releaseWrites: () => holds.splice(0).forEach(resolve => resolve()) };
}
test("a normal generation that answers while the regenerate's save is being written doesn't replace the new take", async () => {
  const held = holdingCache();
  const release = new Map<number, (audio: SpeechAudio) => void>();
  let count = 0;
  const provider = fakeProvider(() => { const value = ++count; return new Promise(resolve => release.set(value, resolve)); });
  const service = createSpeechService({ cache: held.cache, selection: selection(provider), key: () => "k" });
  const request = { text: "hello", language: "en" };
  const normal = service(request);
  await until(() => count >= 1);
  const fresh = service({ ...request, regenerate: true });
  await until(() => count >= 2);
  held.holdNextWrite();
  release.get(2)!({ audio: new Uint8Array([0xff, 0xfb, 2]), mimeType: "audio/mpeg" });
  await tick();
  release.get(1)!({ audio: new Uint8Array([0xff, 0xfb, 1]), mimeType: "audio/mpeg" });
  await tick();
  held.releaseWrites();
  await fresh;
  assert.equal((await normal).audio[2], 1, "the normal caller still gets its audio");
  assert.equal(held.map.get(speechCacheKey({ provider: "elevenlabs", modelId: model.id, voiceId: "voice", language: "en", text: "hello" }))?.audio[2], 2);
});

test("the same with the real file cache: the new take stays saved", async t => {
  const cache = createSpeechCache({ directory: await directory(t) });
  const release = new Map<number, (audio: SpeechAudio) => void>();
  let count = 0;
  const provider = fakeProvider(() => { const value = ++count; return new Promise(resolve => release.set(value, resolve)); });
  const service = createSpeechService({ cache, selection: selection(provider), key: () => "k" });
  const request = { text: "hello", language: "en" };
  const normal = service(request);
  await until(() => count >= 1);
  const fresh = service({ ...request, regenerate: true });
  await until(() => count >= 2);
  release.get(2)!({ audio: new Uint8Array([0xff, 0xfb, 2]), mimeType: "audio/mpeg" });
  release.get(1)!({ audio: new Uint8Array([0xff, 0xfb, 1]), mimeType: "audio/mpeg" });
  await fresh; await normal;
  assert.equal((await cache.get(speechCacheKey({ provider: "elevenlabs", modelId: model.id, voiceId: "voice", language: "en", text: "hello" })))?.audio[2], 2);
});

test("the same for dialogues: a normal generation answering during the regenerate's write doesn't replace it", async () => {
  const held = holdingCache();
  const base = createElevenLabsProvider({ fetch: async () => { throw new Error("no network"); } });
  const release = new Map<number, () => void>();
  let count = 0;
  const provider: TtsProvider = { ...base, synthesizeDialogue: () => { const value = ++count; return new Promise(resolve => release.set(value, () => resolve({ ...dialogueAudio, audio: new Uint8Array([0xff, 0xfb, value]) }))); } };
  const service = createDialogueService({ cache: held.cache, selection: () => ({ provider, modelId: v4.id, model: v4 }), key: () => "k" });
  const normal = service({ lines: twoLines, language: "es" });
  await until(() => count >= 1);
  const fresh = service({ lines: twoLines, language: "es", regenerate: true });
  await until(() => count >= 2);
  held.holdNextWrite();
  release.get(2)!();
  await tick();
  release.get(1)!();
  await tick();
  held.releaseWrites();
  await fresh; await normal;
  assert.equal(held.map.get(dialogueCacheKey({ provider: "elevenlabs", modelId: v4.id, language: "es", lines: twoLines }))?.audio[2], 2);
});

test("a regenerate whose save fails doesn't cost the normal save", async () => {
  const map = new Map<string, Uint8Array>();
  let failNext = false;
  const cache: SpeechCache = {
    get: async k => { const audio = map.get(k); return audio ? { audio, mimeType: "audio/mpeg" } : null; },
    put: async (k, bytes) => { if (failNext) { failNext = false; throw new Error("ENOSPC"); } map.set(k, bytes); },
  };
  const release = new Map<number, (audio: SpeechAudio) => void>();
  let count = 0;
  const provider = fakeProvider(() => { const value = ++count; return new Promise(resolve => release.set(value, resolve)); });
  const service = createSpeechService({ cache, selection: selection(provider), key: () => "k" });
  const normal = service({ text: "hello", language: "en" });
  await until(() => count >= 1);
  const fresh = service({ text: "hello", language: "en", regenerate: true });
  await until(() => count >= 2);
  failNext = true;
  release.get(2)!({ audio: new Uint8Array([0xff, 0xfb, 2]), mimeType: "audio/mpeg" });
  await fresh;
  release.get(1)!({ audio: new Uint8Array([0xff, 0xfb, 1]), mimeType: "audio/mpeg" });
  await normal;
  assert.equal(map.get(speechCacheKey({ provider: "elevenlabs", modelId: model.id, voiceId: "voice", language: "en", text: "hello" }))?.[2], 1);
});

test("the cache never reads, writes or deletes through a linked folder or file", async t => {
  const root = await directory(t), elsewhere = await directory(t);
  const bytes = new Uint8Array([1, 2, 3]);
  await createSpeechCache({ directory: elsewhere }).put(key("tea"), bytes, "audio/mpeg");
  // A leftover temporary file, which a start removes from a folder of its own.
  await fs.writeFile(path.join(elsewhere, `${key("tea")}.mp3.abc.tmp`), "kept");
  const before = (await fs.readdir(elsewhere)).sort();
  for (const [name, link] of [["speech", path.join(root, "one", "speech")], ["cache", path.join(root, "two")]] as const) {
    const cacheDirectory = name === "speech" ? link : path.join(link, "speech");
    await fs.mkdir(path.dirname(link), { recursive: true });
    await fs.symlink(elsewhere, link);
    const cache = createSpeechCache({ directory: cacheDirectory });
    await assert.rejects(() => cache.get(key("tea")), /not a folder/, name);
    await assert.rejects(() => cache.put(key("milk"), bytes, "audio/mpeg"), /not a folder/, name);
  }
  assert.deepEqual((await fs.readdir(elsewhere)).sort(), before);

  const own = path.join(root, "own");
  await fs.mkdir(own);
  for (const extension of ["mp3", "json"]) {
    await fs.symlink(path.join(elsewhere, `${key("tea")}.${extension}`), path.join(own, `${key("tea")}.${extension}`));
  }
  assert.equal(await createSpeechCache({ directory: own }).get(key("tea")), null, "linked files are not read");
  assert.deepEqual(await fs.readdir(own), []);
  assert.deepEqual((await fs.readdir(elsewhere)).sort(), before, "only the links are removed");
});
