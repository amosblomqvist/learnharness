import { test } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/http/app.ts";
import type { RouteEntry } from "../src/http/routes.ts";

const secret = "a".repeat(64);
const HEADER = "x-learnharness-desktop";
const origin = "http://127.0.0.1:12345";
const ok = () => new Response("ok");
const table: RouteEntry[] = [
	{ pattern: "/api/settings", load: async () => ({ GET: ok, POST: ok, PUT: ok, PATCH: ok, DELETE: ok }) },
	{ pattern: "/api/events", load: async () => ({ GET: ok }) },
	{ pattern: "/api/plugins/[id]/documents/markdown", load: async () => ({ POST: ok }) },
];
const appWith = (env: Record<string, string | undefined>) => createApp({ routes: table, env: () => env });
const desktopEnv = { LH_DESKTOP_SERVER: "1", LH_DESKTOP_API_SECRET: secret };

test("desktop mode: every method without the secret is refused exactly like proxy.ts", async () => {
	const app = appWith(desktopEnv);
	for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]) {
		const res = await app.request(origin + "/api/settings", { method });
		assert.equal(res.status, 403, method);
		assert.equal(res.headers.get("cache-control"), "no-store");
		if (method !== "HEAD") assert.deepEqual(await res.json(), { error: "Desktop API access requires the trusted LearnHarness window." });
		const allowed = await app.request(origin + "/api/settings", { method, headers: { [HEADER]: secret } });
		assert.equal(allowed.status, method === "OPTIONS" ? 204 : 200, method);
	}
});

test("desktop mode: wrong, empty, doubled, short-secret and missing-server-secret cases fail closed", async () => {
	for (const value of ["wrong", "", secret + ", " + secret, secret.slice(1)]) {
		const res = await appWith(desktopEnv).request(origin + "/api/events", { headers: { [HEADER]: value } });
		assert.equal(res.status, 403, JSON.stringify(value));
	}
	// LH_DESKTOP_SERVER without a secret must not fall back to browser-only mode.
	assert.equal((await appWith({ LH_DESKTOP_SERVER: "1" }).request(origin + "/api/events", { headers: { [HEADER]: secret } })).status, 403);
	// A short configured secret never authorizes.
	const short = { LH_DESKTOP_SERVER: "1", LH_DESKTOP_API_SECRET: "short" };
	assert.equal((await appWith(short).request(origin + "/api/events", { headers: { [HEADER]: "short" } })).status, 403);
});

test("the streamed plugin document route is gated too (Next exempted it from Proxy only)", async () => {
	const app = appWith(desktopEnv);
	const url = origin + "/api/plugins/p1/documents/markdown";
	assert.equal((await app.request(url, { method: "POST", body: "# x" })).status, 403);
	assert.equal((await app.request(url, { method: "POST", body: "# x", headers: { [HEADER]: secret } })).status, 200);
});

test("browser-only mode: Host allow-list, LH_ALLOWED_HOSTS, and cross-site writes", async () => {
	const app = appWith({});
	assert.equal((await app.request(origin + "/api/settings")).status, 200);
	assert.equal((await app.request("http://localhost:3000/api/settings")).status, 200);
	for (const host of ["evil.example", "evil.example:3000"]) {
		const res = await app.request(origin + "/api/settings", { headers: { host } });
		assert.equal(res.status, 403, host);
		assert.match(((await res.json()) as { error: string }).error, /host name is not allowed/);
	}
	const listed = appWith({ LH_ALLOWED_HOSTS: "mymac.local" });
	assert.equal((await listed.request(origin + "/api/settings", { headers: { host: "mymac.local:3000" } })).status, 200);
	assert.equal((await app.request(origin + "/api/settings", { method: "POST", headers: { origin: "https://evil.example" } })).status, 403);
	assert.equal((await app.request(origin + "/api/settings", { method: "POST", headers: { "sec-fetch-site": "cross-site" } })).status, 403);
	assert.equal(
		(await app.request(origin + "/api/settings", { method: "POST", headers: { origin, "sec-fetch-site": "same-origin" } })).status,
		200,
	);
	assert.equal((await app.request(origin + "/api/settings", { method: "POST" })).status, 200, "non-browser writes stay allowed");
});

test("non-/api paths are not gated and unknown ones 404", async () => {
	const res = await appWith(desktopEnv).request(origin + "/chat/new");
	assert.equal(res.status, 404);
});
