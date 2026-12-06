import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { AntigravityInstallationStatus } from "../components/settings/antigravity-status.tsx";
import type { AntigravitySignInState } from "../src/core/contracts/antigravity.ts";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement,
	CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true });
const originalFetch = globalThis.fetch;
let root: Root | undefined, host: HTMLDivElement | undefined;
const ACTION = "/api/antigravity/browser?id=11111111-1111-4111-8111-111111111111";

function fixture(initial: AntigravitySignInState) {
	const posts: Array<Record<string, unknown>> = [];
	const puts: Array<Record<string, unknown>> = [];
	const reads: string[] = [];
	let signIn = initial;
	globalThis.fetch = (async (url, init) => {
		if (url === "/api/settings") return Response.json({ settings: { version: 1, antigravity: { enabled: true } } });
		if (url === "/api/settings/antigravity") {
			const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
			puts.push(body);
			return Response.json({ settings: { version: 1, antigravity: body } });
		}
		assert.ok(url === "/api/antigravity" || url === "/api/antigravity?only=sign-in");
		assert.equal(new Headers(init?.headers).get("x-learnharness-antigravity"), "1");
		if (init?.method === "POST") {
			const body = JSON.parse(String(init.body)) as Record<string, unknown>;
			posts.push(body);
			signIn = body.op === "start" ? { phase: "waiting-for-code", browserAction: ACTION, signedIn: false }
				: body.op === "submit" ? { phase: "idle", signedIn: true }
					: body.op === "sign-out" ? { phase: "idle", signedIn: false } : signIn;
			return Response.json(signIn);
		}
		reads.push(String(url));
		if (url === "/api/antigravity?only=sign-in") return Response.json({ signIn });
		return Response.json({ state: "meets-minimum", version: "1.5.22", minimumVersion: "1.5.16", signIn });
	}) as typeof fetch;
	return { posts, puts, reads };
}
async function mount() {
	host = document.createElement("div"); document.body.append(host); root = createRoot(host);
	await act(async () => root!.render(<AntigravityInstallationStatus pollMs={5} />));
	await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
}
const byTestId = <T extends Element>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`);
afterEach(async () => {
	await act(async () => root?.unmount()); host?.remove(); root = undefined; host = undefined;
	globalThis.fetch = originalFetch;
});

test("signing in shows Google's link, sends the pasted code, then shows the signed-in state", async () => {
	const f = fixture({ phase: "idle", signedIn: false });
	await mount();
	await act(async () => byTestId<HTMLButtonElement>("antigravity-sign-in")!.click());
	assert.deepEqual(f.posts, [{ op: "start" }]);
	const link = byTestId<HTMLAnchorElement>("antigravity-sign-in-link")!;
	assert.equal(link.getAttribute("href"), ACTION);
	assert.equal(link.getAttribute("target"), "_blank");
	byTestId<HTMLInputElement>("antigravity-sign-in-code")!.value = " good-code ";
	await act(async () => byTestId<HTMLButtonElement>("antigravity-sign-in-submit")!.click());
	assert.deepEqual(f.posts[1], { op: "submit", code: "good-code" });
	await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
	assert.match(byTestId("antigravity-signed-in")!.textContent ?? "", /Signed in/);
});

test("while a sign-in is under way the panel follows its state without re-checking the installation", async () => {
	const f = fixture({ phase: "idle", signedIn: false });
	await mount();
	await act(async () => byTestId<HTMLButtonElement>("antigravity-sign-in")!.click());
	await act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)); });
	assert.equal(f.reads.filter((url) => url === "/api/antigravity").length, 1);
	assert.ok(f.reads.includes("/api/antigravity?only=sign-in"));
	assert.ok(byTestId("antigravity-sign-in-link"));
});

test("in the desktop app the sign-in link is opened by the main process, not by the window", async (t) => {
	const opened: string[] = [];
	(window as unknown as { lh?: unknown }).lh = { openAntigravitySignIn: async (action: string) => { opened.push(action); } };
	t.after(() => { delete (window as unknown as { lh?: unknown }).lh; });
	fixture({ phase: "idle", signedIn: false });
	await mount();
	await act(async () => byTestId<HTMLButtonElement>("antigravity-sign-in")!.click());
	const link = byTestId<HTMLAnchorElement>("antigravity-sign-in-link")!;
	const click = new dom.window.Event("click", { bubbles: true, cancelable: true });
	await act(async () => { link.dispatchEvent(click); });
	assert.deepEqual(opened, [ACTION]);
	assert.equal(click.defaultPrevented, true);
});

test("a signed-in learner sees whether the model list is the account's or the built-in one", async () => {
	fixture({ phase: "idle", signedIn: true, accountModelCount: 3 });
	await mount();
	assert.match(byTestId("antigravity-models")!.textContent ?? "", /3 models from your Antigravity account/);
	await act(async () => root!.unmount());
	host!.remove();
	fixture({ phase: "idle", signedIn: true });
	await mount();
	assert.match(byTestId("antigravity-models")!.textContent ?? "", /built-in list/);
});

test("a signed-in learner can sign out and turn off background use", async () => {
	const f = fixture({ phase: "idle", signedIn: true });
	await mount();
	await act(async () => byTestId<HTMLButtonElement>("antigravity-sign-out")!.click());
	assert.deepEqual(f.posts, [{ op: "sign-out" }]);
	assert.ok(byTestId("antigravity-sign-in"));
	const background = document.querySelector<HTMLButtonElement>('[aria-label="Allow background use"]')!;
	assert.equal(background.getAttribute("aria-checked"), "true");
	await act(async () => background.click());
	assert.deepEqual(f.puts.at(-1), { enabled: true, allowBackgroundUse: false });
});
