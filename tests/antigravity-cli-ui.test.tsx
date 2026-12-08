import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { AntigravityCliInstallationStatus } from "../components/settings/antigravity-cli-status.tsx";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	CustomEvent: dom.window.CustomEvent,
	IS_REACT_ACT_ENVIRONMENT: true,
});

const originalFetch = globalThis.fetch;
let root: Root | undefined;
let host: HTMLDivElement | undefined;

afterEach(async () => {
	await act(async () => root?.unmount());
	host?.remove();
	root = undefined;
	host = undefined;
	globalThis.fetch = originalFetch;
});

async function mount(node: React.ReactNode) {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => root!.render(node));
}

describe("AntigravityCliInstallationStatus UI", () => {
	it("starts collapsed off by default and shows version, quota, models, sign-out and sign-in", async () => {
		const ssr = renderToStaticMarkup(<AntigravityCliInstallationStatus />);
		assert.match(ssr, /Antigravity CLI \(agy\)/);
		assert.match(ssr, /aria-checked="false"/);
		assert.equal(ssr.includes("Check again"), false);

		let enabled = false;
		let loggedIn = true;
		const calls: string[] = [];
		globalThis.fetch = (async (url, init) => {
			calls.push(`${init?.method ?? "GET"} ${url}`);
			if (url === "/api/settings") {
				return Response.json({ settings: { version: 1, antigravityCli: { enabled } } });
			}
			if (url === "/api/antigravity-cli" && init?.method === "PUT") {
				enabled = JSON.parse(String(init.body)).enabled;
				return Response.json({ settings: { version: 1, antigravityCli: { enabled } } });
			}
			if (url === "/api/antigravity-cli") {
				return Response.json({
					state: "meets-minimum",
					version: "1.5.23",
					minimumVersion: "1.5.0",
					modelCount: 8,
					auth: loggedIn
						? { loggedIn: true, authMethod: "google-oauth", quotaSummary: "Gemini 99% · Claude/GPT 100%" }
						: { loggedIn: false, authMethod: "none" },
				});
			}
			if (url === "/api/antigravity-cli/auth") {
				const action = JSON.parse(String(init?.body)).action;
				if (action === "logout") loggedIn = false;
				return Response.json({
					ok: true,
					...(action === "login" ? { launched: true } : {}),
					auth: { loggedIn, authMethod: loggedIn ? "google-oauth" : "none" },
				});
			}
			return Response.json({ models: [] });
		}) as typeof fetch;

		await mount(<AntigravityCliInstallationStatus />);
		const toggle = document.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Antigravity CLI (agy)"]')!;
		assert.equal(toggle.getAttribute("aria-checked"), "false");

		await act(async () => toggle.click());
		assert.equal(toggle.getAttribute("aria-checked"), "true");
		assert.match(document.body.textContent ?? "", /1\.5\.23/);
		assert.match(document.body.textContent ?? "", /Gemini 99% · Claude\/GPT 100%/);
		assert.match(document.body.textContent ?? "", /8 models/);
		const signOutBtn = document.querySelector<HTMLButtonElement>('[data-testid="antigravity-cli-sign-out"]')!;
		assert.ok(signOutBtn);

		await act(async () => signOutBtn.click());
		const signInBtn = document.querySelector<HTMLButtonElement>('[data-testid="antigravity-cli-sign-in"]')!;
		assert.ok(signInBtn);
		assert.equal(calls.includes("POST /api/antigravity-cli/auth"), true);
	});
});
