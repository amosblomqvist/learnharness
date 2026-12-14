import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { LocalCliConnection } from "../components/settings/local-cli-connections.tsx";
import { LOCAL_CLI_PROVIDERS } from "../src/core/local-cli.ts";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { installModalDom } from "./modal-dom.ts";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, HTMLInputElement: dom.window.HTMLInputElement, CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true });
installModalDom(dom);
const originalFetch = globalThis.fetch;
let root: Root | undefined;
let host: HTMLElement | undefined;
afterEach(async () => { await act(async () => root?.unmount()); host?.remove(); root = undefined; globalThis.fetch = originalFetch; });

test("local CLI connect needs no key and keeps native access off by default", async () => {
	const writes: { enabled: boolean; options: { nativeTools?: boolean } }[] = [];
	globalThis.fetch = async (_url, init) => {
		if (init?.method === "PUT") {
			const body = JSON.parse(init.body as string); writes.push(body);
			return Response.json({ ...body, binary: "/bin/codex", status: body.enabled ? "2 models discovered" : "Disconnected" });
		}
		return Response.json({ enabled: false, options: {}, binary: "/bin/codex", status: "Disconnected" });
	};
	host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
	await act(async () => root!.render(<InteractionLayersProvider><LocalCliConnection provider={LOCAL_CLI_PROVIDERS[2]} selected /></InteractionLayersProvider>));
	assert.equal(host.querySelector('input[type="password"]'), null);
	assert.equal(host.querySelector('input[type="checkbox"]')?.hasAttribute("checked"), false);
	assert.match(host.textContent ?? "", /read-only sandbox/);
	const click = async (text: string) => {
		const button = [...host!.querySelectorAll("button")].find(node => node.textContent === text);
		assert.ok(button); await act(async () => button.dispatchEvent(new dom.window.Event("click", { bubbles: true })));
	};
	await click("Connect");
	assert.equal(writes[0]?.enabled, true);
	assert.notEqual(writes[0]?.options.nativeTools, true);
	assert.match(host.textContent ?? "", /2 models discovered/);
	await click("Disconnect");
	assert.equal(writes[1]?.enabled, false);
});

test("failed settings writes remain visible and do not claim a connection", async () => {
	globalThis.fetch = async (_url, init) => init?.method === "PUT" ? Response.json({ error: "Could not save CLI settings" }, { status: 500 }) : Response.json({ enabled: false, options: {}, binary: null, status: "Disconnected" });
	host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
	await act(async () => root!.render(<InteractionLayersProvider><LocalCliConnection provider={LOCAL_CLI_PROVIDERS[0]} selected /></InteractionLayersProvider>));
	const button = [...host.querySelectorAll("button")].find(node => node.textContent === "Connect")!;
	await act(async () => button.dispatchEvent(new dom.window.Event("click", { bubbles: true })));
	assert.match(host.querySelector('[role="alert"]')?.textContent ?? "", /Could not save/);
	assert.equal(button.textContent, "Connect");
});
