/** Plugin catalog i18n guards (i18n wave, increment 14-drawing-pad).
 *  THE guarantees:
 *   1. pluginDrawingPad block exists in BOTH catalogs with strict key parity
 *      and EXACTLY 75 leaves (the Google-locked key table);
 *   2. Every EN value is a byte-exact mirror of the source literal AND every
 *      RU value equals the Google-locked translation — the FULL table is
 *      embedded below and checked entry-by-entry against both catalogs;
 *   3. Special glyphs/typography preserved: ellipsis …, leading-space middle
 *      dot, multiplication sign × (U+00D7), ASCII apostrophe, guillemets « »,
 *      EN "50%" vs RU «50 %», schema field names VERBATIM
 *      (imageScale/darkInkColor/lightInkColor/sessionId);
 *   4. Locked-anchor twins carry identical RU values across surfaces
 *      («Холст» ↔ manifest name; «Очистить» ↔ pluginFlashcards.dialogs.clear;
 *      «Рука» action ↔ tool; Задача/Вопрос case-variants of locked anchors);
 *   5. Isolation law honored: LH_DATA_DIR points at scratch dir BEFORE import;
 *   6. Every STATIC key reference in plugin sources (tr(/t(/this.translate())
 *      resolves in both catalogs; no catalog leaf is left unreferenced;
 *   7. Host-binding scoping wrappers present at ALL FIVE activation seams
 *      (main/sheet/reference/theme/backend);
 *   8. CSS-hook stability: styles.css [data-tool="…"] selectors stay literal
 *      locale-independent hooks while visible labels translate;
 *   9. Behavioral equivalence: thrown validator messages equal translateIn
 *      expectations over the real catalogs on BOTH the enDefault fallback path
 *      and the injected-RU-translator path;
 *  10. The generated shared enDefault map mirrors catalog EN values
 *      entry-by-entry (exactly 75) with interpolation semantics identical to
 *      translateIn (incl. empty-placeholder double-space preservation);
 *  11. Production-resolution smoke: a mock full-path host ctx.t wrapped with
 *      the namespace prefix resolves sample keys (plain + interpolated) in
 *      both locales; unknown keys return the prefixed raw key.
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

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-plugin-dp-catalog-data-"));
process.env.LH_DATA_DIR = DATA;
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

// Helper: collect all leaf paths from a nested object.
function leafPaths(node: Record<string, unknown>, prefix = "", out = new Set<string>()): Set<string> {
	for (const [k, v] of Object.entries(node)) {
		const p = prefix ? `${prefix}.${k}` : k;
		if (typeof v === "string") out.add(p);
		else if (v && typeof v === "object") leafPaths(v as Record<string, unknown>, p, out);
	}
	return out;
}

/** Resolve a dotted key inside a catalog root; undefined when absent/non-string. */
function resolveDotted(root: Record<string, unknown>, dotted: string): string | undefined {
	let node: unknown = root;
	for (const p of dotted.split(".")) {
		if (node == null || typeof node !== "object") return undefined;
		node = (node as Record<string, unknown>)[p];
	}
	return typeof node === "string" ? node : undefined;
}

// The authoritative inc-14 drawing-pad key table (Google AI Mode rounds
// DP-1..DP-4b). Format: [catalog-relative key, EN verbatim, RU locked].
const DP_KEYS: readonly [string, string, string][] = [
	["meta.surfaceTitle", "Drawing pad", "Холст"],
	["actions.draw", "Draw", "Рисовать"],
	["actions.drawUnsent", "Draw (unsent)", "Рисовать (не отправлено)"],
	["actions.undoDrawing", "Undo drawing", "Отменить действие на холсте"],
	["actions.togglePenEraser", "Toggle pen/eraser", "Переключить карандаш и ластик"],
	["actions.hand", "Hand", "Рука"],
	["actions.pen", "Pen", "Карандаш"],
	["actions.eraser", "Eraser", "Ластик"],
	["actions.zoomOut", "Zoom drawing out", "Уменьшить масштаб холста"],
	["actions.zoomIn", "Zoom drawing in", "Увеличить масштаб холста"],
	["actions.resetZoom", "Reset drawing zoom", "Сбросить масштаб холста"],
	["tools.pen", "Pen", "Карандаш"],
	["tools.eraser", "Eraser", "Ластик"],
	["tools.hand", "Hand", "Рука"],
	["tools.undo", "Undo", "Отменить"],
	["tools.clear", "Clear", "Очистить"],
	["tools.zoomOut", "Zoom out", "Уменьшить масштаб"],
	["tools.zoomIn", "Zoom in", "Увеличить масштаб"],
	["tools.resetZoom", "Reset zoom to 100%", "Сбросить масштаб до 100 %"],
	["sheet.sheetAria", "Drawing sheet", "Лист для рисования"],
	["sheet.frozenReferenceAlt", "Frozen question reference", "Зафиксированный снимок условия задачи"],
	["sheet.canvasAria", "Draw with a mouse or pen; pan with Hand or a right mouse drag", "Рисуйте мышью или пером; перемещайте вид инструментом «Рука» или перетаскиванием правой кнопкой мыши"],
	["sheet.preparing", "Preparing drawing sheet\u2026", "Подготовка листа для рисования\u2026"],
	["sheet.preparingQuestion", "Preparing the question\u2026", "Подготовка вопроса\u2026"],
	["sheet.toolsAria", "Drawing tools. {tool} selected.", "Инструменты рисования. Активный инструмент: {tool}."],
	["sheet.prepareFailed", "Could not prepare the question. {error} Turn Show question off and on to try again.", "Не удалось подготовить вопрос. {error} Выключите и снова включите «Показывать вопрос», чтобы повторить попытку."],
	["reference.problem", "Problem", "Задача"],
	["reference.probe", "Probe", "Зондирующий вопрос"],
	["reference.recall", "Recall", "Воспроизведение"],
	["reference.prediction", "Prediction", "Прогноз"],
	["reference.check", "Check", "Проверка"],
	["reference.explain", "Explain", "Объяснение"],
	["reference.question", "Question", "Вопрос"],
	["reference.extraUnknown", "I don't know", "Не знаю"],
	["reference.extraOther", "Other\u2026", "Другое\u2026"],
	["reference.multiSelectSuffix", " \u00b7 select all that apply", " \u00b7 выберите все подходящие"],
	["settings.darkInkLabel", "Dark mode ink color", "Цвет чернил в тёмной теме"],
	["settings.lightInkLabel", "Light mode ink color", "Цвет чернил в светлой теме"],
	["settings.imageScaleLabel", "Image scale", "Масштаб изображения"],
	["settings.inkDescription", "Six-digit hex color. Recolors all unsent ink when this app theme mode is active.", "Шестнадцатеричный цвет из шести символов. Перекрашивает все неотправленные штрихи, когда активна эта тема приложения."],
	["settings.imageScaleDescription", "Export percentage (default 50%). Applied before the fixed 2000 \u00d7 2000 pixel cap. Does not change the drawing surface.", "Процент при экспорте (по умолчанию 50 %). Применяется до фиксированного ограничения 2000 \u00d7 2000 пикселей. Не изменяет размер области рисования."],
	["settings.showQuestionLabel", "Show question", "Показывать вопрос"],
	["settings.showQuestionDescription", "Show the question on the drawing pad and include it in the image you send. Off by default.", "Показывать вопрос на холсте и включать его в отправляемое изображение. По умолчанию выключено."],
	["errors.percentRange", "Enter a percentage greater than 0 and at most 100.", "Введите значение в процентах больше 0 и не больше 100."],
	["errors.expectedImageScale", "Expected an imageScale setting.", "Ожидается параметр imageScale."],
	["errors.hexColorHint", "Use a six-digit hex color, for example #facc15.", "Используйте шестнадцатеричный цвет из шести символов, например #facc15."],
	["errors.invalidSettings", "Invalid Drawing Pad settings.", "Некорректные настройки плагина «Холст»."],
	["errors.invalidRevision", "Invalid Drawing Pad settings revision.", "Некорректная ревизия настроек плагина «Холст»."],
	["errors.exactlyOneInk", "Expected exactly one darkInkColor or lightInkColor setting.", "Ожидается ровно один параметр: darkInkColor или lightInkColor."],
	["errors.validSessionId", "Expected a valid sessionId.", "Ожидается корректный идентификатор sessionId."],
	["errors.revisionLimit", "Settings revision limit reached.", "Достигнут лимит ревизий настроек."],
	["errors.disabled", "Drawing Pad is disabled.", "Плагин «Холст» отключён."],
	["errors.noViewContext", "This LearnHarness build does not expose the session view context required by Drawing Pad.", "Эта сборка LearnHarness не предоставляет контекст представления сессии, необходимый плагину «Холст»."],
	["errors.sheetReset", "The captured drawing sheet was reset. Review the current input and submit again.", "Захваченный лист для рисования был сброшен. Проверьте текущий ввод и отправьте ответ повторно."],
	["errors.kindChanged", "Drawing session kind changed.", "Изменился тип сессии рисования."],
	["errors.requiresSessionView", "Drawing Pad requires a session view.", "Плагину «Холст» требуется открытая сессия."], // Google batch: «представление» → «открытая сессия» (калька).
	["errors.expectedShowQuestion", "Expected a showQuestion setting.", "Ожидается параметр showQuestion."],
	["errors.invalidQuestionSetting", "Invalid Drawing Pad question setting.", "Некорректный параметр вопроса плагина «Холст»."],
	["capture.readCanvas", "Could not read the drawing canvas.", "Не удалось прочитать данные области рисования."],
	["capture.sheetNotVisible", "The drawing sheet is not visible.", "Лист для рисования не отображается."],
	["capture.unavailableBrowser", "Drawing is unavailable in this browser.", "Рисование недоступно в этом браузере."],
	["capture.referenceNotVisible", "The question reference is not visible.", "Снимок условия задачи не отображается."],
	["capture.incomplete", "Could not capture the complete question reference.", "Не удалось захватить снимок условия задачи полностью."],
	["capture.noInk", "No visible ink could be captured. Your drawing has been kept.", "Не удалось захватить видимые штрихи. Ваш рисунок сохранён."],
	["capture.noInkAtResolution", "No visible ink could be captured at the export resolution. Your drawing has been kept.", "Не удалось захватить видимые штрихи в разрешении экспорта. Ваш рисунок сохранён."],
	["capture.exportFailed", "Could not export your drawing. Your drawing has been kept.", "Не удалось экспортировать ваш рисунок. Ваш рисунок сохранён."],
	["capture.encodeFailed", "Could not encode your drawing. Your drawing has been kept.", "Не удалось закодировать ваш рисунок. Ваш рисунок сохранён."],
	["capture.boundsCannotExport", "The drawing bounds cannot be exported. Your drawing has been kept.", "Невозможно экспортировать границы рисунка. Ваш рисунок сохранён."],
	["capture.poseConfirmFailed", "Could not confirm the current practice problem. Your drawing has been kept.", "Не удалось подтвердить текущую тренировочную задачу. Ваш рисунок сохранён."],
	["capture.createCanvas", "Could not create the drawing canvas.", "Не удалось создать область рисования."],
	["fonts.encode", "Could not encode a reference font.", "Не удалось закодировать шрифт снимка условия задачи."],
	["fonts.read", "Could not read a reference font.", "Не удалось прочитать шрифт снимка условия задачи."],
	["fonts.inspect", "Could not inspect the font stylesheet {href}.", "Не удалось проверить таблицу стилей шрифтов {href}."],
	["fonts.load", "Could not load a reference font ({status}).", "Не удалось загрузить шрифт снимка условия задачи ({status})."],
	["fonts.empty", "A reference font was empty.", "Шрифт снимка условия задачи оказался пустым."]
];
test("pluginDrawingPad block exists in both catalogs", () => {
	assert.ok(en.pluginDrawingPad, "EN catalog missing pluginDrawingPad");
	assert.ok(ru.pluginDrawingPad, "RU catalog missing pluginDrawingPad");
});

test("strict EN/RU key parity at exactly 75 leaves", () => {
	const enKeys = leafPaths(en.pluginDrawingPad as Record<string, unknown>);
	const ruKeys = leafPaths(ru.pluginDrawingPad as Record<string, unknown>);
	for (const k of enKeys) assert.ok(ruKeys.has(k), `EN-only key: ${k}`);
	for (const k of ruKeys) assert.ok(enKeys.has(k), `RU-only key: ${k}`);
	assert.equal(enKeys.size, 75, "EN leaf count drifted from the locked table");
	assert.equal(ruKeys.size, 75, "RU leaf count drifted from the locked table");
	assert.equal(DP_KEYS.length, 75, "embedded table length drifted");
});

test("every embedded EN/RU pair matches BOTH catalogs byte-for-byte", () => {
	for (const [key, enValue, ruValue] of DP_KEYS) {
		assert.equal(resolveDotted(en.pluginDrawingPad as Record<string, unknown>, key), enValue, `EN drift: ${key}`);
		assert.equal(resolveDotted(ru.pluginDrawingPad as Record<string, unknown>, key), ruValue, `RU drift: ${key}`);
	}
});

test("special glyphs and typography preserved on both sides", () => {
	// Ellipsis (U+2026) on preparing + preparingQuestion + extraOther, both locales.
	assert.equal((en.pluginDrawingPad.sheet.preparing).endsWith("\u2026"), true, "EN ellipsis lost");
	assert.equal((ru.pluginDrawingPad.sheet.preparing).endsWith("\u2026"), true, "RU ellipsis lost");
	assert.equal((en.pluginDrawingPad.sheet.preparingQuestion).endsWith("\u2026"), true, "EN preparingQuestion ellipsis lost");
	assert.equal((ru.pluginDrawingPad.sheet.preparingQuestion).endsWith("\u2026"), true, "RU preparingQuestion ellipsis lost");
	assert.equal((en.pluginDrawingPad.reference.extraOther).endsWith("\u2026"), true, "EN extraOther ellipsis lost");
	assert.equal((ru.pluginDrawingPad.reference.extraOther).endsWith("\u2026"), true, "RU extraOther ellipsis lost");
	// Leading space + middle dot (U+00B7) on both sides of the multi-select suffix.
	assert.equal(en.pluginDrawingPad.reference.multiSelectSuffix.startsWith(" \u00b7"), true, "EN leading-space middle dot lost");
	assert.equal(ru.pluginDrawingPad.reference.multiSelectSuffix.startsWith(" \u00b7"), true, "RU leading-space middle dot lost");
	// Multiplication sign (U+00D7) kept; EN tight "50%" vs RU spaced «50 %».
	assert.equal(en.pluginDrawingPad.settings.imageScaleDescription.includes("2000 \u00d7 2000"), true, "EN multiplication sign lost");
	assert.equal(ru.pluginDrawingPad.settings.imageScaleDescription.includes("2000 \u00d7 2000"), true, "RU multiplication sign lost");
	assert.equal(en.pluginDrawingPad.settings.imageScaleDescription.includes("(default 50%)"), true, "EN tight percent lost");
	assert.equal(ru.pluginDrawingPad.settings.imageScaleDescription.includes("50 %"), true, "RU spaced percent lost");
	// ASCII apostrophe (U+0027) in "I don't know" — not a typographic quote.
	assert.equal(en.pluginDrawingPad.reference.extraUnknown.includes("'"), true, "EN ASCII apostrophe lost");
	assert.equal(en.pluginDrawingPad.reference.extraUnknown.charCodeAt(5), 39, "EN apostrophe is not U+0027");
	// Guillemets around the settings label inside the failure banner (RU side).
	assert.equal(ru.pluginDrawingPad.sheet.prepareFailed.includes("\u00ab\u041f\u043e\u043a\u0430\u0437\u044b\u0432\u0430\u0442\u044c \u0432\u043e\u043f\u0440\u043e\u0441\u00bb"), true, "RU guillemets around «Показывать вопрос» lost");
	// Schema field names stay VERBATIM in RU per the facts/propositions/cards precedent.
	assert.equal(ru.pluginDrawingPad.errors.expectedImageScale.includes("imageScale"), true, "RU imageScale verbatim lost");
	assert.equal(ru.pluginDrawingPad.errors.validSessionId.includes("sessionId"), true, "RU sessionId verbatim lost");
	assert.equal(ru.pluginDrawingPad.errors.exactlyOneInk.includes("darkInkColor"), true, "RU darkInkColor verbatim lost");
	assert.equal(ru.pluginDrawingPad.errors.exactlyOneInk.includes("lightInkColor"), true, "RU lightInkColor verbatim lost");
	// Brand sentence keeps LearnHarness untranslated; plugin brand uses its RU endonym.
	assert.equal(ru.pluginDrawingPad.errors.noViewContext.includes("LearnHarness"), true, "RU LearnHarness brand lost");
	assert.equal(en.pluginDrawingPad.errors.invalidSettings, "Invalid Drawing Pad settings.", "EN invalidSettings drift");
});

test("RU differs from EN everywhere (no silent passthrough)", () => {
	for (const [key, , ] of DP_KEYS) {
		const enV = resolveDotted(en.pluginDrawingPad as Record<string, unknown>, key);
		const ruV = resolveDotted(ru.pluginDrawingPad as Record<string, unknown>, key);
		assert.notEqual(enV, ruV, `${key}: RU equals EN (untranslated?)`);
	}
});

test("locked-anchor twins share identical values across surfaces", () => {
	// Surface title ↔ manifest name. EN case variance is INTENTIONAL ("Drawing pad"
	// surface vs "Drawing Pad" manifest); RU collapses to the single endonym «Холст».
	assert.equal(en.pluginManifests["drawing-pad"].name, "Drawing Pad");
	assert.equal(en.pluginDrawingPad.meta.surfaceTitle, "Drawing pad");
	assert.equal(ru.pluginManifests["drawing-pad"].name, "Холст");
	assert.equal(ru.pluginDrawingPad.meta.surfaceTitle, "Холст");
	// Mechanical-reuse twin: Clear button ↔ flashcards dialog Clear.
	assert.equal(ru.pluginFlashcards.dialogs.clear, "Очистить");
	assert.equal(ru.pluginDrawingPad.tools.clear, ru.pluginFlashcards.dialogs.clear);
	// Intra-plugin twin: Hand action name ↔ Hand tool label.
	assert.equal(ru.pluginDrawingPad.actions.hand, ru.pluginDrawingPad.tools.hand);
	assert.equal(ru.pluginDrawingPad.actions.hand, "Рука");
	// Intra-plugin twins: Pen/Eraser action names ↔ tool labels.
	assert.equal(ru.pluginDrawingPad.actions.pen, ru.pluginDrawingPad.tools.pen);
	assert.equal(ru.pluginDrawingPad.actions.pen, "Карандаш");
	assert.equal(ru.pluginDrawingPad.actions.eraser, ru.pluginDrawingPad.tools.eraser);
	assert.equal(ru.pluginDrawingPad.actions.eraser, "Ластик");
	// Case-variant twins of locked anchors: Вопрос/Задача badges vs lowercase labels.
	assert.equal(ru.pluginDrawingPad.reference.question.toLowerCase(), ru.pluginFlashcards.labels.questionTwin);
	assert.equal(ru.pluginDrawingPad.reference.problem, "Задача");
});
// ── wiring guards ──

const PLUGIN_SRC = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), "plugins", "drawing-pad", "src");
const SEAM_FILES = ["main.ts", "sheet.ts", "reference.ts", "theme.ts", "backend.ts"];

function readSrc(name: string): string {
	return fs.readFileSync(path.join(PLUGIN_SRC, name), "utf8");
}

test("every static key reference resolves in BOTH catalogs; no orphan leaves", () => {
	// Covers tr("…"), t("…") and the method form this.translate("…") used by state.ts.
	const KEYCALL = /\b(?:tr|t)\(\s*(['"])([\w.]+)\1/g;
	const METHODCALL = /\bthis\.translate\(\s*(['"])([\w.]+)\1/g;
	const referenced = new Set<string>();
	for (const f of fs.readdirSync(PLUGIN_SRC).filter(n => n.endsWith(".ts") && n !== "i18n-defaults.ts")) {
		const src = readSrc(f);
		let m: RegExpExecArray | null;
		KEYCALL.lastIndex = 0;
		while ((m = KEYCALL.exec(src)) !== null) { const k = m[2]; if (k !== undefined) referenced.add(k); }
		METHODCALL.lastIndex = 0;
		while ((m = METHODCALL.exec(src)) !== null) { const k = m[2]; if (k !== undefined) referenced.add(k); }
	}
	assert.ok(referenced.size >= 75, `suspiciously few references scanned: ${referenced.size}`);
	for (const key of referenced) {
		assert.notEqual(resolveDotted(en.pluginDrawingPad as Record<string, unknown>, key), undefined, `EN missing: ${key}`);
		assert.notEqual(resolveDotted(ru.pluginDrawingPad as Record<string, unknown>, key), undefined, `RU missing: ${key}`);
	}
	const orphans = [...leafPaths(en.pluginDrawingPad as Record<string, unknown>)].filter(k => !referenced.has(k));
	assert.deepEqual(orphans, [], "catalog leaves defined but never referenced");
});

test("host-binding scoping wrappers present at all five activation seams", () => {
	for (const f of SEAM_FILES) {
		const src = readSrc(f);
		assert.match(src, /const hostT = typeof ctx\?\.t === 'function' \? ctx\.t : undefined;/, `${f}: hostT binding missing`);
		assert.match(src, /hostT\('pluginDrawingPad\.' \+ key, values\)/, `${f}: namespace prefix missing`);
		assert.match(src, /from "\.\/i18n-defaults\.ts"/, `${f}: enDefault import missing`);
	}
});

test("CSS hooks stay locale-independent while visible labels translate", () => {
	const css = fs.readFileSync(path.join(PLUGIN_SRC, "styles.css"), "utf8");
	const hooks = new Set([...css.matchAll(/\[data-tool="([^"]+)"\]/g)].map(m => m[1] ?? ""));
	assert.ok(hooks.size > 0, "no [data-tool] selectors found in styles.css");
	const sheet = readSrc("sheet.ts");
	assert.match(sheet, /target\.dataset\.tool = hook;/, "dataset.tool must receive the stable hook literal");
	for (const hook of hooks) {
		assert.ok(sheet.includes(`toolButton("${hook}",`), `CSS hook "${hook}" lost its literal toolButton argument`);
	}
	// The translated labels flow through the scoped translator, not raw literals.
	assert.match(sheet, /toolButton\("Undo", tr\("tools\.undo"\)/);
	assert.match(sheet, /toolButton\("Clear", tr\("tools\.clear"\)/);
});
test("validator fallbacks equal catalog-resolved expectations (behavioral)", async () => {
	const mod = await import("../plugins/drawing-pad/src/settings.ts");
	const ruTranslator = (key: string, values?: Record<string, unknown>): string =>
		translateIn(ru as Record<string, unknown>, "pluginDrawingPad." + key, values);
	const expectEn = (dotted: string): string => {
		const v = resolveDotted(en.pluginDrawingPad as Record<string, unknown>, dotted);
		assert.notEqual(v, undefined, `catalog missing ${dotted}`);
		return translateIn(en as Record<string, unknown>, "pluginDrawingPad." + dotted);
	};
	const thrown = (fn: () => unknown): string => {
		try { fn(); } catch (error) { return error instanceof Error ? error.message : String(error); }
		assert.fail("expected throw");
	};
	// Default-parameter path: enDefault must equal the EN catalog rendering.
	assert.equal(thrown(() => mod.parseColorChange({ bogus: "x" })), expectEn("errors.exactlyOneInk"));
	assert.equal(thrown(() => mod.parseImageScaleChange({})), expectEn("errors.expectedImageScale"));
	assert.equal(thrown(() => mod.parseShowQuestionChange({ bogus: "x" })), expectEn("errors.expectedShowQuestion"));
	assert.equal(thrown(() => mod.parseSettings(null)), expectEn("errors.invalidSettings"));
	assert.equal(thrown(() => mod.parseSettings({ revision: 0, darkInkColor: "#ffffff", lightInkColor: "#ffffff", showQuestion: "yes" })),
		expectEn("errors.invalidQuestionSetting"));
	assert.equal(thrown(() => mod.parseColorChange({ darkInkColor: "zzz" })), expectEn("errors.hexColorHint"));
	assert.equal(mod.imageScaleError(0), expectEn("errors.percentRange"));
	assert.equal(mod.colorError("#GGGGGG"), expectEn("errors.hexColorHint"));
	// Injected-RU path: same functions under an RU translator must equal RU renderings.
	assert.equal(thrown(() => mod.parseColorChange({ bogus: "x" }, ruTranslator)),
		translateIn(ru as Record<string, unknown>, "pluginDrawingPad.errors.exactlyOneInk"));
	assert.equal(thrown(() => mod.parseImageScaleChange({}, ruTranslator)),
		translateIn(ru as Record<string, unknown>, "pluginDrawingPad.errors.expectedImageScale"));
	assert.equal(thrown(() => mod.parseShowQuestionChange({ bogus: "x" }, ruTranslator)),
		translateIn(ru as Record<string, unknown>, "pluginDrawingPad.errors.expectedShowQuestion"));
	assert.equal(thrown(() => mod.parseSettings(null, ruTranslator)),
		translateIn(ru as Record<string, unknown>, "pluginDrawingPad.errors.invalidSettings"));
	assert.equal(mod.imageScaleError(101, ruTranslator),
		translateIn(ru as Record<string, unknown>, "pluginDrawingPad.errors.percentRange"));
});

test("generated shared enDefault mirrors catalog EN entry-by-entry", () => {
	const src = readSrc("i18n-defaults.ts");
	const block = src.match(/const templates: Record<string, string> = \{([\s\S]*?)\n {2}\};/);
	assert.ok(block, "templates map not found in i18n-defaults.ts");
	const body = block === null ? "" : block[1] ?? "";
	const entries = [...body.matchAll(/^ {4}"([\w.]+)": (.+),$/gm)];
	assert.equal(entries.length, 75, `extracted ${entries.length} entries (expected exactly 75) — format drifted?`);
	for (const entry of entries) {
		const key = entry[1], rawValue = entry[2];
		if (typeof key !== "string" || typeof rawValue !== "string") assert.fail("malformed map line");
		const value = JSON.parse(rawValue) as string;
		assert.equal(resolveDotted(en.pluginDrawingPad as Record<string, unknown>, key), value, `${key}: enDefault diverges from catalog EN`);
	}
});

test("enDefault interpolation semantics are identical to translateIn", async () => {
	const { enDefault } = await import("../plugins/drawing-pad/src/i18n-defaults.ts");
	const viaCatalog = (key: string, values?: Record<string, unknown>): string =>
		translateIn(en as Record<string, unknown>, "pluginDrawingPad." + key, values);
	for (const [key] of DP_KEYS) {
		assert.equal(enDefault(key), viaCatalog(key), `${key}: no-values rendering diverges`);
		assert.equal(enDefault(key, { tool: "X", error: "", href: "H", status: "S", count: 3 }),
			viaCatalog(key, { tool: "X", error: "", href: "H", status: "S", count: 3 }), `${key}: interpolated rendering diverges`);
	}
	// Empty-placeholder double-space preservation (prepareFailed with {error: ""}).
	assert.equal(enDefault("sheet.prepareFailed", { error: "" }),
		"Could not prepare the question.  Turn Show question off and on to try again.");
	// Missing-key contract: raw key returned, never an empty string.
	assert.equal(enDefault("nope.missing"), "nope.missing");
});

test("production-resolution smoke: scoped host ctx.t resolves real catalog keys", () => {
	// Replicates the seam binding against a FULL-PATH resolver over each catalog.
	const scopedFor = (cat: Record<string, unknown>) => {
		const hostT = (key: string, values?: Record<string, unknown>): string => translateIn(cat, key, values);
		return (key: string, values?: Record<string, unknown>): string => hostT("pluginDrawingPad." + key, values);
	};
	const enScoped = scopedFor(en as Record<string, unknown>);
	const ruScoped = scopedFor(ru as Record<string, unknown>);
	const samples: [string, string][] = [
		["meta.surfaceTitle", "Холст"], ["actions.draw", "Рисовать"], ["tools.clear", "Очистить"],
		["sheet.preparing", "Подготовка листа для рисования\u2026"], ["capture.noInk", "Не удалось захватить видимые штрихи. Ваш рисунок сохранён."],
		["errors.disabled", "Плагин «Холст» отключён."], ["fonts.empty", "Шрифт снимка условия задачи оказался пустым."],
	];
	for (const [key, expectedRu] of samples) {
		const resolved = ruScoped(key);
		assert.notEqual(resolved, "pluginDrawingPad." + key, `${key}: unresolved through the scoped wrapper`);
		assert.equal(resolved, expectedRu, `${key}: RU smoke mismatch`);
	}
	// Interpolated keys resolve placeholders through the wrapper in both locales.
	assert.equal(ruScoped("fonts.load", { status: "404" }), "Не удалось загрузить шрифт снимка условия задачи (404).");
	assert.equal(enScoped("fonts.load", { status: "404" }), "Could not load a reference font (404).");
	assert.equal(ruScoped("sheet.toolsAria", { tool: "Карандаш" }), "Инструменты рисования. Активный инструмент: Карандаш.");
	assert.equal(enScoped("sheet.prepareFailed", { error: "" }),
		"Could not prepare the question.  Turn Show question off and on to try again.");
	// Unknown keys surface the PREFIXED raw key (loud failure, documented contract).
	assert.equal(ruScoped("nope.missing"), "pluginDrawingPad.nope.missing");
});