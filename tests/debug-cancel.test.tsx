import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { test } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { ChatGPTConnection, ChatGPTUIProvider } from "../components/settings/chatgpt-connection.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { installModalDom } from "./modal-dom.ts";
import type { ChatGPTStatus, ChatGPTControlBridge } from "../src/core/index.ts";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true, localStorage: { getItem: () => null, setItem() {} } });
installModalDom(dom);
const storageError = "ChatGPT credentials could not be read or saved. Check local file access, then reconnect before making requests.";
const account = (id = "private-registration-id", email = "learner@example.invalid", connected = true) => ({ id, email, registration: "private-issued-client", connected, planEnabled: connected, canSignInAgain: !connected });
const disconnected = (allowBackgroundUse = true): ChatGPTStatus => ({ available: true, pending: false, allowBackgroundUse, activeId: null, accounts: [account("signed-out-record", "signed-out@example.invalid", false)], error: null });

test("debug: late cancellation alert", async () => {
	let status = disconnected();
	const listeners = new Set<() => void>();
	function push(next: ChatGPTStatus) { status = next; for (const cb of listeners) cb(); }
	let heldResolve!: (v: ChatGPTStatus) => void;
	const held = new Promise<ChatGPTStatus>((done) => { heldResolve = done; });
	const bridge: ChatGPTControlBridge = {
		status: async () => status,
		login: async () => { push({ ...status, pending: true, error: null }); return status; },
		cancel: async () => held,
		onChange: (cb: (notifyCatalogReaders?: boolean) => void) => { listeners.add(cb); return () => listeners.delete(cb); },
	} as unknown as ChatGPTControlBridge;
	(window as unknown as { lh: Record<string, unknown> }).lh = { expandWindow() {}, chatgpt: bridge };
	const host = document.createElement("div"); document.body.append(host);
	const root = createRoot(host);
	await act(async () => root.render(<InteractionLayersProvider><ChatGPTUIProvider><ChatGPTConnection /></ChatGPTUIProvider></InteractionLayersProvider>));
	const byTest = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
	const click = async (el: HTMLElement) => { assert(el); await act(async () => el.click()); };
	await click(byTest("chatgpt-login"));
	await click(byTest("chatgpt-proceed"));
	await click([...byTest("chatgpt-account-dialog").querySelectorAll("button")].find((b) => b.textContent === "Cancel")!);
	await act(async () => push({ ...disconnected(false), available: false, error: storageError }));
	console.log("after push, alert:", document.querySelector('[role="alert"]')?.textContent);
	console.log("dialog present:", !!document.querySelector('[data-testid="chatgpt-account-dialog"]'));
	console.log("inlineError area:", byTest("chatgpt-connection").textContent);
	// Now resolve the held cancel promise with disconnected(true).
	heldResolve(disconnected(true));
	await act(async () => {});
	console.log("after held.resolve, alert:", document.querySelector('[role="alert"]')?.textContent);
	console.log("after held.resolve, dialog present:", !!document.querySelector('[data-testid="chatgpt-account-dialog"]'));
	console.log("after held.resolve, login disabled:", (byTest("chatgpt-login") as HTMLButtonElement).disabled);
	await root.unmount(); host.remove();
});