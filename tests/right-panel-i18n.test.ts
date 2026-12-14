/** Right-panel chrome i18n drift guards (i18n wave, right-panel increment).
 *  THE guarantees:
 *   1. the EN catalog values of rightPanel.* stay byte-identical to the
 *      original hardcoded strings in components/right-panel.tsx and
 *      components/right-panel-tabs.tsx — the catalog is a verbatim mirror,
 *      not a rephrase, so the English UI renders exactly the strings it
 *      rendered before the i18n wave;
 *   2. the rightPanel block keeps strict key parity between en.json and
 *      ru.json (a new key without a RU counterpart fails here);
 *   3. the reused sideThread.* keys (floatConversation / unpinToFloat /
 *      closeConversation / close) still resolve in BOTH locales — the right
 *      panel reuses the side-thread anchors instead of duplicating them;
 *   4. every rendered rightPanel.* and sideThread.* key from the two source
 *      files exists in both catalogs (extracted from the source, not a
 *      hardcoded list, so a new t() call without a catalog key fails here);
 *   5. translateEn()'s no-provider default (the SSR / no-provider test path)
 *      stays byte-identical to the mirror — the render tests (dictation-
 *      continuations, native-panel-restoration, plugin-session-surfaces,
 *      side-thread, right-panel-restoration) query these aria-labels and
 *      titles WITHOUT a provider, so the EN default path must not drift.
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
const RIGHT_PANEL_EN: Record<string, string> = {
	hidePanel: "Hide right panel",
	showPanel: "Show right panel",
	panelAria: "Right panel",
	resizePanel: "Resize right panel",
	tabsAria: "Right panel tabs",
	moreTabsAria: "More right panel tabs",
	closeTab: "Close {title}",
};

test("the rightPanel block exists in both catalogs with strict key parity", () => {
	assert.ok(en.rightPanel, "en.json must have a rightPanel block");
	assert.ok(ru.rightPanel, "ru.json must have a rightPanel block");
	assert.deepEqual(Object.keys(ru.rightPanel).sort(), Object.keys(en.rightPanel).sort(), "rightPanel key parity between en.json and ru.json");
	// The mirror covers exactly the catalog block (no extra, no missing).
	assert.deepEqual(Object.keys(RIGHT_PANEL_EN).sort(), Object.keys(en.rightPanel).sort(), "the EN mirror and the catalog block diverge");
});

test("the EN rightPanel values are byte-identical to the original hardcoded strings", () => {
	for (const [key, value] of Object.entries(RIGHT_PANEL_EN)) {
		assert.equal(translateIn(en, `rightPanel.${key}`), value, `rightPanel.${key} EN value must be byte-identical`);
	}
});

test("the reused sideThread.* keys still resolve in both locales", () => {
	// The right panel reuses these anchors instead of duplicating them (the
	// pin button and the native-tab close wording); they must not have been
	// removed from either catalog.
	for (const key of ["floatConversation", "unpinToFloat", "closeConversation", "close"]) {
		assert.equal(typeof translateIn(en, `sideThread.${key}`), "string", `sideThread.${key} is missing from en.json`);
		assert.equal(typeof translateIn(ru, `sideThread.${key}`), "string", `sideThread.${key} is missing from ru.json`);
	}
	assert.equal(en.sideThread.closeConversation, "Close side conversation", "sideThread.closeConversation EN drifted");
	assert.equal(ru.sideThread.closeConversation, "Закрыть боковой разговор", "sideThread.closeConversation RU drifted");
});

test("every rendered key from the two source files exists in both catalogs", () => {
	// Extract every t("...") / translate("...") catalog key from the files
	// this increment touched. The regexes must be non-vacuous.
	const sources = [
		"components/right-panel.tsx",
		"components/right-panel-tabs.tsx",
	];
	const keyRe = /(?:\bt|translate)\("([A-Za-z0-9_.]+)"/g;
	const rendered = new Set<string>();
	for (const file of sources) {
		const src = fs.readFileSync(file, "utf8");
		for (const m of src.matchAll(keyRe)) rendered.add(m[1]!);
	}
	// Non-vacuity: the extraction must actually find the right-panel keys.
	assert.ok([...rendered].some((k) => k.startsWith("rightPanel.")), "the extraction found no rightPanel.* keys — the regex is stale");
	// Every rendered key resolves in BOTH catalogs (loud miss = raw key).
	for (const key of rendered) {
		assert.equal(typeof translateIn(en, key), "string", `${key} is rendered but missing from en.json`);
		assert.equal(typeof translateIn(ru, key), "string", `${key} is rendered but missing from ru.json`);
		assert.notEqual(translateIn(en, key), key, `${key} rendered but en.json has no value`);
		assert.notEqual(translateIn(ru, key), key, `${key} rendered but ru.json has no value`);
	}
});

test("translateEn()'s no-provider default stays byte-identical to the mirror", () => {
	for (const [key, value] of Object.entries(RIGHT_PANEL_EN)) {
		assert.equal(translateEn(`rightPanel.${key}`), value, `rightPanel.${key}: translateEn default drifted`);
	}
	// The reused side-thread keys resolve through the same default path.
	assert.equal(translateEn("sideThread.floatConversation"), "Float side conversation");
	assert.equal(translateEn("sideThread.unpinToFloat"), "Unpin to float");
	assert.equal(translateEn("sideThread.closeConversation"), "Close side conversation");
	assert.equal(translateEn("sideThread.close"), "Close");
});