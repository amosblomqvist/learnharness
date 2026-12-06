import assert from "node:assert/strict";
import test from "node:test";

import { antigravityInstallationResponse, antigravitySignInResponse } from "../src/server/antigravity.ts";
import type { SignInStatus } from "../src/agent/antigravity/sign-in.ts";

const ORIGIN = "http://127.0.0.1:3000";

function post(body: unknown, headers: Record<string, string> = { "x-learnharness-antigravity": "1", origin: ORIGIN, "content-type": "application/json" }) {
	return new Request(`${ORIGIN}/api/antigravity`, { method: "POST", headers: { host: "127.0.0.1:3000", ...headers }, body: JSON.stringify(body) });
}

function fakeSignIn() {
	const calls: string[] = [];
	const status = (): SignInStatus => ({ phase: "idle", signedIn: false });
	return {
		calls,
		signIn: {
			status,
			start: () => { calls.push("start"); return { phase: "starting", signedIn: false } as SignInStatus; },
			submit: (code: string) => { calls.push(`submit:${code}`); return { phase: "finishing", signedIn: false } as SignInStatus; },
			cancel: () => { calls.push("cancel"); return status(); },
			signOut: async () => { calls.push("sign-out"); return status(); },
		},
	};
}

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
