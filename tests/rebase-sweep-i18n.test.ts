/** Post-rebase residual-gap i18n guards (increment 17, BOTH batches).
 *  THE guarantees:
 *   1. all 126 locked EN/RU pairs (107 main-batch + 19 residual-batch leaves)
 *      are byte-exact in their catalogs — tables GENERATED from the leaf records,
 *      zero hand transcription;
 *   2. new/changed blocks exist with strict key parity and locked sizes
 *      (pluginUpdateStoreErrors 12, pluginUpdateFilesErrors 21, pluginCatalogErrors 16,
 *      chatStoreErrors 2, dictationPreferenceErrors 4, demoCard 11, pluginKnowledgePicker 1);
 *   3. settings.pluginBrowser.downloads keeps its CLDR quartet in BOTH locales with
 *      the ruled forms (EN "{count} download(s)"; RU one «скачивание» / few «скачивания» /
 *      many «скачиваний» / other == few VERBATIM — distinct from the inc-16 notices where
 *      other == many);
 *   4. no leaf copies EN, placeholder sets match, terminal-punctuation families match;
 *   5. glyph/token pins: U+2019 byte-verbatim in exactUpdateGoneCheckSettings,
 *      guillemets around «Настройки», the «Граф знаний» anchor, downloads category behavior;
 *   6. behavioral equivalence: EN interpolation reproduces every placeholder template
 *      mechanically (sentinel substitution), RU fills the same templates;
 *   7. production-resolution smoke: representative sites resolve EN under an empty
 *      settings record and RU after writeSettings flip;
 *   8. source-wiring pins: localized literals ABSENT with occurrence counts locked,
 *      documented-EN classes PRESENT (invalid-ZIP fragment, C2/C3 invariant throws,
 *      graph-canvas capability diagnostic, BOTH side-thread blockText siblings,
 *      the demo sendText prompt), control-flow SHAPES pinned (inc-15 lesson);
 *   9. isolation law honored: LH_DATA_DIR points at a scratch dir BEFORE any import
 *      reaching store/settings → config (machine record carries general.locale=ru).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { pluralForm, translateIn } from "../src/core/i18n.ts";
import en from "../messages/en.json";
import ru from "../messages/ru.json";
import { LEAVES, PINS } from "./rebase-sweep-i18n.tables.ts";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-rebase-sweep-data-"));
process.env.LH_DATA_DIR = DATA;
process.env.LH_AUTH_FILE = path.join(DATA, "auth.json");
after(() => fs.rmSync(DATA, { recursive: true, force: true }));
// Dynamic AFTER env setup: server/i18n → store/settings → config resolves
// LH_DATA_DIR once at module load (chat-flow.test.ts idiom).
const { serverLocale, serverTranslateFor } = await import("../src/server/i18n.ts");
const { writeSettings } = await import("../src/store/settings.ts");

type Catalog = Record<string, unknown>;
const BLOCK_SIZES: Readonly<Record<string, number>> = { pluginUpdateStoreErrors: 12, pluginUpdateFilesErrors: 21, pluginCatalogErrors: 16, chatStoreErrors: 2, dictationPreferenceErrors: 4, demoCard: 11, pluginKnowledgePicker: 1 };

test("every locked EN/RU pair is byte-exact in its catalog", () => {
	assert.equal(Object.keys(LEAVES).length, 126, "leaf-table size drifted");
	for (const [p, pair] of Object.entries(LEAVES)) {
		assert.equal(translateIn(en, p), pair[0], `en.json ${p} drifted`);
		assert.equal(translateIn(ru, p), pair[1], `ru.json ${p} drifted`);
	}
});

test("new/changed blocks exist with strict key parity and locked sizes", () => {
	for (const [block, size] of Object.entries(BLOCK_SIZES)) {
		const enBlock = (en as Catalog)[block], ruBlock = (ru as Catalog)[block];
		assert.ok(enBlock && typeof enBlock === "object", `en.json must have ${block}`);
		assert.ok(ruBlock && typeof ruBlock === "object", `ru.json must have ${block}`);
		assert.deepEqual(Object.keys(ruBlock as object).sort(), Object.keys(enBlock as object).sort(), `${block} key parity`);
		assert.equal(Object.keys(enBlock as object).length, size, `${block} EN size drifted`);
		assert.equal(Object.keys(ruBlock as object).length, size, `${block} RU size drifted`);
	}
	for (const cat of [en, ru]) {
		const dl = ((cat as Catalog).settings as Catalog).pluginBrowser as Catalog;
		assert.deepEqual(Object.keys(dl.downloads as object).sort(), ["few", "many", "one", "other"], "downloads CLDR forms");
	}
	assert.deepEqual(PINS.downloadsEn, { one: "{count} download", few: "{count} downloads", many: "{count} downloads", other: "{count} downloads" }, "EN downloads mirrors drifted");
	const dlEnLive = (((en as Catalog).settings as Catalog).pluginBrowser as Catalog).downloads;
	const dlRuLive = (((ru as Catalog).settings as Catalog).pluginBrowser as Catalog).downloads;
	assert.deepEqual(PINS.downloadsEn, dlEnLive, "PINS.downloadsEn drifted from en.json");
	assert.deepEqual(PINS.downloadsRu, dlRuLive, "PINS.downloadsRu drifted from ru.json");
});

test("no leaf copies EN, placeholder sets match, terminal-punctuation families match", () => {
	const ph = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort().join(",");
	for (const [p, pair] of Object.entries(LEAVES)) {
		const [e, r] = pair;
		assert.notEqual(r, e, `${p} RU copies EN`);
		assert.equal(ph(r), ph(e), `${p} placeholder sets differ`);
		assert.equal(r.endsWith("."), e.endsWith("."), `${p} terminal punctuation differs`);
	}
});

test("glyph and token pins: apostrophe, guillemets, anchors, downloads categories", () => {
	// U+2019 stays byte-verbatim exactly once inside the :150 composite (A ruling).
	assert.equal([...PINS.exactUpdateEn].filter(c => c.codePointAt(0) === 0x2019).length, 1, "exactUpdateGoneCheckSettings lost its single U+2019");
	// Navigation-path guillemets around the nominative section label (D ruling).
	assert.ok(PINS.engineChangeRu.includes("\u00ab\u041d\u0430\u0441\u0442\u0440\u043e\u0439\u043a\u0438\u00bb"), "engineChangeUnconfirmed lost guillemets around «Настройки»");
	// Locked knowledge-graph anchor (F ruling).
	assert.ok(PINS.readFailedRu.includes("\u0413\u0440\u0430\u0444 \u0437\u043d\u0430\u043d\u0438\u0439"), "readFailed lost the «Граф знаний» anchor");
	// Downloads CLDR behavior: distinct one/few/many; other == few VERBATIM (ruled).
	assert.notEqual(PINS.downloadsRu.one, PINS.downloadsRu.few, "downloads one must differ from few");
	assert.notEqual(PINS.downloadsRu.few, PINS.downloadsRu.many, "downloads few must differ from many");
	assert.equal(PINS.downloadsRu.other, PINS.downloadsRu.few, "downloads other must equal few verbatim");
	for (const [count, category] of [[1, "one"], [2, "few"], [5, "many"], [11, "many"]] as const) {
		assert.equal(pluralForm("ru", count), category, `pluralForm sanity ${count}`);
		assert.equal(translateIn(ru, `settings.pluginBrowser.downloads.${category}`, { count }), PINS.downloadsRu[category].replace("{count}", String(count)), `count=${count} renders ${category}`);
	}
});

test("behavioral: EN interpolation reproduces every placeholder template mechanically", () => {
	for (const [p, pair] of Object.entries(LEAVES)) {
		const names = [...pair[0].matchAll(/\{(\w+)\}/g)].map(m => m[1]);
		if (!names.length) continue;
		const values = Object.fromEntries(names.map(n => [n, "X"]));
		assert.equal(translateIn(en, p, values), pair[0].replaceAll(/\{\w+\}/g, "X"), `${p} EN interpolation drifted`);
		assert.equal(translateIn(ru, p, values), pair[1].replaceAll(/\{\w+\}/g, "X"), `${p} RU interpolation drifted`);
	}
});

test("production smoke: representative sites follow the settings-record locale", () => {
	assert.equal(serverLocale(), "en", "an empty settings record must resolve the factory default");
	const tEn = serverTranslateFor(serverLocale());
	const representatives = ["chatStoreErrors.savedSessionsNotDirectory", "dictationPreferenceErrors.engineChangeUnconfirmed", "demoCard.threwErrorHeading", "pluginKnowledgePicker.readFailed", "pluginCatalogErrors.exactUpdateGoneCheckSettings"];
	for (const key of representatives) {
		const pair = LEAVES[key];
		assert.ok(pair, `${key} missing from the leaf table`);
		assert.equal(tEn(key), pair[0], `${key} did not resolve EN`);
	}
	writeSettings({ general: { locale: "ru" } });
	assert.equal(serverLocale(), "ru", "the stored locale must drive serverLocale()");
	const tRu = serverTranslateFor(serverLocale());
	for (const key of representatives) {
		const pair = LEAVES[key];
		assert.ok(pair, `${key} missing from the leaf table`);
		assert.equal(tRu(key), pair[1], `${key} did not resolve RU`);
	}
	writeSettings({ general: { locale: "en" } }); // hygiene restore
});

test("source wiring A: localized literals ABSENT, occurrence counts and shapes locked", () => {
	const src = (file: string) => fs.readFileSync(file, "utf8");
	const countOf = (text: string, re: RegExp) => (text.match(re) ?? []).length;

	// dictation-preference.ts: the saveFailed EQUALITY INVARIANT — comparison site and
	// assignment site must resolve through the SAME clientTranslate call shape (D ruling).
	const dp = src("components/dictation-preference.ts");
	assert.equal(countOf(dp, /snapshot\.error === clientTranslate\("dictationPreferenceErrors\.saveFailed"\)/g), 1, "the equality-comparison arm drifted");
	assert.equal(countOf(dp, /publish\(\{ error: clientTranslate\("dictationPreferenceErrors\.saveFailed"\) \}\)/g), 1, "the assignment arm drifted");
	assert.equal(countOf(dp, /clientTranslate\("dictationPreferenceErrors\.loadFailed"\)/g), 1);
	assert.equal(countOf(dp, /clientTranslate\("dictationPreferenceErrors\.engineChangeUnconfirmed"\)/g), 1);
	assert.equal(countOf(dp, /clientTranslate\("dictationPreferenceErrors\.engineConfirmFailed"\)/g), 1);
	for (const raw of ["Could not save dictation settings", "Could not load dictation settings", "Dictation engine change was not confirmed", "Could not confirm dictation engine"]) {
		assert.ok(!dp.includes('"' + raw), `dictation-preference still hardcodes ${raw}`);
	}

	// demo-card.tsx: reducer seam + component t() usage + casing unification (E ruling).
	const dc = src("components/artifacts/demo-card.tsx");
	assert.ok(/export function reduceDemoBridgeState\(state: DemoBridgeState, data: unknown, translate: Translate = translateEn\)/.test(dc), "reduceDemoBridgeState lost its optional translate param");
	assert.equal(countOf(dc, /reduceDemoBridgeState\(prev, event\.data, clientTranslate\)/g), 1, "the bridge listener stopped passing clientTranslate");
	assert.equal(countOf(dc, /\bt\("demoCard\./g), 11, "demoCard t() reference count drifted");
	assert.equal(countOf(dc, />interactive demo</g) + countOf(dc, /"interactive demo"/g), 0, "lowercase drift literal returned");
	assert.ok(!dc.includes('"unknown error"'), "demo-card still hardcodes the unknown-error fallback");
	assert.ok(dc.includes('The demo "'), "the sendText prompt template vanished (must stay EN-only P2)");

	// chats.ts: C1/C4 localized; C2/C3 documented EN-only invariant throws PRESENT.
	const ch = src("src/store/chats.ts");
	assert.equal(countOf(ch, /serverTranslate\(serverLocale\(\), "chatStoreErrors\.savedSessionsNotDirectory"\)/g), 1);
	assert.equal(countOf(ch, /serverTranslate\(serverLocale\(\), "chatStoreErrors\.nativeSideThreadChanged"\)/g), 1);
	assert.equal(countOf(ch, /"Invalid Antigravity resume reference"/g), 2, "C2 occurrence count drifted (P1 EN-only)");
	assert.equal(countOf(ch, /"Invalid image snapshot identity"/g), 1, "C3 occurrence count drifted (P1 EN-only)");

	// community-plugin-catalog.ts: :150 PluginHostError(409) shape + invalid-ZIP fragment (A/B rulings).
	const cc = src("src/server/community-plugin-catalog.ts");
	assert.equal(countOf(cc, /new PluginHostError\(409, serverTranslate\(serverLocale\(\), "pluginCatalogErrors\.exactUpdateGoneCheckSettings"\)\)/g), 1, "the :150 throw shape drifted");
	assert.equal(countOf(cc, /"invalid ZIP"/g), 1, "the inner-fallback fragment drifted (B ruling: verbatim)");

	// plugin-knowledge-picker.tsx: readFailed wired through the in-scope t (F ruling).
	const pk = src("components/plugin-knowledge-picker.tsx");
	assert.equal(countOf(pk, /t\("pluginKnowledgePicker\.readFailed"\)/g), 1);
	assert.ok(!pk.includes('"Could not read knowledge graph."'), "picker still hardcodes readFailed");
});

test("source wiring B: documented EN-only classes stay PRESENT, no orphan statements", () => {
	const src = (file: string) => fs.readFileSync(file, "utf8");
	const countOf = (text: string, re: RegExp) => (text.match(re) ?? []).length;
	// G ruling: canvas capability diagnostic stays raw (uncaught boundary/console only).
	assert.equal(countOf(src("components/graph-canvas.ts"), /"2d context unavailable"/g), 1, "graph-canvas capability literal drifted (G ruling)");
	// H re-ruling: BOTH blockText siblings stay model-facing EN-only (P2).
	assert.equal(countOf(src("components/use-side-thread.ts"), /"This teaching segment and its question\."/g), 1, "use-side-thread H literal drifted");
	assert.equal(countOf(src("src/server/side-chat.ts"), /"This teaching segment and its associated question\."/g), 1, "server side-chat sibling drifted");
	// Orphan scan (inc-15 lesson): no bare translate expression statements in wired files.
	for (const f of ["components/dictation-preference.ts", "src/store/chats.ts", "components/artifacts/demo-card.tsx", "src/server/community-plugin-catalog.ts", "components/plugin-knowledge-picker.tsx"]) {
		for (const line of src(f).split("\n")) {
			const trimmed = line.trim();
			if (/^(translate|serverTranslate|clientTranslate)\(.*\);?$/.test(trimmed)) assert.fail(`orphan expression-statement line in ${f}: ${trimmed}`);
		}
	}
});

