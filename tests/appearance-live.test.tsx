import React, { act } from "react";
import assert from "node:assert/strict";
import { it } from "node:test";
import { parseHTML } from "linkedom";
import { BUILTIN_THEMES, DEFAULT_THEME, type AppearanceSettings, type GraphSnapshot } from "../src/core/index.ts";
import { AppearanceProvider, useAppearance } from "../components/settings/appearance.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { ServerEventsProvider } from "../components/server-events.tsx";

(globalThis as Record<string, unknown>).React = React;

it("a server palette refresh cannot overwrite newer live colors or mode; typography resets still clear inline overrides", async () => {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const globals = { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true,
		fetch: async () => Response.json({ themes: BUILTIN_THEMES }) };
	const saved = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(document.getElementById("root")!);
	let live!: ReturnType<typeof useAppearance>;
	function Probe() { live = useAppearance(); return null; }
	const dawn = BUILTIN_THEMES.find(theme => theme.id === "rose-pine-dawn")!;
	const render = (initialAppearance: AppearanceSettings, initialTheme = DEFAULT_THEME) => root.render(
		<AppearanceProvider initialAppearance={initialAppearance} initialTheme={initialTheme}><Probe /></AppearanceProvider>,
	);
	try {
		await act(async () => render({}));
		await act(async () => live.onAppearanceChange({ theme: dawn.id, colors: { text: "#123456" }, fontFamily: "Georgia", sessionNameSerif: false }));
		assert.equal(document.documentElement.style.getPropertyValue("--foreground"), "#123456");
		// Simulate <html> rewritten by a refreshed layout before provider effects.
		document.documentElement.className = "dark";
		document.documentElement.style.setProperty("--foreground", "#111111");
		await act(async () => render({ colors: { text: "#111111" } }, { ...DEFAULT_THEME, mode: "light" }));
		assert.equal(document.documentElement.classList.contains("light"), true);
		assert.equal(document.documentElement.style.getPropertyValue("--foreground"), "#123456");
		assert.match(document.documentElement.style.getPropertyValue("--font-prose"), /Georgia/);
		await act(async () => live.onAppearanceChange({ theme: dawn.id }));
		assert.equal(document.documentElement.style.getPropertyValue("--foreground"), dawn.colors.text);
		assert.equal(document.documentElement.style.getPropertyValue("--font-prose"), "");
		assert.equal(document.documentElement.style.getPropertyValue("--font-title"), "");
	} finally {
		await act(async () => root.unmount());
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
		}
	}
});
