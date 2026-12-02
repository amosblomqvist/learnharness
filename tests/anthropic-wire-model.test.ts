import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { normalizeContext, type Api, type Model } from "@earendil-works/pi-ai";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-anthropic-wire-"));
process.env.LH_DATA_DIR = directory;
process.env.LH_AUTH_FILE = path.join(directory, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
process.env.ANTHROPIC_API_KEY = "fixture";
process.env.OPENAI_API_KEY = "fixture";
after(() => fs.rmSync(directory, { recursive: true, force: true }));

const { piModels, piEngineForSpec } = await import("../src/agent/models.ts");
const context = normalizeContext({ systemPrompt: "Stable instructions", messages: [{ role: "user", content: "offline", timestamp: 1 }] });

function wireModel(t: { mock: { method: typeof import("node:test").mock.method } }, provider: string, id: string): Model<Api> {
	let seen: Model<Api> | undefined;
	t.mock.method(piModels(), "streamSimple", (model: Model<Api>) => {
		seen = model;
		throw new Error("CLOSED: captured model");
	});
	const engine = piEngineForSpec({ provider, id });
	try { engine.streamFn(engine.model, context, {}); } catch { /* the capture stops the call */ }
	assert.ok(seen, "the model reached the stream function");
	return seen;
}

test("direct Anthropic models are sent with message threads disabled", (t) => {
	const bundled = piModels().getModels("anthropic").find((m) => m.api === "anthropic-messages")!;
	const sent = wireModel(t, "anthropic", bundled.id);
	assert.equal(sent.compat && "supportsMessageThreads" in sent.compat ? sent.compat.supportsMessageThreads : undefined, false);
	assert.equal(sent.id, bundled.id);
});

test("non-Anthropic providers keep their compat untouched", (t) => {
	const bundled = piModels().getModels("openai")[0]!;
	const sent = wireModel(t, "openai", bundled.id);
	assert.equal(sent.compat === undefined || !("supportsMessageThreads" in sent.compat), true);
	assert.deepEqual(sent.compat, bundled.compat);
});
