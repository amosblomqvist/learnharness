/**
 * Settings v1 → v2 (theme wave, phase 2): the appearance look overrides
 * fold into a "<Active> (custom)" theme, over the real disk adapters and
 * the real render pipeline. Owns its temp LH_DATA_DIR (set before any
 * config-loading import).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-theme-migration-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { SETTINGS_FILE, THEMES_DIR } = await import("../config.ts");
const { readSettings, writeSettings } = await import("../src/store/settings.ts");
const { themeStore, setPendingMigrationTheme } = await import("../src/store/themes.ts");
const {
	BUILTIN_THEMES, CURRENT_SETTINGS_VERSION, migrateAppearanceV1, resolveTheme, sanitizeUserSettings,
	parseHex, resolveStyle, styledThemeVars,
} = await import("../src/core/index.ts");
const { appearanceVars, resolveAppearance } = await import("../components/settings/appearance.tsx");
const { PUT: putSection } = await import("../app/api/settings/[section]/route.ts");
type AppearanceSettings = import("../src/core/index.ts").AppearanceSettings;
type Theme = import("../src/core/index.ts").Theme;

after(() => fs.rmSync(TMP_DATA, { recursive: true, force: true }));
beforeEach(() => {
	fs.rmSync(THEMES_DIR, { recursive: true, force: true });
	fs.rmSync(SETTINGS_FILE, { force: true });
	setPendingMigrationTheme(null);
});

const gruvbox = BUILTIN_THEMES.find((t) => t.id === "gruvbox-dark")!;
const writeRaw = (record: unknown) => fs.writeFileSync(SETTINGS_FILE, JSON.stringify(record));
const disk = () => JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf-8")) as { version: number; appearance?: Record<string, unknown> };
/** A normal save: what every writer does with the record it read. */
const save = () => writeSettings(readSettings()!);
const themeFiles = () => (fs.existsSync(THEMES_DIR) ? fs.readdirSync(THEMES_DIR).sort() : []);

/** What the app puts on <html> for a theme and the personal settings:
 *  first paint and the provider's live vars. */
function look(theme: Theme, appearance: AppearanceSettings | undefined) {
	return {
		style: resolveStyle(theme.style).id,
		firstPaint: styledThemeVars(theme),
		live: appearanceVars(resolveAppearance(appearance), theme),
	};
}
/** The same, with the theme resolved the way the app resolves it from a record. */
const rendered = (appearance: AppearanceSettings | undefined) =>
	look(resolveTheme(appearance?.theme, themeStore.listThemes()), appearance);

/** The look the v1 record below rendered, spelled out as a theme: the
 *  oracle every migrated copy must reproduce. */
const LEGACY_THEME: Theme = {
	...gruvbox,
	colors: {
		...gruvbox.colors, background: parseHex("#101010"), border: parseHex("#333333"), warning: parseHex("#abcdef"),
		bold: parseHex("#ff0000"), italic: parseHex("#00ff00"),
	},
	fonts: { ui: null, reading: "Iowan Old Style" }, headingWeight: 600, sessionNameSerif: false,
};
const LEGACY_PERSONAL: AppearanceSettings = { proseFontSize: 18, codeLigatures: true };

const LEGACY = {
	theme: "gruvbox-dark",
	background: "#101010",
	colors: { border: "#333333", warning: "#abcdef", text: null, accent: "not-a-hex" },
	mdRendering: { boldColor: "#ff0000", italicColor: "#00ff00", headingWeight: 600 },
	fontFamily: "Iowan Old Style",
	sessionNameSerif: false,
	proseFontSize: 18,
	codeLigatures: true,
};

describe("settings v1 → v2", () => {
	it("a read never writes: the v2 view and its copy are served from memory", () => {
		const record = { version: 1, appearance: LEGACY };
		const was = look(LEGACY_THEME, LEGACY_PERSONAL);
		writeRaw(record);
		const original = fs.readFileSync(SETTINGS_FILE, "utf-8");
		const settings = readSettings()!;
		assert.equal(settings.version, CURRENT_SETTINGS_VERSION);
		assert.deepEqual(settings.appearance, { theme: "gruvbox-dark-custom", proseFontSize: 18, codeLigatures: true });
		readSettings();
		assert.equal(fs.readFileSync(SETTINGS_FILE, "utf-8"), original, "reading writes nothing");
		assert.deepEqual(themeFiles(), []);
		assert.ok(themeStore.listThemes().some((t) => t.id === "gruvbox-dark-custom"), "the catalog lists the copy");
		assert.deepEqual(rendered(settings.appearance), was, "the in-memory copy renders the same look");
	});

	it("a record without look overrides reads as v2; the first save stamps it, no theme", () => {
		const record = { version: 1, appearance: { theme: "gruvbox-dark", proseFontSize: 18, background: null, colors: {}, sessionNameSerif: true }, extra: { kept: 1 } };
		writeRaw(record);
		const settings = readSettings()!;
		assert.equal(settings.version, CURRENT_SETTINGS_VERSION);
		assert.deepEqual(settings.appearance, { theme: "gruvbox-dark", proseFontSize: 18 });
		assert.deepEqual(disk(), record, "reading writes nothing");
		save();
		assert.deepEqual(disk(), { version: 2, appearance: { theme: "gruvbox-dark", proseFontSize: 18 }, extra: { kept: 1 } });
		assert.deepEqual(themeFiles(), []);
	});

	it("the first save writes the copy named after the preset, then the v2 record; the screen is identical", () => {
		const record = { version: 1, appearance: LEGACY };
		const was = look(LEGACY_THEME, LEGACY_PERSONAL);
		writeRaw(record);
		save();
		assert.equal(disk().version, 2);
		assert.deepEqual(disk().appearance, { theme: "gruvbox-dark-custom", proseFontSize: 18, codeLigatures: true });
		assert.deepEqual(themeFiles(), ["gruvbox-dark-custom.json"]);
		const copy = themeStore.readTheme("gruvbox-dark-custom")!;
		assert.equal(copy.name, "Gruvbox Dark (custom)");
		assert.equal(copy.basedOn, "gruvbox-dark");
		assert.deepEqual(copy.colors, {
			...gruvbox.colors, background: "#101010", border: "#333333", warning: "#abcdef", bold: "#ff0000", italic: "#00ff00",
		});
		assert.deepEqual({ fonts: copy.fonts, headingWeight: copy.headingWeight, sessionNameSerif: copy.sessionNameSerif },
			{ fonts: { ui: null, reading: "Iowan Old Style" }, headingWeight: 600, sessionNameSerif: false });
		assert.deepEqual(rendered(readSettings()!.appearance), was);
	});

	it("migrating twice is a no-op: same files, no second theme", () => {
		writeRaw({ version: 1, appearance: LEGACY });
		save();
		const once = { settings: fs.readFileSync(SETTINGS_FILE, "utf-8"), theme: fs.readFileSync(path.join(THEMES_DIR, "gruvbox-dark-custom.json"), "utf-8") };
		save();
		assert.deepEqual(themeFiles(), ["gruvbox-dark-custom.json"]);
		assert.equal(fs.readFileSync(SETTINGS_FILE, "utf-8"), once.settings);
		assert.equal(fs.readFileSync(path.join(THEMES_DIR, "gruvbox-dark-custom.json"), "utf-8"), once.theme);
		assert.equal(readSettings()!.appearance!.theme, "gruvbox-dark-custom");
	});

	it("a crash between the theme write and the record write reuses the identical file", () => {
		const { copy } = migrateAppearanceV1(LEGACY, gruvbox, []);
		themeStore.writeTheme(copy!.id, copy!.theme);
		writeRaw({ version: 1, appearance: LEGACY }); // the record never reached v2
		assert.equal(readSettings()!.appearance!.theme, "gruvbox-dark-custom");
		save();
		assert.equal(disk().version, 2);
		assert.equal(disk().appearance!.theme, "gruvbox-dark-custom");
		assert.deepEqual(themeFiles(), ["gruvbox-dark-custom.json"]);
	});

	it("a different theme already holding the id pushes the copy to the next suffix", () => {
		themeStore.writeTheme("gruvbox-dark-custom", { ...gruvbox, name: "Gruvbox Dark (custom)", basedOn: null });
		const record = { version: 1, appearance: LEGACY };
		const was = look(LEGACY_THEME, LEGACY_PERSONAL);
		writeRaw(record);
		save();
		const settings = readSettings()!;
		assert.equal(settings.appearance!.theme, "gruvbox-dark-custom-2");
		assert.equal(themeStore.readTheme("gruvbox-dark-custom-2")!.name, "Gruvbox Dark (custom) 2");
		assert.deepEqual(themeFiles(), ["gruvbox-dark-custom-2.json", "gruvbox-dark-custom.json"]);
		assert.deepEqual(rendered(settings.appearance), was);
	});

	it("an existing copy of the same lineage is kept; the incoming overrides are dropped", () => {
		const { copy } = migrateAppearanceV1({ ...LEGACY, colors: { warning: "#111111" } }, gruvbox, []);
		themeStore.writeTheme(copy!.id, copy!.theme);
		const file = path.join(THEMES_DIR, "gruvbox-dark-custom.json");
		const before = fs.readFileSync(file, "utf-8");
		writeRaw({ version: 1, appearance: LEGACY });
		assert.equal(readSettings()!.appearance!.theme, "gruvbox-dark-custom");
		save();
		assert.equal(disk().appearance!.theme, "gruvbox-dark-custom");
		assert.equal(fs.readFileSync(file, "utf-8"), before);
		assert.deepEqual(themeFiles(), ["gruvbox-dark-custom.json"]);
	});

	it("deleting a copy that exists only in memory removes it for good", async () => {
		const { removeTheme } = await import("../src/server/theme-edit.ts");
		writeRaw({ version: 1, appearance: LEGACY });
		readSettings();
		const result = removeTheme("gruvbox-dark-custom");
		assert.equal(result.status, 200);
		assert.deepEqual(themeFiles(), []);
		assert.ok(!themeStore.listThemes().some((t) => t.id === "gruvbox-dark-custom"));
		assert.equal(readSettings()!.appearance!.theme, "gruvbox-dark");
		assert.equal(disk().version, 2);
		assert.equal(disk().appearance!.theme, "gruvbox-dark");
	});

	it("a save selecting another theme does not write the pending copy", () => {
		writeRaw({ version: 1, appearance: LEGACY });
		const settings = readSettings()!;
		writeSettings({ ...settings, appearance: { ...settings.appearance, theme: "default" } });
		assert.deepEqual(themeFiles(), []);
		assert.equal(disk().version, 2);
		assert.equal(disk().appearance!.theme, "default");
		assert.ok(!themeStore.listThemes().some((t) => t.id === "gruvbox-dark-custom"));
	});

	it("a custom active theme is copied, keeping its basedOn for Reset", () => {
		const mine: Theme = { ...gruvbox, id: "my-gruvbox", builtin: false, name: "My Gruvbox", basedOn: "gruvbox-dark" };
		themeStore.writeTheme(mine.id, mine);
		const record = { version: 1, appearance: { theme: "my-gruvbox", colors: { accent: "#123456" } } };
		const was = look({ ...mine, colors: { ...mine.colors, accent: parseHex("#123456") } }, undefined);
		writeRaw(record);
		save();
		const settings = readSettings()!;
		assert.equal(settings.appearance!.theme, "my-gruvbox-custom");
		const copy = themeStore.readTheme("my-gruvbox-custom")!;
		assert.equal(copy.name, "My Gruvbox (custom)");
		assert.equal(copy.basedOn, "gruvbox-dark");
		assert.deepEqual(themeStore.readTheme("my-gruvbox")!.colors, mine.colors, "the original is untouched");
		assert.deepEqual(rendered(settings.appearance), was);
	});

	it("a save whose theme write fails keeps the v1 look on disk; a later save migrates", async () => {
		fs.writeFileSync(THEMES_DIR, "not a directory");
		writeRaw({ version: 1, appearance: LEGACY });
		const view = readSettings()!.appearance!;
		const res = await putSection(
			new Request("http://x/api/settings/appearance", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...view, proseFontSize: 20 }) }),
			{ params: Promise.resolve({ section: "appearance" }) },
		);
		assert.equal(res.status, 200);
		const saved = disk();
		assert.equal(saved.version, 1);
		assert.equal(saved.appearance!.theme, "gruvbox-dark");
		for (const key of ["style", "background", "colors", "fontFamily", "sessionNameSerif", "mdRendering"] as const) {
			assert.deepEqual(saved.appearance![key], (LEGACY as Record<string, unknown>)[key], `${key} stays on disk verbatim`);
		}
		assert.equal(saved.appearance!.proseFontSize, 20);
		const was = look(LEGACY_THEME, { proseFontSize: 20, codeLigatures: true });
		assert.deepEqual(rendered(readSettings()!.appearance), was, "still the same look from memory");

		fs.rmSync(THEMES_DIR);
		save();
		assert.equal(disk().version, 2);
		assert.deepEqual(themeFiles(), ["gruvbox-dark-custom.json"]);
		const migrated = readSettings()!;
		assert.deepEqual(migrated.appearance, { theme: "gruvbox-dark-custom", proseFontSize: 20, codeLigatures: true });
		assert.deepEqual(rendered(migrated.appearance), was);
	});

	it("a v2 record is never migrated again: stray look keys are not read", () => {
		writeRaw({ version: 2, appearance: { theme: "default", background: "#101010" } });
		assert.deepEqual(readSettings()!.appearance, { theme: "default" });
		assert.deepEqual(rendered(readSettings()!.appearance), look(resolveTheme("default"), { theme: "default" }));
		save();
		assert.deepEqual(themeFiles(), []);
	});
});
