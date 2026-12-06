import assert from "node:assert/strict";
import test from "node:test";

import { antigravityBrowserResponse, antigravityInstallationResponse, antigravitySignInResponse } from "../src/server/antigravity.ts";
import type { SignInStatus } from "../src/agent/antigravity/sign-in.ts";

const ORIGIN = "http://127.0.0.1:3000";

function post(body: unknown, headers: Record<string, string> = { "x-learnharness-antigravity": "1", origin: ORIGIN, "content-type": "application/json" }) {
	return new Request(`${ORIGIN}/api/antigravity`, { method: "POST", headers: { host: "127.0.0.1:3000", ...headers }, body: JSON.stringify(body) });
}

function fakeSignIn() {
	const calls: string[] = [];
	const status = (): SignInStatus => ({ phase: "idle", signedIn: false });
	const links = new Map([["11111111-1111-4111-8111-111111111111", "https://accounts.google.com/o/oauth2/auth?state=s"]]);
	return {
		calls,
		signIn: {
			status,
			start: () => { calls.push("start"); return { phase: "starting", signedIn: false } as SignInStatus; },
			submit: (code: string) => { calls.push(`submit:${code}`); return { phase: "finishing", signedIn: false } as SignInStatus; },
			cancel: () => { calls.push("cancel"); return status(); },
			signOut: async () => { calls.push("sign-out"); return status(); },
			takeBrowserLink: (id: string) => { const url = links.get(id); links.delete(id); return url; },
		},
	};
}

const LINK_ID = "11111111-1111-4111-8111-111111111111";
const browserGet = (id: string, site: string) => new Request(`${ORIGIN}/api/antigravity/browser?id=${id}`, { headers: { host: "127.0.0.1:3000", "sec-fetch-site": site } });

test("opening the sign-in page from the app redirects once to Google", async () => {
	const f = fakeSignIn();
	const opened = await antigravityBrowserResponse(browserGet(LINK_ID, "same-origin"), f.signIn, () => true);
	assert.equal(opened.status, 303);
	assert.equal(opened.headers.get("location"), "https://accounts.google.com/o/oauth2/auth?state=s");
	assert.equal(opened.headers.get("referrer-policy"), "no-referrer");
	assert.equal((await antigravityBrowserResponse(browserGet(LINK_ID, "same-origin"), f.signIn, () => true)).status, 410);
});

test("the sign-in redirect refuses other sites, malformed ids and a disabled provider", async () => {
	assert.equal((await antigravityBrowserResponse(browserGet(LINK_ID, "cross-site"), fakeSignIn().signIn, () => true)).status, 403);
	assert.equal((await antigravityBrowserResponse(browserGet("not-an-id", "same-origin"), fakeSignIn().signIn, () => true)).status, 410);
	assert.equal((await antigravityBrowserResponse(browserGet(LINK_ID, "same-origin"), fakeSignIn().signIn, () => false)).status, 403);
});

test("the desktop app's main process resolves the redirect with a same-origin POST", async () => {
	const f = fakeSignIn();
	const request = new Request(`${ORIGIN}/api/antigravity/browser?id=${LINK_ID}`, { method: "POST", headers: { host: "127.0.0.1:3000", origin: ORIGIN, "x-learnharness-antigravity": "1" } });
	const opened = await antigravityBrowserResponse(request, f.signIn, () => true);
	assert.equal(opened.status, 303);
	const unmarked = new Request(`${ORIGIN}/api/antigravity/browser?id=${LINK_ID}`, { method: "POST", headers: { host: "127.0.0.1:3000", origin: ORIGIN } });
	assert.equal((await antigravityBrowserResponse(unmarked, fakeSignIn().signIn, () => true)).status, 403);
});

test("sign-in actions run only for a same-origin LearnHarness request with Antigravity enabled", async () => {
	const f = fakeSignIn();
	const started = await antigravitySignInResponse(post({ op: "start" }), f.signIn, () => true);
	assert.equal(started.status, 200);
	assert.deepEqual(await started.json(), { phase: "starting", signedIn: false });
	const submitted = await antigravitySignInResponse(post({ op: "submit", code: "abc" }), f.signIn, () => true);
	assert.equal(submitted.status, 200);

	const crossSite = await antigravitySignInResponse(post({ op: "start" }, { "x-learnharness-antigravity": "1", origin: "https://evil.example" }), f.signIn, () => true);
	assert.equal(crossSite.status, 403);
	const noHeader = await antigravitySignInResponse(post({ op: "start" }, { origin: ORIGIN }), f.signIn, () => true);
	assert.equal(noHeader.status, 403);
	const disabled = await antigravitySignInResponse(post({ op: "start" }), f.signIn, () => false);
	assert.equal(disabled.status, 403);
	const unknown = await antigravitySignInResponse(post({ op: "steal-token" }), f.signIn, () => true);
	assert.equal(unknown.status, 400);
	assert.deepEqual(f.calls, ["start", "submit:abc"]);
});

test("the status read reports installation and sign-in together", async () => {
	const f = fakeSignIn();
	const request = new Request(`${ORIGIN}/api/antigravity`, { headers: { host: "127.0.0.1:3000", "x-learnharness-antigravity": "1" } });
	const response = await antigravityInstallationResponse(request, async () => ({ state: "meets-minimum", version: "1.5.22", minimumVersion: "1.5.16" }), () => true, f.signIn);
	assert.deepEqual(await response.json(), { state: "meets-minimum", version: "1.5.22", minimumVersion: "1.5.16", signIn: { phase: "idle", signedIn: false } });
});

test("following a sign-in reads only its state, without running agy --version each time", async () => {
	const f = fakeSignIn();
	let inspected = 0;
	const request = new Request(`${ORIGIN}/api/antigravity?only=sign-in`, { headers: { host: "127.0.0.1:3000", "x-learnharness-antigravity": "1" } });
	const response = await antigravityInstallationResponse(request, async () => { inspected++; return { state: "meets-minimum", version: "1.5.22", minimumVersion: "1.5.16" }; }, () => true, f.signIn);
	assert.deepEqual(await response.json(), { signIn: { phase: "idle", signedIn: false } });
	assert.equal(inspected, 0);
});

test("sign-in actions need the page's Origin, a JSON body, and a small one", async () => {
	const f = fakeSignIn();
	const noOrigin = await antigravitySignInResponse(post({ op: "start" }, { "x-learnharness-antigravity": "1", "content-type": "application/json" }), f.signIn, () => true);
	assert.equal(noOrigin.status, 403);
	const notJson = await antigravitySignInResponse(post({ op: "start" }, { "x-learnharness-antigravity": "1", origin: ORIGIN, "content-type": "text/plain" }), f.signIn, () => true);
	assert.equal(notJson.status, 415);
	const large = await antigravitySignInResponse(post({ op: "submit", code: "x".repeat(20_000) }), f.signIn, () => true);
	assert.equal(large.status, 413);
	assert.deepEqual(f.calls, []);
});

test("a sign-in action that throws answers with a message, not a crash", async () => {
	const f = fakeSignIn();
	const failing = { ...f.signIn, signOut: async (): Promise<SignInStatus> => { throw new Error("EBUSY"); } };
	const response = await antigravitySignInResponse(post({ op: "sign-out" }), failing, () => true);
	assert.equal(response.status, 500);
	assert.match((await response.json() as { error: string }).error, /sign/i);
});
