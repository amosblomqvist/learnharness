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
	BUILTIN_THEMES, CURRENT_SETTINGS_VERSION, migrateAppearanceV1, resolveTheme, sanitizeUserSettings, setRestoreBlocked,
	styledThemeVars, themeStyleId,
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
	setRestoreBlocked(false);
});

const gruvbox = BUILTIN_THEMES.find((t) => t.id === "gruvbox-dark")!;
const writeRaw = (record: unknown) => fs.writeFileSync(SETTINGS_FILE, JSON.stringify(record));
const disk = () => JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf-8")) as { version: number; appearance?: Record<string, unknown> };
const themeFiles = () => (fs.existsSync(THEMES_DIR) ? fs.readdirSync(THEMES_DIR).sort() : []);

/** Everything the app puts on <html> for a record: first paint and the
 *  provider's live vars, with the theme resolved the way they resolve it. */
function rendered(appearance: AppearanceSettings | undefined) {
	const theme = resolveTheme(appearance?.theme, themeStore.listThemes());
	return {
		style: themeStyleId(theme, appearance),
		firstPaint: styledThemeVars(theme, appearance),
		live: appearanceVars(resolveAppearance(appearance, theme), theme),
	};
}
/** The v1 look, rendered before any migration ran. */
const before = (record: unknown) => rendered(sanitizeUserSettings(record)!.appearance);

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
	it("a record without look overrides reads as version 2 without a write; the next save stamps it", () => {
		const record = { version: 1, appearance: { theme: "gruvbox-dark", proseFontSize: 18, background: null, colors: {}, sessionNameSerif: true }, extra: { kept: 1 } };
		writeRaw(record);
		const settings = readSettings()!;
		assert.equal(settings.version, CURRENT_SETTINGS_VERSION);
		assert.deepEqual(settings.appearance, { theme: "gruvbox-dark", proseFontSize: 18 });
		assert.deepEqual(disk(), record, "reading writes nothing");
		assert.deepEqual(themeFiles(), []);
		writeSettings(settings);
		assert.deepEqual(disk(), { version: 2, appearance: { theme: "gruvbox-dark", proseFontSize: 18 }, extra: { kept: 1 } });
	});

	it("overrides become a selected copy named after the preset, and the screen is identical", () => {
		const record = { version: 1, appearance: LEGACY };
		const was = before(record);
		writeRaw(record);
		const settings = readSettings()!;
		assert.deepEqual(settings.appearance, { theme: "gruvbox-dark-custom", proseFontSize: 18, codeLigatures: true });
		assert.equal(disk().version, 2);
		assert.deepEqual(themeFiles(), ["gruvbox-dark-custom.json"]);
		const copy = themeStore.readTheme("gruvbox-dark-custom")!;
		assert.equal(copy.name, "Gruvbox Dark (custom)");
		assert.equal(copy.basedOn, "gruvbox-dark");
		assert.deepEqual(copy.colors, {
			...gruvbox.colors, background: "#101010", border: "#333333", warning: "#abcdef", bold: "#ff0000", italic: "#00ff00",
		});
		assert.deepEqual({ fonts: copy.fonts, headingWeight: copy.headingWeight, sessionNameSerif: copy.sessionNameSerif },
			{ fonts: { ui: null, reading: "Iowan Old Style" }, headingWeight: 600, sessionNameSerif: false });
		assert.deepEqual(rendered(settings.appearance), was);
	});

	it("running again is a no-op: same file, same record, no second theme", () => {
		writeRaw({ version: 1, appearance: LEGACY });
		readSettings();
		const once = { settings: fs.readFileSync(SETTINGS_FILE, "utf-8"), theme: fs.readFileSync(path.join(THEMES_DIR, "gruvbox-dark-custom.json"), "utf-8") };
		const again = readSettings();
		assert.deepEqual(themeFiles(), ["gruvbox-dark-custom.json"]);
		assert.equal(fs.readFileSync(SETTINGS_FILE, "utf-8"), once.settings);
		assert.equal(fs.readFileSync(path.join(THEMES_DIR, "gruvbox-dark-custom.json"), "utf-8"), once.theme);
		assert.equal(again?.appearance?.theme, "gruvbox-dark-custom");
	});

	it("a crash between the theme write and the record write reuses the identical file", () => {
		const record = { version: 1, appearance: LEGACY };
		const { copy } = migrateAppearanceV1(LEGACY, gruvbox, []);
		themeStore.writeTheme(copy!.id, copy!.theme);
		writeRaw(record); // the record never reached v2
		assert.equal(readSettings()!.appearance!.theme, "gruvbox-dark-custom");
		assert.deepEqual(themeFiles(), ["gruvbox-dark-custom.json"]);
	});

	it("a different theme already holding the id pushes the copy to the next suffix", () => {
		themeStore.writeTheme("gruvbox-dark-custom", { ...gruvbox, name: "Gruvbox Dark (custom)", basedOn: null });
		const record = { version: 1, appearance: LEGACY };
		const was = before(record);
		writeRaw(record);
		const settings = readSettings()!;
		assert.equal(settings.appearance!.theme, "gruvbox-dark-custom-2");
		assert.equal(themeStore.readTheme("gruvbox-dark-custom-2")!.name, "Gruvbox Dark (custom) 2");
		assert.deepEqual(themeFiles(), ["gruvbox-dark-custom-2.json", "gruvbox-dark-custom.json"]);
		assert.deepEqual(rendered(settings.appearance), was);
	});

	it("a custom active theme is copied, keeping its basedOn for Reset", () => {
		const mine: Theme = { ...gruvbox, id: "my-gruvbox", builtin: false, name: "My Gruvbox", basedOn: "gruvbox-dark" };
		themeStore.writeTheme(mine.id, mine);
		const record = { version: 1, appearance: { theme: "my-gruvbox", colors: { accent: "#123456" } } };
		const was = before(record);
		writeRaw(record);
		const settings = readSettings()!;
		assert.equal(settings.appearance!.theme, "my-gruvbox-custom");
		const copy = themeStore.readTheme("my-gruvbox-custom")!;
		assert.equal(copy.name, "My Gruvbox (custom)");
		assert.equal(copy.basedOn, "gruvbox-dark");
		assert.deepEqual(themeStore.readTheme("my-gruvbox")!.colors, mine.colors, "the original is untouched");
		assert.deepEqual(rendered(settings.appearance), was);
	});

	it("an unwritable theme dir writes nothing, serves the migrated look from memory, and retries", () => {
		fs.writeFileSync(THEMES_DIR, "not a directory");
		const record = { version: 1, appearance: LEGACY };
		const was = before(record);
		writeRaw(record);
		const original = fs.readFileSync(SETTINGS_FILE, "utf-8");
		const settings = readSettings()!;
		assert.equal(settings.appearance!.theme, "gruvbox-dark-custom");
		assert.equal(fs.readFileSync(SETTINGS_FILE, "utf-8"), original, "legacy keys stay on disk");
		assert.deepEqual(rendered(settings.appearance), was, "the in-memory copy renders the same look");

		fs.rmSync(THEMES_DIR);
		const retried = readSettings()!;
		assert.equal(retried.appearance!.theme, "gruvbox-dark-custom");
		assert.equal(disk().version, 2);
		assert.deepEqual(themeFiles(), ["gruvbox-dark-custom.json"]);
		assert.deepEqual(rendered(retried.appearance), was);
	});

	it("an appearance save while the migration is pending keeps the legacy keys on disk", async () => {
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
		assert.equal(saved.appearance!.background, "#101010");
		assert.equal(saved.appearance!.proseFontSize, 20);

		fs.rmSync(THEMES_DIR);
		const migrated = readSettings()!;
		assert.deepEqual(migrated.appearance, { theme: "gruvbox-dark-custom", proseFontSize: 20, codeLigatures: true });
		assert.deepEqual(rendered(migrated.appearance), before({ version: 1, appearance: { ...LEGACY, proseFontSize: 20 } }));
	});

	it("a restore in progress blocks the writes; the next read after it migrates", () => {
		writeRaw({ version: 1, appearance: LEGACY });
		setRestoreBlocked(true);
		assert.equal(readSettings()!.appearance!.theme, "gruvbox-dark-custom");
		assert.equal(disk().version, 1);
		assert.deepEqual(themeFiles(), []);
		assert.equal(themeStore.listThemes().map((t) => t.id).includes("gruvbox-dark-custom"), true);
		setRestoreBlocked(false);
		readSettings();
		assert.equal(disk().version, 2);
		assert.deepEqual(themeFiles(), ["gruvbox-dark-custom.json"]);
	});

	it("a v2 record is never migrated again, even with look keys", () => {
		writeSettings({ version: 2, appearance: { theme: "default", background: "#101010" } });
		assert.deepEqual(readSettings()!.appearance, { theme: "default", background: "#101010" });
		assert.deepEqual(themeFiles(), []);
	});
});
