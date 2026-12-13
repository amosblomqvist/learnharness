/**
 * Settings → Appearance: the Style row stays hidden while the registry holds
 * a single style, so no card is offered and nothing writes `appearance.style`.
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
import { BUILTIN_THEMES, THEME_STYLE_IDS, type AppearanceSettings } from "../src/core/index.ts";

describe("style cards", () => {
	it("a single-style registry renders no Style row and writes nothing", async () => {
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
			assert.ok(THEME_STYLE_IDS.length < 2);
			assert.equal(doc.querySelector('[data-testid="row-style"]'), null);
			assert.equal(doc.querySelector('[data-testid="style-card-default"]'), null);
			assert.ok(doc.querySelector('[data-testid="row-theme"]'), "the theme row still renders");
			assert.deepEqual(writes, []);
		} finally {
			await act(async () => root.unmount());
		}
	});
});
