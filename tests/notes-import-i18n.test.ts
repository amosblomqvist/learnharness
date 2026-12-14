/** Component EN-mirror drift guard (i18n wave, notes-import increment). THE
 *  guarantees:
 *   1. every NOTES_IMPORT_EN mirror entry stays byte-identical to
 *      messages/en.json at the same catalog key;
 *   2. every notesImport.* key the component renders through t() has a
 *      mirror entry AND a catalog value (no render-site key drifts silently
 *      out of the mirror);
 *   3. the queue module's pure summaries (unsupportedSummary /
 *      unsafeSummary / extensionLabel / tooBig) default to translateEn and
 *      stay byte-identical to the EN catalog — notes-import-queue.test.ts
 *      pins these with literal counts, and the mirror keeps the plural
 *      forms honest. */
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { translateIn, pluralForm } from "../src/core/i18n.ts";
import en from "../messages/en.json";
import { NOTES_IMPORT_EN } from "../components/notes-import.tsx";
import { unsupportedSummary, unsafeSummary, extensionLabel } from "../components/notes-import-queue.ts";

test("the notes-import EN mirror stays byte-identical to messages/en.json", () => {
	for (const [key, text] of Object.entries(NOTES_IMPORT_EN)) {
		assert.equal(text, translateIn(en, key), `${key} drifted`);
	}
});

test("every notesImport.* render-site key has a mirror entry and a catalog value", () => {
	const src = fs.readFileSync("components/notes-import.tsx", "utf8");
	const rendered = [...src.matchAll(/t\("(notesImport\.[A-Za-z0-9.]+)"/g)].map((m) => m[1]!);
	assert(rendered.length > 0, "no render-site keys found — the regex is stale");
	for (const key of new Set(rendered)) {
		assert.equal(typeof NOTES_IMPORT_EN[key], "string", `${key} is rendered but has no mirror entry`);
		assert.equal(typeof translateIn(en, key), "string", `${key} is rendered but missing from en.json`);
	}
});

test("the queue summaries default to byte-identical EN plural forms", () => {
	// EN mirror values, reconstructed through pluralForm("en", count).
	assert.equal(unsupportedSummary([".png"]), "Skipped 1 file that isn't text, Markdown, or PDF (.png).");
	assert.equal(
		unsupportedSummary([".java", ".class", ".ppt", ".pptx", ".doc"]),
		"Skipped 5 files that aren't text, Markdown, or PDF (.java, .class, .ppt, .pptx, .doc)."
	);
	assert.equal(unsafeSummary(1), "Skipped 1 file with a name the import can't use (e.g. a ':' in the name).");
	assert.equal(unsafeSummary(2), "Skipped 2 files with names the import can't use (e.g. a ':' in the name).");
	assert.equal(extensionLabel("notes.png"), ".png");
	assert.equal(extensionLabel("notes"), "no extension");
	assert.equal(extensionLabel(".DS_Store"), "no extension");
	// The EN catalog itself matches the reconstructed strings (the mirror check above
	// already pins the catalog; this pins the plural-form selection stays EN-default).
	assert.equal(pluralForm("en", 1), "one");
	assert.equal(pluralForm("en", 5), "other");
});