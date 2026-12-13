/**
 * Settings → Appearance edits the ACTIVE THEME, through the real UI over
 * the real route handlers and disk adapters (the themes-api precedent):
 * every fetch the provider and the section make lands on the route
 * handlers, so what the rows show is what the server stored. This file
 * OWNS its temp LH_DATA_DIR (config.ts reads it at module load).
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-theme-edit-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { THEMES_DIR } = await import("../config.ts");
const { PUT: putSection } = await import("../app/api/settings/[section]/route.ts");
const { GET: getThemes, POST: postTheme } = await import("../app/api/themes/route.ts");
const { DELETE: deleteRoute, PATCH: patchRoute } = await import("../app/api/themes/[id]/route.ts");
const { readSettingsRecord, writeSettingsRecord, readThemeBoot, themeStore } = await import("../src/server/index.ts");
const { BUILTIN_THEMES } = await import("../src/core/index.ts");
const { AppearanceProvider, useAppearance } = await import("../components/settings/appearance.tsx");
const { AppearanceSection } = await import("../components/settings/appearance-section.tsx");
type Theme = import("../src/core/index.ts").Theme;
type AppearanceSettings = import("../src/core/index.ts").AppearanceSettings;

after(() => fs.rmSync(TMP_DATA, { recursive: true, force: true }));
beforeEach(() => {
	fs.rmSync(THEMES_DIR, { recursive: true, force: true });
	writeSettingsRecord({ version: 1 });
});

const mocha = BUILTIN_THEMES.find((t) => t.id === "catppuccin-mocha")!;
const latte = BUILTIN_THEMES.find((t) => t.id === "catppuccin-latte")!;

/** Route every fetch of the page to the real handlers. */
async function serverFetch(input: unknown, init?: RequestInit): Promise<Response> {
	const url = String(input);
	const method = init?.method ?? "GET";
	const request = new Request(`http://x${url}`, init);
	if (url === "/api/themes") return method === "POST" ? postTheme(request) : getThemes();
	const themeId = url.match(/^\/api\/themes\/([^/]+)$/)?.[1];
	if (themeId) {
		const ctx = { params: Promise.resolve({ id: decodeURIComponent(themeId) }) };
		return method === "DELETE" ? deleteRoute(request, ctx) : patchRoute(request, ctx);
	}
	return Response.json({ error: `unexpected fetch ${method} ${url}` }, { status: 500 });
}

interface Page {
	doc: Document;
	win: Window & typeof globalThis;
	q: <T extends Element = HTMLElement>(testid: string) => T;
	has: (testid: string) => boolean;
	type: (testid: string, value: string) => Promise<void>;
	click: (testid: string) => Promise<void>;
	toggle: (label: string) => Promise<void>;
	pressed: (themeId: string) => boolean;
	activeId: () => string;
	puts: AppearanceSettings[];
}

async function withPage(run: (page: Page) => Promise<void>, fetcher: typeof serverFetch = serverFetch): Promise<void> {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const globals: Record<string, unknown> = {
		window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element,
		Node: dom.window.Node, CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true, fetch: fetcher,
		requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0), cancelAnimationFrame: (id: number) => clearTimeout(id),
	};
	// linkedom's Event has a getter-only eventPhase; MenuShell re-dispatches events.
	Object.defineProperty(dom.window.Event.prototype, "eventPhase", { writable: true, configurable: true, value: 0 });
	const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(dom.document.getElementById("root")!);
	const puts: AppearanceSettings[] = [];
	let live!: ReturnType<typeof useAppearance>;
	function Panel() {
		live = useAppearance();
		return (
			<AppearanceSection
				appearance={live.delta}
				onSectionChange={async (next) => {
					puts.push(next);
					const res = await putSection(
						new Request("http://x/api/settings/appearance", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(next) }),
						{ params: Promise.resolve({ section: "appearance" }) },
					);
					if (res.ok) live.onAppearanceChange(next);
					return res.ok;
				}}
			/>
		);
	}
	const { appearance, theme } = readThemeBoot();
	const q = <T extends Element = HTMLElement>(testid: string) => {
		const el = dom.document.querySelector<T>(`[data-testid="${testid}"]`);
		assert.ok(el, testid);
		return el;
	};
	try {
		await act(async () => root.render(
			<InteractionLayersProvider>
				<AppearanceProvider initialAppearance={appearance} initialTheme={theme}><Panel /></AppearanceProvider>
			</InteractionLayersProvider>,
		));
		await run({
			doc: dom.document,
			win: dom.window as unknown as Window & typeof globalThis,
			q,
			has: (testid) => dom.document.querySelector(`[data-testid="${testid}"]`) !== null,
			type: async (testid, value) => {
				const input = q<HTMLInputElement>(testid);
				await act(async () => {
					input.value = value;
					input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
					input.dispatchEvent(new dom.window.Event("focusout", { bubbles: true }));
				});
				await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
			},
			click: async (testid) => {
				await act(async () => { q(testid).click(); });
				await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
			},
			toggle: async (label) => {
				const button = dom.document.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${label}"]`);
				assert.ok(button, label);
				await act(async () => { button.click(); });
				await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
			},
			pressed: (id) => q(`theme-card-${id}`).getAttribute("aria-pressed") === "true",
			activeId: () => live.activeTheme.id,
			puts,
		});
	} finally {
		await act(async () => root.unmount());
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	}
}

const stored = (): Theme[] => themeStore.listThemes();

describe("editing a preset's colour", () => {
	it("creates and selects a (custom) copy; the row shows the new value; the preset is untouched", async () => {
		writeSettingsRecord({ version: 1, appearance: { theme: mocha.id } });
		await withPage(async (page) => {
			await page.type("input-color-warning", "#123456");
			assert.equal(page.activeId(), "catppuccin-mocha-custom");
			assert.ok(page.pressed("catppuccin-mocha-custom"));
			assert.equal(page.q<HTMLInputElement>("input-color-warning").value, "#123456");
			assert.equal(page.q("swatch-warning").getAttribute("style")?.includes("#123456"), true);
			assert.match(page.q("theme-card-catppuccin-mocha-custom").textContent ?? "", /custom · from Catppuccin Mocha/);
		});
		const [copy] = stored();
		assert.equal(copy!.name, "Catppuccin Mocha (custom)");
		assert.equal(copy!.colors.warning, "#123456");
		assert.equal(copy!.basedOn, "catppuccin-mocha");
		assert.equal(readSettingsRecord()!.appearance!.theme, copy!.id);
		assert.equal(BUILTIN_THEMES.find((t) => t.id === "catppuccin-mocha")!.colors.warning, mocha.colors.warning);
	});

	it("a bad hex shows the server's message inline and stores nothing", async () => {
		writeSettingsRecord({ version: 1, appearance: { theme: mocha.id } });
		await withPage(async (page) => {
			await page.type("input-color-warning", "nope");
			assert.match(page.q("theme-error").textContent ?? "", /colors\.warning/);
			assert.equal(page.activeId(), "catppuccin-mocha");
		});
		assert.deepEqual(stored(), []);
	});

	it("an edit never writes a legacy appearance key", async () => {
		writeSettingsRecord({ version: 1, appearance: { theme: mocha.id } });
		await withPage(async (page) => {
			await page.type("input-background", "#101010");
			await page.type("input-bold-color", "#ff0000");
			await page.type("input-heading-weight", "600");
			await page.toggle("session names serif");
			assert.deepEqual(page.puts, []);
		});
		assert.deepEqual(readSettingsRecord()!.appearance, { theme: "catppuccin-mocha-custom" });
	});
});

describe("resetting back to the preset", () => {
	it("a row reset restores the basedOn value and then disappears; Reset all clears every difference", async () => {
		writeSettingsRecord({ version: 1, appearance: { theme: mocha.id } });
		await withPage(async (page) => {
			await page.type("input-color-warning", "#123456");
			await page.type("input-color-accent", "#654321");
			await page.click("reset-color-warning");
			assert.equal(page.q<HTMLInputElement>("input-color-warning").value, mocha.colors.warning);
			assert.equal(page.has("reset-color-warning"), false);
			assert.ok(page.has("reset-color-accent"));
			await page.toggle("Dark mode");
			await page.type("input-heading-weight", "400");
			await page.click("colors-reset");
			assert.equal(page.q<HTMLInputElement>("input-color-accent").value, mocha.colors.accent);
			assert.equal(page.q<HTMLInputElement>("input-heading-weight").value, String(mocha.headingWeight));
			assert.equal(page.has("colors-reset"), false);
		});
		const [copy] = stored();
		assert.deepEqual({ ...copy, id: "x", name: "x", builtin: false }, { ...mocha, id: "x", name: "x", builtin: false, basedOn: "catppuccin-mocha" });
	});

	it("an imported theme without basedOn offers no reset", async () => {
		const { id: _id, builtin: _builtin, ...file } = mocha;
		const res = await postTheme(new Request("http://x/api/themes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...file, name: "My Ayu" }) }));
		const { theme } = (await res.json()) as { theme: Theme };
		writeSettingsRecord({ version: 1, appearance: { theme: theme.id } });
		await withPage(async (page) => {
			await page.type("input-color-warning", "#123456");
			assert.equal(page.activeId(), theme.id, "custom themes edit in place");
			assert.equal(page.has("reset-color-warning"), false);
			assert.equal(page.has("colors-reset"), false);
		});
	});
});

describe("the Theme group", () => {
	it("the dark/light toggle writes mode", async () => {
		writeSettingsRecord({ version: 1, appearance: { theme: mocha.id } });
		await withPage(async (page) => {
			await page.toggle("Dark mode");
			assert.equal(page.doc.querySelector('[role="switch"][aria-label="Dark mode"]')!.getAttribute("aria-checked"), "false");
		});
		assert.equal(stored()[0]!.mode, "light");
	});

	it("the border row takes auto", async () => {
		writeSettingsRecord({ version: 1, appearance: { theme: mocha.id } });
		await withPage(async (page) => {
			await page.type("input-color-border", "#ff0000");
			assert.equal(page.q<HTMLInputElement>("input-color-border").value, "#ff0000");
			await page.type("input-color-border", "");
			assert.equal(page.q<HTMLInputElement>("input-color-border").value, "auto");
		});
		assert.equal(stored()[0]!.colors.border, "auto");
	});

	it("the interface font menu writes fonts.ui; the default row clears it", async () => {
		writeSettingsRecord({ version: 1, appearance: { theme: mocha.id } });
		await withPage(async (page) => {
			await page.click("ui-font-trigger");
			await page.click("font-option-Georgia");
			assert.equal(page.q("ui-font-trigger").textContent, "Georgia▾");
			assert.equal(page.has("ui-font-menu"), false);
			await page.click("ui-font-trigger");
			await page.click("font-option-default");
			assert.equal(page.q("ui-font-trigger").textContent, "Style default▾");
		});
		assert.deepEqual(stored()[0]!.fonts, { ui: null, reading: null });
	});

	it("the reading font menu writes fonts.reading, not the record", async () => {
		writeSettingsRecord({ version: 1, appearance: { theme: mocha.id } });
		await withPage(async (page) => {
			await page.click("font-trigger");
			await page.click("font-option-Menlo");
			assert.deepEqual(page.puts, []);
		});
		assert.deepEqual(stored()[0]!.fonts, { ui: null, reading: "Menlo" });
	});

	it("heading weight and session-name serif write the theme; reading size still writes the record", async () => {
		writeSettingsRecord({ version: 1, appearance: { theme: mocha.id } });
		await withPage(async (page) => {
			await page.type("input-heading-weight", "2000");
			await page.toggle("session names serif");
			assert.equal(page.puts.length, 0);
			await page.type("input-prose-size", "18");
			assert.equal(page.puts.length, 1);
			assert.equal(page.puts[0]!.proseFontSize, 18);
			assert.equal(page.puts[0]!.theme, "catppuccin-mocha-custom", "the personal write keeps the copy selected");
		});
		const [copy] = stored();
		assert.equal(copy!.headingWeight, 900, "clamped to 900");
		assert.equal(copy!.sessionNameSerif, !mocha.sessionNameSerif);
		assert.equal(readSettingsRecord()!.appearance!.theme, copy!.id);
		assert.equal(readSettingsRecord()!.appearance!.proseFontSize, 18);
	});
});

describe("renaming", () => {
	it("a custom theme has a name field that renames in place; a preset has none", async () => {
		writeSettingsRecord({ version: 1, appearance: { theme: latte.id } });
		await withPage(async (page) => {
			assert.equal(page.has("input-theme-name"), false);
			await page.type("input-color-warning", "#123456");
			assert.equal(page.q<HTMLInputElement>("input-theme-name").value, "Catppuccin Latte (custom)");
			await page.type("input-theme-name", "My Latte");
			assert.equal(page.activeId(), "catppuccin-latte-custom");
			assert.match(page.q("theme-card-catppuccin-latte-custom").textContent ?? "", /My Latte/);
		});
		assert.equal(stored()[0]!.name, "My Latte");
	});
});

describe("removing and exporting", () => {
	it("removing the active custom theme follows the server's active id (its preset)", async () => {
		writeSettingsRecord({ version: 1, appearance: { theme: latte.id } });
		await withPage(async (page) => {
			await page.type("input-color-warning", "#123456");
			assert.equal(page.activeId(), "catppuccin-latte-custom");
			await page.click("theme-remove-catppuccin-latte-custom");
			assert.equal(page.activeId(), "catppuccin-latte");
			assert.ok(page.pressed("catppuccin-latte"));
			assert.equal(page.puts.at(-1)?.theme, "catppuccin-latte");
		});
		assert.equal(readSettingsRecord()!.appearance!.theme, "catppuccin-latte");
		assert.deepEqual(stored(), []);
	});

	it("export downloads the active theme's format-2 file without id and builtin", async () => {
		writeSettingsRecord({ version: 1, appearance: { theme: mocha.id } });
		const blobs: Blob[] = [];
		const realCreate = URL.createObjectURL;
		URL.createObjectURL = (blob: Blob | MediaSource) => { blobs.push(blob as Blob); return "blob:x"; };
		URL.revokeObjectURL = () => {};
		try {
			await withPage(async (page) => {
				await page.type("input-color-warning", "#123456");
				await page.click("theme-export");
			});
		} finally {
			URL.createObjectURL = realCreate;
		}
		const file = JSON.parse(await blobs[0]!.text()) as Record<string, unknown>;
		const { id: _id, builtin: _builtin, ...rest } = stored()[0]!;
		assert.deepEqual(file, rest);
		assert.equal(file.format, 2);
		assert.ok(!("id" in file) && !("builtin" in file));
		assert.equal((file.colors as Record<string, string>).warning, "#123456");
	});
});
