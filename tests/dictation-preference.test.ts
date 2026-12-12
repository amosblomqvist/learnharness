import assert from "node:assert/strict";
import { test } from "node:test";
import { createDictationLanguageStore } from "../components/dictation-preference.ts";
import type { DictationSettings } from "../src/core/settings.ts";

test("engine and language saves preserve the entire confirmed dictation section", async () => {
	let section: DictationSettings = { engine: "custom", language: "en", customBaseUrl: "http://localhost:8000/v1", customModel: "speech" };
	const store = createDictationLanguageStore(async (_url, init) => {
		if (init?.method === "PUT") section = JSON.parse(init.body as string);
		return Response.json({ settings: { version: 1, dictation: section } });
	});
	await store.getConfig();
	assert.equal(await store.save("pl"), true);
	assert.equal(await store.savePatch({ engine: "groq", groqModel: "whisper-large-v3" }), true);
	assert.deepEqual(section, { engine: "groq", language: "pl", customBaseUrl: "http://localhost:8000/v1", customModel: "speech", groqModel: "whisper-large-v3" });
	assert.equal((await store.getConfig()).engine, "groq");
});

test("a failed engine switch never records under the previous engine", async () => {
	let fail = true;
	const store = createDictationLanguageStore(async (_url, init) => {
		if (init?.method === "PUT" && fail) return Response.json({}, { status: 500 });
		return Response.json({ settings: { version: 1, dictation: init?.method === "PUT" ? JSON.parse(init.body as string) : { engine: "deepgram" } } });
	});
	await store.getConfig();
	const write = store.savePatch({ engine: "parakeet" });
	const recording = assert.rejects(store.confirmRecordingConfig(), /engine change was not confirmed/);
	assert.equal(await write, false);
	await recording;
	assert.equal(store.getSnapshot().section?.engine, "deepgram");
	fail = false;
	assert.equal(await store.savePatch({ engine: "parakeet" }), true);
	assert.equal((await store.getConfig()).engine, "parakeet");
});

test("all readers immediately receive the confirmed write without another GET", async () => {
	let reads = 0;
	let notifications = 0;
	let failReads = false;
	const store = createDictationLanguageStore(async (_url, init) => {
		if (init?.method === "PUT") return Response.json({ settings: { version: 1, dictation: JSON.parse(init.body as string) } });
		reads++;
		return failReads ? Response.json({}, { status: 500 }) : Response.json({ settings: null });
	}, () => { notifications++; });
	assert.equal(await store.load(), "en");
	const observed: string[] = [];
	const off = store.subscribe(() => { observed.push(`${store.getSnapshot().language}:${store.getSnapshot().saving}`); });
	failReads = true;
	assert.equal(await store.save("multi"), true);
	assert.equal(await store.getLanguage(), "multi");
	assert.equal(reads, 1);
	assert.equal(notifications, 1);
	assert(observed.includes("multi:true"));
	assert.equal(observed.at(-1), "multi:false");
	off();
});

test("ordinary UI reads reuse the initial confirmed value", async () => {
	let reads = 0;
	const store = createDictationLanguageStore(async () => {
		reads++;
		if (reads > 1) throw new Error("should not reread");
		return Response.json({ settings: { version: 1, dictation: { language: "fr" } } });
	});
	assert.deepEqual(await Promise.all([store.getLanguage(), store.load()]), ["fr", "fr"]);
	for (let i = 0; i < 3; i++) {
		const unsubscribe = store.subscribe(() => {});
		assert.equal(await store.getLanguage(), "fr");
		assert.equal(await store.load(), "fr");
		unsubscribe();
	}
	assert.equal(reads, 1);
});

test("recording confirms the live server-selected engine and fails closed on missing metadata", async () => {
	let selected: string | null | undefined = "deepgram";
	const store = createDictationLanguageStore(async (_url, init) => {
		assert.equal(init?.cache, "no-store");
		return Response.json({ settings: { version: 1, dictation: { language: "pl" } }, dictationEngine: selected });
	});
	await store.load();
	assert.equal((await store.confirmRecordingConfig())?.engine, "deepgram");
	selected = null;
	assert.equal(await store.confirmRecordingConfig(), null);
	selected = "parakeet";
	assert.equal((await store.confirmRecordingConfig())?.engine, "parakeet");
	selected = undefined;
	await assert.rejects(store.confirmRecordingConfig(), /Could not confirm dictation engine/);
});

test("a failed external refresh invalidates the cache until a successful retry", async () => {
	let fail = false;
	const store = createDictationLanguageStore(async () => fail
		? Response.json({}, { status: 500 })
		: Response.json({ settings: { version: 1, dictation: { language: "pl" } } }));
	await store.load();
	fail = true;
	await assert.rejects(store.load(true), /Could not load/);
	await assert.rejects(store.getLanguage(), /Could not load/);
	fail = false;
	assert.equal(await store.getLanguage(), "pl");
	assert.equal(store.getSnapshot().error, null);
});

test("stale reads cannot overwrite a newer write and subscribers see busy before transport runs", async () => {
	let stale!: (response: Response) => void;
	let nextRead: Promise<Response> | undefined;
	const store = createDictationLanguageStore(async (_url, init) => {
		if (init?.method === "PUT") return Response.json({ settings: { version: 1, dictation: { language: "multi" } } });
		if (nextRead) { const response = nextRead; nextRead = undefined; return response; }
		return Response.json({ settings: { version: 1, dictation: { language: "pl" } } });
	});
	await store.load();
	nextRead = new Promise((resolve) => { stale = resolve; });
	const oldRead = store.load(true);
	await Promise.resolve();
	let startedDuringPublish: Promise<string> | undefined;
	const off = store.subscribe(() => {
		if (store.getSnapshot().saving && !startedDuringPublish) startedDuringPublish = store.getLanguage();
	});
	assert.equal(await store.save("multi"), true);
	stale(Response.json({ settings: { version: 1, dictation: { language: "pl" } } }));
	assert.equal(await oldRead, "multi");
	assert.equal(await startedDuringPublish, "multi");
	assert.equal(store.getSnapshot().language, "multi");
	off();
});

for (const newestFirst of [false, true]) test(`overlapping reads keep the newest value, newest resolves first: ${newestFirst}`, async () => {
	const responses: ((response: Response) => void)[] = [];
	const store = createDictationLanguageStore(() => new Promise((resolve) => { responses.push(resolve); }));
	const first = store.load();
	await Promise.resolve();
	const second = store.load(true);
	await Promise.resolve();
	const old = Response.json({ settings: { version: 1, dictation: { language: "pl" } } });
	const fresh = Response.json({ settings: { version: 1, dictation: { language: "multi" } } });
	if (newestFirst) { responses[1]!(fresh); responses[0]!(old); }
	else { responses[0]!(old); responses[1]!(fresh); }
	assert.deepEqual(await Promise.all([first, second]), ["multi", "multi"]);
	assert.equal(await store.getLanguage(), "multi");
});

test("capture also waits for a write initiated as a pending read publishes its result", async () => {
	const store = createDictationLanguageStore(async (_url, init) => Response.json({ settings: {
		version: 1, dictation: { language: init?.method === "PUT" ? "multi" : "en" },
	} }));
	let started = false;
	const off = store.subscribe(() => {
		if (!started && store.getSnapshot().language === "en") {
			started = true;
			void store.save("multi");
		}
	});
	assert.equal(await store.getLanguage(), "multi");
	off();
});

test("choosing the saved second language as dictation language resets it to None", async () => {
	let section: DictationSettings = { engine: "deepgram", language: "en", secondLanguage: "zh", switchMode: "hold" };
	const store = createDictationLanguageStore(async (_url, init) => {
		if (init?.method === "PUT") section = JSON.parse(init.body as string);
		return Response.json({ settings: { version: 1, dictation: section } });
	});
	assert.equal((await store.getConfig()).secondLanguage, "zh");
	assert.equal(await store.save("zh"), true);
	assert.deepEqual(section, { engine: "deepgram", language: "zh", switchMode: "hold" });
	const config = await store.getConfig();
	assert.equal(config.language, "zh");
	assert.equal(config.secondLanguage, null);
});

test("a failed second-language save does not block recording", async () => {
	const store = createDictationLanguageStore(async (_url, init) => {
		if (init?.method === "PUT") return Response.json({}, { status: 500 });
		return Response.json({ settings: { version: 1, dictation: { engine: "deepgram", language: "en" } }, dictationEngine: "deepgram" });
	});
	await store.getConfig();
	assert.equal(await store.savePatch({ secondLanguage: "zh" }), false);
	assert.equal(await store.savePatch({ switchMode: "hold" }), false);
	const config = await store.confirmRecordingConfig();
	assert.equal(config?.engine, "deepgram");
	assert.equal(config?.secondLanguage, null);
	assert.equal(config?.switchMode, "press");
});
