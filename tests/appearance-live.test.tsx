import React, { act } from "react";
import assert from "node:assert/strict";
import { it } from "node:test";
import { parseHTML } from "linkedom";
import { AppearanceProvider, useAppearance } from "../components/settings/appearance.tsx";

(globalThis as Record<string, unknown>).React = React;

it("typography resets clear the provider's inline overrides on <html>", async () => {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const globals = { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true };
	const saved = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(document.getElementById("root")!);
	let live!: ReturnType<typeof useAppearance>;
	function Probe() { live = useAppearance(); return null; }
	try {
		await act(async () => root.render(<AppearanceProvider initialAppearance={{}}><Probe /></AppearanceProvider>));
		await act(async () => live.onAppearanceChange({ fontFamily: "Georgia", sessionNameSerif: false }));
		assert.match(document.documentElement.style.getPropertyValue("--font-prose"), /Georgia/);
		assert.equal(document.documentElement.style.getPropertyValue("--font-title"), "var(--font-prose)");
		await act(async () => live.onAppearanceChange({}));
		assert.equal(document.documentElement.style.getPropertyValue("--font-prose"), "");
		assert.equal(document.documentElement.style.getPropertyValue("--font-title"), "");
	} finally {
		await act(async () => root.unmount());
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
		}
	}
});
