/**
 * The theme wave end to end over the real route handlers and the real
 * disk adapters (framework-free Request/Response, the prompt-overrides
 * precedent): picking a preset, importing and removing a custom theme,
 * and exporting. This file OWNS its temp LH_DATA_DIR (set before any
 * config-loading import — config.ts reads it at module load).
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { renderToStaticMarkup } from "react-dom/server";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-themes-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { THEMES_DIR, SETTINGS_FILE } = await import("../config.ts");
const { PUT: putSection } = await import("../app/api/settings/[section]/route.ts");
const { GET: getThemes, POST: postTheme } = await import("../app/api/themes/route.ts");
const { DELETE: deleteTheme, PATCH: patchRoute } = await import("../app/api/themes/[id]/route.ts");
const { readSettingsRecord, writeSettingsRecord, readThemeBoot, themeStore } = await import("../src/server/index.ts");
const { BUILTIN_THEMES, appearanceVars, resolveAppearance } = await import("../src/core/index.ts");
const { AppearanceProvider } = await import("../components/settings/appearance.tsx");
const { AppearanceSection } = await import("../components/settings/appearance-section.tsx");
type Theme = import("../src/core/index.ts").Theme;
type AppearanceSettings = import("../src/core/index.ts").AppearanceSettings;

after(() => fs.rmSync(TMP_DATA, { recursive: true, force: true }));
beforeEach(() => {
	fs.rmSync(THEMES_DIR, { recursive: true, force: true });
	writeSettingsRecord({ version: 1 });
});

const json = (body: unknown) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const put = (section: string, body: unknown) =>
	putSection(new Request(`http://x/api/settings/${section}`, { ...json(body), method: "PUT" }), { params: Promise.resolve({ section }) });
const post = (body: unknown) => postTheme(new Request("http://x/api/themes", json(body)));
const del = (id: string) => deleteTheme(new Request(`http://x/api/themes/${id}`, { method: "DELETE" }), { params: Promise.resolve({ id }) });
const patch = (id: string, body: unknown) =>
	patchRoute(new Request(`http://x/api/themes/${id}`, { ...json(body), method: "PATCH" }), { params: Promise.resolve({ id }) });
const active = () => readSettingsRecord()!.appearance?.theme;
const list = async () => ((await (await getThemes()).json()) as { themes: Theme[] }).themes;

/** The Settings section exactly as the app mounts it after a reload. */
function renderSection(): string {
	const { appearance, theme } = readThemeBoot();
	return renderToStaticMarkup(
		<InteractionLayersProvider>
			<AppearanceProvider initialAppearance={appearance} initialTheme={theme}>
				<AppearanceSection appearance={appearance} onSectionChange={() => true} />
			</AppearanceProvider>
		</InteractionLayersProvider>,
	);
}
const pressed = (html: string, id: string) => {
	const i = html.indexOf(`data-testid="theme-card-${id}"`);
	return html.slice(html.lastIndexOf("<", i), html.indexOf(">", i)).includes('aria-pressed="true"');
};

const mocha = BUILTIN_THEMES.find((t) => t.id === "catppuccin-mocha")!;
const latte = BUILTIN_THEMES.find((t) => t.id === "catppuccin-latte")!;
const ayu = {
	name: "My Ayu",
	mode: "dark",
	colors: {
		background: "#0f1419", surface: "#14191f", border: "#253340", text: "#e6e1cf", textMuted: "#5c6773",
		accent: "#ffb454", bold: "#ffb454", italic: "#95e6cb", code: "#e6b673",
		error: "#f07178", success: "#aad94c", warning: "#ffb454",
	},
};

describe("picking a preset recolors the app", () => {
	it("a v1 background override lives in the Default copy; picking Latte paints Latte", async () => {
		fs.writeFileSync(SETTINGS_FILE, JSON.stringify({ version: 1, appearance: { background: "#101010" } }));
		assert.equal(readSettingsRecord()!.appearance!.theme, "default-custom");
		assert.equal(readThemeBoot().theme.colors.background, "#101010");
		// The theme grid composes the whole section with the new id.
		const res = await put("appearance", { ...readSettingsRecord()!.appearance, theme: "catppuccin-latte" });
		assert.equal(res.status, 200);
		const stored = readSettingsRecord()!.appearance!;
		assert.equal(stored.theme, "catppuccin-latte");

		const html = renderSection();
		assert.ok(pressed(html, "catppuccin-latte"));
		assert.ok(!pressed(html, "default"));

		const { theme } = readThemeBoot();
		assert.equal(theme.mode, "light");
		const vars = appearanceVars(resolveAppearance(stored), theme);
		assert.equal(vars["--background"], latte.colors.background);
		assert.equal(vars["--card"], latte.colors.surface);
		assert.equal(vars["--foreground"], latte.colors.text);
		assert.equal(vars["--lh-success"], latte.colors.success);
	});

	for (const missing of ["deleted", "malformed"]) {
		it(`an active ${missing} custom theme heals to Default while other appearance edits save`, async () => {
			await post(ayu);
			await put("appearance", { theme: "my-ayu", codeLigatures: true });
			if (missing === "deleted") fs.unlinkSync(path.join(THEMES_DIR, "my-ayu.json"));
			else fs.writeFileSync(path.join(THEMES_DIR, "my-ayu.json"), "{truncated");
			assert.equal(readThemeBoot().theme.id, "default");
			const res = await put("appearance", { ...readSettingsRecord()!.appearance, proseFontSize: 20 });
			assert.equal(res.status, 200);
			assert.deepEqual(readSettingsRecord()!.appearance, {
				theme: "default", codeLigatures: true, proseFontSize: 20,
			});
			assert.equal((await put("appearance", { theme: "another-missing" })).status, 400, "new unknown selections still fail");
		});
	}

	it("an unknown theme id is refused and the record is untouched", async () => {
		const res = await put("appearance", { theme: "no-such-theme" });
		assert.equal(res.status, 400);
		assert.match(((await res.json()) as { error: string }).error, /unknown theme "no-such-theme"/);
		assert.equal(readSettingsRecord()!.appearance, undefined);
	});
});

describe("importing a theme file makes it a selectable card; a bad file leaves no trace", () => {
	it("server first paint reads only the selected custom file, not the whole catalog", async t => {
		await post(ayu);
		await put("appearance", { theme: "my-ayu" });
		t.mock.method(themeStore, "listThemes", () => { throw new Error("Must not enumerate for first paint"); });
		assert.equal(readThemeBoot().theme.id, "my-ayu");
	});

	it("storage failure cannot return import success, and invalid store ids fail loudly", async t => {
		for (const id of ["default", "../escape", "a-", "a".repeat(65)]) {
			assert.throws(() => themeStore.writeTheme(id, mocha), /Invalid custom theme id/);
		}
		t.mock.method(themeStore, "writeTheme", () => { throw new Error("Synthetic disk failure"); });
		await assert.rejects(post(ayu), /Synthetic disk failure/);
		assert.equal(fs.existsSync(THEMES_DIR), false);
	});
	it("valid file → 201, on disk, listed after the presets, selectable", async () => {
		const res = await post(ayu);
		assert.equal(res.status, 201);
		const { theme } = (await res.json()) as { theme: Theme };
		assert.equal(theme.id, "my-ayu");
		assert.ok(fs.existsSync(path.join(THEMES_DIR, "my-ayu.json")));
		const themes = await list();
		assert.deepEqual(themes.map((t) => t.id), [...BUILTIN_THEMES.map((t) => t.id), "my-ayu"]);
		assert.equal((await put("appearance", { theme: "my-ayu" })).status, 200);
		assert.ok(pressed(renderSection(), "my-ayu"));
	});

	it("long names, truncation at a separator, and collisions always save valid selectable ids", async () => {
		for (const name of ["a".repeat(80), `${"b".repeat(63)} c`, "Default"]) {
			for (let n = 0; n < 3; n++) {
				const res = await post({ ...ayu, name });
				assert.equal(res.status, 201);
				const { theme } = await res.json() as { theme: Theme };
				assert.ok(theme.id.length <= 64);
				assert.match(theme.id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
				assert.ok(fs.existsSync(path.join(THEMES_DIR, `${theme.id}.json`)));
				assert.equal((await put("appearance", { theme: theme.id })).status, 200);
				assert.equal(readThemeBoot().theme.id, theme.id);
			}
		}
	});

	it("a file missing colors.error → 400 naming it, nothing written", async () => {
		const { error: _drop, ...colors } = ayu.colors;
		const res = await post({ ...ayu, colors });
		assert.equal(res.status, 400);
		assert.match(((await res.json()) as { error: string }).error, /colors\.error/);
		assert.equal(fs.existsSync(THEMES_DIR) && fs.readdirSync(THEMES_DIR).length > 0, false);
		assert.deepEqual((await list()).map((t) => t.id), BUILTIN_THEMES.map((t) => t.id));
	});

	it("a name taken by a preset or an earlier import gets a numbered id", async () => {
		const first = (await (await post({ ...ayu, name: "Default" })).json()) as { theme: Theme };
		assert.equal(first.theme.id, "default-2");
		const second = (await (await post({ ...ayu, name: "Default" })).json()) as { theme: Theme };
		assert.equal(second.theme.id, "default-3");
	});
});

describe("removing the active custom theme falls back to Default without losing anything else", () => {
	it("file gone, record on default, the other settings intact", async () => {
		await post(ayu);
		await put("appearance", { theme: "my-ayu", proseFontSize: 18 });
		const res = await del("my-ayu");
		assert.equal(res.status, 200);
		assert.ok(!fs.existsSync(path.join(THEMES_DIR, "my-ayu.json")));
		const stored = readSettingsRecord()!.appearance!;
		assert.equal(stored.theme, "default");
		assert.equal(stored.proseFontSize, 18);
		assert.ok(pressed(renderSection(), "default"));
	});

	it("presets cannot be removed; unknown ids are a 404", async () => {
		assert.equal((await del("catppuccin-mocha")).status, 400);
		assert.equal((await del("nope")).status, 404);
	});
});

describe("export reflects what I see", () => {
	it("an edited theme exports its 12 colors with the edit, and re-imports to the same vars", async () => {
		const edited = (await (await patch("catppuccin-mocha", { colors: { warning: "#fab387" } })).json()) as { theme: Theme };
		const { id: _id, builtin: _builtin, ...file } = readThemeBoot().theme;
		assert.equal(file.colors.warning, "#fab387");
		assert.deepEqual(file, { ...file, colors: { ...mocha.colors, warning: "#fab387" }, name: edited.theme.name, basedOn: "catppuccin-mocha" });

		const res = await post(file);
		assert.equal(res.status, 201);
		const { theme } = (await res.json()) as { theme: Theme };
		assert.notEqual(theme.id, edited.theme.id, "the import never overwrites the edited copy");
		const boot = readThemeBoot();
		assert.deepEqual(appearanceVars(resolveAppearance(boot.appearance), theme), boot.vars);
	});
});

describe("first paint matches the live provider", () => {
	it("server boot vars equal the provider's look vars for a theme with custom fonts, weight and serif", async () => {
		const theme: Theme = {
			...mocha, id: "styled", builtin: false, name: "Styled",
			fonts: { ui: "Inter", reading: "Georgia" }, headingWeight: 600, sessionNameSerif: false,
		};
		const { id: _id, builtin: _builtin, ...file } = theme;
		const created = await post(file);
		assert.equal(created.status, 201);
		const { theme: saved } = (await created.json()) as { theme: Theme };
		await put("appearance", { theme: saved.id } satisfies AppearanceSettings);
		const boot = readThemeBoot();
		const live = appearanceVars(resolveAppearance({ theme: saved.id }), saved);
		assert.deepEqual(live, boot.vars);
		for (const name of ["--font-ui", "--font-prose", "--font-title", "--lh-heading-weight"]) assert.ok(name in boot.vars, name);
		assert.equal(boot.vars["--lh-heading-weight"], "600");
	});
});

describe("first paint carries the personal appearance vars", () => {
	it("boot vars include prose size, ligatures and transcript width from the record", async () => {
		assert.equal((await put("appearance", { proseFontSize: 20, codeLigatures: true, transcriptMaxWidth: 64 } satisfies AppearanceSettings)).status, 200);
		const { vars } = readThemeBoot();
		assert.equal(vars["--lh-prose-size"], "20px");
		assert.equal(vars["--lh-code-ligatures"], "normal");
		assert.equal(vars["--lh-transcript-max"], "64rem");
	});
});

describe("a border colour survives export and import", () => {
	/** Pick `body` in the real Import JSON card; every section write the
	 *  component asks for goes through the settings route. */
	async function importThroughSettings(body: unknown): Promise<void> {
		const { window: win, document: doc } = parseHTML("<html><body><div id='root'></div></body></html>");
		Object.assign(globalThis, { window: win, document: doc, HTMLElement: win.HTMLElement, Element: win.Element, IS_REACT_ACT_ENVIRONMENT: true });
		const { createRoot } = await import("react-dom/client");
		const originalFetch = globalThis.fetch;
		const writes: Promise<Response>[] = [];
		let posted!: () => void;
		const done = new Promise<void>((resolve) => { posted = resolve; });
		globalThis.fetch = async (url, init) => {
			if (String(url) !== "/api/themes" || init?.method !== "POST") return Response.json({ themes: await list() });
			const res = await postTheme(new Request("http://x/api/themes", init));
			posted();
			return res;
		};
		const root = createRoot(doc.getElementById("root")!);
		try {
			const { appearance, theme } = readThemeBoot();
			await act(async () => root.render(
				<InteractionLayersProvider>
					<AppearanceProvider initialAppearance={appearance} initialTheme={theme}>
						<AppearanceSection appearance={appearance} onSectionChange={(next) => { writes.push(put("appearance", next)); return true; }} />
					</AppearanceProvider>
				</InteractionLayersProvider>,
			));
			const input = doc.querySelector('[data-testid="theme-import-file"]')!;
			Object.defineProperty(input, "files", { configurable: true, value: [new File([JSON.stringify(body)], "theme.json")] });
			await act(async () => {
				input.dispatchEvent(new win.Event("change", { bubbles: true }));
				await done;
				await new Promise((resolve) => setImmediate(resolve));
			});
			for (const res of await Promise.all(writes)) assert.equal(res.status, 200);
		} finally {
			await act(async () => root.unmount());
			globalThis.fetch = originalFetch;
		}
	}
	const exportNow = () => {
		const { id: _id, builtin: _builtin, ...file } = readThemeBoot().theme;
		return file;
	};
	const borderVar = () => {
		const { theme, vars } = readThemeBoot();
		assert.equal(theme.mode, "dark");
		return vars["--border"];
	};
	const importAndPick = async (body: unknown): Promise<Theme> => {
		await importThroughSettings(body);
		const imported = (await list()).find((t) => !t.builtin)!;
		assert.equal((await put("appearance", { theme: imported.id })).status, 200);
		return imported;
	};

	it("with an edited border, the export carries its hex and the imported theme paints it", async () => {
		assert.equal((await patch("catppuccin-mocha", { colors: { border: "#ff0000" } })).status, 201);
		const exported = exportNow();
		assert.equal(exported.colors.border, "#ff0000");

		writeSettingsRecord({ version: 1, appearance: { theme: "catppuccin-mocha" } });
		const imported = await importAndPick(exported);
		assert.equal(imported.colors.border, "#ff0000");
		assert.equal(borderVar(), "#ff0000");
	});

	it("a format-1 file flagged borderOverride imports with that hex as its line color", async () => {
		writeSettingsRecord({ version: 1, appearance: { theme: "catppuccin-mocha" } });
		const imported = await importAndPick({ ...ayu, borderOverride: true });
		assert.equal(imported.colors.border, ayu.colors.border);
		assert.equal(borderVar(), ayu.colors.border);
	});

	it("importing keeps the active theme and its edited border", async () => {
		assert.equal((await patch("catppuccin-mocha", { colors: { border: "#00ff00" } })).status, 201);
		const activeId = active();
		await importThroughSettings({ ...ayu, borderOverride: true });
		assert.equal(active(), activeId);
		assert.equal(borderVar(), "#00ff00");
	});

	it("without one, the imported theme keeps the 12% lines", async () => {
		await put("appearance", { theme: "catppuccin-mocha" });
		const exported = exportNow();
		assert.equal(exported.colors.border, "auto");

		await importAndPick(exported);
		assert.equal(borderVar(), "color-mix(in oklab, var(--foreground) 12%, transparent)");
	});
});


describe("PATCH /api/themes/[id] edits a theme, copying presets first", () => {
	it("a builtin edit saves a '(custom)' copy, selects it, and leaves the preset alone", async () => {
		const res = await patch("catppuccin-mocha", { colors: { accent: "#123456" } });
		assert.equal(res.status, 201);
		const { theme, created } = (await res.json()) as { theme: Theme; created: boolean };
		assert.equal(created, true);
		assert.equal(theme.name, "Catppuccin Mocha (custom)");
		assert.equal(theme.basedOn, "catppuccin-mocha");
		assert.equal(theme.colors.accent, "#123456");
		assert.equal(active(), theme.id);
		assert.deepEqual(themeStore.readTheme(theme.id)!.colors, theme.colors);
		assert.deepEqual((await list()).find((t) => t.id === "catppuccin-mocha"), mocha);
	});

	it("with no settings file, a builtin edit creates the record at the current settings version", async () => {
		fs.rmSync(SETTINGS_FILE, { force: true });
		assert.equal((await patch("catppuccin-mocha", { headingWeight: 600 })).status, 201);
		assert.equal((JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf8")) as { version: number }).version, 2);
	});

	it("a second builtin patch makes another copy with a numbered name and id", async () => {
		const first = ((await (await patch("catppuccin-mocha", { headingWeight: 600 })).json()) as { theme: Theme }).theme;
		const second = ((await (await patch("catppuccin-mocha", { headingWeight: 700 })).json()) as { theme: Theme }).theme;
		assert.notEqual(first.id, second.id);
		assert.equal(second.name, "Catppuccin Mocha (custom) 2");
		assert.equal(active(), second.id);
	});

	const LONG_NAME = `Long ${"n".repeat(76)}`;
	/** An 81-char name and a 201-char font, written straight to disk as "long". */
	const writeOverCapTheme = () => {
		const mocha = BUILTIN_THEMES.find((t) => t.id === "catppuccin-mocha")!;
		const { id: _id, builtin: _builtin, ...file } = mocha;
		fs.mkdirSync(THEMES_DIR, { recursive: true });
		fs.writeFileSync(path.join(THEMES_DIR, "long.json"), JSON.stringify({ ...file, name: LONG_NAME, fonts: { ui: "f".repeat(201), reading: null } }));
	};

	it("length caps guard writes only: an over-long file already on disk loads, an 81-char rename is 400", async () => {
		writeOverCapTheme();
		const loaded = (await list()).find((t) => t.id === "long");
		assert.equal(loaded?.name, LONG_NAME);
		assert.equal(loaded?.fonts.ui, "f".repeat(201));
		const res = await patch("long", { name: `${LONG_NAME}x` });
		assert.equal(res.status, 400);
		assert.equal(themeStore.readTheme("long")!.name, LONG_NAME);
	});

	it("an edit that leaves an over-long name and font on disk alone is 200 and keeps them", async () => {
		writeOverCapTheme();
		const res = await patch("long", { colors: { background: "#000000" } });
		assert.equal(res.status, 200);
		const saved = themeStore.readTheme("long")!;
		assert.equal(saved.colors.background, "#000000");
		assert.equal(saved.name.length, 81);
		assert.equal(saved.fonts.ui?.length, 201);
	});

	it("an edit that sets a 201-char font is 400 and writes nothing", async () => {
		writeOverCapTheme();
		const res = await patch("long", { fonts: { ui: "g".repeat(201) } });
		assert.equal(res.status, 400);
		assert.equal(themeStore.readTheme("long")!.fonts.ui?.length, 201);
	});

	it("a rename to a taken name (any case or padding, builtin or custom) is 400 and writes nothing", async () => {
		const mine = (await (await post(ayu)).json()) as { theme: Theme };
		const other = ((await (await patch("catppuccin-mocha", { colors: { accent: "#123456" } })).json()) as { theme: Theme }).theme;
		const before = fs.readFileSync(path.join(THEMES_DIR, "my-ayu.json"), "utf-8");
		for (const name of [other.name.toUpperCase(), `  ${other.name}  `, "Default", "catppuccin latte"]) {
			const res = await patch(mine.theme.id, { name });
			assert.equal(res.status, 400, name);
			assert.match(((await res.json()) as { error: string }).error, /already exists/);
		}
		assert.equal(fs.readFileSync(path.join(THEMES_DIR, "my-ayu.json"), "utf-8"), before);
		assert.equal(active(), other.id);
	});

	it("keeping a custom's own name (in another case) is not a collision", async () => {
		const { theme } = (await (await post(ayu)).json()) as { theme: Theme };
		assert.equal((await patch(theme.id, { name: "MY AYU" })).status, 200);
	});

	it("a custom theme is edited in place; rename keeps the id; mode and fonts apply", async () => {
		const { theme } = (await (await patch("catppuccin-mocha", { sessionNameSerif: false })).json()) as { theme: Theme };
		const res = await patch(theme.id, { name: "Night", mode: "light", fonts: { reading: "Georgia" }, colors: { border: "#101010" } });
		assert.equal(res.status, 200);
		const body = (await res.json()) as { theme: Theme; created: boolean };
		assert.equal(body.created, false);
		assert.equal(body.theme.id, theme.id);
		const stored = themeStore.readTheme(theme.id)!;
		assert.deepEqual([stored.name, stored.mode, stored.fonts.reading, stored.colors.border, stored.sessionNameSerif], ["Night", "light", "Georgia", "#101010", false]);
		assert.equal((await list()).filter((t) => !t.builtin).length, 1);
	});

	it("reset restores fields from basedOn; null font stays a font value", async () => {
		const { theme } = (await (await patch("catppuccin-mocha", { colors: { accent: "#123456", border: "#101010" }, headingWeight: 100 })).json()) as { theme: Theme };
		const res = await patch(theme.id, { reset: ["colors.accent", "colors.border", "headingWeight"], fonts: { ui: null } });
		assert.equal(res.status, 200);
		const stored = themeStore.readTheme(theme.id)!;
		assert.equal(stored.colors.accent, mocha.colors.accent);
		assert.equal(stored.colors.border, mocha.colors.border);
		assert.equal(stored.headingWeight, mocha.headingWeight);
		assert.equal(stored.fonts.ui, null);
	});

	it("reset without basedOn, set-and-reset, bad hex and unknown keys are 400 and write nothing", async () => {
		await post(ayu);
		const before = fs.readFileSync(path.join(THEMES_DIR, "my-ayu.json"), "utf-8");
		for (const body of [
			{ reset: ["colors.accent"] },
			{ colors: { accent: "#123456" }, reset: ["colors.accent"] },
			{ colors: { accent: "red" } },
			{ colors: { nope: "#123456" } },
			{ headingWeight: 5 },
			{ extra: 1 },
		]) assert.equal((await patch("my-ayu", body)).status, 400, JSON.stringify(body));
		assert.equal(fs.readFileSync(path.join(THEMES_DIR, "my-ayu.json"), "utf-8"), before);
		const files = fs.readdirSync(THEMES_DIR).length;
		assert.equal((await patch("catppuccin-mocha", { colors: { accent: "nope" } })).status, 400);
		assert.equal(fs.readdirSync(THEMES_DIR).length, files);
		assert.equal(active(), undefined);
		assert.equal((await patch("nope", { name: "x" })).status, 404);
	});

	it("a pending migration copy is persisted, with the v2 record, when patched", async () => {
		fs.writeFileSync(SETTINGS_FILE, JSON.stringify({ version: 1, appearance: { background: "#101010" } }));
		fs.rmSync(THEMES_DIR, { recursive: true, force: true });
		fs.writeFileSync(THEMES_DIR, "not a directory");
		assert.equal(readSettingsRecord()!.appearance!.theme, "default-custom");
		fs.rmSync(THEMES_DIR);
		const res = await patch("default-custom", { colors: { accent: "#123456" } });
		assert.equal(res.status, 200);
		const stored = themeStore.readTheme("default-custom")!;
		assert.equal(stored.colors.background, "#101010");
		assert.equal(stored.colors.accent, "#123456");
		assert.ok(fs.existsSync(path.join(THEMES_DIR, "default-custom.json")));
		const raw = JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf-8")) as { version: number; appearance: { theme: string; background?: string } };
		assert.equal(raw.version, 2);
		assert.equal(raw.appearance.theme, "default-custom");
		assert.equal(raw.appearance.background, undefined);
	});
});

describe("deleting the active theme and importing", () => {
	it("deleting the active copy selects its basedOn preset", async () => {
		const { theme } = (await (await patch("catppuccin-mocha", { headingWeight: 600 })).json()) as { theme: Theme };
		const res = await del(theme.id);
		assert.equal(res.status, 200);
		assert.equal(((await res.json()) as { active: string }).active, "catppuccin-mocha");
		assert.equal(active(), "catppuccin-mocha");
	});

	it("deleting an active theme without basedOn selects default; a non-active delete leaves the selection", async () => {
		await post(ayu);
		await put("appearance", { theme: "my-ayu" });
		await del("my-ayu");
		assert.equal(active(), "default");
		await post(ayu);
		await put("appearance", { theme: "catppuccin-latte" });
		await del("my-ayu");
		assert.equal(active(), "catppuccin-latte");
	});

	it("importing never changes the active theme", async () => {
		await put("appearance", { theme: "catppuccin-latte" });
		assert.equal((await post(ayu)).status, 201);
		assert.equal(active(), "catppuccin-latte");
	});
});
