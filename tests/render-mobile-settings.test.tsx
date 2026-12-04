import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { MobileSection, type MobileDesktopBridge, type MobileStatus } from "../components/settings/mobile-section.tsx";

let root: Root | undefined;
let restore: (() => void) | undefined;
const get = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

async function fixture() {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const globals = { React, window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true };
	const saved = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, globals);
	restore = () => { for (const [key, descriptor] of saved) {
		if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
	} };
	let status: MobileStatus = { available: true, enabled: false, port: 4444, address: "192.168.1.2", addresses: [{ name: "Wi-Fi", address: "192.168.1.2", kind: "lan" }], devices: [] };
	const listeners = new Set<() => void>();
	let failedStop = false;
	const bridge: MobileDesktopBridge = {
		status: async () => status,
		start: async () => (status = { ...status, enabled: true }),
		stop: async () => { if (failedStop) throw new Error("Could not stop sharing."); return status = { ...status, enabled: false }; },
		createPairing: async () => ({ url: "learnharness://pair?code=test-ticket", expiresAt: Date.now() + 600_000 }),
		revoke: async id => (status = { ...status, devices: status.devices.filter(device => device.id !== id) }),
		onChange: cb => { listeners.add(cb); return () => { listeners.delete(cb); }; },
	};
	window.lh = { expandWindow() {}, mobile: bridge };
	root = createRoot(document.querySelector("#root")!);
	await act(async () => root!.render(<MobileSection />));
	return {
		failStop: () => { failedStop = true; },
		push: async (next: Partial<MobileStatus>) => { status = { ...status, ...next }; await act(async () => { for (const cb of listeners) cb(); }); },
		click: async (id: string) => { assert(get(id), id); await act(async () => get(id)!.click()); },
	};
}

afterEach(async () => { await act(async () => root?.unmount()); root = undefined; restore?.(); restore = undefined; });

it("sharing opt-in creates a code, disabling removes the pairing secret from the DOM", async () => {
	const f = await fixture();
	assert.equal(get("mobile-enable")!.getAttribute("aria-checked"), "false");
	assert.equal(get("mobile-generate-qr"), null);
	await f.click("mobile-enable");
	await f.click("mobile-generate-qr");
	assert(get("mobile-pairing")!.querySelector("svg"));
	await f.click("mobile-enable");
	assert.equal(get("mobile-pairing"), null);
	assert.equal(get("mobile-enable")!.getAttribute("aria-checked"), "false");
});

it("failed disable keeps sharing visibly enabled and exposes retryable failure", async () => {
	const f = await fixture(); await f.click("mobile-enable"); f.failStop();
	await f.click("mobile-enable");
	assert.equal(get("mobile-enable")!.getAttribute("aria-checked"), "true");
	assert.match(document.querySelector('[role="alert"]')!.textContent!, /Could not stop sharing/);
	assert.equal(get("mobile-enable")!.hasAttribute("disabled"), false);
});

it("main-process disable event clears an already visible pairing code", async () => {
	const f = await fixture(); await f.click("mobile-enable"); await f.click("mobile-generate-qr");
	await f.push({ enabled: false });
	assert.equal(get("mobile-pairing"), null);
});
