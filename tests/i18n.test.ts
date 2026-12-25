import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { formatDate, formatNumber, plural, translate, translateKey } from "@/src/i18n";
import { FACTORY_SETTINGS, sanitizeUserSettings } from "@/src/core/settings";

describe("i18n", () => {
	it("translates the shared dictionary and falls back to English", () => {
		assert.equal(translate("ru", "settings.title"), "Настройки");
		assert.equal(translateKey("ru", "missing.plugin.label"), "missing.plugin.label");
		assert.equal(translate("en", "settings.title"), "Settings");
	});

	it("formats locale-sensitive values and plural categories", () => {
		assert.equal(formatNumber(1234.5, "ru"), "1 234,5");
		assert.match(formatDate("2026-01-02T00:00:00Z", "ru", { timeZone: "UTC" }), /02/);
		assert.equal(plural("ru", 2, { one: "урок", few: "урока", many: "уроков", other: "урока" }), "урока");
	});

	it("keeps old settings valid and defaults new fields to English", () => {
		const old = sanitizeUserSettings({ general: { autoUpdate: false } });
		assert.ok(old);
		assert.equal(old.general?.autoUpdate, false);
		assert.equal(FACTORY_SETTINGS.general.locale, "en");
		assert.equal(FACTORY_SETTINGS.general.learningLanguage, "en");
		const invalid = sanitizeUserSettings({ general: { locale: "de", learningLanguage: "de" } });
		assert.ok(invalid);
		assert.equal(invalid.general?.locale, undefined);
	});
});
