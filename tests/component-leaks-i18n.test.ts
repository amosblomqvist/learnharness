/** Component-leak i18n drift guards (i18n wave, increment 12).
 *  THE guarantees:
 *   1. every inc-12 top-level block exists in BOTH catalogs with strict key
 *      parity (a new key without a counterpart fails here); the tiny blocks
 *      additionally pin their exact key sets;
 *   2. every RU value inside those blocks is a real translation (not an EN
 *      copy) — the allowlist below is the ONLY place an EN-equal RU leaf may
 *      live, and it is currently empty;
 *   3. the exact Google-locked RU strings stay pinned (uppercase eyebrows,
 *      spinner pair, worker statuses/brief disclosure, whitespace anchors
 *      with leading/trailing spaces, sentinel collapse none/no→«нет»,
 *      graph-context plurals, aria templates, media twins, char limit);
 *   4. the EN catalog values are byte-identical to the PRE-i18n UI literals
 *      — including the curly apostrophe in AGENT’S THINKING, the curly
 *      quotes in Answered “I don't know”., em dashes, ellipses and the ↵/⇧
 *      glyphs — so the English UI renders exactly the strings it rendered
 *      before the i18n wave (unit tests without a provider fall back to
 *      translateEn and keep their text-query assertions green);
 *   5. the wiring: the raw literals are GONE from the wired sources, the
 *      catalog owns them, visible throws ride clientTranslate, and the
 *      DOCUMENTED EN-only sites (locally-caught stale-state throws in the
 *      docks, the provider-misuse throw in plugins.tsx) keep their literals;
 *   6. behavioral: under the EN locale the plural interpolation reproduces
 *      the pre-i18n count grammar EXACTLY, and the RU categories follow
 *      CLDR at representative counts.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { pluralForm, translateIn } from "../src/core/i18n.ts";
import en from "../messages/en.json";
import ru from "../messages/ru.json";

type Catalog = Record<string, unknown>;

/** The eleven top-level blocks increment 12 added (aligned to the Google
 *  rounds that locked them, plus workerResults from F6b). */
const INC12_BLOCKS = [
	"thinkingBlock", "practiceCards", "artifacts", "graphPlanOverlay",
	"citationsMarkdown", "transcriptDocks", "findAttachDictation",
	"pluginChromeMeta", "spinnerLabels", "imageHandling", "workerResults",
] as const;

/** Leaves whose RU value MAY equal EN (brand names, universal acronyms).
 *  Currently empty: every inc-12 leaf has a distinct RU translation. A
 *  future legitimate EN-equal leaf must be added HERE, loudly. */
const ALLOWED_EN_COPY_RU: ReadonlySet<string> = new Set();

function leaves(value: unknown, prefix: string): [string, unknown][] {
	if (value === null || typeof value !== "object") return [[prefix, value]];
	return Object.entries(value as Record<string, unknown>).flatMap(([key, v]) => leaves(v, `${prefix}.${key}`));
}

test("every inc-12 block exists in both catalogs with strict key parity", () => {
	for (const block of INC12_BLOCKS) {
		const enBlock = (en as Catalog)[block];
		const ruBlock = (ru as Catalog)[block];
		assert.ok(enBlock && typeof enBlock === "object", `en.json must have ${block}`);
		assert.ok(ruBlock && typeof ruBlock === "object", `ru.json must have ${block}`);
		assert.deepEqual(
			Object.keys(ruBlock as object).sort(),
			Object.keys(enBlock as object).sort(),
			`${block} key parity between en.json and ru.json`,
		);
	}
});

test("the tiny blocks pin their exact key sets", () => {
	assert.deepEqual(Object.keys((en as Catalog).thinkingBlock as object).sort(), ["agentLabel", "streaming", "yourLabel"], "thinkingBlock key set drifted");
	assert.deepEqual(Object.keys((en as Catalog).spinnerLabels as object).sort(), ["thinking", "working"], "spinnerLabels key set drifted");
	assert.deepEqual(Object.keys((en as Catalog).workerResults as object).sort(), ["hideBrief", "statusCancelled", "statusFailed", "statusInterrupted", "statusSucceeded", "viewBrief"], "workerResults key set drifted");
});

test("every RU value inside the inc-12 blocks is a real translation (not an EN copy)", () => {
	for (const block of INC12_BLOCKS) {
		for (const [path, enValue] of leaves((en as Catalog)[block], block)) {
			if (ALLOWED_EN_COPY_RU.has(path)) continue;
			const ruValue = translateIn(ru, path);
			assert.notEqual(ruValue, enValue, `${path} RU copies EN`);
		}
	}
});

/** The Google-locked RU strings (verdicts files lh-inc12-verdicts.json +
 *  f6a/f6b/f6c). High-risk leaves only: whitespace anchors, placeholders,
 *  collapses, plurals, uppercase eyebrows, term resolutions. */
const LOCKED_RU: readonly [string, string][] = [
	// ThinkingBlock eyebrows (uppercase; ~1ch chevron offset accepted as drift)
	["thinkingBlock.yourLabel", "ВАШЕ РАЗМЫШЛЕНИЕ"],
	["thinkingBlock.agentLabel", "РАЗМЫШЛЕНИЕ АГЕНТА"],
	["thinkingBlock.streaming", "Размышляет..."],
	// Spinner pair (F4 verdicts: bare «Работает»; reasoning row «Размышление»)
	["spinnerLabels.working", "Работает"],
	["spinnerLabels.thinking", "Размышление"],
	// Worker statuses + brief disclosure (F6b; neutral predicate forms)
	["workerResults.statusSucceeded", "выполнено"],
	["workerResults.statusFailed", "ошибка"],
	["workerResults.statusCancelled", "отменено"],
	["workerResults.statusInterrupted", "прервано"],
	["workerResults.viewBrief", "показать сводку"],
	["workerResults.hideBrief", "скрыть сводку"],
	// Whitespace anchors (byte-exact leading/trailing spaces)
	["practiceCards.skippedDash", " — пропущено"],
	["practiceCards.whyPrefix", "Почему: "],
	["practiceCards.answerPrefix", "Ответ: "],
	["practiceCards.multiSelectSuffix", " · выберите все подходящие варианты"],
	["transcriptDocks.compactionTokSuffix", " · {n} тыс. ток."],
	["transcriptDocks.malformedRetryContinuation", " Повторите попытку или отправьте сообщение, чтобы продолжить."],
	// Metadata sentinels (none/no collapse to «нет» — documented drift item)
	["pluginChromeMeta.untaggedSentinel", "без тегов"],
	["pluginChromeMeta.noneSentinel", "нет"],
	["pluginChromeMeta.yesSentinel", "да"],
	["pluginChromeMeta.noSentinel", "нет"],
	// Graph-context plurals (F6b; anchor-consistent «утверждение»/«цепочка рассуждений»)
	["graphPlanOverlay.propositionCount.one", "{n} утверждение"],
	["graphPlanOverlay.propositionCount.few", "{n} утверждения"],
	["graphPlanOverlay.propositionCount.many", "{n} утверждений"],
	["graphPlanOverlay.chainCount.one", "{n} цепочка рассуждений"],
	["graphPlanOverlay.chainCount.few", "{n} цепочки рассуждений"],
	["graphPlanOverlay.chainCount.many", "{n} цепочек рассуждений"],
	// Templates/placeholders
	["practiceCards.confidencePercent", "{value} процентов"],
	["citationsMarkdown.viewCitedTextAria", "Показать процитированный текст репетитора: {label}"],
	["citationsMarkdown.quotedTextAria", "Процитированный текст репетитора: {label}"],
	["pluginChromeMeta.codeBlockLabel", "Блок кода плагина ({language})"],
	["pluginChromeMeta.toolRendererLabel", "Инструмент плагина ({toolName})"],
	["pluginChromeMeta.imageAttachedNote", "[Изображение прикреплено к модели: {mimeType}]"],
	["transcriptDocks.branchCounter", "{current} из {total}"],
	// Media twins (mechanical reuse of the locked artifacts.kindImage anchor)
	["graphPlanOverlay.mediaImage", "Изображение"],
	["graphPlanOverlay.mediaDiagram", "Диаграмма"],
	// Char limit renders the Russian thousands separator
	["citationsMarkdown.commentsCharLimit", "Комментарий может содержать до 8 000 символов."],
	// Sub-agent sentence (term resolution: «Субагент» beats the one-off «Подагент»)
	["artifacts.subAgentNotDisplayed", "Субагент завершил работу, но не удалось отобразить результат."],
	// Plugin loader errors (F6b)
	["pluginChromeMeta.loaderDidNotInitialize", "Не удалось инициализировать загрузчик модулей плагинов"],
	["pluginChromeMeta.loaderCouldNotLoad", "Не удалось загрузить загрузчик модулей плагинов"],
	// Question/problem states (F6b)
	["pluginChromeMeta.questionUnavailable", "Вопрос недоступен"],
	["pluginChromeMeta.preparingQuestion", "Подготовка вопроса…"],
	["pluginChromeMeta.problemUnavailable", "Задача недоступна"],
	["pluginChromeMeta.problemNoLongerReady", "Задача больше не готова"],
	// Attach menu twins (mechanical anchor reuse: Files→«Файлы», Folder→«Папка»)
	["findAttachDictation.menuFiles", "Файлы"],
	["findAttachDictation.menuFolder", "Папка"],
	// Session-find family
	["findAttachDictation.sessionFind", "Поиск по сессии"],
	["findAttachDictation.closeFind", "Закрыть поиск"],
	// Enter hint glyphs (↵/⇧/· structure preserved)
	["transcriptDocks.enterSubmitsHint", "↵ — отправить · ⇧↵ — новая строка"],
];

test("the exact Google-locked RU strings stay pinned", () => {
	for (const [path, expected] of LOCKED_RU) {
		assert.equal(translateIn(ru, path), expected, `${path} RU drifted from the Google lock`);
	}
});

/** The pre-i18n UI literals — byte anchors verified against HEAD sources
 *  (code-point audit: curly ’ in AGENT’S THINKING, “ ” in Answered …,
 *  em dashes U+2014, ellipses U+2026, ↵ U+21B5 / ⇧ U+21E7 / · U+00B7). */
const PRE_I18N_EN: readonly [string, string][] = [
	["thinkingBlock.yourLabel", "YOUR THINKING"],
	["thinkingBlock.agentLabel", "AGENT’S THINKING"],
	["thinkingBlock.streaming", "Thinking..."],
	["practiceCards.skippedDash", " — skipped"],
	["practiceCards.answeredIdontKnow", "Answered “I don't know”."],
	["practiceCards.didntKnowBadge", "Didn't know"], // rebase: upstream #1540 recapitalized the badge literal; the EN mirror follows.
	["practiceCards.correctBadge", "correct"],
	["practiceCards.incorrectBadge", "incorrect"],
	["practiceCards.multiSelectSuffix", " · select all that apply"],
	["practiceCards.otherPlaceholder", "Type your own answer…"],
	["transcriptDocks.enterSubmitsHint", "↵ submits · ⇧↵ newline"],
	["transcriptDocks.typeYourAnswerPlaceholder", "Type your answer…"],
	["artifacts.loadingImage", "Loading image…"],
	["graphPlanOverlay.renderingDiagram", "Rendering diagram…"],
	["pluginChromeMeta.preparingQuestion", "Preparing question…"],
	["findAttachDictation.findInSessionPlaceholder", "Find in session…"],
	["citationsMarkdown.optionalCommentPlaceholder", "Add an optional comment..."],
	["citationsMarkdown.commentsCharLimit", "Comments can contain up to 8,000 characters."],
	["workerResults.viewBrief", "view brief"],
	["workerResults.hideBrief", "hide brief"],
	["spinnerLabels.working", "Working"],
	["spinnerLabels.thinking", "Thinking"],
	["graphPlanOverlay.mediaImage", "Image"],
	["graphPlanOverlay.graphContext", "Graph context"],
	["findAttachDictation.menuFiles", "Files"],
	["findAttachDictation.menuFolder", "Folder"],
	["pluginChromeMeta.loaderDidNotInitialize", "Plugin module loader did not initialize"],
	["pluginChromeMeta.loaderCouldNotLoad", "Plugin module loader could not be loaded"],
	["pluginChromeMeta.questionUnavailable", "Question unavailable"],
	["pluginChromeMeta.problemUnavailable", "Problem unavailable"],
	["citationsMarkdown.imageNotAvailable", "Image not available"],
	["citationsMarkdown.copyCode", "Copy code"],
	["citationsMarkdown.copyTable", "Copy table"],
	["citationsMarkdown.copyDiagramSource", "Copy diagram source"],
	["citationsMarkdown.copyEquationSource", "Copy equation source"],
	["citationsMarkdown.openFullScreenHyphenated", "Open full-screen"],
	["citationsMarkdown.expandDiagram", "Expand diagram"],
	["citationsMarkdown.shortenComment", "Shorten comment"],
	["transcriptDocks.predictionLabel", "Prediction"],
	["transcriptDocks.submitAnswer", "Submit answer"],
	["transcriptDocks.preparingProblem", "Preparing problem…"],
	["transcriptDocks.questionDismissed", "Question dismissed"],
	["findAttachDictation.sessionFind", "Session Find"],
	["findAttachDictation.closeFind", "Close Find"],
	["pluginChromeMeta.messagePlaceholder", "Message…"],
];

test("the EN values stay byte-identical to the pre-i18n UI literals", () => {
	for (const [path, expected] of PRE_I18N_EN) {
		assert.equal(translateIn(en, path), expected, `${path} EN drifted from the pre-i18n literal`);
	}
});

const src = (file: string) => fs.readFileSync(file, "utf8");

test("the wired sources no longer hardcode the raw literals", () => {
	// plugin-question-dock: every visible chrome string rides the catalog…
	const questionDock = src("components/plugin-question-dock.tsx");
	for (const literal of ["Prediction", "Preparing question…", "Question unavailable", "Your thinking", "↵ submits · ⇧↵ newline", "Dismiss question", "Submit answer"]) {
		assert.ok(!questionDock.includes(literal), `plugin-question-dock still hardcodes "${literal}"`);
	}
	for (const key of ["transcriptDocks.predictionLabel", "pluginChromeMeta.preparingQuestion", "pluginChromeMeta.questionUnavailable", "settings.appearance.disclosures.userThinking", "transcriptDocks.enterSubmitsHint", "question.dismiss", "transcriptDocks.submitAnswer"]) {
		assert.ok(questionDock.includes(`"${key}"`), `plugin-question-dock does not reference ${key}`);
	}
	// …and its stale-state throw stays DOCUMENTED EN (locally caught control flow).
	assert.ok(questionDock.includes('"Question is no longer ready"'), "the dock's silent stale-answer guard drifted (it is documented EN-only)");

	// plugin-problem-dock: same law.
	const problemDock = src("components/plugin-problem-dock.tsx");
	assert.ok(!problemDock.includes("Preparing problem…"), "plugin-problem-dock still hardcodes the preparing line");
	assert.ok(!problemDock.includes(">Problem unavailable<") && !problemDock.includes("Problem unavailable</p>"), "plugin-problem-dock still hardcodes the unavailable line");
	assert.ok(problemDock.includes('"transcriptDocks.preparingProblem"') && problemDock.includes('"pluginChromeMeta.problemUnavailable"'), "plugin-problem-dock does not ride the catalog");
	assert.ok(problemDock.includes('"Problem is no longer ready"'), "the problem dock's silent stale-submission guard drifted (it is documented EN-only)");

	// graph-context-card: the old noun helper and literals are gone; CLDR plurals own the counts.
	const contextCard = src("components/graph-context-card.tsx");
	for (const literal of ['"Graph context"', '"proposition"', '"propositions"', '"chain"', '"chains"', "n === 1 ?"]) {
		assert.ok(!contextCard.includes(literal), `graph-context-card still contains ${literal}`);
	}
	assert.ok(contextCard.includes("graphPlanOverlay.propositionCount.") && contextCard.includes("graphPlanOverlay.chainCount."), "graph-context-card does not use the plural keys");

	// worker-result-presentation: rebase — upstream dropped the view/hide-brief
	// default sites from the component entirely; the catalog keys stay ORPHANED
	// (parity kept, cleanup deferred), so pin the raw literals' absence only.
	const presentation = src("components/artifacts/worker-result-presentation.tsx");
	assert.ok(!presentation.includes('"view brief"') && !presentation.includes('"hide brief"'), "worker-result-presentation still hardcodes the brief literals");

	// plugin-worker-result: all four statuses map to explicit catalog keys.
	const workerResult = src("components/plugin-worker-result.tsx");
	for (const key of ["workerResults.statusSucceeded", "workerResults.statusFailed", "workerResults.statusCancelled", "workerResults.statusInterrupted"]) {
		assert.ok(workerResult.includes(`"${key}"`), `plugin-worker-result does not reference ${key}`);
	}
	assert.ok(!workerResult.includes("${label}: ${status}"), "plugin-worker-result still composes the raw status into the tooltip");

	// plugins.tsx: loader rejects translate at throw time; the misuse throw stays EN.
	const plugins = src("components/plugins.tsx");
	assert.ok(!plugins.includes("Plugin module loader did not initialize") && !plugins.includes("Plugin module loader could not be loaded"), "plugins.tsx still hardcodes the loader errors");
	assert.equal([...plugins.matchAll(/clientTranslate\("pluginChromeMeta\.loader/g)].length, 2, "both loader reject sites must ride clientTranslate");
	assert.ok(plugins.includes('"useNotifyHub requires <ServerEventsProvider>"'), "the provider-misuse throw drifted (it is documented EN-only)");

	// attach-files-button: menu items ride the twins.
	const attach = src("components/attach-files-button.tsx");
	assert.ok(!attach.includes(">Files</button>") && !attach.includes(">Folder</button>"), "attach-files-button still hardcodes the menu items");
	assert.ok(attach.includes('"findAttachDictation.menuFiles"') && attach.includes('"findAttachDictation.menuFolder"'), "attach-files-button does not ride the menu twins");

	// host-markdown + md-blocks: the passive fallback and the corner labels ride citationsMarkdown.
	const hostMarkdown = src("components/host-markdown.tsx");
	assert.ok(!hostMarkdown.includes("Image not available") && hostMarkdown.includes('"citationsMarkdown.imageNotAvailable"'), "host-markdown image fallback drifted");
	const mdBlocks = src("components/md-blocks.tsx");
	for (const attr of ['label="Copy diagram source"', 'label="Open full-screen"', 'aria-label="Expand diagram"', 'label="Copy code"', 'label="Copy table"', 'label="Copy equation source"']) {
		assert.ok(!mdBlocks.includes(attr), `md-blocks still hardcodes ${attr}`);
	}
	for (const key of ["citationsMarkdown.copyDiagramSource", "citationsMarkdown.openFullScreenHyphenated", "citationsMarkdown.expandDiagram", "citationsMarkdown.copyCode", "citationsMarkdown.copyTable", "citationsMarkdown.copyEquationSource"]) {
		assert.ok(mdBlocks.includes(`"${key}"`), `md-blocks does not reference ${key}`);
	}

	// citation-chip + comment editor: aria templates and buttons ride the catalog.
	const chip = src("components/citation-chip.tsx");
	assert.ok(!chip.includes("View cited tutor text:") && !chip.includes("Quoted tutor text:"), "citation-chip still builds raw aria strings");
	for (const key of ["citationsMarkdown.viewCitedTextAria", "citationsMarkdown.quotedTextAria", "citationsMarkdown.goToSource", "citationsMarkdown.editCitationComment", "citationsMarkdown.addCommentToCitation"]) {
		assert.ok(chip.includes(`"${key}"`), `citation-chip does not reference ${key}`);
	}
	const editor = src("components/citation-comment-editor.tsx");
	assert.ok(!editor.includes('"Shorten comment"'), "citation-comment-editor still hardcodes Shorten comment");
	for (const key of ["citationsMarkdown.shortenComment", "citationsMarkdown.saveButton", "citationsMarkdown.cancelButton", "citationsMarkdown.commentOnSelectedText", "citationsMarkdown.citationKeyboardHint", "citationsMarkdown.optionalCommentPlaceholder", "citationsMarkdown.commentsCharLimit"]) {
		assert.ok(editor.includes(`"${key}"`), `citation-comment-editor does not reference ${key}`);
	}

	// session-find: labels ride findAttachDictation; binding suffixes stay universal.
	const finder = src("components/session-find.tsx");
	for (const literal of ["Session Find", "Find in session…", "Previous match", "Next match", "Close Find"]) {
		assert.ok(!finder.includes(literal), `session-find still hardcodes "${literal}"`);
	}
	for (const key of ["findAttachDictation.sessionFind", "findAttachDictation.findInSession", "findAttachDictation.findInSessionPlaceholder", "findAttachDictation.previousMatch", "findAttachDictation.nextMatch", "findAttachDictation.closeFind"]) {
		assert.ok(finder.includes(`"${key}"`), `session-find does not reference ${key}`);
	}
	assert.ok(finder.includes("(Shift+Enter)") && finder.includes("(Enter)") && finder.includes("(Esc)"), "session-find lost a universal binding suffix");
	assert.ok(finder.includes("${result.index + 1}/${result.count}"), "the slash counter notation drifted (universal glyph leaf)");

	// visual/image cards: fallbacks and controls ride artifacts.*.
	const visual = src("components/artifacts/visual-card.tsx");
	for (const literal of ["Figure completed, but the result could not be displayed.", "The figure could not be drawn.", "Image snapshot could not be loaded.", "Loading image…", "Invert figure brightness", "Invert colors", "Download figure as SVG", "Download as SVG", "Open figure fullscreen", "Open fullscreen"]) {
		assert.ok(!visual.includes(literal), `visual-card still hardcodes "${literal}"`);
	}
	const imageCard = src("components/artifacts/image-card.tsx");
	assert.ok(!imageCard.includes("Image shown, but it could not be displayed."), "image-card still hardcodes the display failure");
	assert.ok(imageCard.includes('"artifacts.snapshotNotLoaded"') && imageCard.includes('"artifacts.loadingImage"'), "image-card does not ride the catalog");

	// plugin-renderers: labels/templates ride pluginChromeMeta; pure helpers take Translate.
	const renderers = src("components/plugin-renderers.tsx");
	assert.ok(!renderers.includes("Plugin code block (") && !renderers.includes("[Image attached to the model:") && !renderers.includes("Question unavailable"), "plugin-renderers still hardcodes labels");
	for (const key of ["pluginChromeMeta.codeBlockLabel", "pluginChromeMeta.toolRendererLabel", "pluginChromeMeta.imageAttachedNote", "pluginChromeMeta.questionUnavailable"]) {
		assert.ok(renderers.includes(`"${key}"`), `plugin-renderers does not reference ${key}`);
	}
	assert.ok(renderers.includes("translate: Translate = translateEn"), "plugin-renderers pure helpers lost their optional-Translate seam");

	// plugin-submission-adapters: the VISIBLE throws ride clientTranslate.
	const adapters = src("components/plugin-submission-adapters.ts");
	assert.ok(!adapters.includes("The submission is too large.") && !adapters.includes("Could not read the pasted image."), "plugin-submission-adapters still hardcodes visible throws");
	assert.equal([...adapters.matchAll(/clientTranslate\("pluginChromeMeta\./g)].length, 2, "both adapter throw sites must ride clientTranslate");
});

test("behavioral: EN plural rendering reproduces the pre-i18n count grammar exactly", () => {
	const oldGrammar = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
	for (const n of [0, 1, 2, 5, 11, 21]) {
		assert.equal(translateIn(en, `graphPlanOverlay.propositionCount.${pluralForm("en", n)}`, { n }), oldGrammar(n, "proposition", "propositions"), `EN proposition grammar drifted at ${n}`);
		assert.equal(translateIn(en, `graphPlanOverlay.chainCount.${pluralForm("en", n)}`, { n }), oldGrammar(n, "chain", "chains"), `EN chain grammar drifted at ${n}`);
	}
});

test("RU plural categories follow CLDR at representative counts", () => {
	assert.equal(pluralForm("ru", 1), "one");
	assert.equal(pluralForm("ru", 2), "few");
	assert.equal(pluralForm("ru", 5), "many");
	assert.equal(pluralForm("ru", 11), "many");
	assert.equal(pluralForm("ru", 21), "one");
	assert.equal(pluralForm("ru", 22), "few");
	assert.equal(pluralForm("ru", 25), "many");
	// Interpolation through the locked templates.
	assert.equal(translateIn(ru, "graphPlanOverlay.propositionCount.one", { n: 1 }), "1 утверждение");
	assert.equal(translateIn(ru, "graphPlanOverlay.chainCount.few", { n: 3 }), "3 цепочки рассуждений");
	assert.equal(translateIn(ru, "graphPlanOverlay.chainCount.many", { n: 5 }), "5 цепочек рассуждений");
});

test("a missing key surfaces as the raw key (loud, never a silent empty string)", () => {
	assert.equal(translateIn(en, "nonexistent.block.key"), "nonexistent.block.key");
	assert.equal(translateIn(ru, "nonexistent.block.key"), "nonexistent.block.key");
});