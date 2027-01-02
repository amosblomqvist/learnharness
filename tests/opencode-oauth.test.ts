import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { createOpenCodeOAuth } = require("../electron/opencode-oauth.cjs");

const SERVER = "https://opencode.test/console";
function interaction(signal = new AbortController().signal, events?: unknown[]) {
	return { signal, prompt: async () => { throw new Error("OpenCode sign-in must not prompt"); }, notify: (event: unknown) => { events?.push(event); } };
}
function tokenResponse(overrides: Record<string, unknown> = {}) {
	return Response.json({ access_token: "access", refresh_token: "refresh", expires_in: 600, org_id: "org-1", ...overrides });
}
test("device sign-in resolves the public code, account and workspace", async () => {
	const events: unknown[] = [];
	const calls: { url: string; init: RequestInit }[] = [];
	const authentication = createOpenCodeOAuth({
		server: SERVER,
		fetch: async (url: string, init: RequestInit) => {
			calls.push({ url, init });
			if (url === `${SERVER}/auth/device/code`) return Response.json({ device_code: "private-device", user_code: "PUBLIC-CODE", verification_uri_complete: "/console/device?user_code=PUBLIC-CODE", expires_in: 60, interval: 0 });
			if (url === `${SERVER}/auth/device/token`) return calls.filter((call) => call.url === url).length === 1 ? Response.json({ error: "authorization_pending" }, { status: 400 }) : tokenResponse();
			if (url === `${SERVER}/api/user`) return Response.json({ id: "user-1", email: "fixture@example.invalid" });
			if (url === `${SERVER}/api/orgs`) return Response.json([{ id: "org-2", name: "Two" }, { id: "org-1", name: "One" }]);
			throw new Error(`unexpected ${url}`);
		},
	});
	const credential = await authentication.login(interaction(undefined, events));
	assert.deepEqual(events, [{ type: "device_code", userCode: "PUBLIC-CODE", verificationUri: "https://opencode.test/console/device?user_code=PUBLIC-CODE", intervalSeconds: 0, expiresInSeconds: 60 }]);
	assert.equal(credential.access, "access"); assert.equal(credential.refresh, "refresh");
	assert.deepEqual(credential.metadata, { server: SERVER, accountID: "user-1", email: "fixture@example.invalid", orgID: "org-1", orgName: "One" });
	assert.equal((await authentication.toAuth(credential)).apiKey, "access");
	assert.equal(calls.filter((call) => call.url === `${SERVER}/auth/device/token`).length, 2);
	assert(!JSON.stringify(credential).includes("private-device"));
});
test("refresh rotates tokens and updates the workspace without inventing the old name", async () => {
	const calls: string[] = [];
	const authentication = createOpenCodeOAuth({
		server: SERVER,
		fetch: async (url: string, init: RequestInit) => {
			calls.push(url);
			const body = JSON.parse(String(init.body));
			assert.deepEqual(body, { grant_type: "refresh_token", refresh_token: "old-refresh", client_id: "opencode-cli" });
			return tokenResponse({ access_token: "new-access", refresh_token: "new-refresh", org_id: "org-2" });
		},
	});
	const credential = await authentication.refresh({ type: "oauth", access: "old-access", refresh: "old-refresh", expires: 1, metadata: { server: SERVER, accountID: "user-1", email: "fixture@example.invalid", orgID: "org-1", orgName: "One" } }, new AbortController().signal);
	assert.equal(calls.length, 1); assert.equal(credential.access, "new-access"); assert.equal(credential.refresh, "new-refresh");
	assert.deepEqual(credential.metadata, { server: SERVER, accountID: "user-1", email: "fixture@example.invalid", orgID: "org-2", orgName: "org-2" });
});
test("untrusted verification origins and rejected tokens fail closed", async () => {
	const untrusted = createOpenCodeOAuth({
		server: SERVER,
		fetch: async () => Response.json({ device_code: "private-device", user_code: "PUBLIC-CODE", verification_uri_complete: "https://attacker.example/device", expires_in: 60, interval: 0 }),
	});
	await assert.rejects(untrusted.login(interaction()), /Untrusted OpenCode verification URL/);
	const rejected = createOpenCodeOAuth({
		server: SERVER,
		fetch: async (url: string) => url.endsWith("/auth/device/code")
			? Response.json({ device_code: "private-device", user_code: "PUBLIC-CODE", verification_uri_complete: "/console/device", expires_in: 60, interval: 0 })
			: Response.json({ error: "access_denied" }, { status: 400 }),
	});
	await assert.rejects(rejected.login(interaction()), /OpenCode sign-in was rejected/);
});
test("cancellation aborts a pending device poll without completing sign-in", async () => {
	const controller = new AbortController();
	const authentication = createOpenCodeOAuth({
		server: SERVER,
		fetch: async (url: string) => {
			if (url.endsWith("/auth/device/code")) return Response.json({ device_code: "private-device", user_code: "PUBLIC-CODE", verification_uri_complete: "/console/device", expires_in: 60, interval: 5 });
			controller.abort(new Error("cancelled by test"));
			return Response.json({ error: "authorization_pending" });
		},
	});
	const pending = authentication.login(interaction(controller.signal));
	await new Promise((resolve) => setImmediate(resolve));
	controller.abort(new Error("cancelled by test"));
	await assert.rejects(pending);
});
test("a pending JSON grant on HTTP 200 is polled again without exposing private data", async () => {
	let polls = 0;
	const events: unknown[] = [];
	const authentication = createOpenCodeOAuth({
		server: SERVER,
		fetch: async (url: string, init: RequestInit) => {
			assert.equal(init.redirect, "error");
			if (url.endsWith("/auth/device/code")) return Response.json({ device_code: "private-device", user_code: "PUBLIC", verification_uri: "/console/device", expires_in: 60, interval: 0 });
			if (url.endsWith("/auth/device/token")) {
				assert.deepEqual(JSON.parse(String(init.body)), { grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: "private-device", client_id: "opencode-cli" });
				return ++polls === 1 ? Response.json({ error: "authorization_pending" }) : tokenResponse();
			}
			assert.equal(new Headers(init.headers).get("authorization"), "Bearer access");
			if (url.endsWith("/api/user")) return Response.json({ id: "fixture", email: "fixture@example.invalid" });
			return Response.json([{ id: "org-1", name: "One" }]);
		},
	});
	const credential = await authentication.login(interaction(undefined, events));
	assert.equal(polls, 2);
	assert.equal(credential.metadata.orgID, "org-1");
	assert.doesNotMatch(JSON.stringify(events), /private-device|fixture@example|access|refresh/);
});
test("refresh cannot be redirected by credential metadata", async () => {
	let requests = 0;
	const authentication = createOpenCodeOAuth({ server: SERVER, fetch: async () => { requests++; return tokenResponse(); } });
	await assert.rejects(authentication.refresh({ refresh: "fixture", metadata: { server: "https://other.invalid/console" } }), /Invalid OpenCode Console URL/);
	assert.equal(requests, 0);
});
test("slow_down waits only for the remaining lifetime, then stops polling", async (t) => {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 0 });
	let polls = 0;
	const authentication = createOpenCodeOAuth({
		server: SERVER,
		fetch: async (url: string) => {
			if (url.endsWith("/auth/device/code")) return Response.json({ device_code: "private", user_code: "PUBLIC", verification_uri: "/console/device", expires_in: 3, interval: 1 });
			polls++;
			return Response.json({ error: "slow_down" }, { status: 400 });
		},
	});
	const expired = assert.rejects(authentication.login(interaction()), /sign-in expired/);
	await new Promise((resolve) => setImmediate(resolve));
	t.mock.timers.tick(1000);
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(polls, 1);
	t.mock.timers.tick(2000);
	await expired;
	assert.equal(polls, 1);
});
