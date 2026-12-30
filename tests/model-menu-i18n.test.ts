/** Model-menu i18n drift guards (i18n wave, model-menu increment). THE
 *  guarantees:
 *   1. the three EN mirrors (MODEL_MENU_EN / MODEL_PICKER_EN /
 *      PLUGIN_MODEL_PICKER_EN) stay byte-identical to messages/en.json at
 *      the same catalog key — INCLUDING the keys they BORROW from other
 *      blocks (settings.keyboard.actions.open-model-picker,
 *      settings.agent.noModelsFooter, settings.agent.refresh*), because a
 *      mirror must pin everything its file renders wherever the keys live;
 *   2. every catalog key each file renders through t()/translate() has a
 *      mirror entry AND a catalog value (no render-site key drifts
 *      silently out of its mirror);
 *   3. REFRESH_MESSAGE_KEYS maps every refresh state to a mirrored
 *      settings.agent.refresh* key — the shared single definition the
 *      model menu and the Agent settings row both render through;
 *   4. priceLabel's default path (translateEn) stays byte-identical to the
 *      EN catalog — the pinned "Unpriced" form;
 *   5. the interpolated keys render their {params} identically in EN and
 *      RU (the {model}/{status}/{label}/{query} contracts). */
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { translateIn } from "../src/core/i18n.ts";
import en from "../messages/en.json";
import ru from "../messages/ru.json";
import { MODEL_MENU_EN, priceLabel } from "../components/settings/model-menu.tsx";
import { MODEL_PICKER_EN } from "../components/model-picker.tsx";
import { PLUGIN_MODEL_PICKER_EN } from "../components/plugin-model-picker.tsx";
import { REFRESH_MESSAGE_KEYS } from "../components/model-catalog.ts";

const MIRRORS: Array<[string, Record<string, string>]> = [
	["MODEL_MENU_EN", MODEL_MENU_EN],
	["MODEL_PICKER_EN", MODEL_PICKER_EN],
	["PLUGIN_MODEL_PICKER_EN", PLUGIN_MODEL_PICKER_EN],
];

test("every EN mirror entry stays byte-identical to messages/en.json", () => {
	for (const [name, mirror] of MIRRORS) {
		for (const [key, text] of Object.entries(mirror)) {
			assert.equal(text, translateIn(en, key), `${name}: ${key} drifted`);
		}
	}
});

test("every rendered catalog key has a mirror entry and a catalog value", () => {
	// All three render seams: the component t() and the pure translate()
	// param (priceLabel). The regex must not match unrelated identifiers.
	const files: Array<[string, string, Record<string, string>]> = [
		["components/settings/model-menu.tsx", fs.readFileSync("components/settings/model-menu.tsx", "utf8"), MODEL_MENU_EN],
		["components/model-picker.tsx", fs.readFileSync("components/model-picker.tsx", "utf8"), MODEL_PICKER_EN],
		["components/plugin-model-picker.tsx", fs.readFileSync("components/plugin-model-picker.tsx", "utf8"), PLUGIN_MODEL_PICKER_EN],
	];
	for (const [file, src, mirror] of files) {
		const rendered = [...src.matchAll(/(?:\bt|translate)\("([A-Za-z0-9.]+)"/g)].map((m) => m[1]!);
		assert(rendered.length > 0, `${file}: no render-site keys found — the regex is stale`);
		for (const key of new Set(rendered)) {
			assert.equal(typeof mirror[key], "string", `${file}: ${key} is rendered but has no mirror entry`);
			assert.equal(typeof translateIn(en, key), "string", `${file}: ${key} is rendered but missing from en.json`);
		}
	}
});

test("REFRESH_MESSAGE_KEYS maps every refresh state to a mirrored catalog key", () => {
	for (const state of ["pending", "updated", "unchanged", "no-providers", "failed"] as const) {
		const key = REFRESH_MESSAGE_KEYS[state];
		assert.equal(typeof MODEL_MENU_EN[key], "string", `REFRESH_MESSAGE_KEYS.${state} → ${key} has no mirror entry`);
		assert.equal(typeof translateIn(en, key), "string", `REFRESH_MESSAGE_KEYS.${state} → ${key} is missing from en.json`);
	}
});

test("priceLabel's default path stays byte-identical to the EN catalog", () => {
	assert.equal(priceLabel(null), translateIn(en, "modelMenu.unpriced"));
	assert.equal(priceLabel(null), "Unpriced");
	// The priced form is untouched by the i18n seam: $in/$out, two decimals.
	assert.equal(priceLabel({ input: 1, output: 3, cacheRead: 0, cacheWrite: 0 }), "$1.00/$3.00");
});

test("the interpolated keys render their {params} identically in EN and RU", () => {
	assert.equal(translateIn(en, "modelPicker.noThinkingLevels", { model: "glm-5.3" }), "glm-5.3 has no thinking levels.");
	assert.equal(translateIn(ru, "modelPicker.noThinkingLevels", { model: "glm-5.3" }), "У модели glm-5.3 нет уровней размышления.");
	assert.equal(translateIn(en, "modelPicker.settingsRejected", { status: 422 }), "settings rejected (422)");
	assert.equal(translateIn(ru, "modelPicker.settingsRejected", { status: 422 }), "Сервер отклонил настройки (422)");
	assert.equal(translateIn(en, "modelMenu.subscriptionRow", { label: "Claude Pro" }), "Claude Pro (subscription)");
	assert.equal(translateIn(ru, "modelMenu.subscriptionRow", { label: "Claude Pro" }), "Claude Pro (по подписке)");
	assert.equal(translateIn(en, "modelMenu.useCustom", { query: "Comic Neue" }), "Use “Comic Neue”");
	assert.equal(translateIn(ru, "modelMenu.useCustom", { query: "Comic Neue" }), "Использовать «Comic Neue»");
});