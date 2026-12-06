import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const { openAntigravityBrowser } = require("../electron/antigravity-browser.cjs") as {
	openAntigravityBrowser: (action: unknown, origin: string, options: { fetch: typeof fetch; openExternal: (url: string) => Promise<void>; secret?: string }) => Promise<void>;
};

const ORIGIN = "http://127.0.0.1:4100";
const ACTION = "/api/antigravity/browser?id=11111111-1111-4111-8111-111111111111";
const GOOGLE = "https://accounts.google.com/o/oauth2/auth?state=fixture";

test("the desktop app resolves only its own sign-in action and opens Google outside the window", async () => {
	const opened: string[] = [];
	const options = {
		secret: "s".repeat(64),
		openExternal: async (url: string) => { opened.push(url); },
		fetch: (async (url: URL, init: RequestInit) => {
			assert.equal(url.origin, ORIGIN);
			assert.equal(`${url.pathname}${url.search}`, ACTION);
			assert.equal(init.method, "POST");
			assert.equal(init.redirect, "manual");
			assert.equal(init.credentials, "omit");
			const headers = new Headers(init.headers);
			assert.equal(headers.get("origin"), ORIGIN);
			assert.equal(headers.get("x-learnharness-antigravity"), "1");
			assert.equal(headers.get("x-learnharness-desktop"), "s".repeat(64));
			return new Response(null, { status: 303, headers: { Location: GOOGLE } });
		}) as unknown as typeof fetch,
	};
	await openAntigravityBrowser(ACTION, ORIGIN, options);
	assert.deepEqual(opened, [GOOGLE]);

	for (const action of ["https://evil.example", "/api/keys", `${ACTION}&next=evil`, "/api/subscriptions/browser?id=11111111-1111-4111-8111-111111111111"]) {
		await assert.rejects(openAntigravityBrowser(action, ORIGIN, options), /Invalid sign-in action/);
	}
	for (const target of ["https://evil.example/o/oauth2/auth", "http://accounts.google.com/o/oauth2/auth", "https://user:pass@accounts.google.com/"]) {
		await assert.rejects(openAntigravityBrowser(ACTION, ORIGIN, { ...options, fetch: (async () => new Response(null, { status: 303, headers: { Location: target } })) as unknown as typeof fetch }));
	}
	await assert.rejects(openAntigravityBrowser(ACTION, ORIGIN, { ...options, fetch: (async () => new Response(null, { status: 410 })) as unknown as typeof fetch }), /expired/i);
	assert.deepEqual(opened, [GOOGLE]);
});
