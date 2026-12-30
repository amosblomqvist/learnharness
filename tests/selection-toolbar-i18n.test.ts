/** Selection-toolbar chrome i18n drift guards (i18n wave, selection-toolbar increment).
 *  THE guarantees:
 *   1. the EN catalog values of selectionToolbar.* stay byte-identical to
 *      the original hardcoded strings in components/citation-actions.ts and
 *      components/selection-toolbar.tsx — the catalog is a verbatim mirror,
 *      not a rephrase, so the English UI renders exactly the strings it
 *      rendered before the i18n wave;
 *   2. the selectionToolbar block keeps strict key parity between en.json
 *      and ru.json (a new key without a RU counterpart fails here);
 *   3. the reused sideThread.shortenSelection key still resolves in BOTH
 *      locales — the Cite action's disabled label reuses the side-thread
 *      anchor instead of duplicating it;
 *   4. every rendered selectionToolbar.* key from the two source files
 *      exists in both catalogs (extracted from the source, not a hardcoded
 *      list, so a new t() call without a catalog key fails here);
 *   5. translateEn()'s no-provider default (the SSR / no-provider test path)
 *      stays byte-identical to the mirror — citation-actions.test.ts and the
 *      selection-toolbar render tests assert these exact strings WITHOUT a
 *      provider, so the EN default path must not drift.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { translateIn } from "../src/core/i18n.ts";
import { translateEn } from "../components/i18n.ts";
import en from "../messages/en.json";
import ru from "../messages/ru.json";

// These are the EXACT strings that were hardcoded in the source files before
// the i18n wave.
const SELECTION_TOOLBAR_EN: Record<string, string> = {
	citeActionName: "Cite",
	citeActionAria: "Cite selection in your input",
	toolbarAria: "Selection actions",
};

test("the selectionToolbar block exists in both catalogs with strict key parity", () => {
	assert.ok(en.selectionToolbar, "en.json must have a selectionToolbar block");
	assert.ok(ru.selectionToolbar, "ru.json must have a selectionToolbar block");
	assert.deepEqual(Object.keys(ru.selectionToolbar).sort(), Object.keys(en.selectionToolbar).sort(), "selectionToolbar key parity between en.json and ru.json");
	// The mirror covers exactly the catalog block (no extra, no missing).
	assert.deepEqual(Object.keys(SELECTION_TOOLBAR_EN).sort(), Object.keys(en.selectionToolbar).sort(), "the EN mirror and the catalog block diverge");
});

test("the EN selectionToolbar values are byte-identical to the original hardcoded strings", () => {
	for (const [key, value] of Object.entries(SELECTION_TOOLBAR_EN)) {
		assert.equal(translateIn(en, `selectionToolbar.${key}`), value, `selectionToolbar.${key} EN value must be byte-identical`);
	}
});

test("the reused sideThread.shortenSelection key still resolves in both locales", () => {
	// The Cite action reuses this anchor instead of duplicating it; it must
	// not have been removed from either catalog.
	assert.equal(typeof translateIn(en, "sideThread.shortenSelection"), "string", "sideThread.shortenSelection is missing from en.json");
	assert.equal(typeof translateIn(ru, "sideThread.shortenSelection"), "string", "sideThread.shortenSelection is missing from ru.json");
	assert.equal(en.sideThread.shortenSelection, "Shorten selection", "sideThread.shortenSelection EN drifted");
	assert.equal(ru.sideThread.shortenSelection, "Сократите выделение", "sideThread.shortenSelection RU drifted");
});

test("every rendered key from the two source files exists in both catalogs", () => {
	// Extract every t("...") / translate("...") catalog key from the files
	// this increment touched. The regexes must be non-vacuous.
	const sources = [
		"components/citation-actions.ts",
		"components/selection-toolbar.tsx",
	];
	const keyRe = /(?:\bt|translate)\("([A-Za-z0-9_.]+)"/g;
	const rendered = new Set<string>();
	for (const file of sources) {
		const src = fs.readFileSync(file, "utf8");
		for (const m of src.matchAll(keyRe)) rendered.add(m[1]!);
	}
	// Non-vacuity: the extraction must actually find the selection-toolbar keys.
	assert.ok([...rendered].some((k) => k.startsWith("selectionToolbar.")), "the extraction found no selectionToolbar.* keys — the regex is stale");
	// Every rendered key resolves in BOTH catalogs (loud miss = raw key).
	for (const key of rendered) {
		assert.equal(typeof translateIn(en, key), "string", `${key} is rendered but missing from en.json`);
		assert.equal(typeof translateIn(ru, key), "string", `${key} is rendered but missing from ru.json`);
		assert.notEqual(translateIn(en, key), key, `${key} rendered but en.json has no value`);
		assert.notEqual(translateIn(ru, key), key, `${key} rendered but ru.json has no value`);
	}
});

test("translateEn()'s no-provider default stays byte-identical to the mirror", () => {
	for (const [key, value] of Object.entries(SELECTION_TOOLBAR_EN)) {
		assert.equal(translateEn(`selectionToolbar.${key}`), value, `selectionToolbar.${key}: translateEn default drifted`);
	}
	// The reused side-thread anchor resolves through the same default path.
	assert.equal(translateEn("sideThread.shortenSelection"), "Shorten selection");
});