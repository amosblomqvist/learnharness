"use strict";

const ACTION = /^\/api\/antigravity\/browser\?id=[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** The desktop window has no browser tabs. Resolve only a one-use Antigravity
 * sign-in action on this app's own server, then open Google's page in the
 * system browser. The Google link reaches this trusted main process, never
 * the renderer. The caller must authenticate its trusted app window first. */
async function openAntigravityBrowser(action, origin, { fetch: request = globalThis.fetch, openExternal, secret }) {
	if (typeof action !== "string" || !ACTION.test(action)) throw new Error("Invalid sign-in action.");
	const response = await request(new URL(action, origin), {
		method: "POST", redirect: "manual", credentials: "omit",
		headers: { origin, "x-learnharness-antigravity": "1", ...(secret ? { "x-learnharness-desktop": secret } : {}) },
		signal: AbortSignal.timeout(15000),
	});
	const target = response.headers.get("location");
	if (response.status !== 303 || !target) throw new Error("Sign-in link expired. Open it again from Settings.");
	const parsed = new URL(target);
	if (parsed.origin !== "https://accounts.google.com" || parsed.username || parsed.password) throw new Error("Invalid sign-in page.");
	await openExternal(target);
}
module.exports = { openAntigravityBrowser };
