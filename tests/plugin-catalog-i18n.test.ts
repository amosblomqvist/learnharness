/** Plugin catalog i18n guards (i18n wave, increment 14-flashcards).
 *  THE guarantees:
 *   1. pluginFlashcards block exists in BOTH catalogs with strict key parity;
 *   2. EN values are byte-exact against source literals (spot-pinned);
 *   3. RU ≠ EN where translation was applied (no silent passthrough);
 *   4. Plural category groups have all four CLDR forms (one/few/many/other);
 *   5. Special glyphs preserved: en-dash –, ellipsis …, guillemets « », nested „ ";
 *   6. Locked-anchor twins carry identical RU values across surfaces;
 *   7. Isolation law honored: LH_DATA_DIR points at scratch dir BEFORE import;
 *   8. Every STATIC tr/t key reference in plugin sources resolves in both catalogs
 *      (no raw-key leakage through the scoped host binding);
 *   9. Dynamic key families (status*, state*) complete in both catalogs;
 *   10. Host-binding scoping wrappers present at every activation seam;
 *   11. inc-14F additions (meta/labels/new errors) pinned byte-exact, incl.
 *       label twins as case-variants of their locked anchors;
 *   12. Validator fallbacks equal catalog-resolved expectations BEHAVIORALLY
 *       (thrown messages compared against translateIn over the real catalogs),
 *       and generated enDefault maps mirror catalog EN values entry-by-entry.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import en from "../messages/en.json";
import ru from "../messages/ru.json";
import { translateIn } from "../src/core/i18n.ts";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-plugin-catalog-data-"));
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

test("pluginFlashcards block exists in both catalogs", () => {
	assert.ok(en.pluginFlashcards, "EN catalog missing pluginFlashcards");
	assert.ok(ru.pluginFlashcards, "RU catalog missing pluginFlashcards");
});

test("strict EN/RU key parity", () => {
	const enKeys = leafPaths(en.pluginFlashcards);
	const ruKeys = leafPaths(ru.pluginFlashcards);
	for (const k of enKeys) assert.ok(ruKeys.has(k), `EN-only key: ${k}`);
	for (const k of ruKeys) assert.ok(enKeys.has(k), `RU-only key: ${k}`);
	assert.equal(enKeys.size, ruKeys.size, "leaf count mismatch");
});

test("EN spot-pins match source literals byte-exactly", () => {
	// Errors block samples
	assert.equal(en.pluginFlashcards.errors.retentionRange, "Desired retention must be between 70% and 99%.");
	assert.equal(en.pluginFlashcards.errors.workerNoResult, "Worker did not return a result ({detail}). Check Background agents for details.");
	assert.equal(en.pluginFlashcards.errors.capabilityMissing.includes("ctx.ui.{capability}"), true);
	// Scheduler invariant throws preserve punctuation
	assert.equal(en.pluginFlashcards.scheduler.ratingRange, "rating must be 1–4"); // en-dash
	assert.equal(en.pluginFlashcards.scheduler.retentionInterval, "retention must be in (0, 1]");
	// Dialogs/fileFlow/settings/review/dashboard/tree samples
	assert.equal(en.pluginFlashcards.dialogs.generateFlashcards, "Generate flashcards");
	assert.equal(en.pluginFlashcards.fileFlow.retryFailed, "Retry failed…"); // ellipsis
	assert.equal(en.pluginFlashcards.settings.followCheapDescription.includes("„Дешёвая“"), false); // EN has no Russian quotes
	assert.equal(en.pluginFlashcards.review.ratingAgain, "Again");
	assert.equal(en.pluginFlashcards.dashboard.spacedRepetition, "Spaced repetition");
	assert.equal(en.pluginFlashcards.tree.archiveGroup, "Archive");
});

test("RU differs from EN where translated (no silent passthrough)", () => {
	const pairs: [string][] = [
		["errors.retentionRange"], ["errors.disabled"], ["dialogs.generateFlashcards"],
		["fileFlow.chooseFile"], ["settings.desiredRetention"], ["review.ratingAgain"],
		["dashboard.spacedRepetition"], ["tree.libraryLabel"],
	];
	for (const [keyPath] of pairs) {
		const parts = keyPath.split(".");
		let enNode: unknown = en.pluginFlashcards, ruNode: unknown = ru.pluginFlashcards;
		for (const p of parts) {
			enNode = (enNode as Record<string, unknown>)?.[p];
			ruNode = (ruNode as Record<string, unknown>)?.[p];
		}
		assert.notEqual(enNode, ruNode, `${keyPath}: RU equals EN (untranslated?)`);
	}
});

test("plural category groups complete (one/few/many/other)", () => {
	const pluralGroups: [string, string][] = [
		["dialogs", "propositionCount"], ["dialogs", "deleteBody"],
		["fileFlow", "chunksPhrase"], ["fileFlow", "cuesAdded"],
		["review", "cardsRemaining"], ["tree", "rowCuesMetadata"],
	];
	for (const [block, group] of pluralGroups) {
		const node = (en.pluginFlashcards as Record<string, unknown>)[block] as Record<string, unknown> | undefined;
		assert.ok(node && typeof node === "object", `${block}.${group} missing or not object`);
		const grp = (node as Record<string, unknown>)[group];
		assert.ok(grp && typeof grp === "object", `${block}.${group} missing`);
		for (const cat of ["one", "few", "many", "other"]) {
			assert.equal(typeof (grp as Record<string, unknown>)[cat], "string", `${block}.${group}.${cat} missing`);
		}
	}
});

test("special glyphs preserved in RU", () => {
	assert.equal(ru.pluginFlashcards.scheduler.ratingRange.includes("1–4"), true, "en-dash lost");
	assert.equal(ru.pluginFlashcards.fileFlow.retryFailed.endsWith("…"), true, "ellipsis lost");
	assert.equal(ru.pluginFlashcards.settings.followCheapDescription.includes("„Дешёвая“"), true, "nested guillemets lost");
	assert.equal(ru.pluginFlashcards.errors.blankField.includes("«{label}»"), true, "guillemets around placeholder lost");
});

test("locked-anchor twins share identical RU values", () => {
	const twins: [string, string][] = [
		["dialogs.cancel", "Отмена"],
		["dialogs.save", "Сохранить"],
		["dialogs.delete", "Удалить"],
		["dialogs.close", "Закрыть"],
		["dialogs.edit", "Изменить"],
		["settings.modelTwin", "Модель"],
		["tree.columnNameTwin", "Название"],
	];
	for (const [keyPath, expectedRu] of twins) {
		const parts = keyPath.split(".");
		let node: unknown = ru.pluginFlashcards;
		for (const p of parts) node = (node as Record<string, unknown>)?.[p];
		assert.equal(node, expectedRu, `${keyPath}: expected "${expectedRu}", got "${node}"`);
	}
});

// ── inc-14-flashcards wiring guards (guarantees 8–12 above) ──

const PLUGIN_SRC = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), "plugins", "flashcards", "src");
const SRC_FILES = ["main.js", "review.js", "library-tree.js", "dashboard.js", "backend.cjs", "scheduler.cjs", "store.cjs", "file-generation.cjs"];

function readSrc(name: string): string {
	return fs.readFileSync(path.join(PLUGIN_SRC, name), "utf8");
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

test("every static tr/t key reference resolves in BOTH catalogs", () => {
	const KEYCALL = /\b(?:tr|t)\(\s*'([\w.]+)'\s*[,)]/g;
	const referenced = new Set<string>();
	for (const f of SRC_FILES) {
		const src = readSrc(f);
		let m: RegExpExecArray | null;
		KEYCALL.lastIndex = 0;
		while ((m = KEYCALL.exec(src)) !== null) { const k = m[1]; if (k !== undefined) referenced.add(k); }
	}
	assert.ok(referenced.size > 150, `suspiciously few references scanned: ${referenced.size}`);
	for (const key of referenced) {
		assert.notEqual(resolveDotted(en.pluginFlashcards as Record<string, unknown>, key), undefined, `EN missing: ${key}`);
		assert.notEqual(resolveDotted(ru.pluginFlashcards as Record<string, unknown>, key), undefined, `RU missing: ${key}`);
	}
});

test("dynamic key families complete in both catalogs", () => {
	const statuses = ["Queued", "Running", "Completed", "Cancelled", "Interrupted", "Succeeded", "Failed"];
	for (const cat of [en, ru]) {
		const ff = (cat.pluginFlashcards as Record<string, unknown>).fileFlow as Record<string, unknown>;
		for (const s of statuses) assert.equal(typeof ff["status" + s], "string", `fileFlow.status${s} missing`);
		const db = (cat.pluginFlashcards as Record<string, unknown>).dashboard as Record<string, unknown>;
		for (const s of ["New", "Learning", "Review", "Relearning"]) assert.equal(typeof db["state" + s], "string", `dashboard.state${s} missing`);
	}
});

test("host-binding scoping wrappers present at every activation seam", () => {
	// Each seam binds hostT through the reserved namespace prefix; fixtures fall back to enDefault.
	for (const f of ["main.js", "review.js", "library-tree.js", "backend.cjs"]) {
		const src = readSrc(f);
		assert.match(src, /const hostT = typeof ctx\?\.t === 'function' \? ctx\.t : undefined;/, `${f}: hostT binding missing`);
		assert.match(src, /'pluginFlashcards\.' \+ key/, `${f}: namespace prefix missing`);
	}
	// main.js additionally scopes the dashboard handoff through the same prefix.
	const main = readSrc("main.js");
	assert.match(main, /const scopeKey = key => 'pluginFlashcards\.' \+ key;/);
	assert.match(main, /mountDashboard\(\{ container: dashboardSlot, signal, t: hostT \? \(key, values\) => hostT\(scopeKey\(key\), values\) : undefined \}/);
});

test("inc-14F additions pinned byte-exact (meta/labels/new errors)", () => {
	// Brand twin of pluginManifests.flashcards.name.
	assert.equal(en.pluginFlashcards.meta.pluginName, "Flashcards");
	assert.equal(ru.pluginFlashcards.meta.pluginName, "Карточки");
	// Labels: EN verbatim mirrors of source literals; RU stored lowercase because every
	// current use interpolates mid-sentence into «Поле «{label}» …» templates.
	const labels: [string, string, string][] = [
		["answer", "Answer", "ответ"],
		["requestId", "Request ID", "идентификатор запроса"],
		["targetId", "Target ID", "идентификатор цели"],
		["deckId", "Deck ID", "идентификатор колоды"],
		["result", "Result", "результат"],
		["fact", "Fact", "факт"],
		["card", "Card", "карточка"],
		["factName", "Fact name", "название факта"],
		["factStatement", "Fact statement", "утверждение факта"],
		["fileName", "File name", "имя файла"],
		["deckNameTwin", "Deck name", "название колоды"],
		["nameTwin", "Name", "название"],
		["questionTwin", "Question", "вопрос"],
	];
	for (const [k, enValue, ruValue] of labels) {
		assert.equal((en.pluginFlashcards.labels as Record<string, string>)[k], enValue, `labels.${k} EN`);
		assert.equal((ru.pluginFlashcards.labels as Record<string, string>)[k], ruValue, `labels.${k} RU`);
	}
	// New error templates keep the {label} placeholder byte-exact on both sides.
	const templates: [string, string, string][] = [
		["mustBeObject", "{label} must be an object.", "Поле «{label}» должно быть объектом."],
		["unsupportedFields", "{label} has unsupported fields.", "Поле «{label}» содержит неподдерживаемые поля."],
		["missingRequiredFields", "{label} is missing required fields.", "В поле «{label}» отсутствуют обязательные поля."],
	];
	for (const [k, enValue, ruValue] of templates) {
		assert.equal((en.pluginFlashcards.errors as Record<string, string>)[k], enValue, `errors.${k} EN`);
		assert.equal((ru.pluginFlashcards.errors as Record<string, string>)[k], ruValue, `errors.${k} RU`);
	}
	// Schema field name stays VERBATIM per the propositions/cards precedent.
	assert.equal(en.pluginFlashcards.errors.factsArray, "Return a facts array.");
	assert.equal(ru.pluginFlashcards.errors.factsArray, "Верните массив facts.");
});

test("label twins are case-variants of their locked anchors", () => {
	const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
	assert.equal(lower(ru.pluginFlashcards.dialogs.deckName), ru.pluginFlashcards.labels.deckNameTwin);
	assert.equal(lower(ru.chainTable.sortName), ru.pluginFlashcards.labels.nameTwin);
	assert.equal(lower(ru.practiceCards.chipQuestion), ru.pluginFlashcards.labels.questionTwin);
});

test("validator fallbacks equal catalog-resolved expectations (behavioral)", () => {
	const req = createRequire(import.meta.url);
	const fg = req(path.join(PLUGIN_SRC, "file-generation.cjs"));
	const be = req(path.join(PLUGIN_SRC, "backend.cjs"));
	const expectEn = (dotted: string, values?: Record<string, unknown>): string => {
		const v = resolveDotted(en.pluginFlashcards as Record<string, unknown>, dotted);
		assert.notEqual(v, undefined, `catalog missing ${dotted}`);
		return translateIn(en as Record<string, unknown>, "pluginFlashcards." + dotted, values);
	};
	const thrown = (fn: () => unknown): string => {
		try { fn(); } catch (error) { return error instanceof Error ? error.message : String(error); }
		assert.fail("expected throw");
	};
	assert.equal(thrown(() => fg.validateResult(null)), expectEn("errors.mustBeObject", { label: expectEn("labels.result") }));
	assert.equal(thrown(() => fg.validateResult({ facts: [{ name: " ", statement: "s", cards: [{ question: "q", answer: "a" }] }] })), expectEn("errors.blankField", { label: expectEn("labels.factName") }));
	assert.equal(thrown(() => fg.validateFileInput("x")), expectEn("errors.fileInputNotObject"));
	assert.equal(thrown(() => fg.prepareFileChunks({ name: "a.md", markdown: "# x", chunkBudget: 0 })), expectEn("errors.inputBudget"));
	assert.equal(thrown(() => be.validateSettings({ bogus: 1 }, {})), expectEn("errors.unsupportedSetting", { key: "bogus" }));
});

test("generated enDefault maps mirror catalog EN values entry-by-entry", () => {
	// Machine-generated fragments use full dotted flat keys; every entry must equal the
	// catalog EN value byte-for-byte, and the entry count must not silently collapse.
	const floors: Record<string, number> = { "main.js": 85, "review.js": 23, "library-tree.js": 29, "file-generation.cjs": 25 };
	for (const [file, floor] of Object.entries(floors)) {
		const src = readSrc(file);
		const block = src.match(/const templates = \{([\s\S]*?)\n\t\};/);
		assert.ok(block, `${file}: templates map not found`);
		const body = block === null ? "" : block[1] ?? "";
		const entries = [...body.matchAll(/^\t\t"([^"]+)": (.*),$/gm)];
		assert.ok(entries.length >= floor, `${file}: only ${entries.length} entries extracted (floor ${floor}) — format drifted?`);
		for (const entry of entries) {
			const key = entry[1], rawValue = entry[2];
			if (typeof key !== "string" || typeof rawValue !== "string") assert.fail(`${file}: malformed map line`);
			const value = JSON.parse(rawValue) as string;
			assert.equal(resolveDotted(en.pluginFlashcards as Record<string, unknown>, key), value, `${file}: ${key} diverges from catalog EN`);
		}
	}
});