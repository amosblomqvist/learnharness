/**
 * Settings → Appearance: picking a style card saves `appearance.style`
 * through the same section write the theme cards use (`appearance.theme`).
 * Mounted in linkedom, as themes-api.test.tsx does for the import card.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { AppearanceProvider } from "../components/settings/appearance.tsx";
import { AppearanceSection } from "../components/settings/appearance-section.tsx";
import { BUILTIN_THEMES, type AppearanceSettings } from "../src/core/index.ts";

describe("style cards write appearance.style", () => {
	it("clicking the Default style card saves { style: \"default\" } and leaves the theme alone", async () => {
		const { window: win, document: doc } = parseHTML("<html><body><div id='root'></div></body></html>");
		Object.assign(globalThis, { window: win, document: doc, HTMLElement: win.HTMLElement, Element: win.Element, IS_REACT_ACT_ENVIRONMENT: true });
		const { createRoot } = await import("react-dom/client");
		const appearance: AppearanceSettings = { theme: BUILTIN_THEMES[0]!.id };
		const writes: AppearanceSettings[] = [];
		const root = createRoot(doc.getElementById("root")!);
		try {
			await act(async () => root.render(
				<InteractionLayersProvider>
					<AppearanceProvider initialAppearance={appearance} initialTheme={BUILTIN_THEMES[0]!}>
						<AppearanceSection appearance={appearance} onSectionChange={(next) => { writes.push(next); return true; }} />
					</AppearanceProvider>
				</InteractionLayersProvider>,
			));
			const card = doc.querySelector<HTMLButtonElement>('[data-testid="style-card-default"]');
			assert.ok(card, "the Default style card renders");
			assert.equal(card.getAttribute("aria-pressed"), "true");
			await act(async () => card.click());
			assert.deepEqual(writes, [{ ...appearance, style: "default" }]);
		} finally {
			await act(async () => root.unmount());
		}
	});
});
