/** Plugin catalog i18n guards (i18n wave, increment 14-coding-questions).
 *  THE guarantees:
 *   1. pluginCodingQuestions block exists in BOTH catalogs with strict key parity
 *      and EXACTLY 27 leaves (the Google-locked key table, CQ-1..CQ-3+C4 rounds);
 *   2. Every EN value is a byte-exact mirror of the source literal AND every
 *      RU value equals the Google-locked translation — the FULL table is
 *      embedded below and checked entry-by-entry against both catalogs;
 *   3. Typography/tokens preserved: U+2026 ellipsis, Cyrillic unit КиБ, literal
 *      constants 30/64 pinned on both sides, questionId VERBATIM inside RU,
 *      terminal-punctuation parity per Google rulings (runner family has NO
 *      trailing periods on either side);
 *   4. Stdout/Stderr stay VERBATIM source literals (universal technical tokens)
 *      → deliberately ABSENT from the catalog; the truncation template carries
 *      {label} instead;
 *   5. Locked-anchor twins: disclosures.modelSolution ↔ practiceCards.modelSolution
 *      (both locales); labels align with the RU manifest name «Вопросы по коду»;
 *   6. Isolation law honored: LH_DATA_DIR points at scratch dir BEFORE import;
 *   7. Every STATIC key reference in plugin sources (tr/t/translate forms)
 *      resolves in both catalogs; explicit label registrations pinned;
 *   8. Host-binding scoping wrappers present at BOTH activation seams (main/backend);
 *   9. Disclosure Hide-composition equivalence: dedicated EN hide-keys equal the
 *      OLD mechanical composition "Hide " + label.toLowerCase() byte-for-byte,
 *      and the composition fallback remains in the source for fixtures;
 *  10. Behavioral equivalence: thrown/badge texts equal translateIn expectations
 *      on BOTH the enDefault fallback path and an injected-RU path;
 *  11. The generated shared enDefault map mirrors catalog EN values exactly (27);
 *  12. Registered type labels stay EN byte-identical under fixture ctx (no t)
 *      and resolve RU under an injected host ctx.t.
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

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-plugin-cq-catalog-data-"));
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

// The authoritative inc-14 coding-questions key table (Google AI Mode rounds
// CQ-1..CQ-3 + C4 confirmations). Format: [catalog-relative key, EN verbatim, RU locked].
const CQ_TABLE: readonly [string, string, string][] = [
	["labels.codingQuestion", "Coding question", "Вопрос по коду"],
	["labels.codingProblem", "Coding problem", "Задача по коду"],
	["badges.testsPassed", "Tests passed", "Тесты пройдены"],
	["badges.testsFailed", "Tests failed", "Тесты не пройдены"],
	["badges.couldNotRunTests", "Could not run tests", "Не удалось запустить тесты"],
	["disclosures.testOutput", "Test output", "Вывод тестов"],
	["disclosures.hideTestOutput", "Hide test output", "Скрыть вывод тестов"],
	["disclosures.modelSolution", "Model solution", "Эталонное решение"],
	["disclosures.hideModelSolution", "Hide model solution", "Скрыть эталонное решение"],
	["editor.codeAnswer", "Code answer", "Ответ кодом"],
	["editor.submittedCode", "Submitted code", "Отправленный код"],
	["editor.plainText", "Plain text", "Обычный текст"],
	["editor.loadingHighlighting", "Loading highlighting…", "Загрузка подсветки синтаксиса…"],
	["diagnostics.syntaxProblem", "Syntax problem.", "Синтаксическая проблема."],
	["results.truncatedAtLimit", "{label} truncated at 64 KiB.", "{label}: вывод обрезан на отметке 64 КиБ."],
	["errors.answersMustBeStrings", "Coding answers must be strings.", "Код ответа должен быть строкой."],
	["errors.submissionsMustBeStrings", "Coding submissions must be strings.", "Отправленный код должен быть строкой."],
	["contract.payloadUnavailable", "Coding question payload is unavailable.", "Данные вопроса по коду недоступны."],
	["contract.recipeUnavailable", "Coding question test recipe is unavailable.", "Сценарий тестирования вопроса по коду недоступен."],
	["contract.recipeInvalid", "Coding question test recipe is invalid.", "Некорректный сценарий тестирования вопроса по коду."],
	["runner.aborted", "Test run aborted", "Запуск тестов прерван"],
	["runner.launchFailed", "Could not launch test process: {detail}", "Не удалось запустить процесс тестирования: {detail}"],
	["runner.timeoutExceeded", "Test process exceeded the 30 second timeout", "Процесс тестирования превысил ограничение времени в 30 секунд"],
	["runner.signalTerminated", "Test process terminated by signal {signal}", "Процесс тестирования завершён по сигналу {signal}"],
	["runner.noExitCode", "Test process exited without an exit code", "Процесс тестирования завершился без кода возврата"],
	["runner.unsafeQuestionId", "questionId must be a single safe path segment", "Поле questionId должно быть одним безопасным сегментом пути"],
	["saved.resultUnavailable", "Saved test result is unavailable.", "Сохранённый результат тестирования недоступен."],
];
test("pluginCodingQuestions block exists in both catalogs", () => {
	assert.ok(en.pluginCodingQuestions, "EN catalog missing pluginCodingQuestions");
	assert.ok(ru.pluginCodingQuestions, "RU catalog missing pluginCodingQuestions");
});

test("strict EN/RU key parity at exactly 27 leaves", () => {
	const enKeys = leafPaths(en.pluginCodingQuestions as Record<string, unknown>);
	const ruKeys = leafPaths(ru.pluginCodingQuestions as Record<string, unknown>);
	for (const k of enKeys) assert.ok(ruKeys.has(k), `EN-only key: ${k}`);
	for (const k of ruKeys) assert.ok(enKeys.has(k), `RU-only key: ${k}`);
	assert.equal(enKeys.size, 27, "EN leaf count drifted from the locked table");
	assert.equal(ruKeys.size, 27, "RU leaf count drifted from the locked table");
	assert.equal(CQ_TABLE.length, 27, "embedded table length drifted");
});

test("every embedded EN/RU pair matches BOTH catalogs byte-for-byte", () => {
	for (const [key, enValue, ruValue] of CQ_TABLE) {
		assert.equal(resolveDotted(en.pluginCodingQuestions as Record<string, unknown>, key), enValue, `EN drift: ${key}`);
		assert.equal(resolveDotted(ru.pluginCodingQuestions as Record<string, unknown>, key), ruValue, `RU drift: ${key}`);
	}
});

test("typography and verbatim tokens preserved on both sides", () => {
	// U+2026 horizontal ellipsis (NOT three dots) in the loading status, both locales.
	assert.equal((en.pluginCodingQuestions.editor.loadingHighlighting).includes("\u2026"), true, "EN ellipsis lost");
	assert.equal((ru.pluginCodingQuestions.editor.loadingHighlighting).includes("\u2026"), true, "RU ellipsis lost");
	assert.equal((en.pluginCodingQuestions.editor.loadingHighlighting).endsWith("..."), false, "EN must use U+2026, not ASCII dots");
	// Cyrillic IEC unit КиБ + literal constants pinned on BOTH sides.
	assert.equal((ru.pluginCodingQuestions.results.truncatedAtLimit).includes("64 \u041a\u0438\u0411"), true, "RU КиБ unit lost");
	assert.equal((en.pluginCodingQuestions.results.truncatedAtLimit).includes("64 KiB"), true, "EN KiB token lost");
	assert.equal((en.pluginCodingQuestions.runner.timeoutExceeded).includes("30 second"), true, "EN literal 30 lost");
	assert.equal((ru.pluginCodingQuestions.runner.timeoutExceeded).includes("30 \u0441\u0435\u043a\u0443\u043d\u0434"), true, "RU literal 30 секунд lost");
	// questionId stays VERBATIM inside the RU path-safety sentence.
	assert.equal((ru.pluginCodingQuestions.runner.unsafeQuestionId).includes("questionId"), true, "RU questionId verbatim lost");
	// Terminal-punctuation parity per Google rulings: runner family has NO trailing
	// periods on either side; saved/contract/errors/diagnostics DO end with a period.
	for (const key of ["runner.aborted", "runner.launchFailed", "runner.timeoutExceeded", "runner.signalTerminated", "runner.noExitCode", "runner.unsafeQuestionId"]) {
		const row = CQ_TABLE.find(r => r[0] === key)!;
		assert.equal(row[1].endsWith("."), false, `${key}: EN must NOT end with a period`);
		assert.equal(row[2].endsWith("."), false, `${key}: RU must NOT end with a period`);
	}
	for (const key of ["diagnostics.syntaxProblem", "errors.answersMustBeStrings", "errors.submissionsMustBeStrings", "contract.payloadUnavailable", "contract.recipeUnavailable", "contract.recipeInvalid", "saved.resultUnavailable", "results.truncatedAtLimit"]) {
		const row = CQ_TABLE.find(r => r[0] === key)!;
		assert.equal(row[1].endsWith("."), true, `${key}: EN must end with a period`);
		assert.equal(row[2].endsWith("."), true, `${key}: RU must end with a period`);
	}
});

test("Stdout/Stderr stay VERBATIM source literals and are absent from the catalog", () => {
	// Universal technical tokens (like SMILES/TeX): no catalog entries by design.
	const allKeys = [...leafPaths(en.pluginCodingQuestions as Record<string, unknown>)];
	assert.equal(allKeys.some(k => /stdout|stderr/i.test(k)), false, "unexpected Stdout/Stderr catalog keys");
	// The truncation template carries {label} instead of hardcoding stream names.
	assert.equal((en.pluginCodingQuestions.results.truncatedAtLimit).startsWith("{label}"), true, "truncation template must start with {label}");
	// Source still contains the verbatim literals.
	const src = fs.readFileSync(path.join(PLUGIN_SRC, "result-view.ts"), "utf8");
	assert.match(src, /\["Stdout", result\.stdout, result\.stdoutTruncated\]/);
	assert.match(src, /\["Stderr", result\.stderr, result\.stderrTruncated\]/);
});

test("RU differs from EN everywhere (no silent passthrough)", () => {
	for (const [key] of CQ_TABLE) {
		const enV = resolveDotted(en.pluginCodingQuestions as Record<string, unknown>, key);
		const ruV = resolveDotted(ru.pluginCodingQuestions as Record<string, unknown>, key);
		assert.notEqual(enV, ruV, `${key}: RU equals EN (untranslated?)`);
	}
});

test("locked-anchor twins align with practiceCards and the manifest name", () => {
	// Mechanical twin: modelSolution disclosure label shares the locked term verbatim.
	assert.equal(ru.practiceCards.modelSolution, "\u042d\u0442\u0430\u043b\u043e\u043d\u043d\u043e\u0435 \u0440\u0435\u0448\u0435\u043d\u0438\u0435");
	assert.equal(ru.pluginCodingQuestions.disclosures.modelSolution, ru.practiceCards.modelSolution);
	assert.equal(en.pluginCodingQuestions.disclosures.modelSolution, en.practiceCards.modelSolution);
	// Type labels align with the RU manifest name «Вопросы по коду» (singular form).
	const name = String(ru.pluginManifests["coding-questions"].name);
	assert.equal(name, "\u0412\u043e\u043f\u0440\u043e\u0441\u044b \u043f\u043e \u043a\u043e\u0434\u0443");
	assert.equal(ru.pluginCodingQuestions.labels.codingQuestion, "\u0412\u043e\u043f\u0440\u043e\u0441 \u043f\u043e \u043a\u043e\u0434\u0443");
	assert.equal(ru.pluginCodingQuestions.labels.codingProblem, "\u0417\u0430\u0434\u0430\u0447\u0430 \u043f\u043e \u043a\u043e\u0434\u0443");
});
// ── wiring guards ──

const PLUGIN_SRC = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), "plugins", "coding-questions", "src");
const GENERATED = new Set(["i18n-defaults.ts"]);

function readSrc(name: string): string {
	return fs.readFileSync(path.join(PLUGIN_SRC, name), "utf8");
}

test("every static key reference resolves in BOTH catalogs", () => {
	// Covers tr("…"), t("…") AND translate("…") (runner destructures t as translate).
	const KEYCALL = /\b(?:tr|t|translate)\(\s*(['"])([\w.]+)\1/g;
	const referenced = new Set<string>();
	for (const f of fs.readdirSync(PLUGIN_SRC).filter(n => n.endsWith(".ts") && !GENERATED.has(n))) {
		const src = readSrc(f);
		let m: RegExpExecArray | null;
		KEYCALL.lastIndex = 0;
		while ((m = KEYCALL.exec(src)) !== null) { const k = m[2]; if (k !== undefined) referenced.add(k); }
	}
	assert.ok(referenced.size >= 25, `suspiciously few references scanned: ${referenced.size}`);
	for (const key of referenced) {
		assert.notEqual(resolveDotted(en.pluginCodingQuestions as Record<string, unknown>, key), undefined, `EN missing: ${key}`);
		assert.notEqual(resolveDotted(ru.pluginCodingQuestions as Record<string, unknown>, key), undefined, `RU missing: ${key}`);
	}
});

test("explicit type-label registrations cover both definitions", () => {
	// backend.ts must resolve each registered label through an explicit tr() call
	// (no dynamic family mapping exists in this plugin).
	const backend = readSrc("backend.ts");
	assert.match(backend, /label: tr\("labels\.codingQuestion"\)/);
	assert.match(backend, /label: tr\("labels\.codingProblem"\)/);
});

test("host-binding scoping wrappers present at both activation seams", () => {
	for (const f of ["main.ts", "backend.ts"]) {
		const src = readSrc(f);
		assert.match(src, /const hostT = typeof ctx\?\.t === 'function' \? ctx\.t : undefined;/, `${f}: hostT binding missing`);
		assert.match(src, /hostT\('pluginCodingQuestions\.' \+ key, values\)/, `${f}: namespace prefix missing`);
		assert.match(src, /from "\.\/i18n-defaults\.ts"/, `${f}: enDefault import missing`);
	}
});

test("disclosure Hide-composition equivalence with the dedicated EN keys", async () => {
	// The source keeps the OLD mechanical composition as fallback…
	const disclosure = readSrc("disclosure.ts");
	assert.match(disclosure, /hideLabel \?\? `Hide \$\{label\.toLowerCase\(\)\}`/);
	// …and the dedicated EN catalog keys equal that composition byte-for-byte.
	const mod = await import("../plugins/coding-questions/src/i18n-defaults.ts");
	for (const [showKey, hideKey] of [["disclosures.testOutput", "disclosures.hideTestOutput"], ["disclosures.modelSolution", "disclosures.hideModelSolution"]] as const) {
		const show = mod.enDefault(showKey);
		assert.equal(mod.enDefault(hideKey), "Hide " + show.toLowerCase(), `${hideKey}: EN hide-key != old composition`);
	}
});

test("registered labels stay EN under fixture ctx and resolve RU under injected host ctx.t", async () => {
	const { activate } = await import("../plugins/coding-questions/src/backend.ts");
	// Fixture path: partial ctx WITHOUT t → labels must equal the verbatim EN definition.
	const fixtureCalls: Array<{ id?: string; label?: string }> = [];
	const fixtureCleanup = activate({
		registerQuestionType(value: unknown) { fixtureCalls.push(value as { id?: string; label?: string }); return () => {}; },
		registerProblemType(value: unknown) { fixtureCalls.push(value as { id?: string; label?: string }); return () => {}; },
		registerInstructions() { return () => {}; },
	} as never);
	assert.equal(fixtureCalls[0]?.label, "Coding question");
	assert.equal(fixtureCalls[1]?.label, "Coding problem");
	fixtureCleanup();
	// Injected-RU path: full-path host ctx.t resolving real catalog keys.
	const ruCtx = {
		t: (key: string, values?: Record<string, unknown>) => translateIn(ru as Record<string, unknown>, key, values),
		registerQuestionType(value: unknown) { fixtureCalls.push(value as { id?: string; label?: string }); return () => {}; },
		registerProblemType(value: unknown) { fixtureCalls.push(value as { id?: string; label?: string }); return () => {}; },
		registerInstructions() { return () => {}; },
		dataDirectory: DATA,
		signal: new AbortController().signal,
	} as never;
	const ruCallsStart = fixtureCalls.length;
	const ruCleanup = activate(ruCtx);
	assert.equal(fixtureCalls[ruCallsStart]?.label, "\u0412\u043e\u043f\u0440\u043e\u0441 \u043f\u043e \u043a\u043e\u0434\u0443");
	assert.equal(fixtureCalls[ruCallsStart + 1]?.label, "\u0417\u0430\u0434\u0430\u0447\u0430 \u043f\u043e \u043a\u043e\u0434\u0443");
	ruCleanup();
});
test("generated shared enDefault mirrors catalog EN entry-by-entry", () => {
	const src = readSrc("i18n-defaults.ts");
	const block = src.match(/const templates: Record<string, string> = \{([\s\S]*?)\n {2}\};/);
	assert.ok(block, "templates map not found in i18n-defaults.ts");
	const body = block?.[1] ?? "";
	const entries = [...body.matchAll(/^ {4}"([\w.]+)": (.+),$/gm)];
	assert.equal(entries.length, 27, `extracted ${entries.length} entries (expected exactly 27) — format drifted?`);
	for (const entry of entries) {
		const key = entry[1], rawValue = entry[2];
		if (typeof key !== "string" || typeof rawValue !== "string") assert.fail("malformed map line");
		assert.equal(resolveDotted(en.pluginCodingQuestions as Record<string, unknown>, key), JSON.parse(rawValue), `${key}: enDefault diverges from catalog EN`);
	}
});

test("validator and badge fallbacks equal catalog-resolved expectations (behavioral)", async () => {
	const contract = await import("../plugins/coding-questions/src/contract.ts");
	const resultView = await import("../plugins/coding-questions/src/result-view.ts");
	const ruTranslator = (key: string, values?: Record<string, unknown>): string =>
		translateIn(ru as Record<string, unknown>, "pluginCodingQuestions." + key, values);
	const expectEn = (dotted: string, values?: Record<string, unknown>): string =>
		translateIn(en as Record<string, unknown>, "pluginCodingQuestions." + dotted, values);
	const thrown = (fn: () => unknown): string => {
		try { fn(); } catch (error) { return error instanceof Error ? error.message : String(error); }
		assert.fail("expected throw");
	};
	// Default-parameter path: enDefault must equal the EN catalog rendering.
	assert.equal(thrown(() => contract.readTests(null)), expectEn("contract.payloadUnavailable"));
	assert.equal(thrown(() => contract.readTests({ tests: null })), expectEn("contract.recipeUnavailable"));
	assert.equal(thrown(() => contract.readTests({ tests: { program: " ", args: [], code: "x" } })), expectEn("contract.recipeInvalid"));
	// Injected-RU path: same functions under an RU translator must equal RU renderings.
	assert.equal(thrown(() => contract.readTests(null, ruTranslator)), translateIn(ru as Record<string, unknown>, "pluginCodingQuestions.contract.payloadUnavailable"));
	assert.equal(thrown(() => contract.readTests({ tests: false }, ruTranslator)), translateIn(ru as Record<string, unknown>, "pluginCodingQuestions.contract.recipeUnavailable"));
	// Badge texts on both paths (testResultBadge reads only .status; supply the full shape).
	const badgeInput = (status: "passed" | "failed" | "error") => ({ status, exitCode: null, stdout: "", stderr: "", stdoutTruncated: false, stderrTruncated: false });
	assert.deepEqual(resultView.testResultBadge(badgeInput("passed")), { text: expectEn("badges.testsPassed"), color: "var(--lh-success)" });
	assert.deepEqual(resultView.testResultBadge(badgeInput("failed")), { text: expectEn("badges.testsFailed"), color: "var(--lh-error)" });
	assert.deepEqual(resultView.testResultBadge(badgeInput("error")), { text: expectEn("badges.couldNotRunTests") });
	assert.equal(resultView.testResultBadge(badgeInput("passed"), ruTranslator).text, "\u0422\u0435\u0441\u0442\u044b \u043f\u0440\u043e\u0439\u0434\u0435\u043d\u044b");
	assert.equal(resultView.testResultBadge(badgeInput("error"), ruTranslator).text, "\u041d\u0435 \u0443\u0434\u0430\u043b\u043e\u0441\u044c \u0437\u0430\u043f\u0443\u0441\u0442\u0438\u0442\u044c \u0442\u0435\u0441\u0442\u044b");
});

test("runner messages resolve through injected translators (behavioral)", async () => {
	const runner = await import("../plugins/coding-questions/src/runner.ts");
	const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lh-plugin-cq-runner-data-"));
	after(() => fs.rmSync(DATA_DIR, { recursive: true, force: true }));
	const base = { dataDirectory: DATA_DIR, questionId: "q1", answer: "", tests: { program: "node", args: ["-"], code: "" } };
	// Unsafe questionId: default path equals EN catalog; injected RU equals RU catalog.
	await assert.rejects(runner.runTests({ ...base, questionId: "../escape" }), { message: translateIn(en as Record<string, unknown>, "pluginCodingQuestions.runner.unsafeQuestionId") });
	await assert.rejects(runner.runTests({ ...base, questionId: "../escape", t: (key, values) => translateIn(ru as Record<string, unknown>, "pluginCodingQuestions." + key, values) }), { message: "\u041f\u043e\u043b\u0435 questionId \u0434\u043e\u043b\u0436\u043d\u043e \u0431\u044b\u0442\u044c \u043e\u0434\u043d\u0438\u043c \u0431\u0435\u0437\u043e\u043f\u0430\u0441\u043d\u044b\u043c \u0441\u0435\u0433\u043c\u0435\u043d\u0442\u043e\u043c \u043f\u0443\u0442\u0438" });
	// AbortError name stays internal while the MESSAGE translates.
	const controller = new AbortController();
	controller.abort();
	await assert.rejects(runner.runTests({ ...base, signal: controller.signal }), { name: "AbortError", message: translateIn(en as Record<string, unknown>, "pluginCodingQuestions.runner.aborted") });
	await assert.rejects(runner.runTests({ ...base, signal: controller.signal, t: (key, values) => translateIn(ru as Record<string, unknown>, "pluginCodingQuestions." + key, values) }), { name: "AbortError", message: "\u0417\u0430\u043f\u0443\u0441\u043a \u0442\u0435\u0441\u0442\u043e\u0432 \u043f\u0440\u0435\u0440\u0432\u0430\u043d" });
	// Launch failure carries the {detail} placeholder through interpolation.
	const missing = { ...base, tests: { program: "definitely-missing-program-fixture", args: [], code: "" } };
	const launchRu = await runner.runTests({ ...missing, t: (key, values) => translateIn(ru as Record<string, unknown>, "pluginCodingQuestions." + key, values) });
	assert.equal(launchRu.status, "error");
	assert.match(launchRu.message!, /^[\S ]+: /); // RU prefix «Не удалось запустить процесс тестирования: » then detail
	assert.equal(launchRu.message!.startsWith("\u041d\u0435 \u0443\u0434\u0430\u043b\u043e\u0441\u044c \u0437\u0430\u043f\u0443\u0441\u0442\u0438\u0442\u044c \u043f\u0440\u043e\u0446\u0435\u0441\u0441 \u0442\u0435\u0441\u0442\u0438\u0440\u043e\u0432\u0430\u043d\u0438\u044f: "), true, "RU launch prefix lost");
});

test("production-resolution smoke: scoped host ctx.t resolves real catalog keys", () => {
	const scopedFor = (cat: Record<string, unknown>) => {
		const hostT = (key: string, values?: Record<string, unknown>): string => translateIn(cat, key, values);
		return (key: string, values?: Record<string, unknown>): string => hostT("pluginCodingQuestions." + key, values);
	};
	const enScoped = scopedFor(en as Record<string, unknown>);
	const ruScoped = scopedFor(ru as Record<string, unknown>);
	const samples: [string, string][] = [
		["errors.answersMustBeStrings", "\u041a\u043e\u0434 \u043e\u0442\u0432\u0435\u0442\u0430 \u0434\u043e\u043b\u0436\u0435\u043d \u0431\u044b\u0442\u044c \u0441\u0442\u0440\u043e\u043a\u043e\u0439."],
		["disclosures.hideTestOutput", "\u0421\u043a\u0440\u044b\u0442\u044c \u0432\u044b\u0432\u043e\u0434 \u0442\u0435\u0441\u0442\u043e\u0432"],
		["editor.loadingHighlighting", "\u0417\u0430\u0433\u0440\u0443\u0437\u043a\u0430 \u043f\u043e\u0434\u0441\u0432\u0435\u0442\u043a\u0438 \u0441\u0438\u043d\u0442\u0430\u043a\u0441\u0438\u0441\u0430\u2026"],
		["saved.resultUnavailable", "\u0421\u043e\u0445\u0440\u0430\u043d\u0451\u043d\u043d\u044b\u0439 \u0440\u0435\u0437\u0443\u043b\u044c\u0442\u0430\u0442 \u0442\u0435\u0441\u0442\u0438\u0440\u043e\u0432\u0430\u043d\u0438\u044f \u043d\u0435\u0434\u043e\u0441\u0442\u0443\u043f\u0435\u043d."],
	];
	for (const [key, expectedRu] of samples) {
		const resolved = ruScoped(key);
		assert.notEqual(resolved, "pluginCodingQuestions." + key, `${key}: unresolved through the scoped wrapper`);
		assert.equal(resolved, expectedRu, `${key}: RU smoke mismatch`);
	}
	// Interpolated templates resolve placeholders through the wrapper in both locales.
	assert.equal(ruScoped("results.truncatedAtLimit", { label: "Stdout" }), "Stdout: \u0432\u044b\u0432\u043e\u0434 \u043e\u0431\u0440\u0435\u0437\u0430\u043d \u043d\u0430 \u043e\u0442\u043c\u0435\u0442\u043a\u0435 64 \u041a\u0438\u0411.");
	assert.equal(enScoped("results.truncatedAtLimit", { label: "Stderr" }), "Stderr truncated at 64 KiB.");
	assert.equal(ruScoped("runner.launchFailed", { detail: "spawn EACCES" }), "\u041d\u0435 \u0443\u0434\u0430\u043b\u043e\u0441\u044c \u0437\u0430\u043f\u0443\u0441\u0442\u0438\u0442\u044c \u043f\u0440\u043e\u0446\u0435\u0441\u0441 \u0442\u0435\u0441\u0442\u0438\u0440\u043e\u0432\u0430\u043d\u0438\u044f: spawn EACCES");
	assert.equal(ruScoped("runner.signalTerminated", { signal: "SIGKILL" }), "\u041f\u0440\u043e\u0446\u0435\u0441\u0441 \u0442\u0435\u0441\u0442\u0438\u0440\u043e\u0432\u0430\u043d\u0438\u044f \u0437\u0430\u0432\u0435\u0440\u0448\u0451\u043d \u043f\u043e \u0441\u0438\u0433\u043d\u0430\u043b\u0443 SIGKILL");
	// Unknown keys surface the PREFIXED raw key (loud failure, documented contract).
	assert.equal(ruScoped("nope.missing"), "pluginCodingQuestions.nope.missing");
});