import { describe, it } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { dictionaries, en, ru, formatDate, formatNumber, plural, translate, translateKey } from "@/src/i18n";
import { FACTORY_SETTINGS, sanitizeUserSettings } from "@/src/core/settings";
import { useI18n } from "@/components/i18n-provider";

function placeholders(text: string): string[] {
	return [...new Set([...text.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((match) => match[1]!))].sort();
}

describe("i18n", () => {
	it("translates the shared dictionary and falls back to English", () => {
		assert.equal(translate("ru", "settings.title"), "Настройки");
		assert.equal(translateKey("ru", "missing.plugin.label"), "missing.plugin.label");
		assert.equal(translate("en", "settings.title"), "Settings");
		assert.equal(translate("en", "probe.retried", { error: "Retry `$x$` and **literal**" }), "The prober retried: Retry `$x$` and **literal**");
	});

	it("maintains complete key and placeholder parity across en and ru", () => {
		const enKeys = Object.keys(en).sort();
		const ruKeys = Object.keys(ru).sort();
		assert.deepEqual(ruKeys, enKeys);
		assert.equal(Object.keys(dictionaries.en).length, enKeys.length);
		assert.equal(Object.keys(dictionaries.ru).length, enKeys.length);
		for (const key of enKeys as (keyof typeof en)[]) {
			const enValue = en[key];
			const ruValue = ru[key];
			assert.equal(typeof ruValue, "string", `missing Russian string for ${key}`);
			assert.ok(ruValue.trim().length > 0, `empty Russian string for ${key}`);
			assert.deepEqual(
				placeholders(ruValue),
				placeholders(enValue),
				`placeholder mismatch for ${key}: en=${JSON.stringify(enValue)} ru=${JSON.stringify(ruValue)}`,
			);
		}
	});

	it("formats locale-sensitive values and Russian plural categories", () => {
		assert.equal(formatNumber(1234.5, "ru"), "1\u00a0234,5");
		assert.match(formatDate("2026-01-02T00:00:00Z", "ru", { timeZone: "UTC" }), /02/);
		const forms = { one: "урок", few: "урока", many: "уроков", other: "урока" };
		assert.equal(plural("ru", 1, forms), "урок");
		assert.equal(plural("ru", 2, forms), "урока");
		assert.equal(plural("ru", 5, forms), "уроков");
		assert.equal(plural("ru", 21, forms), "урок");
	});

	it("provides a safe English fallback when useI18n is called outside I18nProvider", () => {
		function Probe() {
			const { locale, learningLanguage, t } = useI18n();
			return React.createElement("span", null, `${locale}:${learningLanguage}:${t("settings.title")}`);
		}
		assert.equal(renderToStaticMarkup(React.createElement(Probe)), "<span>en:en:Settings</span>");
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
