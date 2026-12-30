/** Plugin catalog i18n guards (i18n wave, increment 14-rich-code-blocks).
 *  THE guarantees:
 *   1. pluginRichCodeBlocks block exists in BOTH catalogs with strict key parity
 *      and EXACTLY 37 leaves (the Google-locked key table, RCB-1..RCB-3+C1/C2);
 *   2. Every EN value is a byte-exact mirror of the source literal AND every
 *      RU value equals the Google-locked translation — the FULL table is
 *      embedded below and checked entry-by-entry against both catalogs;
 *   3. Typography/tokens preserved: leading-space line context, Cyrillic units
 *      МиБ/КиБ, guillemets «Расширенные блоки кода», schema tokens family/enabled
 *      VERBATIM, header tokens X:/M:, L:, K: VERBATIM, brand tokens SMILES/ABC/
 *      SVG/TeX VERBATIM;
 *   4. Locked-anchor twins: backend.revisionLimit ↔ pluginDrawingPad revisionLimit;
 *      labels align with the RU manifest-description terms;
 *   5. Isolation law honored: LH_DATA_DIR points at scratch dir BEFORE import;
 *   6. Every STATIC key reference in plugin sources resolves in both catalogs;
 *      dynamic families (timeoutExceeded plural categories, labelFor mapping) complete;
 *   7. Host-binding scoping wrappers present at BOTH activation seams (main/backend);
 *   8. Worker boundary: postMessage carries locale; worker-i18n.ts mirrors the
 *      catalog subset entry-by-entry (floor 7 keys × 2 locales) with delta semantics;
 *   9. Behavioral equivalence: thrown validator messages equal translateIn
 *      expectations on BOTH the enDefault fallback path and an injected-RU path;
 *  10. The generated shared enDefault map mirrors catalog EN values exactly (37);
 *  11. LABELS stays a verbatim EN mirror of catalog labels.* (drift guard);
 *  12. Production-resolution smoke through a mock full-path host ctx.t.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import en from "../messages/en.json";
import ru from "../messages/ru.json";
import { translateIn } from "../src/core/i18n.ts";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-plugin-rcb-catalog-data-"));
process.env.LH_DATA_DIR = DATA;
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

function leafPaths(node: Record<string, unknown>, prefix = "", out = new Set<string>()): Set<string> {
	for (const [k, v] of Object.entries(node)) {
		const p = prefix ? `${prefix}.${k}` : k;
		if (typeof v === "string") out.add(p);
		else if (v && typeof v === "object") leafPaths(v as Record<string, unknown>, p, out);
	}
	return out;
}

function resolveDotted(root: Record<string, unknown>, dotted: string): string | undefined {
	let node: unknown = root;
	for (const p of dotted.split(".")) {
		if (node == null || typeof node !== "object") return undefined;
		node = (node as Record<string, unknown>)[p];
	}
	return typeof node === "string" ? node : undefined;
}

// The authoritative inc-14 rich-code-blocks key table (Google AI Mode rounds
// RCB-1..RCB-3 + clarifications C1/C2). Format: [catalog-relative key, EN verbatim, RU locked].
const RCB_TABLE: readonly [string, string, string][] = [
	["labels.chemicalStructures", "Chemical structures", "Химические структуры"],
	["labels.musicalNotation", "Musical notation", "Ноты"],
	["labels.technicalDiagrams", "Technical diagrams", "Технические диаграммы"],
	["settings.invalidSettings", "Invalid Rich code blocks settings.", "Некорректные настройки плагина «Расширенные блоки кода»."],
	["settings.unsupportedVersion", "Unsupported Rich code blocks settings version; the saved file has not been changed.", "Неподдерживаемая версия настроек плагина «Расширенные блоки кода»; сохранённый файл не изменён."],
	["settings.unknownFields", "Unknown Rich code blocks settings fields.", "Неизвестные поля настроек плагина «Расширенные блоки кода»."],
	["settings.changeMissingBoth", "A family and boolean enabled value are required.", "Требуются поле family и логическое значение enabled."],
	["settings.changeUnknownFamily", "A known family and boolean enabled value are required.", "Требуются известное значение family и логическое значение enabled."],
	["limits.svgTooLarge", "Rendered SVG exceeds the 2 MiB limit.", "Отрисованный SVG превышает ограничение в 2 МиБ."],
	["limits.sourceExceedsKiB", "{language} source exceeds the {limit} KiB limit.", "Исходный код {language} превышает ограничение в {limit} КиБ."],
	["limits.emptySource", "Empty {language} source.", "Пустой исходный код {language}."],
	["render.smilesSingleMolecule", "Use one SMILES molecule per block, without prose or reaction notation.", "Используйте одну молекулу SMILES на блок без текстовых пояснений и записи реакций."],
	["render.abcHeaders", "ABC requires X:, M:, L: and K: headers.", "Для ABC требуются заголовки X:, M:, L: и K:."],
	["render.abcSingleTune", "Use one ABC tune per block.", "Используйте одну мелодию ABC на блок."],
	["render.abcNoScore", "ABC did not produce a score.", "ABC не сформировал партитуру."],
	["render.unsupportedLanguage", "Unsupported code-block language.", "Неподдерживаемый язык блока кода."],
	["svg.doctypeDeclarations", "SVG document declarations are not supported.", "Объявления документа SVG не поддерживаются."],
	["svg.invalidSvg", "The renderer did not produce a valid SVG.", "Отрисовщик не сформировал корректный SVG."],
	["svg.badDimensions", "SVG dimensions are missing or invalid.", "Размеры SVG отсутствуют или некорректны."],
	["svg.cyclicReferences", "Cyclic SVG references are not supported.", "Циклические ссылки SVG не поддерживаются."],
	["svg.expandedLimit", "SVG references exceed the 2 MiB expanded output limit.", "Ссылки SVG превышают ограничение в 2 МиБ после раскрытия."],
	["tex.queueFull", "The TeX render queue is full (16 waiting jobs).", "Очередь отрисовки TeX заполнена (16 ожидающих задач)."],
	// EN plural categories stay IDENTICAL (source renders statically); RU carries CLDR forms.
	["tex.timeoutExceeded.one", "TeX rendering exceeded {seconds} seconds.", "Отрисовка TeX превысила {seconds} секунду."],
	["tex.timeoutExceeded.few", "TeX rendering exceeded {seconds} seconds.", "Отрисовка TeX превысила {seconds} секунды."],
	["tex.timeoutExceeded.many", "TeX rendering exceeded {seconds} seconds.", "Отрисовка TeX превысила {seconds} секунд."],
	["tex.timeoutExceeded.other", "TeX rendering exceeded {seconds} seconds.", "Отрисовка TeX превысила {seconds} секунды."],
	["tex.invalidWorkerResult", "Invalid TeX worker result.", "Некорректный результат воркера TeX."],
	["tex.workerFailed", "The TeX worker failed.", "Ошибка воркера TeX."],
	["tex.workerUnreadable", "The TeX worker returned an unreadable result.", "Воркер TeX вернул нечитаемый результат."],
	["tex.cannotStart", "Could not start TeX rendering.", "Не удалось запустить отрисовку TeX."],
	["tex.resourcesLocal", "TeX resources must be local plugin assets.", "Ресурсы TeX должны быть локальными файлами плагина."],
	["tex.renderingCancelled", "Rendering cancelled.", "Отрисовка отменена."],
	["diagnostics.renderingFailed", "TeX rendering failed.", "Ошибка отрисовки TeX."],
	["diagnostics.lineContext", " Line {line}: {source}", " Строка {line}: {source}"],
	["diagnostics.compilationFailed", "TeX compilation failed: {details}", "Ошибка компиляции TeX: {details}"],
	["backend.disabled", "Rich code blocks is disabled.", "Плагин «Расширенные блоки кода» отключён."],
	["backend.revisionLimit", "Settings revision limit reached.", "Достигнут лимит ревизий настроек."],
];
test("pluginRichCodeBlocks block exists in both catalogs", () => {
	assert.ok(en.pluginRichCodeBlocks, "EN catalog missing pluginRichCodeBlocks");
	assert.ok(ru.pluginRichCodeBlocks, "RU catalog missing pluginRichCodeBlocks");
});

test("strict EN/RU key parity at exactly 37 leaves", () => {
	const enKeys = leafPaths(en.pluginRichCodeBlocks as Record<string, unknown>);
	const ruKeys = leafPaths(ru.pluginRichCodeBlocks as Record<string, unknown>);
	for (const k of enKeys) assert.ok(ruKeys.has(k), `EN-only key: ${k}`);
	for (const k of ruKeys) assert.ok(enKeys.has(k), `RU-only key: ${k}`);
	assert.equal(enKeys.size, 37, "EN leaf count drifted from the locked table");
	assert.equal(ruKeys.size, 37, "RU leaf count drifted from the locked table");
	assert.equal(RCB_TABLE.length, 37, "embedded table length drifted");
});

test("every embedded EN/RU pair matches BOTH catalogs byte-for-byte", () => {
	for (const [key, enValue, ruValue] of RCB_TABLE) {
		assert.equal(resolveDotted(en.pluginRichCodeBlocks as Record<string, unknown>, key), enValue, `EN drift: ${key}`);
		assert.equal(resolveDotted(ru.pluginRichCodeBlocks as Record<string, unknown>, key), ruValue, `RU drift: ${key}`);
	}
});

test("typography and verbatim tokens preserved on both sides", () => {
	// Leading space + colon structure of the line-context template, both locales.
	assert.equal((en.pluginRichCodeBlocks.diagnostics.lineContext).startsWith(" "), true, "EN lineContext leading space lost");
	assert.equal((ru.pluginRichCodeBlocks.diagnostics.lineContext).startsWith(" "), true, "RU lineContext leading space lost");
	assert.equal((en.pluginRichCodeBlocks.diagnostics.lineContext).includes("{line}: {source}"), true, "EN lineContext placeholders lost");
	assert.equal((ru.pluginRichCodeBlocks.diagnostics.lineContext).includes("{line}: {source}"), true, "RU lineContext placeholders lost");
	// Cyrillic IEC units (MiB→«МиБ», KiB→«КиБ» anchors).
	assert.equal((ru.pluginRichCodeBlocks.limits.svgTooLarge).includes("2 МиБ"), true, "RU МиБ unit lost");
	assert.equal((ru.pluginRichCodeBlocks.limits.sourceExceedsKiB).includes("{limit} КиБ"), true, "RU КиБ unit lost");
	assert.equal((ru.pluginRichCodeBlocks.svg.expandedLimit).includes("2 МиБ"), true, "RU expanded-limit МиБ lost");
	// Brand endonym in guillemets inside settings sentences.
	assert.equal((ru.pluginRichCodeBlocks.settings.invalidSettings).includes("\u00ab\u0420\u0430\u0441\u0448\u0438\u0440\u0435\u043d\u043d\u044b\u0435 \u0431\u043b\u043e\u043a\u0438 \u043a\u043e\u0434\u0430\u00bb"), true, "RU brand guillemets lost");
	assert.equal((ru.pluginRichCodeBlocks.backend.disabled).includes("\u00ab\u0420\u0430\u0441\u0448\u0438\u0440\u0435\u043d\u043d\u044b\u0435 \u0431\u043b\u043e\u043a\u0438 \u043a\u043e\u0434\u0430\u00bb"), true, "RU backend brand guillemets lost");
	// Schema tokens stay VERBATIM in RU per the established precedent.
	assert.equal((ru.pluginRichCodeBlocks.settings.changeMissingBoth).includes("family"), true, "RU family verbatim lost");
	assert.equal((ru.pluginRichCodeBlocks.settings.changeMissingBoth).includes("enabled"), true, "RU enabled verbatim lost");
	assert.equal((ru.pluginRichCodeBlocks.settings.changeUnknownFamily).includes("family"), true, "RU changeUnknownFamily family verbatim lost");
	// Header tokens X:, M:, L:, K: stay VERBATIM; ABC/SMILES/SVG/TeX brands too.
	assert.equal((ru.pluginRichCodeBlocks.render.abcHeaders).includes("X:, M:, L: \u0438 K:"), true, "RU header tokens lost");
	assert.equal((en.pluginRichCodeBlocks.render.smilesSingleMolecule).includes("SMILES"), true, "EN SMILES token lost");
	assert.equal((ru.pluginRichCodeBlocks.tex.queueFull).includes("TeX"), true, "RU TeX token lost");
	// Queue limit is a hard constant: literal 16 pinned on BOTH sides.
	assert.equal((en.pluginRichCodeBlocks.tex.queueFull).includes("(16 waiting jobs)"), true, "EN queue literal lost");
	assert.equal((ru.pluginRichCodeBlocks.tex.queueFull).includes("(16 \u043e\u0436\u0438\u0434\u0430\u044e\u0449\u0438\u0445 \u0437\u0430\u0434\u0430\u0447)"), true, "RU queue literal lost");
});

test("RU differs from EN everywhere (no silent passthrough)", () => {
	for (const [key] of RCB_TABLE) {
		const enV = resolveDotted(en.pluginRichCodeBlocks as Record<string, unknown>, key);
		const ruV = resolveDotted(ru.pluginRichCodeBlocks as Record<string, unknown>, key);
		assert.notEqual(enV, ruV, `${key}: RU equals EN (untranslated?)`);
	}
});

test("timeout plural group: real nesting, complete categories, EN identical across them", () => {
	const enTex = en.pluginRichCodeBlocks.tex as Record<string, unknown>;
	const ruTex = ru.pluginRichCodeBlocks.tex as Record<string, unknown>;
	const enGroup = enTex.timeoutExceeded as Record<string, unknown>;
	const ruGroup = ruTex.timeoutExceeded as Record<string, unknown>;
	assert.ok(enGroup && typeof enGroup === "object", "EN timeoutExceeded missing or not nested");
	assert.ok(ruGroup && typeof ruGroup === "object", "RU timeoutExceeded missing or not nested");
	const cats = ["one", "few", "many", "other"];
	for (const c of cats) {
		assert.equal(typeof enGroup[c], "string", `EN category missing: ${c}`);
		assert.equal(typeof ruGroup[c], "string", `RU category missing: ${c}`);
	}
	// The source renders statically → all four EN categories must be byte-identical.
	assert.equal(new Set(cats.map(c => enGroup[c])).size, 1, "EN plural categories diverge");
	// RU carries distinct grammatical forms (one vs many differ at least).
	assert.notEqual(ruGroup.one, ruGroup.many, "RU one/many forms collapsed");
});

test("locked-anchor twins align with drawing-pad and manifest description", () => {
	// Mechanical twin: revision limit sentence shared verbatim with Drawing Pad.
	assert.equal(ru.pluginDrawingPad.errors.revisionLimit, "Достигнут лимит ревизий настроек.");
	assert.equal(ru.pluginRichCodeBlocks.backend.revisionLimit, ru.pluginDrawingPad.errors.revisionLimit);
	// Labels align with the terms already used in the RU manifest description.
	const desc = String(ru.pluginManifests["rich-code-blocks"].description);
	assert.equal(desc.includes("\u0445\u0438\u043c\u0438\u0447\u0435\u0441\u043a\u0438\u0435 \u0441\u0442\u0440\u0443\u043a\u0442\u0443\u0440\u044b"), true, "manifest description lacks «химические структуры»");
	assert.equal(desc.includes("\u0442\u0435\u0445\u043d\u0438\u0447\u0435\u0441\u043a\u0438\u0435 \u0434\u0438\u0430\u0433\u0440\u0430\u043c\u043c\u044b"), true, "manifest description lacks «технические диаграммы»");
	assert.equal(ru.pluginRichCodeBlocks.labels.chemicalStructures, "\u0425\u0438\u043c\u0438\u0447\u0435\u0441\u043a\u0438\u0435 \u0441\u0442\u0440\u0443\u043a\u0442\u0443\u0440\u044b");
	assert.equal(ru.pluginRichCodeBlocks.labels.technicalDiagrams, "\u0422\u0435\u0445\u043d\u0438\u0447\u0435\u0441\u043a\u0438\u0435 \u0434\u0438\u0430\u0433\u0440\u0430\u043c\u043c\u044b");
});
// ── wiring guards ──

const PLUGIN_SRC = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), "plugins", "rich-code-blocks", "src");
const GENERATED = new Set(["i18n-defaults.ts", "worker-i18n.ts"]);

function readSrc(name: string): string {
	return fs.readFileSync(path.join(PLUGIN_SRC, name), "utf8");
}

test("every static key reference resolves in BOTH catalogs", () => {
	// Covers tr("…"), t("…") AND the method form this.translate("…") used by render.ts.
	const KEYCALL = /\b(?:tr|t)\(\s*(['"])([\w.]+)\1/g;
	const METHODCALL = /\bthis\.translate\(\s*(['"])([\w.]+)\1/g;
	const referenced = new Set<string>();
	for (const f of fs.readdirSync(PLUGIN_SRC).filter(n => n.endsWith(".ts") && !GENERATED.has(n))) {
		const src = readSrc(f);
		let m: RegExpExecArray | null;
		KEYCALL.lastIndex = 0;
		while ((m = KEYCALL.exec(src)) !== null) { const k = m[2]; if (k !== undefined) referenced.add(k); }
		METHODCALL.lastIndex = 0;
		while ((m = METHODCALL.exec(src)) !== null) { const k = m[2]; if (k !== undefined) referenced.add(k); }
	}
	assert.ok(referenced.size >= 30, `suspiciously few references scanned: ${referenced.size}`);
	for (const key of referenced) {
		assert.notEqual(resolveDotted(en.pluginRichCodeBlocks as Record<string, unknown>, key), undefined, `EN missing: ${key}`);
		assert.notEqual(resolveDotted(ru.pluginRichCodeBlocks as Record<string, unknown>, key), undefined, `RU missing: ${key}`);
	}
});

test("dynamic families complete: plural categories and per-family label resolution", () => {
	// timeoutExceeded categories are selected dynamically at the TexRunner call site.
	for (const cat of [en, ru]) {
		const tex = ((cat as Record<string, unknown>).pluginRichCodeBlocks as Record<string, unknown>).tex as Record<string, unknown>;
		for (const c of ["one", "few", "many", "other"]) assert.equal(typeof tex.timeoutExceeded && typeof (tex.timeoutExceeded as Record<string, unknown>)[c], "string", `timeoutExceeded.${c} missing`);
	}
	// main.ts labelFor must statically cover ALL THREE families with explicit tr() calls.
	const main = readSrc("main.ts");
	assert.match(main, /family === "chemicalStructures" \? tr\("labels\.chemicalStructures"\)/);
	assert.match(main, /family === "musicalNotation" \? tr\("labels\.musicalNotation"\)/);
	assert.match(main, /: tr\("labels\.technicalDiagrams"\)/);
	// render.ts aria-label resolution covers all three languages explicitly.
	const render = readSrc("render.ts");
	assert.match(render, /this\.translate\("labels\.chemicalStructures"\)/);
	assert.match(render, /this\.translate\("labels\.musicalNotation"\)/);
	assert.match(render, /this\.translate\("labels\.technicalDiagrams"\)/);
});

test("host-binding scoping wrappers present at both activation seams", () => {
	for (const f of ["main.ts", "backend.ts"]) {
		const src = readSrc(f);
		assert.match(src, /const hostT = typeof ctx\?\.t === 'function' \? ctx\.t : undefined;/, `${f}: hostT binding missing`);
		assert.match(src, /hostT\('pluginRichCodeBlocks\.' \+ key, values\)/, `${f}: namespace prefix missing`);
		assert.match(src, /from "\.\/i18n-defaults\.ts"/, `${f}: enDefault import missing`);
	}
});

test("worker boundary carries locale and mirrors the catalog subset", async () => {
	// The runner must send its locale snapshot; functions cannot cross postMessage.
	const runner = readSrc("tex-runner.ts");
	assert.match(runner, /postMessage\(\{ id: job\.id, source: job\.source, resourcesUrl: this\.resourcesUrl\.href, locale: this\.locale \}\)/);
	// The worker selects its embedded table by that locale with delta semantics.
	const worker = readSrc("tex-worker.ts");
	assert.match(worker, /workerTranslate\(typeof data\.locale === "string" \? data\.locale : "en"\)/);
	// Generated worker module: every entry equals the catalog value byte-for-byte (both locales).
	const wsrc = readSrc("worker-i18n.ts");
	const WORKER_KEYS = ["limits.sourceExceedsKiB", "limits.emptySource", "limits.svgTooLarge", "tex.resourcesLocal", "diagnostics.renderingFailed", "diagnostics.lineContext", "diagnostics.compilationFailed"];
	for (const [tableName, cat] of [["workerEn", en], ["workerRu", ru]] as const) {
		const block = wsrc.match(new RegExp("const " + tableName + ": Record<string, string> = \\{([\\s\\S]*?)\\n\\};"));
		assert.ok(block, `${tableName} map not found`);
		const entries = [...(block?.[1] ?? "").matchAll(/^ {2}"([\w.]+)": (.+),$/gm)];
		assert.equal(entries.length, WORKER_KEYS.length, `${tableName}: expected exactly ${WORKER_KEYS.length} entries`);
		for (const entry of entries) {
			const key = entry[1], rawValue = entry[2];
			if (typeof key !== "string" || typeof rawValue !== "string") assert.fail(`${tableName}: malformed map line`);
			assert.equal(resolveDotted((cat as Record<string, unknown>).pluginRichCodeBlocks as Record<string, unknown>, key), JSON.parse(rawValue), `${tableName}:${key} diverges from catalog`);
		}
	}
	// Delta semantics: non-RU locales resolve to the EN mirror.
	const mod = await import("../plugins/rich-code-blocks/src/worker-i18n.ts");
	assert.equal(mod.workerTranslate("ru")("tex.resourcesLocal"), ru.pluginRichCodeBlocks.tex.resourcesLocal);
	assert.equal(mod.workerTranslate("de")("tex.resourcesLocal"), en.pluginRichCodeBlocks.tex.resourcesLocal);
	assert.equal(mod.workerTranslate(undefined as unknown as string)("tex.resourcesLocal"), en.pluginRichCodeBlocks.tex.resourcesLocal);
	assert.equal(mod.workerTranslate("ru")("nope.missing"), "nope.missing");
	// Interpolation through the worker selector matches translateIn expectations.
	assert.equal(mod.workerTranslate("ru")("limits.sourceExceedsKiB", { language: "tikz", limit: 32 }),
		translateIn(ru as Record<string, unknown>, "pluginRichCodeBlocks.limits.sourceExceedsKiB", { language: "tikz", limit: 32 }));
});
test("generated shared enDefault mirrors catalog EN entry-by-entry", () => {
	const src = readSrc("i18n-defaults.ts");
	const block = src.match(/const templates: Record<string, string> = \{([\s\S]*?)\n {2}\};/);
	assert.ok(block, "templates map not found in i18n-defaults.ts");
	const body = block === null ? "" : block[1] ?? "";
	const entries = [...body.matchAll(/^ {4}"([\w.]+)": (.+),$/gm)];
	assert.equal(entries.length, 37, `extracted ${entries.length} entries (expected exactly 37) — format drifted?`);
	for (const entry of entries) {
		const key = entry[1], rawValue = entry[2];
		if (typeof key !== "string" || typeof rawValue !== "string") assert.fail("malformed map line");
		assert.equal(resolveDotted(en.pluginRichCodeBlocks as Record<string, unknown>, key), JSON.parse(rawValue), `${key}: enDefault diverges from catalog EN`);
	}
});

test("LABELS export stays a verbatim EN mirror of catalog labels.*", async () => {
	const mod = await import("../plugins/rich-code-blocks/src/contract.ts");
	assert.equal(mod.LABELS.chemicalStructures, resolveDotted(en.pluginRichCodeBlocks as Record<string, unknown>, "labels.chemicalStructures"));
	assert.equal(mod.LABELS.musicalNotation, resolveDotted(en.pluginRichCodeBlocks as Record<string, unknown>, "labels.musicalNotation"));
	assert.equal(mod.LABELS.technicalDiagrams, resolveDotted(en.pluginRichCodeBlocks as Record<string, unknown>, "labels.technicalDiagrams"));
});

test("validator fallbacks equal catalog-resolved expectations (behavioral)", async () => {
	const mod = await import("../plugins/rich-code-blocks/src/contract.ts");
	const ruTranslator = (key: string, values?: Record<string, unknown>): string =>
		translateIn(ru as Record<string, unknown>, "pluginRichCodeBlocks." + key, values);
	const expectEn = (dotted: string, values?: Record<string, unknown>): string =>
		translateIn(en as Record<string, unknown>, "pluginRichCodeBlocks." + dotted, values);
	const thrown = (fn: () => unknown): string => {
		try { fn(); } catch (error) { return error instanceof Error ? error.message : String(error); }
		assert.fail("expected throw");
	};
	// Default-parameter path: enDefault must equal the EN catalog rendering.
	assert.equal(thrown(() => mod.parseSettings(null)), expectEn("settings.invalidSettings"));
	assert.equal(thrown(() => mod.parseSettings({ version: 2 })), expectEn("settings.unsupportedVersion"));
	assert.equal(thrown(() => mod.parseSettings({ version: 1, revision: 0, bogus: true })), expectEn("settings.unknownFields"));
	assert.equal(thrown(() => mod.parseChange(null)), expectEn("settings.changeMissingBoth"));
	assert.equal(thrown(() => mod.parseChange({ family: "nope", enabled: true })), expectEn("settings.changeUnknownFamily"));
	assert.equal(thrown(() => mod.checkSource("tikz", "x".repeat(32 * 1024 + 1))), expectEn("limits.sourceExceedsKiB", { language: "tikz", limit: 32 }));
	assert.equal(thrown(() => mod.checkSource("smiles", "   ")), expectEn("limits.emptySource", { language: "smiles" }));
	assert.equal(thrown(() => mod.checkSvgSize("y".repeat(2 * 1024 * 1024 + 1))), expectEn("limits.svgTooLarge"));
	// Injected-RU path: same functions under an RU translator must equal RU renderings.
	assert.equal(thrown(() => mod.parseSettings(null, ruTranslator)), translateIn(ru as Record<string, unknown>, "pluginRichCodeBlocks.settings.invalidSettings"));
	assert.equal(thrown(() => mod.parseChange(null, ruTranslator)), translateIn(ru as Record<string, unknown>, "pluginRichCodeBlocks.settings.changeMissingBoth"));
	assert.equal(thrown(() => mod.checkSource("abc", "", ruTranslator)), translateIn(ru as Record<string, unknown>, "pluginRichCodeBlocks.limits.emptySource", { language: "abc" }));
});

test("production-resolution smoke: scoped host ctx.t resolves real catalog keys", () => {
	const scopedFor = (cat: Record<string, unknown>) => {
		const hostT = (key: string, values?: Record<string, unknown>): string => translateIn(cat, key, values);
		return (key: string, values?: Record<string, unknown>): string => hostT("pluginRichCodeBlocks." + key, values);
	};
	const enScoped = scopedFor(en as Record<string, unknown>);
	const ruScoped = scopedFor(ru as Record<string, unknown>);
	const samples: [string, string][] = [
		["backend.disabled", "Плагин «Расширенные блоки кода» отключён."],
		["tex.queueFull", "Очередь отрисовки TeX заполнена (16 ожидающих задач)."],
		["render.abcNoScore", "ABC не сформировал партитуру."],
		["svg.cyclicReferences", "Циклические ссылки SVG не поддерживаются."],
		["diagnostics.compilationFailed", "Ошибка компиляции TeX: Undefined control sequence."],
	];
	for (const [key, expectedRu] of samples) {
		const resolved = ruScoped(key, key === "diagnostics.compilationFailed" ? { details: "Undefined control sequence." } : undefined);
		assert.notEqual(resolved, "pluginRichCodeBlocks." + key, `${key}: unresolved through the scoped wrapper`);
		assert.equal(resolved, expectedRu, `${key}: RU smoke mismatch`);
	}
	// Interpolated limits resolve placeholders through the wrapper in both locales.
	assert.equal(ruScoped("limits.sourceExceedsKiB", { language: "tikz", limit: 32 }), "Исходный код tikz превышает ограничение в 32 КиБ.");
	assert.equal(enScoped("limits.sourceExceedsKiB", { language: "smiles", limit: 2 }), "smiles source exceeds the 2 KiB limit.");
	// Plural category selection yields grammatical RU forms and byte-identical EN.
	assert.equal(ruScoped(`tex.timeoutExceeded.${"many"}`, { seconds: 10 }), "Отрисовка TeX превысила 10 секунд.");
	assert.equal(enScoped(`tex.timeoutExceeded.${"one"}`, { seconds: 1 }), "TeX rendering exceeded 1 seconds.");
	// Unknown keys surface the PREFIXED raw key (loud failure, documented contract).
	assert.equal(ruScoped("nope.missing"), "pluginRichCodeBlocks.nope.missing");
});