/** Setup-dialog i18n drift guards (i18n wave, setup-dialog increment).
 *  THE guarantees:
 *   1. every SETUP_DIALOG_EN mirror entry stays byte-identical to
 *      messages/en.json at the same catalog key;
 *   2. every setupDialog.* / reused settings.* key the component renders
 *      through t()/translate() has a catalog value in BOTH locales —
 *      including the dynamic SLOT_META labelKey/rosterKey references and
 *      the reused settings.agent.slots.* / settings.agent.catalogLoadError
 *      keys (the regexes must not be vacuous: they have to actually match
 *      the call sites);
 *   3. the punctuation keys survive the catalog round-trip byte-for-byte —
 *      the U+2026 ellipses of pickModel/loading/saving/noLevel, and the
 *      U+2014 em-dash of noModel;
 *   4. the {detail}/{status}/{slot} interpolation contracts render
 *      identically in EN and RU;
 *   5. translateEn()'s no-provider default (the SSR / no-provider test
 *      path) stays byte-identical to the mirror — the pinned
 *      setup-dialog-interaction.test.tsx renders without a provider, so
 *      the EN default path must not drift. */
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { translateIn } from "../src/core/i18n.ts";
import { translateEn } from "../components/i18n.ts";
import en from "../messages/en.json";
import ru from "../messages/ru.json";
import { SETUP_DIALOG_EN } from "../components/setup-dialog.tsx";

test("the component EN mirror stays byte-identical to messages/en.json", () => {
	for (const [key, text] of Object.entries(SETUP_DIALOG_EN)) {
		assert.equal(text, translateIn(en, key), `${key} drifted`);
	}
	assert.ok(Object.keys(SETUP_DIALOG_EN).length > 0, "the mirror is empty — the export is stale");
});

test("every rendered catalog key exists in both locales", () => {
	const src = fs.readFileSync("components/setup-dialog.tsx", "utf8");
	// Static t("...") / translate("...") calls — ANY catalog key (setupDialog.*
	// or the reused settings.* keys). Underscores included (plan_init-style).
	const staticRe = /(?:\bt|translate)\("([A-Za-z0-9_.]+)"/g;
	const staticKeys = [...src.matchAll(staticRe)].map((m) => m[1]!);
	// The static regex must find a rendered setupDialog key + the reused keys (non-vacuous).
	assert(staticKeys.includes("setupDialog.pickersIntro"), "static regex missed setupDialog.pickersIntro");
	assert(staticKeys.includes("settings.agent.catalogLoadError"), "static regex missed settings.agent.catalogLoadError");
	assert(staticKeys.includes("settings.agent.slots.modelAria"), "static regex missed settings.agent.slots.modelAria");
	assert(staticKeys.includes("settings.agent.slots.thinkingAria"), "static regex missed settings.agent.slots.thinkingAria");
	for (const key of new Set(staticKeys)) {
		assert.equal(typeof translateIn(en, key), "string", `${key} is rendered but missing from en.json`);
		assert.equal(typeof translateIn(ru, key), "string", `${key} is rendered but missing from ru.json`);
	}
	// Dynamic SLOT_META references: labelKey/rosterKey must resolve for ALL
	// THREE slots (extracted from the component source, not a hardcoded list).
	const metaMatch = src.match(/SLOT_META[^=]*=\s*\{([\s\S]*?)\n\}/);
	assert(metaMatch, "SLOT_META map not found in setup-dialog.tsx — the extraction is stale");
	const metaKeys = [...metaMatch![1]!.matchAll(/(?:labelKey|rosterKey):\s*"([A-Za-z0-9_.]+)"/g)].map((m) => m[1]!);
	assert(metaKeys.length >= 6, `SLOT_META yielded only ${metaKeys.length} keys — the extraction is stale`);
	for (const key of new Set(metaKeys)) {
		assert.equal(typeof translateIn(en, key), "string", `${key} (SLOT_META) is rendered but missing from en.json`);
		assert.equal(typeof translateIn(ru, key), "string", `${key} (SLOT_META) is rendered but missing from ru.json`);
	}
	// Every setupDialog.* mirror entry is actually rendered (no dead mirror
	// entries): the roster keys go through SLOT_META, the rest statically.
	for (const key of Object.keys(SETUP_DIALOG_EN)) {
		const rendered = staticKeys.includes(key) || metaKeys.includes(key);
		assert(rendered, `${key} is in the mirror but never rendered — the mirror is stale`);
	}
});

test("the punctuation keys survive the catalog round-trip byte-for-byte", () => {
	for (const key of ["setupDialog.pickModel", "setupDialog.loading", "setupDialog.saving", "setupDialog.noLevel"]) {
		assert.ok(translateIn(en, key).endsWith("\u2026"), `${key} lost its U+2026 ellipsis`);
	}
	assert.equal(translateIn(en, "setupDialog.noModel"), "\u2014", "noModel is not a bare U+2014");
	// The mirror carries the same bytes.
	assert.equal(SETUP_DIALOG_EN["setupDialog.noModel"], "\u2014");
	assert.equal(SETUP_DIALOG_EN["setupDialog.noLevel"], "\u2026");
});

test("the {detail}/{status}/{slot} contracts render identically in EN and RU", () => {
	assert.equal(translateIn(en, "setupDialog.saveFailedDetail", { detail: "boom" }), "Save failed: boom");
	assert.equal(translateIn(ru, "setupDialog.saveFailedDetail", { detail: "boom" }), "Не удалось сохранить: boom");
	assert.equal(translateIn(en, "settings.providers.saveFailedStatus", { status: 401 }), "Save failed (401)");
	assert.equal(translateIn(ru, "settings.providers.saveFailedStatus", { status: 401 }), "Не удалось сохранить (401)");
	assert.equal(translateIn(en, "settings.agent.slots.modelAria", { slot: "Strong" }), "Strong model");
	assert.equal(translateIn(ru, "settings.agent.slots.modelAria", { slot: "Сильная" }), "Модель: Сильная");
	assert.equal(translateIn(en, "settings.agent.slots.thinkingAria", { slot: "Strong" }), "Strong thinking");
	assert.equal(translateIn(ru, "settings.agent.slots.thinkingAria", { slot: "Сильная" }), "Размышление: Сильная");
});

test("translateEn()'s no-provider default stays byte-identical to the mirror", () => {
	for (const [key, text] of Object.entries(SETUP_DIALOG_EN)) {
		assert.equal(translateEn(key), text, `${key}: translateEn default drifted`);
	}
	// The slot labels + rosters the pickers render through SLOT_META.
	assert.equal(translateEn("settings.agent.slots.strong"), "Strong");
	assert.equal(translateEn("settings.agent.slots.cheap"), "Cheap");
	assert.equal(translateEn("settings.agent.slots.vision"), "Vision");
	assert.equal(translateEn("setupDialog.rosterStrong"), "Prober, teacher");
	assert.equal(translateEn("setupDialog.rosterCheap"), "Researcher, demo builder, extractor, auditor");
	assert.equal(translateEn("setupDialog.rosterVision"), "Visual maker + PDF reader");
});