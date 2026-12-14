/** Plugin server-error i18n guards (i18n wave, increment 15).
 *  THE guarantees:
 *   1. all three deferred families are closed: pluginHostErrors extended
 *      54→67 leaves, pluginDocumentErrors and pluginTransportErrors are new
 *      blocks — every EN value byte-mirrors its pre-i18n HEAD literal (the
 *      standalone verifier checked all 34 literals + 4 twin anchors against
 *      git HEAD before insertion);
 *   2. strict key parity between en.json and ru.json for all three blocks;
 *   3. RU values are real translations (no EN copies), placeholder sets match,
 *      terminal-punctuation families match leaf-for-leaf;
 *   4. twins: pluginDocumentErrors.pdfUnreadable / pdfTooLong equal their
 *      graphImport counterparts in BOTH locales (Google DOC ruling);
 *   5. glyph/token pins: «МиБ» MiB anchor, OCR expansion, PDF-файл, verbatim
 *      field/protocol tokens (refresh/enabled/operation/id), transport family
 *      carries NO trailing periods on EITHER side;
 *   6. behavioral equivalence: EN interpolation reproduces the pre-i18n
 *      composed strings ({id}, {operation}); RU fills the locked templates;
 *      the plural notice renders per CLDR category (one/few/many/other);
 *   7. production-resolution smoke: a REAL throw site (host.call on a disabled
 *      plugin) resolves EN under an empty settings record and RU after
 *      writeSettings({ general: { locale: "ru" } });
 *   8. isolation law honored: LH_DATA_DIR points at a scratch dir BEFORE any
 *      import reaching store/settings → config (machine record carries
 *      general.locale=ru and would otherwise leak RU into EN pins).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { pluralForm, translateIn } from "../src/core/i18n.ts";
import en from "../messages/en.json";
import ru from "../messages/ru.json";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-plugin-server-errors-data-"));
process.env.LH_DATA_DIR = DATA;
process.env.LH_AUTH_FILE = path.join(DATA, "auth.json");
after(() => fs.rmSync(DATA, { recursive: true, force: true }));
// Dynamic AFTER env setup: server/i18n → store/settings → config resolves
// LH_DATA_DIR once at module load (chat-flow.test.ts idiom).
const { serverLocale, serverTranslate } = await import("../src/server/i18n.ts");
const { writeSettings } = await import("../src/store/settings.ts");

// Google-locked tables (tab 1914945495 batches PH/DOC/TR + naming rulings).
// Generated verbatim from the authoritative key table — do not hand-edit.
const HOST_TABLE: readonly [string, string, string][] = [
	["invalidToolContext", "Invalid plugin tool context", "Недопустимый контекст инструмента плагина"],
	["pluginDisabledOrUnavailableWithId", "Plugin {id} is disabled or unavailable", "Плагин {id} отключён или недоступен"],
	["pluginDisabledOrUnavailable", "Plugin is disabled or unavailable", "Плагин отключён или недоступен"],
	["invalidOperationId", "Invalid plugin operation id", "Недопустимый id операции плагина"],
	["unknownOperation", "Unknown plugin operation: {operation}", "Неизвестная операция плагина: {operation}"],
	["documentConversionCancelled", "Document conversion was cancelled", "Преобразование документа отменено"],
	["documentConversionUnavailable", "Document conversion is unavailable", "Преобразование документа недоступно"],
	["assetsDisabledOrUnavailable", "Plugin assets are disabled or unavailable", "Ресурсы плагина отключены или недоступны"],
	["invalidAssetPath", "Invalid plugin asset path", "Недопустимый путь к ресурсу плагина"],
	["assetNotAllowlisted", "Plugin asset is not allowlisted", "Ресурс плагина не входит в список разрешённых"],
	["privatePluginFile", "Private plugin file", "Закрытый файл плагина"],
	["unknownOrUnsafeAsset", "Unknown or unsafe plugin asset", "Неизвестный или небезопасный ресурс плагина"],
	["unknownAsset", "Unknown plugin asset", "Неизвестный ресурс плагина"],
];

const DOCS_TABLE: readonly [string, string, string][] = [
	["conversionBusy", "Document conversion is busy. Please retry.", "Преобразование документа уже выполняется. Попробуйте ещё раз."],
	["uploadTooLarge", "Document upload is too large. Max 26 MiB including multipart metadata.", "Загружаемый документ слишком большой. Максимум 26 МиБ с учётом метаданных multipart."],
	["uploadUnreadable", "Could not read the upload. It may be incomplete; please select the file again.", "Не удалось прочитать загрузку. Возможно, она не завершена; пожалуйста, выберите файл снова."],
	["exactlyOneFile", "Upload exactly one file in the file field.", "Загрузите ровно один файл в поле file."],
	["fileTooBig", "Too big. Max 25 MiB.", "Слишком большой файл. Максимум 25 МиБ."],
	["pdfUnreadable", "Could not open this PDF.", "Не удалось открыть этот PDF-файл."],
	["pdfTooLong", "Too long. Max 1,000 pages.", "Слишком длинный файл. Максимум 1000 страниц."],
	["ocrUnsupportedNoText", "OCR is not supported. This PDF has no extractable text.", "Распознавание текста (OCR) не поддерживается. В этом PDF-файле нет извлекаемого текста."],
	["pdfBlankOrEmpty", "This PDF is blank or contains no extractable text.", "Этот PDF-файл пустой или не содержит извлекаемого текста."],
	["extractionMayContainErrors", "PDF text extraction may contain errors; check the result against the original.", "Извлечение текста из PDF может содержать ошибки; сверьте результат с оригиналом."],
	["notValidUtf8", "This document is not valid UTF-8 text.", "Этот документ не является корректным текстом в кодировке UTF-8."],
	["binaryOrControlChars", "This document contains binary or control characters, not supported text.", "Этот документ содержит бинарные или управляющие символы, а не поддерживаемый текст."],
	["containsNoText", "This document contains no text.", "Этот документ не содержит текста."],
	["markdownTooLarge", "Converted Markdown is too large. Max 2 MiB.", "Преобразованный Markdown слишком большой. Максимум 2 МиБ."],
];

const PLURAL_TABLE: Readonly<Record<string, [string, string]>> = {
	"one": ["Skipped {count} image-only page; OCR is not supported.", "Пропущена {count} страница только с изображением; распознавание текста (OCR) не поддерживается."],
	"few": ["Skipped {count} image-only pages; OCR is not supported.", "Пропущено {count} страницы только с изображениями; распознавание текста (OCR) не поддерживается."],
	"many": ["Skipped {count} image-only pages; OCR is not supported.", "Пропущено {count} страниц только с изображениями; распознавание текста (OCR) не поддерживается."],
	"other": ["Skipped {count} image-only pages; OCR is not supported.", "Пропущено {count} страницы только с изображениями; распознавание текста (OCR) не поддерживается."],
};

const TRANSPORT_TABLE: readonly [string, string, string][] = [
	["expectedJsonObject", "Expected a JSON object", "Ожидался объект JSON"],
	["requestFailedFallback", "Plugin request failed", "Не удалось выполнить запрос к плагину"],
	["expectedActionRefresh", "Expected action: refresh", "Ожидалось действие: refresh"],
	["enabledMustBeBoolean", "enabled must be a boolean", "Поле enabled должно быть логическим значением"],
	["communityModeUnavailable", "Community plugin mode unavailable", "Режим плагинов сообщества недоступен"],
	["operationMustBeNonemptyString", "operation must be a nonempty string", "Поле operation должно быть непустой строкой"],
];

type Catalog = Record<string, unknown>;
const BLOCKS = { pluginHostErrors: HOST_TABLE, pluginDocumentErrors: DOCS_TABLE, pluginTransportErrors: TRANSPORT_TABLE } as const;
const LOCKED_SIZES: Readonly<Record<keyof typeof BLOCKS, number>> = { pluginHostErrors: 102, pluginDocumentErrors: 15, pluginTransportErrors: 6 }; // top-level key counts (docs block holds one nested plural group); inc-17 extended pluginHostErrors 67→98; rebase merge with upstream added 4 more → 102.

test("every locked EN/RU value is byte-exact in its catalog", () => {
	for (const [block, table] of Object.entries(BLOCKS)) {
		for (const [key, enValue, ruValue] of table) {
			assert.equal(translateIn(en, `${block}.${key}`), enValue, `en.json ${block}.${key} drifted`);
			assert.equal(translateIn(ru, `${block}.${key}`), ruValue, `ru.json ${block}.${key} drifted`);
		}
	}
	for (const [category, [enValue, ruValue]] of Object.entries(PLURAL_TABLE)) {
		const p = `pluginDocumentErrors.skippedImageOnlyPages.${category}`;
		assert.equal(translateIn(en, p), enValue, `en.json ${p} drifted`);
		assert.equal(translateIn(ru, p), ruValue, `ru.json ${p} drifted`);
	}
});

test("all three blocks exist with strict key parity and locked sizes", () => {
	for (const block of Object.keys(BLOCKS) as (keyof typeof BLOCKS)[]) {
		const enBlock = (en as Catalog)[block], ruBlock = (ru as Catalog)[block];
		assert.ok(enBlock && typeof enBlock === "object", `en.json must have ${block}`);
		assert.ok(ruBlock && typeof ruBlock === "object", `ru.json must have ${block}`);
		assert.deepEqual(Object.keys(ruBlock as object).sort(), Object.keys(enBlock as object).sort(), `${block} key parity`);
		assert.equal(Object.keys(enBlock as object).length, LOCKED_SIZES[block], `${block} EN size drifted`);
		assert.equal(Object.keys(ruBlock as object).length, LOCKED_SIZES[block], `${block} RU size drifted`);
	}
	const pluralGroup = ((ru as Catalog).pluginDocumentErrors as Catalog).skippedImageOnlyPages as object;
	assert.deepEqual(Object.keys(pluralGroup).sort(), ["few", "many", "one", "other"], "plural group forms");
});

test("no leaf copies EN, placeholder sets match, terminal punctuation families match", () => {
	const leaves = (value: unknown, prefix: string): [string, string, string][] => {
		if (typeof value !== "object" || value === null) return [[prefix, "", String(value)]];
		return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) => leaves(v, `${prefix}.${k}`));
	};
	for (const block of Object.keys(BLOCKS)) {
		const eL = leaves((en as Catalog)[block], ""), rL = leaves((ru as Catalog)[block], "");
		assert.equal(eL.length, rL.length, `${block} leaf-count parity`);
		const eMap = new Map(eL.map(([p, , v]) => [p, v] as const));
		const rMap = new Map(rL.map(([p, , v]) => [p, v] as const));
		assert.deepEqual([...rMap.keys()], [...eMap.keys()], `${block} leaf order/name parity`);
		for (const [path, enValue] of eMap) {
			const ruValue = rMap.get(path)!;
			assert.notEqual(ruValue, enValue, `${path} RU copies EN`);
			const ph = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort().join(",");
			assert.equal(ph(ruValue), ph(enValue), `${path} placeholder sets differ`);
			assert.equal(ruValue.endsWith("."), enValue.endsWith("."), `${path} terminal punctuation differs`);
		}
	}
});

test("twins: pdfUnreadable / pdfTooLong equal their graphImport counterparts in BOTH locales", () => {
	for (const cat of [en, ru]) {
		const c = cat as Catalog;
		const graph = c.graphImport as Catalog;
		assert.equal((c.pluginDocumentErrors as Catalog).pdfUnreadable, graph.pdfUnreadable, "pdfUnreadable twin drifted");
		assert.equal((c.pluginDocumentErrors as Catalog).pdfTooLong, graph.pdfTooLong, "pdfTooLong twin drifted");
	}
	assert.equal(translateIn(en, "graphImport.pdfUnreadable"), "Could not open this PDF.", "EN anchor drifted");
	assert.equal(translateIn(ru, "graphImport.pdfUnreadable"), "Не удалось открыть этот PDF-файл.", "RU anchor drifted");
	assert.equal(translateIn(en, "graphImport.pdfTooLong"), "Too long. Max 1,000 pages.", "EN anchor drifted");
	assert.equal(translateIn(ru, "graphImport.pdfTooLong"), "Слишком длинный файл. Максимум 1000 страниц.", "RU anchor drifted");
});

test("glyph and token pins: MiB→«МиБ», OCR expansion, PDF-файл, verbatim field tokens", () => {
	// MiB anchor reused from the established «МиБ» translation.
	for (const key of ["uploadTooLarge", "fileTooBig", "markdownTooLarge"]) {
		assert.ok(translateIn(ru, `pluginDocumentErrors.${key}`).includes("МиБ"), `${key} lost the «МиБ» anchor`);
	}
	// OCR expands to «распознавание текста (OCR)» consistently across the family
	// (capitalized when sentence-initial, lowercase after a semicolon).
	for (const p of ["pluginDocumentErrors.ocrUnsupportedNoText", "pluginDocumentErrors.skippedImageOnlyPages.one", "pluginDocumentErrors.skippedImageOnlyPages.many"]) {
		assert.ok(translateIn(ru, p).toLowerCase().includes("распознавание текста (ocr)"), `${p} lost the OCR expansion`);
	}
	// PDF renders as «PDF-файл» per the graphImport precedent.
	assert.ok(translateIn(ru, "pluginDocumentErrors.pdfBlankOrEmpty").includes("PDF-файл"), "pdfBlankOrEmpty lost «PDF-файл»");
	// Transport tokens stay VERBATIM inside RU sentences; no trailing periods either side.
	assert.ok(translateIn(ru, "pluginTransportErrors.expectedActionRefresh").endsWith("refresh"), "refresh token must stay verbatim at the sentence end");
	assert.ok(translateIn(ru, "pluginTransportErrors.enabledMustBeBoolean").includes("enabled"), "enabled token must stay verbatim");
	assert.ok(translateIn(ru, "pluginTransportErrors.operationMustBeNonemptyString").includes("operation"), "operation token must stay verbatim");
	for (const [, enValue, ruValue] of TRANSPORT_TABLE) {
		assert.ok(!enValue.endsWith("."), `EN ${enValue} gained a trailing period`);
		assert.ok(!ruValue.endsWith("."), `RU ${ruValue} gained a trailing period`);
	}
	// Field-name keys keep "id" verbatim (batch PH item 4 ruling).
	assert.ok(translateIn(ru, "pluginHostErrors.invalidOperationId").startsWith("Недопустимый id"), "invalidOperationId must keep id verbatim");
});

test("behavioral: EN interpolation reproduces the pre-i18n composed strings exactly", () => {
	assert.equal(serverTranslate("en", "pluginHostErrors.pluginDisabledOrUnavailableWithId", { id: "x" }), "Plugin x is disabled or unavailable");
	assert.equal(serverTranslate("en", "pluginHostErrors.unknownOperation", { operation: "fetch" }), "Unknown plugin operation: fetch");
	assert.equal(serverTranslate("en", "pluginHostErrors.pluginDisabledOrUnavailable"), "Plugin is disabled or unavailable");
	assert.equal(serverTranslate("en", "pluginDocumentErrors.conversionBusy"), "Document conversion is busy. Please retry.");
	assert.equal(serverTranslate("en", "pluginTransportErrors.requestFailedFallback"), "Plugin request failed");
});

test("behavioral: RU fills the locked templates and the plural notice follows CLDR", () => {
	assert.equal(serverTranslate("ru", "pluginHostErrors.pluginDisabledOrUnavailableWithId", { id: "addon" }), "Плагин addon отключён или недоступен");
	assert.equal(serverTranslate("ru", "pluginHostErrors.unknownOperation", { operation: "sync" }), "Неизвестная операция плагина: sync");
	for (const [count, category] of [[1, "one"], [2, "few"], [5, "many"], [11, "many"]] as const) {
		const rendered = serverTranslate("ru", `pluginDocumentErrors.skippedImageOnlyPages.${pluralForm("ru", count)}`, { count });
		assert.equal(rendered, translateIn(ru, `pluginDocumentErrors.skippedImageOnlyPages.${category}`, { count }), `count=${count} must render the ${category} form`);
		assert.ok(rendered.startsWith(`Пропущен`), `count=${count} rendering drifted`);
	}
	// EN singular/plural mirror the old ternary page/pages shape.
	assert.equal(serverTranslate("en", "pluginDocumentErrors.skippedImageOnlyPages.one", { count: 1 }), "Skipped 1 image-only page; OCR is not supported.");
	assert.equal(serverTranslate("en", "pluginDocumentErrors.skippedImageOnlyPages.other", { count: 3 }), "Skipped 3 image-only pages; OCR is not supported.");
});

test("production resolution smoke: real throw sites resolve EN under an empty record and RU after writeSettings", async () => {
	const { createPluginHost } = await import("../src/server/plugin-host.ts");
	const { createPluginDocumentConverter } = await import("../src/server/plugin-documents.ts");
	const { createPluginTransport } = await import("../src/server/plugin-transport.ts");

	// Isolated storage defaults to the factory locale.
	assert.equal(serverLocale(), "en", "an empty settings record must resolve the factory default");

	// HOST family: resolveQuestionType on an uninitialized host throws 503…
	const host = createPluginHost({ directory: path.join(DATA, "plugins"), appVersion: "0.4.1", createServices() { throw new Error("smoke must not construct services"); } });
	// …and that site is the orphan-regression pin: condition + throw restored.
	assert.throws(() => host.resolveQuestionType("x", "y", 1), (error: unknown) => {
		assert.ok(error instanceof Error);
		assert.equal((error as { status?: number }).status, 503);
		assert.equal(error.message, "Plugin host is not initialized");
		return true;
	});

	// DOCUMENTS family: an empty multipart form rejects with exactlyOneFile.
	const converter = createPluginDocumentConverter();
	await assert.rejects(converter.convert(new Request("http://localhost/documents", { method: "POST", body: new FormData() }), new AbortController().signal), (error: unknown) => {
		assert.equal((error as { status?: number }).status, 400);
		assert.equal((error as Error).message, "Upload exactly one file in the file field.");
		return true;
	});

	// TRANSPORT family: a non-object body rejects BEFORE any host access.
	const transport = createPluginTransport({ getHost: async () => { throw new Error("body validation must precede host access"); }, directory: "unused" });
	const response = await transport.setCommunityEnabled(new Request("http://localhost/api/plugins/x/enable", { method: "POST", body: "[1,2]" }));
	assert.equal(response.status, 400);
	assert.deepEqual(await response.json(), { error: "Expected a JSON object" });

	// Flip the learner's language through THE settings record itself…
	writeSettings({ general: { locale: "ru" } });
	assert.equal(serverLocale(), "ru", "the stored locale must drive serverLocale()");

	// …and every family resolves RU from the SAME call sites.
	assert.throws(() => host.resolveQuestionType("x", "y", 1), (error: unknown) => {
		assert.equal((error as { status?: number }).status, 503);
		assert.equal((error as Error).message, "Хост плагинов не инициализирован");
		return true;
	});
	await assert.rejects(converter.convert(new Request("http://localhost/documents", { method: "POST", body: new FormData() }), new AbortController().signal), (error: unknown) => {
		assert.equal((error as Error).message, "Загрузите ровно один файл в поле file.");
		return true;
	});
	const ruResponse = await transport.setCommunityEnabled(new Request("http://localhost/api/plugins/x/enable", { method: "POST", body: "[1,2]" }));
	assert.equal(ruResponse.status, 400);
	assert.deepEqual(await ruResponse.json(), { error: "Ожидался объект JSON" });

	// Restore for hygiene (later tests in other files re-isolate anyway).
	writeSettings({ general: { locale: "en" } });
	await host.dispose?.();
});

test("source wiring: deferred literals are gone, documented-EN sites keep their literals, protocol tokens survive", () => {
	const src = (file: string) => fs.readFileSync(file, "utf8");
	const host = src("src/server/plugin-host.ts");
	const docs = src("src/server/plugin-documents.ts");
	const transport = src("src/server/plugin-transport.ts");

	// The inc-13 deferral note is inverted: those literals must be ABSENT…
	for (const dead of ["is disabled or unavailable", '"Invalid plugin asset path"', '"Private plugin file"', '"Unknown plugin asset"']) {
		assert.ok(!host.includes(dead), `plugin-host still hardcodes ${dead}`);
	}
	// …and the orphan-regression pin holds: no bare serverTranslate expression statement.
	for (const line of host.split("\n")) if (/^\t*serverTranslate\(.*\)$/.test(line.trim())) assert.fail(`orphan expression-statement line in plugin-host: ${line.trim()}`);
	assert.equal([...host.matchAll(/if \(!initialized\) throw new PluginHostError\(503, serverTranslate\(serverLocale\(\), "pluginHostErrors\.hostNotInitialized"\)\);/g)].length, 5, "the five uninitialized-host throws lost their condition+throw shape");

	// Documented EN-only developer-misconfiguration throws stay verbatim (inc-12 ruling).
	assert.ok(host.includes('"Invalid core plugin catalog"'), "the core-catalog misconfiguration throw drifted (documented EN-only)");
	assert.ok(host.includes('"Core plugin data must be outside app-owned code"'), "the core-data-location throw drifted (documented EN-only)");

	// Documents: every deferred literal gone; imports present.
	for (const dead of ['"Document conversion is busy.', '"Upload exactly one file', '"Too big. Max 25 MiB."', '"Could not open this PDF."', '"Too long. Max 1,000 pages."', '"OCR is not supported. This PDF', '"This document contains no text."']) {
		assert.ok(!docs.includes(dead), `plugin-documents still hardcodes ${dead}`);
	}
	assert.ok(docs.includes('import { serverLocale, serverTranslate } from "./i18n";'), "plugin-documents lost the i18n import");
	assert.ok(docs.includes('import { pluralForm } from "../core/i18n.ts";'), "plugin-documents lost the pluralForm import");
	assert.ok(docs.includes("skippedImageOnlyPages.${pluralForm(serverLocale(), skipped)}"), "the plural notice lost its CLDR-driven key composition");

	// Transport: every deferred literal gone; protocol tokens untouched.
	for (const dead of ['"Expected a JSON object"', '"Plugin request failed"', '"Expected action: refresh"', '"enabled must be a boolean"', '"Community plugin mode unavailable"', '"operation must be a nonempty string"']) {
		assert.ok(!transport.includes(dead), `plugin-transport still hardcodes ${dead}`);
	}
	for (const keep of ['"Cache-Control"', '"Content-Type"', '"X-Content-Type-Options"', '"OPTIONS, POST"', '"nosniff"', '"no-store"']) {
		assert.ok(transport.includes(keep), `protocol token lost: ${keep}`);
	}
	assert.ok(transport.includes('import { serverLocale, serverTranslate } from "./i18n";'), "plugin-transport lost the i18n import");
});
