import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, describe, it } from "node:test";

const originalFetch = globalThis.fetch;
const originalAuthFile = process.env.LH_AUTH_FILE;
const originalDataDir = process.env.LH_DATA_DIR;
const originalDeepgramKey = process.env.DEEPGRAM_API_KEY;
const originalIgnoreEnvKeys = process.env.LH_IGNORE_ENV_KEYS;

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-stt-token-"));
const authFile = path.join(tmpDir, "auth.json");
fs.writeFileSync(authFile, "{}");

process.env.LH_AUTH_FILE = authFile;
process.env.LH_DATA_DIR = path.join(tmpDir, "data");
delete process.env.DEEPGRAM_API_KEY;
delete process.env.LH_IGNORE_ENV_KEYS;

const { GET } = await import("../app/api/stt/token/route.ts");

function restoreEnvVar(name: "LH_AUTH_FILE" | "LH_DATA_DIR" | "DEEPGRAM_API_KEY" | "LH_IGNORE_ENV_KEYS", value: string | undefined) {
	if (value === undefined) delete process.env[name];
	else process.env[name] = value;
}

afterEach(() => {
	globalThis.fetch = originalFetch;
	delete process.env.DEEPGRAM_API_KEY;
	delete process.env.LH_IGNORE_ENV_KEYS;
	fs.writeFileSync(authFile, "{}");
});

after(() => {
	globalThis.fetch = originalFetch;
	restoreEnvVar("LH_AUTH_FILE", originalAuthFile);
	restoreEnvVar("LH_DATA_DIR", originalDataDir);
	restoreEnvVar("DEEPGRAM_API_KEY", originalDeepgramKey);
	restoreEnvVar("LH_IGNORE_ENV_KEYS", originalIgnoreEnvKeys);
	fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("GET /api/stt/token", () => {
	it("returns 503 when DEEPGRAM_API_KEY is missing", async () => {
		let fetchCalled = false;
		globalThis.fetch = (async () => {
			fetchCalled = true;
			return Response.json({ access_token: "unexpected" });
		}) as typeof fetch;

		const res = await GET();
		const body = (await res.json()) as { message?: string };

		assert.equal(res.status, 503);
		assert.equal(fetchCalled, false);
		assert.match(body.message ?? "", /No DEEPGRAM_API_KEY/);
	});

	it("returns 502 with actionable Member-role guidance on upstream 403 JSON (no raw JSON dump)", async () => {
		process.env.DEEPGRAM_API_KEY = "dg-test-key-without-member-role";
		globalThis.fetch = (async () =>
			new Response(JSON.stringify({ err_code: "FORBIDDEN", err_msg: "Insufficient permissions." }), {
				status: 403,
				headers: { "content-type": "application/json" },
			})) as typeof fetch;

		const res = await GET();
		const body = (await res.json()) as { message?: string };

		assert.equal(res.status, 502);
		assert.ok(body.message);
		assert.match(body.message, /403 Forbidden/);
		assert.match(body.message, /check that your API key has the Member role/i);
		assert.match(body.message, /Deepgram console/i);
		assert.doesNotMatch(body.message, /"err_code"|\{/);
	});

	it("returns 502 with actionable Member-role guidance on upstream 403 plain text", async () => {
		process.env.DEEPGRAM_API_KEY = "dg-test-key-without-member-role";
		globalThis.fetch = (async () =>
			new Response("Forbidden: insufficient role", {
				status: 403,
				headers: { "content-type": "text/plain" },
			})) as typeof fetch;

		const res = await GET();
		const body = (await res.json()) as { message?: string };

		assert.equal(res.status, 502);
		assert.ok(body.message);
		assert.match(body.message, /403 Forbidden/);
		assert.match(body.message, /check that your API key has the Member role/i);
		assert.match(body.message, /Deepgram console/i);
		assert.doesNotMatch(body.message, /\{/);
	});

	it("keeps 403 guidance concise even for verbose upstream diagnostics", async () => {
		process.env.DEEPGRAM_API_KEY = "dg-test-key-without-member-role";
		globalThis.fetch = (async () => new Response(JSON.stringify({
			err_code: "verbose-code".repeat(100),
			err_msg: "verbose-message".repeat(100),
		}), { status: 403 })) as typeof fetch;

		const res = await GET();
		const body = (await res.json()) as { message?: string };

		assert.equal(res.status, 502);
		assert.ok(body.message);
		assert.match(body.message, /check that your API key has the Member role/i);
		assert.ok(body.message.length <= 200);
		assert.doesNotMatch(body.message, /verbose-code|verbose-message/);
	});

	it("returns 502 with actionable Settings → Providers → Dictation guidance on upstream 401", async () => {
		process.env.DEEPGRAM_API_KEY = "dg-test-revoked-key";
		globalThis.fetch = (async () =>
			new Response(JSON.stringify({ err_code: "INVALID_AUTH", err_msg: "Invalid credentials." }), {
				status: 401,
				headers: { "content-type": "application/json" },
			})) as typeof fetch;

		const res = await GET();
		const body = (await res.json()) as { message?: string };

		assert.equal(res.status, 502);
		assert.ok(body.message);
		assert.match(body.message, /401/);
		assert.match(body.message, /replace it if invalid or revoked/i);
		assert.match(body.message, /Settings → Providers → Dictation/);
		assert.doesNotMatch(body.message, /"err_code"|\{/);
	});

	it("preserves bounded raw error detail for other non-OK statuses such as 500", async () => {
		process.env.DEEPGRAM_API_KEY = "dg-test-key-0123456789";
		globalThis.fetch = (async () =>
			new Response("upstream exploded".repeat(20), {
				status: 500,
				headers: { "content-type": "text/plain" },
			})) as typeof fetch;

		const res = await GET();
		const body = (await res.json()) as { message?: string };

		assert.equal(res.status, 502);
		assert.equal(body.message, `Deepgram token grant failed (500): ${"upstream exploded".repeat(20).slice(0, 200)}`);
	});

	it("returns 502 when upstream 200 omits access_token", async () => {
		process.env.DEEPGRAM_API_KEY = "dg-test-key-0123456789";
		globalThis.fetch = (async () => Response.json({})) as typeof fetch;

		const res = await GET();
		const body = (await res.json()) as { message?: string };

		assert.equal(res.status, 502);
		assert.equal(body.message, "Deepgram grant returned no token");
	});

	it("returns a generic 502 and logs only a summary for an unclassified error", async (t) => {
		const log = t.mock.method(console, "error", () => {});
		process.env.DEEPGRAM_API_KEY = "dg-test-key-0123456789";
		globalThis.fetch = (async () => {
			throw new Error("network down");
		}) as typeof fetch;

		const res = await GET();
		const body = (await res.json()) as { message?: string };

		assert.equal(res.status, 502);
		assert.equal(body.message, "Deepgram unreachable");
		assert.deepEqual(log.mock.calls.map(call => call.arguments), [["[stt] Deepgram unreachable"]]);
	});

	it("names every failed connect attempt when happy-eyeballs gives up", async (t) => {
		t.mock.method(console, "error", () => {});
		process.env.DEEPGRAM_API_KEY = "dg-test-key-0123456789";
		const cause = Object.assign(
			new AggregateError([
				Object.assign(new Error("connect ETIMEDOUT 4.53.203.19:443"), { code: "ETIMEDOUT", address: "4.53.203.19", port: 443 }),
				Object.assign(new Error("connect ENETUNREACH 64:ff9b::435:cb13:443"), { code: "ENETUNREACH", address: "64:ff9b::435:cb13", port: 443 }),
			]),
			{ code: "ETIMEDOUT" },
		);
		globalThis.fetch = (async () => {
			throw new TypeError("fetch failed", { cause });
		}) as typeof fetch;

		const res = await GET();
		const body = (await res.json()) as { message?: string };

		assert.equal(res.status, 502);
		assert.equal(body.message, "Deepgram unreachable (ETIMEDOUT 4.53.203.19:443, ENETUNREACH [64:ff9b::435:cb13]:443)");
	});

	it("names the host when DNS lookup fails", async (t) => {
		t.mock.method(console, "error", () => {});
		process.env.DEEPGRAM_API_KEY = "dg-test-key-0123456789";
		const cause = Object.assign(new Error("getaddrinfo ENOTFOUND api.deepgram.com"), { code: "ENOTFOUND", hostname: "api.deepgram.com" });
		globalThis.fetch = (async () => {
			throw new TypeError("fetch failed", { cause });
		}) as typeof fetch;

		const res = await GET();
		const body = (await res.json()) as { message?: string };

		assert.equal(res.status, 502);
		assert.equal(body.message, "Deepgram unreachable (ENOTFOUND api.deepgram.com)");
	});

	it("bounds network diagnostics and omits unrecognized fields from both response and log", async (t) => {
		const log = t.mock.method(console, "error", () => {});
		process.env.DEEPGRAM_API_KEY = "dg-test-key-0123456789";
		const cause = new AggregateError([
			{ code: "UNCLASSIFIED_FIXTURE", hostname: "unrelated.example" },
			{ code: "ETIMEDOUT", address: "not-an-address", port: 443, hostname: "unrelated.example" },
			{ code: "ECONNREFUSED", address: "192.0.2.1", port: 65536 },
			{ code: "ENETUNREACH", address: "fe80::1%fixture", port: 443 },
			...Array.from({ length: 12 }, () => ({ code: "EAI_AGAIN" })),
		], "aggregate fixture message");
		globalThis.fetch = (async () => {
			throw new TypeError("outer fixture message", { cause });
		}) as typeof fetch;

		const res = await GET();
		const body = (await res.json()) as { message?: string };
		const expected = "Deepgram unreachable (ETIMEDOUT, ECONNREFUSED, ENETUNREACH, EAI_AGAIN, EAI_AGAIN, EAI_AGAIN, EAI_AGAIN)";
		assert.equal(res.status, 502);
		assert.equal(body.message, expected);
		assert.deepEqual(log.mock.calls.map(call => call.arguments), [[`[stt] ${expected}`]]);
	});

	it("returns 200 with token when upstream 200 includes access_token", async () => {
		process.env.DEEPGRAM_API_KEY = "dg-test-key-0123456789";
		let capturedUrl = "";
		let capturedInit: RequestInit | undefined;
		globalThis.fetch = (async (input, init) => {
			capturedUrl = String(input);
			capturedInit = init;
			return Response.json({ access_token: "short-lived-token" });
		}) as typeof fetch;

		const res = await GET();
		const body = (await res.json()) as { token?: string };

		assert.equal(res.status, 200);
		assert.equal(body.token, "short-lived-token");
		assert.equal(capturedUrl, "https://api.deepgram.com/v1/auth/grant");
		assert.equal(capturedInit?.method, "POST");
		assert.equal((capturedInit?.headers as Record<string, string>)?.Authorization, "Token dg-test-key-0123456789");
		assert.equal(capturedInit?.body, JSON.stringify({ ttl_seconds: 300 }));
	});
});
