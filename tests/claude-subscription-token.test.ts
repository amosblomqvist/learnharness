/**
 * Claude subscription tokens (sk-ant-oat…) are never used as API keys:
 * Anthropic allows them only in Claude Code and its own apps. Every value here
 * is fake and fetch is stubbed, so nothing leaves the process.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, afterEach, beforeEach, describe, it } from "node:test";
import { normalizeContext } from "@earendil-works/pi-ai";
import { authEnvRecord, externalCliEnv } from "../src/core/auth-env.ts";
import { isProviderKeyRefusal } from "../src/core/settings.ts";

const ANTHROPIC_VARS = ["ANTHROPIC_API_KEY", "ANTHROPIC_OAUTH_TOKEN", "ANTHROPIC_AUTH_TOKEN"];
// A developer shell may hold real credentials or federation settings.
for (const name of Object.keys(process.env)) if (name.startsWith("ANTHROPIC_") || name === "OPENCODE_API_KEY") delete process.env[name];
delete process.env.LH_IGNORE_ENV_KEYS;

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "lh-claude-token-"));
process.env.LH_AUTH_FILE = path.join(TMP, "auth.json");
process.env.LH_DATA_DIR = TMP;

const { deleteKey, keyStatuses, providerKeyPresent, providerKeyRefusal, readProviderKeyMissing, saveKey } = await import("../src/server/keys.ts");
const { authStore } = await import("../src/store/auth.ts");
const { piEngineForSpec } = await import("../src/agent/models.ts");

const TOKEN = "sk-ant-oat01-fake-subscription-token";
const API_KEY = "sk-ant-api03-fake-api-key";
const PASTE_ERROR = "This is a Claude subscription token, not an API key. Anthropic doesn't allow other apps to use it directly. To use your Claude plan, turn on Claude Code in Settings → Providers.";

const realFetch = globalThis.fetch;
let requests: { headers: Headers; body: string }[] = [];
beforeEach(() => {
	requests = [];
	globalThis.fetch = async (_input, init) => {
		requests.push({ headers: new Headers(init?.headers), body: String(init?.body) });
		return new Response("{}", { status: 401 });
	};
});
afterEach(() => {
	globalThis.fetch = realFetch;
	for (const name of [...ANTHROPIC_VARS, "OPENCODE_API_KEY"]) {
		delete process.env[name];
		authEnvRecord().realEnv.delete(name);
	}
	deleteKey("ANTHROPIC_API_KEY");
});
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

async function send(env: Record<string, string>, spec = { provider: "anthropic", id: "claude-haiku-4-5" }) {
	Object.assign(process.env, env);
	const engine = piEngineForSpec(spec);
	const stream = await engine.streamFn(engine.model, normalizeContext({ messages: [{ role: "user", content: "hi", timestamp: 1 }] }), { maxRetries: 0 });
	await stream.result();
	return requests;
}

describe("pasting", () => {
	it("rejects a subscription token in any model-provider field and stores nothing", () => {
		for (const id of ["ANTHROPIC_API_KEY", "OPENCODE_API_KEY"]) {
			assert.deepEqual(saveKey(id, `  ${TOKEN}  `), { ok: false, error: PASTE_ERROR });
			assert.equal(authStore.authVars()[id], undefined);
			assert.equal(process.env[id], undefined);
		}
	});

	it("still saves an Anthropic API key", () => {
		assert.ok(saveKey("ANTHROPIC_API_KEY", API_KEY).ok);
		assert.ok(providerKeyPresent("anthropic"));
	});
});

describe("requests", () => {
	for (const name of ANTHROPIC_VARS) {
		it(`sends nothing when ${name} holds the only credential, a subscription token`, async () => {
			assert.equal((await send({ [name]: TOKEN })).length, 0);
			assert.equal(providerKeyPresent("anthropic"), false);
		});
	}

	for (const name of ["ANTHROPIC_OAUTH_TOKEN", "ANTHROPIC_AUTH_TOKEN"]) {
		it(`uses the API key when ${name} holds a subscription token`, async () => {
			const [request, ...rest] = await send({ ANTHROPIC_API_KEY: API_KEY, [name]: TOKEN });
			assert.ok(request);
			assert.equal(rest.length, 0);
			assert.equal(request.headers.get("x-api-key"), API_KEY);
			assert.equal(request.headers.get("authorization"), null);
			assert.match(request.headers.get("user-agent") ?? "", /^learnharness\//);
			assert.doesNotMatch(request.body, /You are Claude Code/);
		});
	}

	it("still honors a gateway token in ANTHROPIC_AUTH_TOKEN", async () => {
		const [request] = await send({ ANTHROPIC_API_KEY: API_KEY, ANTHROPIC_AUTH_TOKEN: "fake-gateway-token" });
		assert.ok(request);
		assert.equal(request.headers.get("authorization"), "Bearer fake-gateway-token");
	});

	it("covers other providers that speak the Anthropic API", async () => {
		assert.equal((await send({ OPENCODE_API_KEY: TOKEN }, { provider: "opencode", id: "claude-haiku-4-5" })).length, 0);
	});
});

const anthropicStatus = () => keyStatuses().find((status) => status.id === "ANTHROPIC_API_KEY");

describe("refusals", () => {
	it("has nothing to explain for an API key", () => {
		assert.ok(saveKey("ANTHROPIC_API_KEY", API_KEY).ok);
		assert.equal(anthropicStatus()?.blockedReason, undefined);
	});

	it("explains a token saved before it was rejected, which can still be deleted", () => {
		authStore.setAuthVar("ANTHROPIC_API_KEY", TOKEN);
		assert.equal(providerKeyPresent("anthropic"), false);
		const { error } = providerKeyRefusal("anthropic", ["strong"]);
		assert.equal(error, "The saved Anthropic key is a Claude subscription token, which Anthropic doesn't allow other apps to use directly. Add an API key or turn on Claude Code in Settings → Providers.");
		assert.ok(isProviderKeyRefusal(error));
		assert.equal(anthropicStatus()?.blockedReason, error, "Settings and setup show the same text");
		deleteKey("ANTHROPIC_API_KEY");
		assert.equal(providerKeyRefusal("anthropic", ["strong"]).error, "No Anthropic key is set — add one in Settings → Providers");
	});

	it("counts a token as a missing key for the coverage ring's setup hint", () => {
		authStore.setAuthVar("ANTHROPIC_API_KEY", TOKEN);
		assert.ok(readProviderKeyMissing("anthropic"), "saved token");
		authStore.setAuthVar("ANTHROPIC_API_KEY", API_KEY);
		assert.equal(readProviderKeyMissing("anthropic"), false, "saved API key");
		process.env.ANTHROPIC_API_KEY = TOKEN;
		assert.ok(readProviderKeyMissing("anthropic"), "an environment token shadows the saved API key");
	});

	it("names the variable for an environment token, because it overrides Settings", () => {
		process.env.ANTHROPIC_API_KEY = TOKEN;
		authEnvRecord().realEnv.add("ANTHROPIC_API_KEY");
		const { error } = providerKeyRefusal("anthropic", ["strong"]);
		assert.equal(error, "The Anthropic key in your environment is a Claude subscription token, which Anthropic doesn't allow other apps to use directly. Set ANTHROPIC_API_KEY to an API key, or turn on Claude Code in Settings → Providers.");
		assert.ok(isProviderKeyRefusal(error));
		assert.equal(anthropicStatus()?.blockedReason, error);
	});
});

it("leaves the user's environment intact for their own claude", async () => {
	const env = Object.fromEntries(ANTHROPIC_VARS.map((name) => [name, TOKEN]));
	await send(env);
	const child = externalCliEnv();
	for (const name of ANTHROPIC_VARS) assert.equal(child[name], TOKEN);
});
