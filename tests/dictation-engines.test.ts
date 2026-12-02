import assert from "node:assert/strict";
import test from "node:test";
import { PluginFrontendManager } from "../components/plugin-manager.ts";
import { createDictationLanguageStore } from "../components/dictation-preference.ts";
import { isDictationEngine, parseDictationEngine, pluginDictationEngineKey } from "../src/core/dictation.ts";
import { sanitizeUserSettings } from "../src/core/settings.ts";
import { resolveSettings } from "../src/core/settings-resolution.ts";
import { parseDictationSettingsBody } from "../src/server/settings-body.ts";
import type { PluginDictationEngine, PluginFrontendContext, PluginInfo } from "../src/core/index.ts";

const info = (id: string): PluginInfo => ({ id, origin: "community", enabled: true, status: "active", revision: "1", manifest: { apiVersion: 1, id, name: `${id} plugin`, version: "1.0.0", minAppVersion: "0.7.0", main: "index.js" } });
const engine = (id = "whisper"): PluginDictationEngine => ({ id, label: " Whisper ", start() { return { push() {}, async finish() { return ""; } }; } });

test("dictation engines register per plugin, publish their saved key, and abort when removed", async () => {
	const contexts: PluginFrontendContext[] = [];
	const manager = new PluginFrontendManager({ fetch: async () => Response.json({}), pathname: () => "/", navigate() {}, async importModule() { return { activate(context) {
		contexts.push(context);
		context.registerDictationEngine(engine());
	} }; } });
	try {
		manager.reconcile([info("one"), info("two")]); await new Promise<void>((resolve) => setImmediate(resolve));
		const [first, second] = manager.getSnapshot().dictationEngines!;
		assert.deepEqual([first!.key, second!.key], ["plugin:one/whisper", "plugin:two/whisper"], "same engine id in two plugins stays distinct");
		assert.equal(first!.engine.label, "Whisper", "label is trimmed");
		assert.equal(first!.pluginName, "one plugin");
		assert.equal(first!.isCurrent(), true);

		assert.throws(() => contexts[0]!.registerDictationEngine(engine()), /Duplicate dictation engine/);
		assert.throws(() => contexts[0]!.registerDictationEngine(engine("bad id")), /Invalid dictation engine id/);
		assert.throws(() => contexts[0]!.registerDictationEngine({ ...engine("x"), label: "  " }), /label/);
		assert.throws(() => contexts[0]!.registerDictationEngine({ ...engine("y"), start: undefined as never }), /start/);

		const unregister = contexts[0]!.registerDictationEngine(engine("local"));
		const local = manager.getSnapshot().dictationEngines!.find((item) => item.key === "plugin:one/local")!;
		unregister();
		assert.equal(local.signal.aborted, true, "unregister aborts recordings in progress");
		assert.equal(local.isCurrent(), false);
		assert.ok(!manager.getSnapshot().dictationEngines!.some((item) => item.key === "plugin:one/local"));

		manager.reconcile([info("two")]);
		assert.equal(first!.signal.aborted, true, "disabling the plugin aborts its engine");
		assert.deepEqual(manager.getSnapshot().dictationEngines!.map((item) => item.key), ["plugin:two/whisper"]);
	} finally { manager.dispose(); }
});

test("engine selections are 'deepgram' or plugin:<pluginId>/<engineId>", () => {
	assert.deepEqual(parseDictationEngine("deepgram"), { kind: "builtin" });
	assert.deepEqual(parseDictationEngine(pluginDictationEngineKey("whisper-dictation", "whisper_cpp")), { kind: "plugin", pluginId: "whisper-dictation", engineId: "whisper_cpp" });
	for (const bad of ["", "whisper", "plugin:", "plugin:Whisper/x", "plugin:ok/", "plugin:ok/bad id", "plugin:/x", 7, null]) {
		assert.equal(isDictationEngine(bad), false, String(bad));
	}
});

test("the engine field sanitizes alone, resolves to Deepgram, and is strict on save", () => {
	assert.deepEqual(sanitizeUserSettings({ version: 1, dictation: { language: "vi", engine: "plugin:whisper-dictation/whisper" } })?.dictation,
		{ language: "vi", engine: "plugin:whisper-dictation/whisper" });
	assert.deepEqual(sanitizeUserSettings({ version: 1, dictation: { language: "vi", engine: "nonsense" } })?.dictation, { language: "vi" }, "a bad engine drops alone");
	assert.deepEqual(sanitizeUserSettings({ version: 1, dictation: { language: "xx" } })?.dictation, {});
	assert.deepEqual(resolveSettings(null).dictation, { language: "en", engine: "deepgram" });
	assert.deepEqual(parseDictationSettingsBody({ language: "en" }), { ok: true, settings: { language: "en" } }, "language-only bodies keep working");
	assert.deepEqual(parseDictationSettingsBody({ engine: "plugin:p/e" }), { ok: true, settings: { engine: "plugin:p/e" } }, "an engine may be saved while its plugin is not loaded");
	assert.equal(parseDictationSettingsBody({ engine: "assemblyai" }).ok, false);
	assert.equal(parseDictationSettingsBody({ language: "xx" }).ok, false);
});

test("language and engine writes keep each other (the PUT replaces the whole section)", async () => {
	const writes: unknown[] = [];
	let record: Record<string, unknown> = { version: 1, dictation: { language: "en" } };
	const store = createDictationLanguageStore(async (_url, init) => {
		if (init?.method === "PUT") { const body = JSON.parse(init.body as string); writes.push(body); record = { version: 1, dictation: body }; }
		return Response.json({ settings: record });
	});
	assert.equal(await store.load(), "en");
	assert.deepEqual(await store.getConfig(), { language: "en", engine: "deepgram" });
	assert.equal(await store.saveEngine("plugin:whisper-dictation/whisper"), true);
	assert.equal(await store.save("vi"), true);
	assert.deepEqual(writes, [
		{ language: "en", engine: "plugin:whisper-dictation/whisper" },
		{ language: "vi", engine: "plugin:whisper-dictation/whisper" },
	]);
	assert.deepEqual(await store.getConfig(), { language: "vi", engine: "plugin:whisper-dictation/whisper" });
	assert.deepEqual(store.getSnapshot().section, { language: "vi", engine: "plugin:whisper-dictation/whisper" });
});
