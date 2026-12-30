/** Settings-route i18n drift guards (i18n wave, increment 13).
 *  THE guarantees:
 *   1. the two inc-13 top-level blocks exist in BOTH catalogs with strict key
 *      parity and the exact locked sizes (pluginManagerErrors 60,
 *      pluginHostErrors 102 — extended 54→67 by inc-15, 67→98 by inc-17;
 *      the rebase added five upstream manifest-validation keys
 *      55→60 and four upstream host-error keys 98→102);
 *   2. EVERY key of both blocks is referenced by its wired source file — an
 *      orphan key (added-but-unwired or renamed-away-from-source) fails here;
 *   3. every RU value inside those blocks is a real translation (not an EN
 *      copy) — the allowlist below is the ONLY place an EN-equal RU leaf may
 *      live, and it is currently empty;
 *   4. the exact Google-locked RU strings stay pinned (batches G1–G4 + the
 *      final micro-question: U+2013 registration id, the SVG-разметка pair,
 *      the nested-guillemet Refresh-Browse pair, the restart family, the
 *      клиентская/серверная часть twin, the родной-tool family, verbatim
 *      prober/teacher/practice tokens, the (Core) parenthetical);
 *   5. the EN catalog values are byte-identical to the PRE-i18n source
 *      literals (code-point audit: U+2013 in the registration-id range,
 *      "(0, 192]", "_/-", activate(context), dist/manifest.json paths) — so
 *      the English UI renders exactly the strings it rendered before this
 *      increment (throw-time translations fall back to EN in tests without a
 *      DOM/settings record);
 *   6. the wiring: the raw literals are GONE from the wired sources, visible
 *      throws ride clientTranslate (client) / serverTranslate(serverLocale())
 *      (server), and the DOCUMENTED EN-only sites keep their literals
 *      (developer-misconfiguration throws in createPluginHost, the deferred
 *      chat-runtime tool/asset/document errors);
 *   7. behavioral: under the EN locale the interpolated templates reproduce
 *      the pre-i18n composed strings EXACTLY (including the conditional
 *      package-changed suffix and the updated/reinstalled branch twins).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { translateIn } from "../src/core/i18n.ts";
import en from "../messages/en.json";
import ru from "../messages/ru.json";

type Catalog = Record<string, unknown>;

const INC13_BLOCKS = ["pluginManagerErrors", "pluginHostErrors"] as const;
const BLOCK_SIZES: Readonly<Record<(typeof INC13_BLOCKS)[number], number>> = { pluginManagerErrors: 60, pluginHostErrors: 102 }; // inc-15 extended pluginHostErrors 54→67 (deferred family closed); inc-17 extended 67→98 (post-rebase plugin-update families); rebase added 5 upstream manifest-validation keys 55→60 and 4 upstream host-error keys 98→102.
/** Source files that may reference each key of each block — a key counts as WIRED
 *  when ANY listed source references it (inc-17: taskRecoveryFailed lives in plugins.ts). */
const BLOCK_SOURCE: Readonly<Record<(typeof INC13_BLOCKS)[number], readonly string[]>> = {
	pluginManagerErrors: ["components/plugin-manager.ts"],
	pluginHostErrors: ["src/server/plugin-host.ts", "src/server/plugins.ts"],
};

/** Leaves whose RU value MAY equal EN (brand names, universal acronyms).
 *  Currently empty: every inc-13 leaf has a distinct RU translation. A
 *  future legitimate EN-equal leaf must be added HERE, loudly. */
const ALLOWED_EN_COPY_RU: ReadonlySet<string> = new Set();

function leaves(value: unknown, prefix: string): [string, unknown][] {
	if (value === null || typeof value !== "object") return [[prefix, value]];
	return Object.entries(value as Record<string, unknown>).flatMap(([key, v]) => leaves(v, `${prefix}.${key}`));
}

test("every inc-13 block exists in both catalogs with strict key parity and locked sizes", () => {
	for (const block of INC13_BLOCKS) {
		const enBlock = (en as Catalog)[block];
		const ruBlock = (ru as Catalog)[block];
		assert.ok(enBlock && typeof enBlock === "object", `en.json must have ${block}`);
		assert.ok(ruBlock && typeof ruBlock === "object", `ru.json must have ${block}`);
		assert.deepEqual(
			Object.keys(ruBlock as object).sort(),
			Object.keys(enBlock as object).sort(),
			`${block} key parity between en.json and ru.json`,
		);
		assert.equal(Object.keys(enBlock as object).length, BLOCK_SIZES[block], `${block} EN key count drifted`);
		assert.equal(Object.keys(ruBlock as object).length, BLOCK_SIZES[block], `${block} RU key count drifted`);
	}
});

test("every key of both blocks is referenced by its wired source (no orphans)", () => {
	for (const block of INC13_BLOCKS) {
		const sources = BLOCK_SOURCE[block].map(file => [file, fs.readFileSync(file, "utf8")] as const);
		for (const key of Object.keys((en as Catalog)[block] as object)) {
			const needle = `"${block}.${key}"`;
			assert.ok(sources.some(([, text]) => text.includes(needle)), `none of ${BLOCK_SOURCE[block].join(", ")} references ${block}.${key} (orphan key)`);
		}
	}
});

test("every RU value inside the inc-13 blocks is a real translation (not an EN copy)", () => {
	for (const block of INC13_BLOCKS) {
		for (const [path, enValue] of leaves((en as Catalog)[block], block)) {
			if (ALLOWED_EN_COPY_RU.has(path)) continue;
			const ruValue = translateIn(ru, path);
			assert.notEqual(ruValue, enValue, `${path} RU copies EN`);
		}
	}
});

/** The Google-locked RU strings (verdicts file lh-inc13-verdicts.json;
 *  batches G1–G4 + final micro-question on tab 1914945432). High-risk leaves
 *  only: code points, placeholder templates, term resolutions, twins. */
const LOCKED_RU: readonly [string, string][] = [
	// U+2013 range anchor (batch G1 item 5)
	["pluginManagerErrors.registrationId", "Параметр id при регистрации плагина должен быть безопасной для маршрутизации строкой длиной 1\u2013128 символов, начинающейся с буквы или цифры"],
	// SVG-разметка pair (G1 follow-up variant A; applies to BOTH icon strings)
	["pluginManagerErrors.actionIcon", "Значок действия плагина должен быть SVG-разметкой"],
	["pluginManagerErrors.selectionActionIcon", "Значок действия плагина с выделенным текстом должен быть SVG-разметкой"],
	// Selection-action family consistency (G2 terminology choice A)
	["pluginManagerErrors.selectionActionId", "Параметр id действия плагина с выделенным текстом должен быть безопасной для маршрутизации строкой"],
	["pluginManagerErrors.duplicateSelectionAction", "Повторное действие плагина с выделенным текстом: {id}"],
	["pluginManagerErrors.selectionActionPrefix", "Действие с выделенным текстом {id}: {error}"],
	// Nested-guillemet Refresh-Browse pair (G3 consistency choice C)
	["pluginHostErrors.availabilityChanged", "Доступность плагинов изменилась. Обновите раздел «Обзор»."],
	["pluginHostErrors.cannotUninstallState", "Эту сборку из каталога нельзя удалить в текущем состоянии. Обновите раздел «Обзор»."],
	// Restart family (G3 inverted natural structure / prefix lock)
	["pluginHostErrors.restartRequiredBuild", "Перед включением этой сборки требуется перезапуск"],
	["pluginHostErrors.restartRequiredReinstalled", "Перед включением этой переустановленной версии требуется перезапуск"],
	["pluginHostErrors.restartRequiredUpdated", "Перед включением этой обновлённой версии требуется перезапуск"],
	["pluginHostErrors.packageChanged", "Требуется перезапуск: пакет плагина изменён"],
	["pluginHostErrors.packageRemoved", "Требуется перезапуск: пакет плагина удалён"],
	// клиентская/серверная часть twin (G2 frontend lock + G4 Q2 choice A)
	["pluginManagerErrors.frontendMustExportActivate", "Клиентская часть плагина должна экспортировать activate(context)"],
	["pluginHostErrors.backendMustExportActivate", "Серверная часть плагина должна экспортировать activate(context)"],
	// Activation-vs-plugin subject distinction (G4 Q3)
	["pluginManagerErrors.noLongerActive", "Плагин больше не активен"],
	["pluginHostErrors.activationNoLongerActive", "Активация плагина больше не активна"],
	// Родной-tool family (G4 follow-up swap from нативный)
	["pluginHostErrors.toolsRequireNativeFactory", "Для инструментов плагина требуется фабрика родных инструментов"],
	["pluginHostErrors.factoryMustReturnToolArray", "Фабрика инструментов плагина должна синхронно возвращать массив родных инструментов"],
	["pluginHostErrors.invalidNativeToolName", "Недопустимое имя родного инструмента плагина (первый символ \u2014 буква или подчёркивание, далее \u2014 буквы, цифры, _ или -, максимум 64 символа)"],
	["pluginHostErrors.invalidNativeToolDefinition", "Недопустимое определение родного инструмента плагина: {name}"],
	["pluginHostErrors.invalidNativeToolSchema", "Недопустимая схема родного инструмента плагина ({name}): {detail}"],
	// Verbatim role tokens (G4 Q1: prober/teacher/practice stay English);
	// rebase: upstream added the "free" slot to the literal — the locked RU
	// gained the same verbatim suffix (Google batch re-check).
	["pluginHostErrors.contributionsTargets", "Для вклада плагина требуются явные непустые целевые значения prober/teacher/practice/free"],
	// (Core) parenthetical + reserved-ID sentence (G3 item 1)
	["pluginHostErrors.conflictSkipped", "Пакет сообщества {id} пропущен: этот идентификатор зарезервирован для основного плагина (Core). Его файлы не были изменены."],
	// Long community-mode save failure (G3 item 2)
	["pluginHostErrors.communityModeSaveFailed", "Плагины сообщества отключены в этом процессе, но не удалось сохранить ограниченный режим: {detail}. Они могут возобновить работу после перезапуска; повторите сохранение ограниченного режима перед перезапуском."],
	// Cleanup prefix + host lifecycle literals (G3 items 17/30/31)
	["pluginHostErrors.cleanupPrefix", "Очистка: {value}"],
	["pluginHostErrors.hostDisposed", "Хост плагинов уничтожен"],
	["pluginHostErrors.hostNotInitialized", "Хост плагинов не инициализирован"],
	// Final micro-question (toggle-request validation)
	["pluginHostErrors.invalidEnableRequest", "Недопустимый запрос на включение плагина"],
];

test("the exact Google-locked RU strings stay pinned", () => {
	for (const [path, expected] of LOCKED_RU) {
		assert.equal(translateIn(ru, path), expected, `${path} RU drifted from the Google lock`);
	}
});

/** The pre-i18n source literals — byte anchors verified against the literal
 *  dump (lh-inc13-literals.txt code-point audit): U+2013 in the registration
 *  range, "(0, 192]", "_/-", activate(context), dist/manifest.json paths. */
const PRE_I18N_EN: readonly [string, string][] = [
	["pluginManagerErrors.unknownPluginError", "Unknown plugin error"],
	["pluginManagerErrors.settingsMountSchema", "Plugin settings mount must be a function or a valid row schema: {detail}"],
	["pluginManagerErrors.requestFailed", "Request failed ({status})"],
	["pluginManagerErrors.registrationId", "Plugin registration id must be a route-safe string of 1\u2013128 characters, starting with a letter or number"],
	["pluginManagerErrors.registrationHandler", "Plugin registration {callback} must be a function"],
	["pluginManagerErrors.rendererReserved", "Plugin renderer {kind} is reserved by the host: {key}"],
	["pluginManagerErrors.sidePanelRegistration", "Invalid side panel registration: requires a route-safe ID, nonblank title and mount function"],
	["pluginManagerErrors.invalidTopBarItem", "Invalid top-bar item: requires a route-safe ID, nonblank label, mount function and width in (0, 192]"],
	["pluginManagerErrors.documentConversionFile", "Document conversion requires a File"],
	["pluginManagerErrors.stylesheetCouldNotLoad", "Plugin stylesheet could not be loaded"],
	["pluginManagerErrors.frontendMustExportActivate", "Plugin frontend must export activate(context)"],
	["pluginManagerErrors.visibleReturnsBoolean", "visible must return a boolean"],
	["pluginManagerErrors.disabledLabelReturns", "disabledLabel must return a string or null"],
	["pluginManagerErrors.selectionActionPrefix", "Selection action {id}: {error}"],
	["pluginHostErrors.conflictSkipped", "Community package {id} was skipped: this ID is reserved for a Core plugin. Its files were not changed."],
	["pluginHostErrors.communityModeSaveFailed", "Community plugins are off in this process, but Restricted mode could not be saved: {detail}. They may resume after restart; retry saving Restricted mode before restarting."],
	["pluginHostErrors.availabilityChanged", "Plugin availability changed. Refresh Browse."],
	["pluginHostErrors.publishFailed", "Could not publish the plugin build: {detail}"],
	["pluginHostErrors.uninstallFailed", "Could not uninstall the plugin build: {detail}"],
	["pluginHostErrors.disableBeforeUninstall", "Disable the plugin and let it finish stopping before uninstalling."],
	["pluginHostErrors.stillStoppingWithPlugin", "A previous plugin activation is still stopping."],
	["pluginHostErrors.stillStopping", "Previous activation is still stopping."],
	["pluginHostErrors.restartRequiredBuild", "Restart required before enabling this build"],
	["pluginHostErrors.restartRequiredReinstalled", "Restart required before enabling this reinstalled version"],
	["pluginHostErrors.restartRequiredUpdated", "Restart required before enabling this updated version"],
	["pluginHostErrors.packageChanged", "Restart required: plugin package changed"],
	["pluginHostErrors.packageChangedDetail", "Restart required: plugin package changed ({detail})"],
	["pluginHostErrors.packageRemoved", "Restart required: plugin package removed"],
	["pluginHostErrors.cleanupPrefix", "Cleanup: {value}"],
	["pluginHostErrors.startupFailed", "Plugin startup failed: {detail}"],
	["pluginHostErrors.missingBuild", "Missing plugin build: expected dist/manifest.json. Build the plugin into dist/ or install a built package there."],
	["pluginHostErrors.symlinksNotAllowed", "Symlinks are not allowed in plugin package files: {file}"],
	["pluginHostErrors.invalidFile", "Invalid plugin file: {file}"],
	["pluginHostErrors.missingEntry", "Missing plugin entry: {entry}"],
	["pluginHostErrors.agentContributionsWarning", "Agent contributions ({agent}): {detail}"],
	["pluginHostErrors.unsafeState", "Unsafe plugins-state.json"],
	["pluginHostErrors.invalidState", "Invalid or unsupported plugins-state.json"],
	["pluginHostErrors.invalidStateEnabledEntry", "Invalid plugins-state.json enabled entry"],
	["pluginHostErrors.invalidCommunityMode", "Invalid community plugin mode"],
	["pluginHostErrors.invalidCatalogState", "Invalid catalog plugin state"],
	["pluginHostErrors.invalidCatalogEntry", "Invalid catalog plugin state entry"],
	["pluginHostErrors.hostDisposed", "Plugin host is disposed"],
	["pluginHostErrors.hostNotInitialized", "Plugin host is not initialized"],
	["pluginHostErrors.invalidFilePath", "Invalid plugin file path"],
	["pluginHostErrors.unsafeDirectory", "Unsafe plugin directory"],
	["pluginHostErrors.symlinksAndNonFiles", "Symlinks and non-files are not plugin assets"],
	["pluginHostErrors.fileEscapesPackage", "Plugin file escapes its package"],
	["pluginHostErrors.unknownPlugin", "Unknown plugin: {id}"],
	["pluginHostErrors.activationNoLongerActive", "Plugin activation is no longer active"],
	["pluginHostErrors.cleanupMustBeFunction", "Plugin cleanup must be a function"],
	["pluginHostErrors.instructionsNonemptyText", "Plugin instructions must contain nonempty text"],
	["pluginHostErrors.toolsRequireNativeFactory", "Plugin tools require a native tool factory"],
	["pluginHostErrors.duplicateQuestionType", "Duplicate plugin question type: {id}"],
	["pluginHostErrors.duplicateProblemType", "Duplicate plugin problem type: {id}"],
	["pluginHostErrors.invalidOperationIdOrHandler", "Invalid plugin operation id or handler"],
	["pluginHostErrors.duplicateOperation", "Duplicate plugin operation: {name}"],
	["pluginHostErrors.invalidEventListener", "Invalid plugin event listener"],
	["pluginHostErrors.invalidNotificationTopic", "Invalid plugin notification topic"],
	["pluginHostErrors.backendMustExportActivate", "Plugin backend must export activate(context)"],
	["pluginHostErrors.factoryMustReturnToolArray", "Plugin tool factory must synchronously return a native tool array"],
	["pluginHostErrors.invalidNativeToolName", "Invalid native plugin tool name (letter/underscore first, letters/digits/_/-, max 64 characters)"],
	["pluginHostErrors.toolNameCollision", "Plugin tool name collision: {name}"],
	["pluginHostErrors.invalidNativeToolDefinition", "Invalid native plugin tool definition: {name}"],
	["pluginHostErrors.invalidNativeToolSchema", "Invalid native plugin tool schema ({name}): {detail}"],
	["pluginHostErrors.invalidEnableRequest", "Invalid plugin enable request"],
];

test("the EN values stay byte-identical to the pre-i18n source literals", () => {
	for (const [path, expected] of PRE_I18N_EN) {
		assert.equal(translateIn(en, path), expected, `${path} EN drifted from the pre-i18n literal`);
	}
});

const src = (file: string) => fs.readFileSync(file, "utf8");

test("the wired sources no longer hardcode the raw literals", () => {
	// components/plugin-manager.ts: visible throws/reports ride clientTranslate…
	const manager = src("components/plugin-manager.ts");
	for (const literal of [
		'"Plugin registration name must be a nonempty string"',
		'"Document conversion requires a File"',
		'"Plugin is no longer active"',
		'"Invalid question renderer id"',
		'"Side panel view is no longer available"',
	]) {
		assert.ok(!manager.includes(literal), `plugin-manager still hardcodes ${literal}`);
	}
	assert.ok(manager.includes('fallback?: string'), "the message() helper lost its optional-fallback seam");
	assert.equal([...manager.matchAll(/clientTranslate\("pluginManagerErrors\.unknownPluginError"\)/g)].length, 2, "both message()-helper fallback sites must ride clientTranslate");
	assert.ok([...manager.matchAll(/clientTranslate\("pluginManagerErrors\./g)].length >= BLOCK_SIZES.pluginManagerErrors, "plugin-manager references fewer pluginManagerErrors keys than the block holds");

	// src/server/plugin-host.ts: generation-time translations ride serverTranslate(serverLocale())…
	const host = src("src/server/plugin-host.ts");
	for (const literal of [
		'"Unsafe plugins-state.json"',
		'"Previous activation is still stopping."',
		'"Restart required: plugin package removed"',
		'"Plugin host is disposed"',
		'"Community plugins are off."',
	]) {
		assert.ok(!host.includes(literal), `plugin-host still hardcodes ${literal}`);
	}
	assert.ok(host.includes('import { serverLocale, serverTranslate, serverTranslateFor } from "./i18n";'), "plugin-host lost the i18n import"); // inc-14-base widened the import with serverTranslateFor; the guard tracks the seam, not the name list.
	assert.ok([...host.matchAll(/serverTranslate\(serverLocale\(\), "pluginHostErrors\./g)].length >= BLOCK_SIZES.pluginHostErrors - 6, "plugin-host references suspiciously few pluginHostErrors keys");

	// …and the DOCUMENTED EN-only sites keep their literals:
	// developer-misconfiguration throws in createPluginHost (inc-12 ruling).
	assert.ok(host.includes('"Invalid core plugin catalog"'), "the core-catalog misconfiguration throw drifted (it is documented EN-only)");
	assert.ok(host.includes('"Core plugin data must be outside app-owned code"'), "the core-data-location throw drifted (it is documented EN-only)");
	// inc-15 CLOSED the deferred family: those literals are gone and ride catalog keys…
	for (const dead of ["is disabled or unavailable", '"Invalid plugin asset path"', '"Private plugin file"']) {
		assert.ok(!host.includes(dead), `plugin-host still hardcodes the deferred literal ${dead}`);
	}
	// …and the twin pair plus the asset-path family ride catalog keys now.
	for (const key of ["pluginDisabledOrUnavailableWithId", "pluginDisabledOrUnavailable", "invalidAssetPath", "privatePluginFile"]) {
		assert.ok(host.includes(`"pluginHostErrors.${key}"`), `src/server/plugin-host.ts does not reference pluginHostErrors.${key}`);
	}
});

test("behavioral: EN interpolation reproduces the pre-i18n composed strings exactly", () => {
	assert.equal(translateIn(en, "pluginManagerErrors.settingsMountSchema", { detail: "boom" }), "Plugin settings mount must be a function or a valid row schema: boom");
	assert.equal(translateIn(en, "pluginManagerErrors.requestFailed", { status: 500 }), "Request failed (500)");
	assert.equal(translateIn(en, "pluginManagerErrors.registrationHandler", { callback: "run" }), "Plugin registration run must be a function");
	assert.equal(translateIn(en, "pluginManagerErrors.rendererReserved", { kind: "view", key: "main" }), "Plugin renderer view is reserved by the host: main");
	assert.equal(translateIn(en, "pluginManagerErrors.selectionActionPrefix", { id: "act", error: "boom" }), "Selection action act: boom");
	assert.equal(translateIn(en, "pluginHostErrors.unknownPlugin", { id: "x" }), "Unknown plugin: x");
	assert.equal(translateIn(en, "pluginHostErrors.startupFailed", { detail: "boom" }), "Plugin startup failed: boom");
	assert.equal(translateIn(en, "pluginHostErrors.packageChangedDetail", { detail: "boom" }), "Restart required: plugin package changed (boom)");
	assert.equal(translateIn(en, "pluginHostErrors.cleanupPrefix", { value: "a; b" }), "Cleanup: a; b");
	assert.equal(translateIn(en, "pluginHostErrors.agentContributionsWarning", { agent: "teacher", detail: "boom" }), "Agent contributions (teacher): boom");
	assert.equal(translateIn(en, "pluginHostErrors.invalidNativeToolSchema", { name: "t", detail: "boom" }), "Invalid native plugin tool schema (t): boom");
	assert.equal(translateIn(en, "pluginHostErrors.conflictSkipped", { id: "official" }), "Community package official was skipped: this ID is reserved for a Core plugin. Its files were not changed.");
});

test("behavioral: RU interpolation fills the locked templates", () => {
	assert.equal(translateIn(ru, "pluginHostErrors.unknownPlugin", { id: "x" }), "Неизвестный плагин: x");
	assert.equal(translateIn(ru, "pluginHostErrors.cleanupPrefix", { value: "boom" }), "Очистка: boom");
	assert.equal(translateIn(ru, "pluginHostErrors.duplicateQuestionType", { id: "q" }), "Повторный тип вопроса плагина: q");
	assert.equal(translateIn(ru, "pluginHostErrors.toolNameCollision", { name: "t" }), "Конфликт имён инструментов плагина: t");
	assert.equal(translateIn(ru, "pluginManagerErrors.badgeFormatterFailedDetail", { detail: "boom" }), "Сбой форматтера значка: boom");
});

test("a missing key surfaces as the raw key (loud, never a silent empty string)", () => {
	assert.equal(translateIn(en, "nonexistent.block.key"), "nonexistent.block.key");
	assert.equal(translateIn(ru, "nonexistent.block.key"), "nonexistent.block.key");
});