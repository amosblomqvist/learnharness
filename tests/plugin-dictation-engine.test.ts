import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PluginFrontendManager, type PluginHost } from "../components/plugin-manager.ts";
import type { PluginFrontendContext, PluginFrontendModule, PluginInfo, PluginDictationEngine } from "../src/core/index.ts";

const tick = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };

function info(id = "voice", overrides: Partial<PluginInfo> = {}): PluginInfo {
	return { id, origin: "community", enabled: true, status: "active", revision: "restart-1", manifest: {
		apiVersion: 1, id, name: `Plugin ${id}`, version: "1.0.0", minAppVersion: "0.9.1", main: "main.js",
	}, ...overrides };
}
function fixture() {
	const host: PluginHost = {
		fetch: async () => Response.json({ plugins: [], directory: "/fixture/plugins" }),
		importModule: async () => ({ activate() {} }),
		pathname: () => "/chat", navigate() {},
	};
	return { manager: new PluginFrontendManager(host), host };
}
const engine = (id = "tinyasr", overrides: Partial<PluginDictationEngine> = {}): PluginDictationEngine => ({
	id, label: "Local tinyasr", languages: ["en", "it"],
	open: async () => ({ push() {}, finish: async () => {}, cancel() {} }),
	...overrides,
});

describe("plugin dictation engine registration", () => {
	it("an activated plugin publishes its engines, and unregistering removes them", async () => {
		const f = fixture();
		let unregister!: () => void;
		const frontend: PluginFrontendModule = {
			activate(ctx: PluginFrontendContext) {
				unregister = ctx.registerDictationEngine(engine());
			},
		};
		f.host.importModule = async () => frontend;
		f.manager.reconcile([info()]);
		await tick();
		const published = f.manager.getSnapshot().dictationEngines ?? [];
		assert.equal(published.length, 1);
		assert.equal(published[0]!.pluginId, "voice");
		assert.equal(published[0]!.engine.id, "tinyasr");

		unregister();
		await tick();
		assert.deepEqual(f.manager.getSnapshot().dictationEngines, []);
	});

	it("deactivation clears engines so a stale entry can never be offered", async () => {
		const f = fixture();
		f.host.importModule = async () => ({
			activate(ctx: PluginFrontendContext) { ctx.registerDictationEngine(engine()); },
		});
		f.manager.reconcile([info()]);
		await tick();
		assert.equal((f.manager.getSnapshot().dictationEngines ?? []).length, 1);

		f.manager.reconcile([]);
		await tick();
		assert.deepEqual(f.manager.getSnapshot().dictationEngines, []);
	});

	it("rejects the built-in id, malformed ids and duplicate ids from another plugin", async () => {
		const f = fixture();
		const errors: string[] = [];
		f.host.importModule = async () => ({
			activate(ctx: PluginFrontendContext) {
				for (const id of ["deepgram", "parakeet", "custom", "openai", "groq"]) {
					assert.throws(() => ctx.registerDictationEngine(engine(id)), /built-in/i);
				}
				assert.throws(() => ctx.registerDictationEngine(engine("Not A Slug")), /id/i);
				assert.throws(() => ctx.registerDictationEngine(engine("")), /id/i);
				assert.throws(() => ctx.registerDictationEngine(engine("x", { label: "  " })), /label/i);
				assert.throws(() => ctx.registerDictationEngine(engine("y", { languages: [] })), /language/i);
				assert.throws(() => ctx.registerDictationEngine(engine("z", { open: undefined as never })), /open/i);
				ctx.registerDictationEngine(engine("taken"));
			},
		});
		f.manager.reconcile([info()]);
		await tick();
		assert.deepEqual((f.manager.getSnapshot().dictationEngines ?? []).map((row) => row.engine.id), ["taken"]);

		// A second plugin cannot silently shadow the first plugin's engine.
		f.host.importModule = async () => ({
			activate(ctx: PluginFrontendContext) {
				try {
					ctx.registerDictationEngine(engine("taken"));
					errors.push("accepted a duplicate");
				} catch (error) {
					errors.push((error as Error).message);
				}
			},
		});
		f.manager.reconcile([info(), info("second")]);
		await tick();
		assert.deepEqual(errors.length, 1);
		assert.match(errors[0]!, /already registered/i);
	});
});
