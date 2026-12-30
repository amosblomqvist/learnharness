/** Graph-import i18n drift guards (i18n wave, graph-import increment).
 *  THE guarantees:
 *   1. the EN mirror (GRAPH_IMPORT_EN) stays byte-identical to
 *      messages/en.json graphImport.* — leaf-for-leaf, the PDF omission's
 *      four plural forms included (the mirror covers them in full, the
 *      unsupportedSummary pattern) — so the English import front door
 *      renders exactly the strings it rendered before the i18n wave;
 *   2. the graphImport block keeps strict key parity between en.json and
 *      ru.json (a new key without a RU counterpart fails here);
 *   3. every RU value is a real translation (not an EN copy);
 *   4. the import route's chrome keys (extracted from the route source, not
 *      a hardcoded list) exist in BOTH catalogs with real values, the
 *      too-big refusal reuses the established notesImport.tooBig key, and
 *      the handler-level locale seam (serverTranslateFor(serverLocale()))
 *      is wired;
 *   5. the pipeline's three fixed NotesImportError forms render through
 *      errorT() (extracted from the source) and their keys exist in BOTH
 *      catalogs — the raw diagnostic passthroughs (details join, err.message
 *      wraps) stay EN by design and are documented at the throw-sites;
 *   6. the busy refusal localizes under the injected locale (the
 *      errorTranslate seam is consulted at the throw-site) and defaults to
 *      the byte-identical EN mirror form;
 *   7. the PDF omission keeps its LEADING SPACE (the concatenation law the
 *      route test pins): EN renders byte-identical combined notices, and
 *      the RU forms follow CLDR selection with {count} interpolation.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { pluralForm, translateIn, type Translate } from "../src/core/i18n.ts";
import { chatStore } from "../src/store/chats.ts";
import {
	createExtractionPipeline,
	GRAPH_IMPORT_EN,
	NotesImportError,
} from "../src/agent/subagents/extraction.ts";
import type { GraphStore } from "../src/core/ports.ts";
import en from "../messages/en.json";
import ru from "../messages/ru.json";

/** The catalog block's leaf keys (full dotted paths): string leaves stay,
 *  nested plural objects flatten to <block>.<key>.<category>. */
const leafKeys = (prefix: string, block: Record<string, unknown>): string[] =>
	Object.entries(block).flatMap(([key, value]) =>
		typeof value === "string"
			? [`${prefix}.${key}`]
			: Object.keys(value as Record<string, unknown>).map((sub) => `${prefix}.${key}.${sub}`));

test("the EN mirror stays byte-identical to messages/en.json graphImport.*", () => {
	const enBlock = (en as { graphImport?: Record<string, unknown> }).graphImport;
	const ruBlock = (ru as { graphImport?: Record<string, unknown> }).graphImport;
	assert.ok(enBlock, "en.json must have graphImport");
	assert.ok(ruBlock, "ru.json must have graphImport");
	// Leaf-for-leaf: every mirror entry equals the catalog leaf.
	for (const [key, text] of Object.entries(GRAPH_IMPORT_EN)) {
		assert.equal(text, translateIn(en, key), `${key} drifted`);
	}
	// The mirror covers exactly the catalog block's leaves (no extra, no missing).
	const enKeys = leafKeys("graphImport", enBlock).sort();
	assert.deepEqual(Object.keys(GRAPH_IMPORT_EN).sort(), enKeys, "the EN mirror and the catalog block diverge");
	// Strict key parity between the catalogs.
	assert.deepEqual(leafKeys("graphImport", ruBlock).sort(), enKeys, "graphImport key parity between en.json and ru.json");
});

test("every RU graphImport value is a real translation (not an EN copy)", () => {
	const ruBlock = (ru as { graphImport: Record<string, unknown> }).graphImport;
	for (const [key, value] of Object.entries(GRAPH_IMPORT_EN)) {
		const ruValue = translateIn(ru, key);
		assert.equal(typeof ruValue, "string", `${key} RU missing`);
		assert.notEqual(ruValue, value, `${key} RU copies EN`);
	}
});

test("the import route's chrome keys exist in both catalogs (extracted from the route source)", () => {
	const src = fs.readFileSync("app/api/graph/import/route.ts", "utf8");
	const rendered = [...src.matchAll(/\bt\("(graphImport\.[A-Za-z0-9]+)"\)/g)].map((m) => m[1]!);
	// Non-vacuity: the extraction must find the chrome keys.
	assert.ok(rendered.length >= 10, "the extraction found fewer than the route's chrome keys — the regex is stale");
	for (const key of new Set(rendered)) {
		assert.equal(typeof translateIn(en, key), "string", `${key} is rendered but missing from en.json`);
		assert.equal(typeof translateIn(ru, key), "string", `${key} is rendered but missing from ru.json`);
		assert.notEqual(translateIn(en, key), key, `${key} rendered but en.json has no value`);
		assert.notEqual(translateIn(ru, key), key, `${key} rendered but ru.json has no value`);
	}
	// The too-big refusal reuses the established notesImport.tooBig key.
	assert.ok(src.includes('t("notesImport.tooBig")'), "the route no longer reuses notesImport.tooBig");
	// The handler-level locale seam is wired (locale read + t bound once).
	assert.match(src, /const locale = serverLocale\(\);/, "the route no longer reads the server locale");
	assert.match(src, /const t = serverTranslateFor\(locale\);/, "the route no longer binds the handler-level translate seam");
});

test("the pipeline's fixed NotesImportError forms render through errorT() and exist in both catalogs", () => {
	const src = fs.readFileSync("src/agent/subagents/extraction.ts", "utf8");
	const rendered = [...src.matchAll(/errorT\(\)\("graphImport\.([A-Za-z0-9]+)"\)/g)].map((m) => `graphImport.${m[1]}`);
	// Non-vacuity + exact coverage: the three fixed forms are the only
	// errorT()-rendered graphImport keys (the raw passthroughs stay EN).
	assert.ok(rendered.length >= 3, "the extraction found fewer than the fixed forms — the regex is stale");
	assert.deepEqual(new Set(rendered), new Set(["graphImport.didNotComplete", "graphImport.busyImport", "graphImport.cancelledBeforeAdmission"]));
	for (const key of new Set(rendered)) {
		assert.equal(typeof translateIn(en, key), "string", `${key} is rendered but missing from en.json`);
		assert.equal(typeof translateIn(ru, key), "string", `${key} is rendered but missing from ru.json`);
	}
});

test("the busy refusal localizes under the injected locale and defaults to byte-identical EN", async () => {
	const input = { filePath: "graph-import-drift-guard.md", text: "x" };
	// The busy throw happens BEFORE any store access; the graph stub exists
	// only to satisfy the deps type. The prepareStages gate holds the
	// in-flight lock so the SECOND call sees the busy state.
	const graphStore: GraphStore = {
		appendNode: () => {}, readNodes: () => [],
		appendChain: () => {}, readChains: () => [],
		appendCheckpoint: () => {}, readCheckpoints: () => [],
		upsertSource: () => {}, readSources: () => [],
		deleteSources: () => 0, appendSourceUsage: () => {},
		readPositions: () => ({}), writePositions: () => {}, rewriteLedgers: () => {},
	};
	const runBusy = async (errorTranslate?: () => Translate): Promise<NotesImportError> => {
		let release!: () => void;
		const gate = new Promise<void>((resolve) => { release = resolve; });
		const pipeline = createExtractionPipeline({ chatStore, graphStore, coverage: { read: () => [], append: () => {}, rewrite: () => {} }, prepareStages: () => gate, errorTranslate });
		// The first call suspends on the gate (holding the lock); its later
		// refusal (no engines configured) is irrelevant to this guard.
		const first = pipeline.importNotes(input).catch(() => undefined);
		try {
			return await pipeline.importNotes(input).then(
				() => { throw new Error("the second import should have refused busy"); },
				(err: unknown) => { assert.ok(err instanceof NotesImportError); return err; },
			);
		} finally {
			release();
			await first;
		}
	};
	// The EN default (no errorTranslate): byte-identical mirror form.
	const enError = await runBusy();
	assert.equal(enError.outcome, "busy");
	assert.deepEqual(enError.partialStats, { nodes: 0, chains: 0 });
	assert.equal(enError.message, GRAPH_IMPORT_EN["graphImport.busyImport"], "the busy refusal drifted from the EN mirror");
	// The injected RU locale: the RU form surfaces (the seam is consulted
	// at the throw-site, fresh).
	const ruTranslate: Translate = (key, values) => translateIn(ru, key, values);
	const ruError = await runBusy(() => ruTranslate);
	assert.equal(ruError.outcome, "busy");
	assert.equal(ruError.message, translateIn(ru, "graphImport.busyImport"), "the busy refusal did not localize");
	assert.notEqual(ruError.message, GRAPH_IMPORT_EN["graphImport.busyImport"], "the busy refusal stayed EN under RU");
});

test("the PDF omission keeps its leading space: EN concatenation is byte-identical, RU follows CLDR", () => {
	// EN concatenation: base notice + omission reproduces the pre-i18n
	// combined strings the route test pins (counts 0, 1 and 2).
	const notice = (count: number): string => {
		const base = translateIn(en, "graphImport.pdfNotice");
		return count > 0 ? base + translateIn(en, `graphImport.pdfOmission.${pluralForm("en", count)}`, { count }) : base;
	};
	assert.equal(notice(0), "Scanned pages may have errors.");
	assert.equal(notice(1), "Scanned pages may have errors. Skipped 1 image-only page; OCR is not supported.");
	assert.equal(notice(2), "Scanned pages may have errors. Skipped 2 image-only pages; OCR is not supported.");
	// RU: CLDR category selection, {count} interpolation, leading space.
	for (const [count, category] of [[1, "one"], [2, "few"], [5, "many"], [11, "many"], [21, "one"]] as const) {
		assert.equal(pluralForm("ru", count), category, `the RU plural category drifted at ${count}`);
		const rendered = translateIn(ru, `graphImport.pdfOmission.${category}`, { count });
		assert.ok(rendered.startsWith(" "), `the RU omission lost its leading space at ${count}`);
		assert.ok(rendered.includes(String(count)), `the RU omission did not interpolate at ${count}`);
	}
});